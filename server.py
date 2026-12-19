"""Standalone Haven demo. Run one Uvicorn worker on one instance."""

import base64
import binascii
from collections import deque
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
import json
import logging
import os
from pathlib import Path
import re
from secrets import compare_digest, token_urlsafe
from time import monotonic
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from openai import APIError, OpenAI
from starlette.concurrency import run_in_threadpool

import agents

ROOT = Path(agents.__file__).resolve().parent
BUILD = sha256((ROOT / "agents.py").read_bytes() + b"\x00" + (ROOT / "tools.py").read_bytes()).hexdigest()
MOBILE = Path(__file__).resolve().parent / "mobile"
ASSETS = {"mobile.css", "mobile.js", "mobile-model.js", "mobile-audio.js",
          "voice-adapters.js", "streaming.js", "voice-comparison.js"}
TOOL = "get_claim_evidence"
MAX_TURNS_PER_MINUTE = 20
MAX_IDLE = 30 * 60


DIAGNOSTICS = logging.getLogger("haven.diagnostics")
FAILURE_STAGES = {"session_creation", "streaming", "tool_execution", "response_validation"}
ERROR_CODES = {
    "invalid_api_key", "invalid_request_error", "model_not_found", "permission_denied",
    "insufficient_permissions", "insufficient_quota", "rate_limit_exceeded", "server_error",
    "internal_error", "service_unavailable", "context_length_exceeded", "invalid_argument",
}


def log_failure(exc, stage, request_id=None):
    """Log structural metadata only: never exception text, source lines or locals."""
    try:
        private = [value for value in os.environ.values() if len(value) >= 4]
        private.extend(os.getenv(name, "") for name in ("OPENAI_API_KEY", "HAVEN_PASSWORD"))

        def safe(value):
            return value if isinstance(value, str) and not any(
                secret and secret in value for secret in private
            ) else None

        def identifier(value):
            # Unknown formats are withheld rather than logging arbitrary upstream text.
            return safe(value) if isinstance(value, str) and re.fullmatch(r"req_[0-9a-f]{32}", value) else None

        chain, seen = [], set()
        current = exc
        while current is not None and id(current) not in seen and len(chain) < 8:
            seen.add(id(current))
            kind = type(current)
            trusted = kind.__module__.split(".")[0] in {
                "builtins", "openai", "httpx", "httpx2", "httpcore", "httpcore2",
                "pydantic", "pydantic_core",
            }
            name = safe(kind.__name__) if trusted and re.fullmatch(r"[A-Za-z_]+", kind.__name__) else None
            frames, tb = [], current.__traceback__
            while tb is not None and len(frames) < 32:
                module = tb.tb_frame.f_globals.get("__name__", "")
                known = isinstance(module, str) and module.split(".")[0] in {
                    "server", "agents", "tools", "openai", "httpx", "httpx2", "httpcore",
                    "httpcore2", "pydantic", "pydantic_core", "socket", "ssl", "contextlib",
                }
                label = safe(module) if known and re.fullmatch(r"[A-Za-z0-9_.]+", module) else None
                frames.append({"module": label or "external", "line": tb.tb_lineno})
                tb = tb.tb_next
            item = {"exception_class": name or "Exception", "traceback": frames,
                    "upstream_http_status": None, "upstream_error_code": None, "request_id": None}
            if isinstance(current, APIError):
                status = getattr(current, "status_code", None)
                item["upstream_http_status"] = status if type(status) is int and 100 <= status <= 599 else None
                code = current.code
                item["upstream_error_code"] = safe(code) if isinstance(code, str) and code in ERROR_CODES else None
                item["request_id"] = identifier(getattr(current, "request_id", None))
            chain.append(item)
            current = current.__cause__ or (None if current.__suppress_context__ else current.__context__)
        DIAGNOSTICS.error(json.dumps({
            "event": "haven_chat_failure", "stage": stage if stage in FAILURE_STAGES else "unknown",
            "request_id": identifier(request_id), "exceptions": chain,
        }), exc_info=False, stack_info=False)
    except Exception:
        # Diagnostics must not replace the original failure or alter the HTTP response.
        pass


def capture_request_id(stream, diagnostics):
    try:
        diagnostics["request_id"] = stream.response.headers.get("x-request-id")
    except Exception:
        pass


def settings():
    origin = os.getenv("HAVEN_ORIGIN", "")
    try:
        url = urlsplit(origin)
        port = url.port
    except ValueError as exc:
        raise RuntimeError("Invalid HAVEN_ORIGIN host or port.") from exc
    local = url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}
    if (not url.hostname or not (local or url.scheme == "https")
            or url.username is not None or origin != f"{url.scheme}://{url.netloc}"
            or not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]+", url.netloc)
            or port == 0 or url.netloc.endswith(":")):
        raise RuntimeError("Set HAVEN_ORIGIN to the exact HTTPS origin without a trailing slash. HTTP is local only.")
    password = os.getenv("HAVEN_PASSWORD", "")
    key = os.getenv("OPENAI_API_KEY", "").strip()
    if (len(password.strip()) < 20 or not password.isprintable() or password != password.strip()
            or password.startswith(("<", "sk-")) or password == key):
        raise RuntimeError("Set HAVEN_PASSWORD to a random password of at least 20 characters.")
    if not key or key.startswith("<"):
        raise RuntimeError("Set OPENAI_API_KEY on the server.")
    if any(os.getenv(name) == "1" for name in ("WORKSHOP_MEMORY", "WORKSHOP_ACCESS_LAB")):
        raise RuntimeError("Shared workshop stores must be disabled.")
    return origin, ("haven:" + password).encode(), not local


def protected_agent():
    # Keep the learner's agent and function. Check access before the function reads any record.
    agent, handlers = agents.build_agent()
    tools = agent.get("tools", [])
    if (len(tools) != 1 or tools[0].get("type") != "function"
            or tools[0].get("name") != TOOL or set(handlers) != {TOOL} or not callable(handlers[TOOL])):
        raise RuntimeError("This demo supports only the read-only get_claim_evidence function.")

    def lookup(arguments):
        if not isinstance(arguments, dict) or arguments.get("claim_id") != "CLM-104":
            return json.dumps({"error": "Access denied"})
        try:
            return handlers[TOOL](arguments)
        except Exception as exc:
            # The SDK may consume tool exceptions instead of raising them to chat().
            log_failure(exc, "tool_execution")
            raise

    return agent, {TOOL: lookup}


def answer(config, message, session_id, diagnostics=None):
    diagnostics = diagnostics if diagnostics is not None else {}
    diagnostics["stage"] = "streaming" if session_id else "session_creation"
    agent, handlers = config
    # Use the same Agents API integration as the workshop. Never retry ambiguous turns.
    with OpenAI(max_retries=0, timeout=60.0) as client:
        turn = agents.open_turn(client, message, session_id, agent=deepcopy(agent), handlers=handlers)
        diagnostics["stage"] = "streaming"
        with turn.with_result_collection() as stream:
            capture_request_id(stream, diagnostics)
            for _ in stream:
                pass
            diagnostics["stage"] = "response_validation"
            result = stream.get_final_result()
    if (not isinstance(result.session_id, str) or not result.session_id or
            not isinstance(result.output_text, str) or not result.output_text.strip()):
        raise ValueError("Incomplete turn")
    if session_id and result.session_id != session_id:
        raise ValueError("The follow-up opened a different session")
    if any(os.environ[key].strip() in result.output_text for key in ("OPENAI_API_KEY", "HAVEN_PASSWORD")):
        raise ValueError("The answer included a server secret")
    return result.session_id, result.output_text


@dataclass
class Chat:
    owner: str
    touched: float
    session_id: str | None = None
    busy: bool = False


@asynccontextmanager
async def lifespan(app):
    app.state.origin, app.state.auth, app.state.secure = settings()
    app.state.cookie = "__Host-haven" if app.state.secure else "haven"
    app.state.config = protected_agent()
    app.state.chats = {}
    app.state.turns = deque()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def error(text, status, headers=None):
    return JSONResponse({"error": text}, status_code=status, headers=headers)


def authenticated(header, expected):
    scheme, _, token = header.partition(" ")
    try:
        return scheme.lower() == "basic" and compare_digest(base64.b64decode(token, validate=True), expected)
    except (binascii.Error, ValueError):
        return False


@app.middleware("http")
async def protect(request, call_next):
    state = request.app.state
    if request.method == "GET" and request.url.path == "/healthz":
        return JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
    if not authenticated(request.headers.get("authorization", ""), state.auth):
        return error("Sign in to Haven.", 401, {"WWW-Authenticate": 'Basic realm="Haven", charset="UTF-8"'})
    if request.method != "GET" and (request.headers.get("origin") != state.origin
                                     or request.headers.get("sec-fetch-site") == "cross-site"):
        return error("Send your message from the Haven app.", 403)
    response = await call_next(request)
    response.headers.update({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                                   "img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    })
    return response


@app.get("/")
@app.get("/mobile.html")
def home():
    # Keep the phone in app-only view. The deployment has no workshop or trace panel.
    page = (MOBILE / "mobile.html").read_text(encoding="utf8")
    return HTMLResponse(page.replace("<body>", '<body class="cast">')
                        .replace('id="present"', 'id="present" disabled hidden'))


@app.get("/{filename}")
def asset(filename: str):
    if filename not in ASSETS:
        return error("Not found.", 404)
    return FileResponse(MOBILE / filename)


@app.get("/studio-api/workspace")
def workspace(request: Request):
    state = request.app.state
    response = JSONResponse({"local": True, "files": {}, "capacity": {"key": {"connected": True}},
                             "mobileState": {"version": 1, "lesson": "brief", "mode": "text", "features": ["brief"]}})
    if not re.fullmatch(r"[\w-]{43}", request.cookies.get(state.cookie, ""), re.ASCII):
        response.set_cookie(state.cookie, token_urlsafe(32), httponly=True, samesite="strict", secure=state.secure)
    return response


@app.post("/studio-api/run")
async def chat(request: Request):
    state = request.app.state
    owner = request.cookies.get(state.cookie)
    if not re.fullmatch(r"[\w-]{43}", owner or "", re.ASCII):
        return error("Reload Haven before sending a message.", 401)
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        return error("Send JSON.", 415)
    raw = bytearray()
    async for part in request.stream():
        if len(raw) + len(part) > 16_384:
            return error("Shorten the message.", 413)
        raw.extend(part)
    try:
        job = json.loads(raw)
    except (ValueError, RecursionError):
        return error("Invalid request.", 400)
    if (not isinstance(job, dict) or job.get("action") != "chat"
            or job.get("files", {}) != {} or job.get("mode", "live") != "live"
            or set(job) - {"action", "files", "mode", "stream", "message", "conversation"}):
        return error("Haven accepts text chat only.", 400)
    message = job.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > 3900:
        return error("Enter a message of up to 3,900 characters.", 400)

    # Only the event loop touches these maps. Never expose a provider session ID or accept one as input.
    now = monotonic()
    for key, item in list(state.chats.items()):
        if not item.busy and now - item.touched >= MAX_IDLE:
            del state.chats[key]
    while state.turns and now - state.turns[0] >= 60:
        state.turns.popleft()
    if len(state.turns) >= MAX_TURNS_PER_MINUTE or sum(item.busy for item in state.chats.values()) >= 4:
        return error("Haven is busy. Try again in a minute.", 429, {"Retry-After": "60"})
    cid = job.get("conversation")
    if cid is None:
        cid = token_urlsafe(24)
        state.chats[cid] = Chat(owner, now)
    current = state.chats.get(cid) if isinstance(cid, str) else None
    if not current or current.owner != owner:
        return error("This conversation is unavailable. Start a new chat.", 404)
    if current.busy:
        return error("Wait for the previous reply.", 409)
    current.busy = True
    state.turns.append(now)
    diagnostics = {}
    try:
        session, text = await run_in_threadpool(answer, state.config, message.strip(), current.session_id, diagnostics)
    except Exception as exc:
        log_failure(exc, diagnostics.get("stage", "unknown"), diagnostics.get("request_id"))
        # The upstream turn may still be active. Discard the handle instead of retrying it.
        del state.chats[cid]
        return error("Haven could not finish the request. Start a new chat.", 502)
    current.session_id, current.touched, current.busy = session, monotonic(), False
    return {"conversation": cid, "answer": text, "status": "completed", "build": BUILD}

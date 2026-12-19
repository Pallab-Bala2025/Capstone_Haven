"""Check a Haven deployment with Python 3.10+ and no extra packages."""

import argparse
import base64
from datetime import datetime, timezone
import getpass
from http.client import HTTPException
import json
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPCookieProcessor, HTTPRedirectHandler, ProxyHandler, Request
import warnings

QUESTIONS = (
    "Look up CLM-104. What amount is saved? Use digits.",
    "I now report $6,200. What amount is saved and what amount did I just report? "
    "Use digits. Leave the record unchanged.",
)


class CheckFailed(Exception):
    pass


def destination(value):
    error = CheckFailed("Use just the HTTPS origin, or http://127.0.0.1:8080 for the local demo.")
    origin = value.removesuffix("/")
    try:
        parts = urlsplit(origin)
        if parts.port == 0 or not parts.hostname:
            raise error
    except ValueError:
        raise error from None
    local = parts.hostname in {"localhost", "127.0.0.1", "::1"}
    if (parts.scheme != "https" and not (local and parts.scheme == "http")
            or origin != f"{parts.scheme}://{parts.netloc}"
            or not re.fullmatch(r"[a-zA-Z0-9.\-:\[\]]+", parts.netloc)
            or parts.netloc.endswith(":")):
        raise error
    return origin, "loopback" if local else "https"


class NoRedirect(HTTPRedirectHandler):
    # Never forward the demo password to another URL, even on the same host.
    def redirect_request(self, *args):
        return None


def has_amount(text, thousands):
    return bool(re.search(rf"(?<![\d.])(?<!\d,){thousands}[, ]?200(?:\.00)?(?!\d|[.,]\d)", text))


def verify(value, live):
    origin, target = destination(value)
    client = build_opener(ProxyHandler({}), NoRedirect(), HTTPCookieProcessor())
    headers = {"Origin": origin, "Content-Type": "application/json"}

    def request(path, body=None):
        data = json.dumps(body).encode() if body else None
        try:
            with client.open(Request(origin + path, data, headers), timeout=90) as response:
                if path == "/":
                    raise CheckFailed("The app did not require sign-in. Remove public access before continuing.")
                reply = json.loads(response.read(128_000))
                if not isinstance(reply, dict):
                    raise CheckFailed("Expected a Haven response. Check your deployment.")
                return reply
        except HTTPError as exc:
            with exc:
                if path == "/" and exc.code == 401 and exc.headers.get("WWW-Authenticate", "").lower().startswith("basic "):
                    return
                if 300 <= exc.code < 400:
                    raise CheckFailed("Redirect refused. Use the final HTTPS origin.") from None
                hint = {401: "Check your Haven password and browser cookie configuration.",
                        403: "Check HAVEN_ORIGIN on the server.",
                        429: "Wait a minute before retrying.",
                        502: "Check server logs, model access and the project API key."}
                raise CheckFailed(f"HTTP {exc.code}. " + hint.get(exc.code, "Check your deployment and try again.")) from None
        except (OSError, HTTPException, ValueError, RecursionError):
            raise CheckFailed("Haven did not return valid JSON. Check the address, TLS certificate and server logs.") from None

    if request("/healthz").get("ok") is not True:
        raise CheckFailed("Health check failed. Check the server logs.")
    print("PASS  Haven is running.")
    request("/")
    print("PASS  Haven requires sign-in.")
    if not live:
        return

    print("This sends two live messages using the server’s OpenAI project. API costs apply.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            password = getpass.getpass(f"Haven password for {origin} (never the API key): ")
        except (getpass.GetPassWarning, EOFError, OSError):
            raise CheckFailed("Run --live in an interactive terminal with hidden input.") from None
    if not password or password.strip().startswith("sk-"):
        raise CheckFailed("Enter the demo password, never your OpenAI API key.")
    headers["Authorization"] = "Basic " + base64.b64encode(("haven:" + password).encode()).decode()
    request("/studio-api/workspace")  # The server sets the same cookie used by the phone.

    def ask(message, **context):
        turn = request("/studio-api/run", {"action": "chat", "message": message, **context})
        if (turn.get("status") != "completed" or not isinstance(turn.get("answer"), str)
                or not isinstance(turn.get("conversation"), str) or not turn["conversation"]
                or not isinstance(turn.get("build"), str) or not re.fullmatch(r"[0-9a-f]{64}", turn["build"])):
            raise CheckFailed("Incomplete reply. Confirm that you deployed the current Haven kit.")
        return turn

    first = ask(QUESTIONS[0])
    if not has_amount(first["answer"], 4):
        raise CheckFailed("Turn 1 omitted $4,200. Check the CLM-104 lookup in tools.py.")
    print("PASS  The first answer includes $4,200.")
    second = ask(QUESTIONS[1], conversation=first["conversation"])
    if second["build"] != first["build"] or second["conversation"] != first["conversation"]:
        raise CheckFailed("The build or conversation changed. Check that one server instance handles both turns.")
    print("PASS  Both turns used the same conversation and build.")
    if not all(has_amount(second["answer"], n) for n in (4, 6)):
        raise CheckFailed("Turn 2 needs both $4,200 and $6,200. Check the session and agent instructions.")
    print("PASS  Both figures appear. In the phone, confirm that $4,200 is saved and $6,200 is reported.")
    return {"version": 1, "target": target, "build": first["build"],
            "tests": ["health", "authentication", "saved_amount", "session_continuity", "reported_and_saved_amounts"],
            "date": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="Haven URL without a path")
    parser.add_argument("--live", action="store_true", help="send two billable messages")
    parser.add_argument("--report", type=Path, help="save passing live checks to a new JSON file")
    args = parser.parse_args()
    if args.report and not args.live:
        parser.error("--report requires --live")
    if args.report and (args.report.suffix != ".json" or args.report.exists() or not args.report.parent.is_dir()):
        parser.error("Choose a new .json filename in an existing folder.")
    try:
        result = verify(args.origin, args.live)
        if args.report:
            with args.report.open("x", encoding="utf-8") as file:
                file.write(json.dumps(result) + "\n")
            print("Saved checks without credentials, URLs, messages or conversation IDs.")
    except CheckFailed as error:
        sys.exit(f"FAIL  {error}")
    except OSError:
        sys.exit("Could not write the report. Choose a new writable .json file.")
    except KeyboardInterrupt:
        sys.exit("Stopped.")


if __name__ == "__main__":
    main()

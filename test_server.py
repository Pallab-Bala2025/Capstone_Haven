"""Run python -m unittest -v test_server. Replace only the network client in these checks."""
import base64
import hashlib
import json
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import server

ORIGIN = "https://haven.example"
PASSWORD = "temporary-password-for-tests"
SETTINGS = {"HAVEN_ORIGIN": ORIGIN, "HAVEN_PASSWORD": PASSWORD, "OPENAI_API_KEY": "test-only-key"}
AUTH = "Basic " + base64.b64encode(("haven:" + PASSWORD).encode()).decode()


class HavenTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SETTINGS, clear=True))
        self.sdk = self.enterContext(patch.object(server, "OpenAI"))
        self.sessions = self.sdk.return_value.__enter__.return_value.beta.agents.sessions
        self.client = self.enterContext(TestClient(server.app, base_url=ORIGIN))
        self.client.headers.update({"Authorization": AUTH, "Origin": ORIGIN})
        self.workspace = self.client.get("/studio-api/workspace")

    def chat(self, conversation=None, **changes):
        # This is the actual request shape used by the standalone phone.
        job = {"action": "chat", "message": "Look up CLM-104.", "conversation": conversation,
               "mode": "live", "files": {}, "stream": True}
        return self.client.post("/studio-api/run", json={**job, **changes})

    @staticmethod
    def result(method, answer="Reply", session="upstream-session"):
        stream = method.return_value.with_result_collection.return_value.__enter__.return_value
        stream.get_final_result.return_value = SimpleNamespace(session_id=session, output_text=answer)

    def test_invalid_settings_stop_startup(self):
        for bad in ({"OPENAI_API_KEY": ""}, {"HAVEN_PASSWORD": "too-short"}, {"WORKSHOP_MEMORY": "1"},
                    {"HAVEN_PASSWORD": "<random password of at least 20 characters>"},
                    {"OPENAI_API_KEY": "<your project key>"}, {"HAVEN_ORIGIN": "https://example.org:bad"},
                    {"HAVEN_ORIGIN": "http://example.org"}, {"HAVEN_ORIGIN": "https://example.org/"},
                    {"HAVEN_ORIGIN": "https://user@example.org"}, {"HAVEN_ORIGIN": "https://example.org/path"}):
            with self.subTest(bad=bad), patch.dict(os.environ, bad), self.assertRaises(RuntimeError):
                server.settings()
        with patch.dict(os.environ, HAVEN_ORIGIN="http://127.0.0.1:8080"):
            self.assertFalse(server.settings()[2])

    def test_health_is_the_only_public_resource(self):
        self.client.headers.pop("Authorization")
        self.assertEqual(self.client.get("/healthz").json(), {"ok": True})
        for path in ("/", "/mobile.js", "/studio-api/workspace"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 401)
            self.assertIn("Basic", response.headers["www-authenticate"])
        for invalid in ("Bearer token", "Basic !", "Basic " + base64.b64encode(b"haven:wrong").decode()):
            self.client.headers["Authorization"] = invalid
            self.assertEqual(self.chat().status_code, 401)
        self.sdk.assert_not_called()

    def test_exports_phone_without_source_or_keys(self):
        page = self.client.get("/")
        self.assertIn('<body class="cast">', page.text)
        self.assertIn('id="present" disabled hidden', page.text)
        self.assertIn("frame-ancestors 'none'", page.headers["content-security-policy"])
        for name in server.ASSETS:
            self.assertEqual(self.client.get("/" + name).status_code, 200, name)
        for path in ("/.env", "/agents.py", "/data/claims.json", "/docs", "/openapi.json"):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.workspace.json()["files"], {})
        self.assertEqual(self.workspace.json()["mobileState"]["features"], ["brief"])
        self.assertNotIn(SETTINGS["OPENAI_API_KEY"], self.workspace.text)
        cookie = self.workspace.headers["set-cookie"].lower()
        for value in ("__host-haven=", "secure", "httponly", "samesite=strict"):
            self.assertIn(value, cookie)

    def test_rejects_cross_site_requests_and_workshop_commands(self):
        self.client.headers["Origin"] = "https://another.example"
        self.assertEqual(self.chat().status_code, 403)
        self.client.headers.pop("Origin")
        self.assertEqual(self.chat().status_code, 403)
        self.client.headers["Origin"] = ORIGIN
        for job in ({"action": "evidence"}, {"files": {"agents.py": "quit()"}}, {"action": "voice-config"},
                    {"mode": "demo"}, {"session": "other"}, {"message": ""}, {"message": "a" * 3901}):
            self.assertEqual(self.chat(**job).status_code, 400)
        self.assertEqual(self.chat(message="a" * 17000).status_code, 413)
        self.client.cookies.clear()
        self.assertEqual(self.chat().status_code, 401)
        self.sdk.assert_not_called()

    def test_phone_uses_edited_agent_and_continues_one_private_session(self):
        self.result(self.sessions.create, "First answer")
        self.result(self.sessions.stream, "Follow-up")
        first = self.chat().json()
        build = hashlib.sha256((server.ROOT / "agents.py").read_bytes() + bytes(1)
                               + (server.ROOT / "tools.py").read_bytes()).hexdigest()
        cid = first["conversation"]
        self.assertEqual(first, {"status": "completed", "answer": "First answer", "conversation": cid, "build": build})
        self.assertNotEqual(cid, "upstream-session")
        sent = self.sessions.create.call_args.kwargs
        self.assertEqual(sent["agent"], server.agents.build_agent()[0])
        lookup = sent["tool_handlers"]["get_claim_evidence"]
        self.assertEqual(json.loads(lookup({"claim_id": "CLM-104"}))["claim_id"], "CLM-104")
        self.assertEqual(json.loads(lookup({"claim_id": "CLM-105"})), {"error": "Access denied"})
        followup = self.chat(cid, message="Which amount?").json()
        self.assertEqual(followup["answer"], "Follow-up")
        self.assertEqual(followup["conversation"], cid)
        self.assertEqual(self.sessions.stream.call_args.args[0], "upstream-session")
        self.sessions.create.assert_called_once()
        self.client.cookies.clear()
        self.client.get("/studio-api/workspace")
        self.assertEqual(self.chat(cid).status_code, 404)
        self.sessions.stream.assert_called_once()

    def test_rejects_stale_and_concurrent_turns(self):
        self.result(self.sessions.create)
        cid = self.chat().json()["conversation"]
        chat = server.app.state.chats[cid]
        chat.busy = True
        self.assertEqual(self.chat(cid).status_code, 409)
        chat.busy = False
        chat.touched -= server.MAX_IDLE + 1
        self.assertEqual(self.chat(cid).status_code, 404)
        self.sessions.stream.assert_not_called()

    def test_rate_limiting_happens_before_paid_work(self):
        self.result(self.sessions.create)
        with patch.object(server, "MAX_TURNS_PER_MINUTE", 1):
            self.assertEqual(self.chat().status_code, 200)
            self.assertEqual(self.chat().status_code, 429)
        self.sessions.create.assert_called_once()

    def test_never_shows_upstream_errors_or_reuses_uncertain_sessions(self):
        self.result(self.sessions.create)
        cid = self.chat().json()["conversation"]
        self.sessions.stream.side_effect = RuntimeError("private error content")
        response = self.chat(cid)
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("private", response.text)
        self.assertEqual(self.chat(cid).status_code, 404)

    def test_invalid_followup_and_leaked_secret_both_fail_closed(self):
        self.result(self.sessions.create)
        self.result(self.sessions.stream, session="unexpected")
        self.assertEqual(self.chat(self.chat().json()["conversation"]).status_code, 502)
        self.result(self.sessions.create, SETTINGS["OPENAI_API_KEY"])
        response = self.chat()
        self.assertEqual(response.status_code, 502)
        self.assertNotIn(SETTINGS["OPENAI_API_KEY"], response.text)


if __name__ == "__main__":
    unittest.main()

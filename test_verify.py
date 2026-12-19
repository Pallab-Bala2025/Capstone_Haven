"""Offline tests for verify.py. The HTTP fixture listens on a random loopback port."""

import base64
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import StringIO
import json
from threading import Thread
import unittest
from unittest.mock import patch

import verify


class Endpoint(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, value, **headers):
        self.send_response(code)
        for key, val in headers.items():
            self.send_header(key.replace("_", "-"), val)
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())

    def do_GET(self):
        if self.path == "/healthz":
            return self.reply(200, {"ok": True})
        if self.path == "/":
            return self.reply(401, {}, WWW_Authenticate='Basic realm="Haven"')
        if self.server.redirect:
            return self.reply(302, {}, Location="/redirect-target")
        if self.headers.get("Authorization") != "Basic " + base64.b64encode(b"haven:example").decode():
            return self.reply(401, {})
        self.reply(200, {}, Set_Cookie="haven=valid; HttpOnly; Path=/")

    def do_POST(self):
        if self.headers["Cookie"] != "haven=valid" or self.headers["Origin"] != self.server.origin:
            return self.reply(403, {})
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.messages.append(data)
        self.reply(200, self.server.replies.pop(0))


class VerifyTests(unittest.TestCase):
    def setUp(self):
        server = self.server = HTTPServer(("127.0.0.1", 0), Endpoint)
        server.origin = f"http://127.0.0.1:{server.server_port}"
        server.messages, server.redirect = [], False
        server.replies = [
            dict(status="completed", answer=text, conversation="private-handle", build="a" * 64)
            for text in ("Saved $4,200.", "Saved 4200.00, reported $6,200.")]
        thread = Thread(target=server.serve_forever, args=(.01,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.out = StringIO()

    def check(self, live=True):
        with redirect_stdout(self.out), patch("getpass.getpass", return_value="example"):
            return verify.verify(self.server.origin, live)

    def test_health_only(self):
        self.assertIsNone(self.check(False))
        self.assertEqual(self.server.messages, [])

    def test_two_turns_and_redaction(self):
        result = self.check()
        self.assertEqual(result["target"], "loopback")
        self.assertEqual(result["build"], "a" * 64)
        self.assertEqual(len(result["tests"]), 5)
        self.assertEqual(self.server.messages[1]["conversation"], "private-handle")
        self.assertEqual(set(result), {"version", "target", "build", "date", "tests"})
        self.assertNotRegex(json.dumps(result) + self.out.getvalue(), "private-handle|example|127.0.0.1|CLM-104")

    def test_fail_closed(self):
        for changes in ({"conversation": "other"}, {"build": "e" * 64}, {"answer": "$6,200. Missing."}):
            first, second = self.server.replies
            self.server.replies = [first, {**second, **changes}]
            with self.assertRaises(verify.CheckFailed):
                self.check()
            self.server.replies = [first, second]
        self.server.redirect = True
        with self.assertRaisesRegex(verify.CheckFailed, "Redirect refused"):
            self.check()

    def test_reject_unsafe_urls_and_wrong_amounts(self):
        for url in ("http://example.org", "https://user:pass@example.org", "https://a.b/path", "https://a.b?x"):
            with self.assertRaises(verify.CheckFailed):
                verify.destination(url)
        for value in ("$14,200", "42000", "4,200.99", "0.4200"):
            self.assertFalse(verify.has_amount(value, 4))


if __name__ == "__main__":
    unittest.main()

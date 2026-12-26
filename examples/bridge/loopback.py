"""Small HTTP transport shared by the out-of-process adapter examples."""

import hmac
import json
import os
import re
import socket
import sys
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, HTTPServer


class Rejected(Exception):
    def __init__(self, status):
        super().__init__(status)
        self.status = status


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


class BridgeServer(HTTPServer):
    """Serialize writes and remember the last 128 receipts, including uncertain results."""

    def __init__(self, game, port, token_env):
        self.game = game
        self.receipts = OrderedDict()
        self.token = os.environ.get(token_env)
        if self.token is not None and not re.fullmatch(r"[!-~]{1,2048}", self.token):
            raise ValueError(f"Invalid bearer token in {token_env}")
        super().__init__(("127.0.0.1", port), Handler)

    def get_request(self):
        client, address = super().get_request()
        client.settimeout(3)
        return client, address

    def dispatch(self, key, path, body, revision):
        signature = (path, encode(body), revision)
        if key in self.receipts:
            previous, status, receipt = self.receipts[key]
            if signature != previous:
                raise Rejected(409)
            return status, receipt
        if len(self.receipts) >= 128:
            self.receipts.popitem(last=False)
        self.receipts[key] = (signature, 500, {})
        try:
            receipt = self.game.act(path, body, revision)
        except Rejected as exc:
            self.receipts[key] = (signature, exc.status, {})
            raise
        self.receipts[key] = (signature, 200, receipt)
        return 200, receipt


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # CommunicationMod reserves stdout for its line protocol. Do not log request data.
        pass

    def authorize(self):
        if self.headers.get_all("Host") != [f"127.0.0.1:{self.server.server_port}"]:
            raise Rejected(403)
        if "Origin" in self.headers or "Sec-Fetch-Site" in self.headers:
            raise Rejected(403)
        if "Transfer-Encoding" in self.headers:
            raise Rejected(400)
        if self.server.token:
            auth = self.headers.get("Authorization", "")
            expected = "Bearer " + self.server.token
            if not auth.isascii() or not hmac.compare_digest(auth, expected):
                raise Rejected(401)

    def read_payload(self):
        lengths = self.headers.get_all("Content-Length", [])
        if "Transfer-Encoding" in self.headers or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0]):
            raise Rejected(400)
        length = int(lengths[0])
        # Closing a socket with unconsumed POST data can reset a Windows client before
        # it sees the rejection status. Drain small requests, including invalid ones.
        data = self.rfile.read(length) if length <= 65536 else b""
        if not 0 < length <= 16384:
            raise Rejected(413)
        if len(data) != length:
            raise Rejected(400)
        return data

    def read_action(self, payload):
        if self.headers.get_content_type() != "application/json":
            raise Rejected(415)
        key = self.headers.get("Idempotency-Key", "")
        if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", key):
            raise Rejected(400)
        match = re.fullmatch(r'"([A-Za-z0-9_.:-]{1,128})"', self.headers.get("If-Match", ""))
        if not match:
            raise Rejected(428)
        try:
            body = json.loads(payload.decode("utf-8"))
            if not isinstance(body, dict):
                raise Rejected(400)
            encode(body)
        except (ValueError, RecursionError):
            raise Rejected(400) from None
        return self.server.dispatch(key, self.path, body, match.group(1))

    def respond(self):
        content_type = "application/json"
        try:
            payload = self.read_payload() if self.command == "POST" else None
            self.authorize()
            if self.command == "POST":
                status, reply = self.read_action(payload)
                data = encode(reply)
            elif self.path == "/state":
                status, data = 200, encode(self.server.game.snapshot())
            elif self.path == "/frame" and hasattr(self.server.game, "capture"):
                status, data = 200, self.server.game.capture()
                content_type = "image/png"
            else:
                raise Rejected(404)
            if len(data) > (4194304 if content_type == "image/png" else 65536):
                raise Rejected(413)
        except Rejected as exc:
            status, data, content_type = exc.status, b"{}", "application/json"
        except (socket.timeout, ConnectionError):
            return
        except Exception as exc:
            print(f"Bridge error: {type(exc).__name__}", file=sys.stderr, flush=True)
            status, data, content_type = 500, b"{}", "application/json"
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(data)
        except (socket.timeout, ConnectionError):
            pass

    do_GET = do_POST = respond

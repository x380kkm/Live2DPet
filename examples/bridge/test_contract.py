"""Protocol fixtures only. No Gymnasium, game, simulator or running Mod required."""

import http.client
import json
import os
import queue
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from gymnasium_bridge import GymBridge, action_table, compact
from loopback import BridgeServer, Rejected
from spire_bridge import SpireBridge


class RecordedResponses:
    """Return fixed API records, without importing or simulating an environment."""

    render_mode = None
    start = 0

    def __init__(self):
        self.action_space = self
        self.calls = []

    def contains(self, value):
        return value in (0, 1)

    def reset(self, seed):
        self.calls.append(("reset", seed))
        return [0.2, 0.3, 0.4, 0.5], {"action_mask": [1, 0]}

    def step(self, action):
        self.calls.append(("step", action))
        return [0.1, 0.2, 0.3, 0.4], 1, False, True, {}


def request(port, path, body=None, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        conn.request("GET" if body is None else "POST", path,
                     body=None if body is None else json.dumps(body), headers=headers or {})
        reply = conn.getresponse()
        return reply.status, json.loads(reply.read(65536))
    finally:
        conn.close()


class LoopbackTests(unittest.TestCase):
    def setUp(self):
        self.records = RecordedResponses()
        table = action_table(["left=0", "right=1"], self.records)
        self.bridge = GymBridge(self.records, "CartPole-v1", table, 42)
        with patch.dict(os.environ, {"ALICE_FIXTURE_TOKEN": "fixture"}):
            self.server = BridgeServer(self.bridge, 0, "ALICE_FIXTURE_TOKEN")
        thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.headers = {"Content-Type": "application/json", "Authorization": "Bearer fixture",
                        "Idempotency-Key": "r1", "If-Match": f'"{self.bridge.revision}"'}

    def send(self, path="/step", body=None, **headers):
        return request(self.server.server_port, path, body, {**self.headers, **headers})

    def test_credentials_host_origin_and_content_type(self):
        self.assertEqual(request(self.server.server_port, "/state")[0], 401)
        for status, invalid in [
            (401, {"Authorization": "Bearer wrong"}),
            (403, {"Origin": "null"}),
            (403, {"Sec-Fetch-Site": "cross-site"}),
            (403, {"Host": "outside.invalid"}),
            (415, {"Content-Type": "text/plain"}),
            (400, {"Idempotency-Key": ""}),
            (428, {"If-Match": "*"}),
        ]:
            self.assertEqual(self.send(body={"action": 0}, **invalid)[0], status)
        self.assertEqual(self.send(body={"long": "x" * 16384})[0], 413)
        self.assertEqual(self.records.calls, [("reset", 42)])
        self.assertEqual(self.send("/frame")[0], 404)

    def test_mask_invalidation_replay_and_reset(self):
        status, state = self.send("/state")
        self.assertEqual(status, 200)
        self.assertEqual(state["state"]["observation"]["poleAngle"], 0.4)
        self.assertEqual(state["actions"], ["left", "reset"])
        self.assertEqual(self.send(body={"action": 1}, **{"Idempotency-Key": "blocked"})[0], 409)
        self.assertEqual(self.send(body={"action": False}, **{"Idempotency-Key": "bool"})[0], 400)
        receipt = self.send(body={"action": 0})
        self.assertEqual(receipt[0], 200)
        self.assertEqual(self.send(body={"action": 0}), receipt)
        self.assertEqual(self.send(body={"action": 1})[0], 409)
        self.assertEqual(self.send(body={"action": 0}, **{"Idempotency-Key": "stale"})[0], 412)
        self.assertEqual(self.records.calls, [("reset", 42), ("step", 0)])
        state = self.send("/state")[1]
        self.assertTrue(state["state"]["truncated"])
        self.assertFalse(state["state"]["terminated"])
        self.assertEqual(state["actions"], ["reset"])
        self.assertEqual(self.send("/reset", {}, **{
            "Idempotency-Key": "reset1", "If-Match": f'"{state["revision"]}"'
        })[0], 200)
        self.assertEqual(self.records.calls[-1], ("reset", None))

    def test_reject_ambiguous_bindings_and_drop_large_arrays(self):
        for mapping in [["reset=0"], ["a=3"], ["a=0", "a=1"], ["bad name=0"]]:
            with self.assertRaises(ValueError):
                action_table(mapping, self.records)
        frame = type("Pixels", (), {"size": 300000, "shape": (100, 1000, 3)})()
        self.assertEqual(compact(frame), {"shape": [100, 1000, 3], "omitted": True})

    def test_environment_error_never_reissues_the_last_observation(self):
        revision = self.bridge.revision
        with patch.object(self.records, "step", side_effect=RuntimeError("uncertain")):
            with self.assertRaises(RuntimeError):
                self.bridge.act("/step", {"action": 0}, revision)
        state = self.bridge.snapshot()
        self.assertNotEqual(state["revision"], revision)
        self.assertEqual(state["actions"], ["reset"])
        self.assertEqual(state["state"], {"needsReset": True})
        with self.assertRaises(Rejected):
            self.bridge.act("/step", {"action": 0}, state["revision"])
        self.bridge.act("/reset", {}, state["revision"])
        self.assertIn("left", self.bridge.snapshot()["actions"])


MESSAGE = {
    "in_game": True, "ready_for_command": True, "available_commands": ["play", "end", "potion", "key"],
    "game_state": {
        "floor": 3, "screen_type": "NONE", "room_phase": "COMBAT", "current_hp": 45, "max_hp": 60,
        "combat_state": {
            "player": {"energy": 3, "block": 4}, "turn": 2,
            "hand": [{"name": "A", "has_target": True, "is_playable": True},
                     {"name": "B", "has_target": False, "is_playable": True},
                     {"name": "C", "has_target": False, "is_playable": False}],
            "monsters": [{"name": "M", "current_hp": 6}, {"name": "N", "is_gone": True}],
        },
    },
}


class CommunicationTests(unittest.TestCase):
    def test_named_commands_and_stale_screen(self):
        commands = []
        bridge = SpireBridge(commands.append)
        bridge.receive(MESSAGE)
        state = bridge.snapshot()
        self.assertEqual(state["actions"], ["play_target", "play", "end"])
        self.assertEqual(state["scene"], "COMBAT")
        for path, body in [
            ("/play", {"card": 1}), ("/play", {"card": 3}), ("/play", {"card": True}),
            ("/play_target", {"card": 1, "target": 1}), ("/play_target", {"card": 2, "target": 0}),
            ("/play_target", {"card": 1, "target": "0\nend"}), ("/key", {"index": 1}),
            ("/end", {"extra": "command"}),
        ]:
            with self.assertRaises(Rejected):
                bridge.act(path, body, state["revision"])
        self.assertEqual(commands, [])
        bridge.act("/play_target", {"card": 1, "target": 0}, state["revision"])
        self.assertEqual(bridge.snapshot()["actions"], [])
        with self.assertRaises(Rejected):
            bridge.act("/end", {}, state["revision"])
        bridge.receive({"error": "rejected"})
        bridge.receive({"error": "rejected"})
        self.assertEqual(commands, ["play 1 0", "state"])
        bridge.receive({**MESSAGE, "ready_for_command": False})
        self.assertEqual(bridge.snapshot()["actions"], [])
        state = MESSAGE["game_state"]
        bridge.receive({**MESSAGE, "game_state": {
            **state, "combat_state": {**state["combat_state"], "monsters": [{"current_hp": 0}]}
        }})
        self.assertNotIn("play_target", bridge.snapshot()["actions"])
        bridge.receive({"in_game": False, "ready_for_command": True, "available_commands": ["start"]})
        self.assertEqual(bridge.snapshot()["actions"], [])

    def test_choices_and_waiting(self):
        commands = []
        bridge = SpireBridge(commands.append)
        bridge.receive({"in_game": True, "ready_for_command": True, "available_commands": ["choose", "skip"],
                        "game_state": {"choice_list": ["A", "B"], "screen_type": "EVENT"}})
        state = bridge.snapshot()
        self.assertEqual(state["actions"], ["choose", "cancel"])
        with self.assertRaises(Rejected):
            bridge.act("/choose", {"index": -1}, state["revision"])
        bridge.act("/choose", {"index": 0}, state["revision"])
        self.assertEqual(commands, ["choose 0"])

    def test_stdio_handshake_http_action_and_eof(self):
        # Only the Python adapter is launched. Its stdin is a recorded JSON fixture.
        script = Path(__file__).with_name("spire_bridge.py")
        proc = subprocess.Popen([sys.executable, "-B", str(script), "--port", "0"],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env={**os.environ, "ALICE_SPIRE_TOKEN": "fixture"})
        inbox = queue.Queue()

        def collect(pipe):
            for line in pipe:
                inbox.put(line.strip())

        for stream in (proc.stdout, proc.stderr):
            threading.Thread(target=collect, args=(stream,), daemon=True).start()
        try:
            first, second = inbox.get(timeout=4), inbox.get(timeout=4)
            self.assertIn(b"ready", (first, second))
            notice = second if first == b"ready" else first
            port = int(notice.rsplit(b":", 1)[1])
            proc.stdin.write(json.dumps(MESSAGE).encode() + b"\n")
            proc.stdin.flush()
            headers = {"Authorization": "Bearer fixture"}
            deadline = time.monotonic() + 3
            while True:
                status, state = request(port, "/state", headers=headers)
                if state["scene"] != "connecting" or time.monotonic() >= deadline:
                    break
                time.sleep(0.01)
            self.assertEqual(status, 200)
            self.assertEqual(state["scene"], "COMBAT")
            status, _ = request(port, "/play_target", {"card": 1, "target": 0},
                                {**headers, "Content-Type": "application/json", "Idempotency-Key": "write1",
                                 "If-Match": f'"{state["revision"]}"'})
            self.assertEqual(status, 200)
            self.assertEqual(inbox.get(timeout=3), b"play 1 0")
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=5), 0)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=3)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                stream.close()


if __name__ == "__main__":
    unittest.main()

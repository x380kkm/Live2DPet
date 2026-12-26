"""CommunicationMod child process. Only fixed, state-checked commands reach stdout."""

import argparse
import json
import secrets
import sys
import threading

from loopback import BridgeServer, Rejected


def fields(data, *keys):
    view = {}
    for key in keys:
        value = data.get(key)
        if isinstance(value, str):
            view[key] = value[:100]
        elif isinstance(value, (bool, int, float)):
            view[key] = value
    return view


def targetable(monster):
    return not monster.get("is_gone") and not monster.get("half_dead") and monster.get("current_hp", 1) > 0


def describe(message):
    if not message.get("in_game"):
        return "menu", "请在游戏里开始或继续一局", {}, []
    game = message["game_state"]
    combat = game.get("combat_state") or {}
    state = fields(game, "floor", "class", "current_hp", "max_hp", "gold", "room_phase", "screen_type")
    state["choices"] = [str(choice)[:100] for choice in (game.get("choice_list") or [])[:256]]
    available = set(message.get("available_commands", [])) if message.get("ready_for_command") else set()
    actions = []
    if combat:
        state["player"] = fields(combat["player"], "block", "energy", "current_hp")
        state["turn"] = combat.get("turn")
        state["hand"] = [
            {"card": i, **fields(card, "name", "cost", "type", "is_playable", "has_target")}
            for i, card in enumerate(combat["hand"][:10], 1)
        ]
        state["monsters"] = [
            {"target": i, **fields(monster, "name", "current_hp", "block", "intent",
                                   "move_adjusted_damage", "move_hits", "is_gone", "half_dead")}
            for i, monster in enumerate(combat["monsters"][:32])
        ]
        if "play" in available:
            can_target = any(targetable(monster) for monster in state["monsters"])
            for card in state["hand"]:
                if card.get("is_playable") and (not card.get("has_target") or can_target):
                    action = "play_target" if card.get("has_target") else "play"
                    if action not in actions:
                        actions.append(action)
        if "end" in available:
            actions.append("end")
    if state["choices"] and "choose" in available:
        actions.append("choose")
    if available.intersection(("proceed", "confirm")):
        actions.append("proceed")
    if available.intersection(("cancel", "return", "leave", "skip")):
        actions.append("cancel")
    scene = state.get("screen_type") or "NONE"
    if scene == "NONE":
        scene = state.get("room_phase") or "unknown"
    summary = f"第 {state.get('floor', '?')} 层 · {scene} · 生命 {state.get('current_hp', '?')}/{state.get('max_hp', '?')}"
    return scene, summary, state, actions


def command_for(snapshot, path, body):
    action = path[1:]
    if not path.startswith("/") or action not in snapshot["actions"]:
        raise Rejected(409)
    state = snapshot["state"]
    if action in ("end", "proceed", "cancel") and not body:
        return action
    if any(type(value) is not int for value in body.values()):
        raise Rejected(400)
    if action == "choose" and set(body) == {"index"} and 0 <= body["index"] < len(state["choices"]):
        return f"choose {body['index']}"
    if action in ("play", "play_target") and 1 <= body.get("card", 0) <= len(state["hand"]):
        card = state["hand"][body["card"] - 1]
        if not card.get("is_playable"):
            raise Rejected(409)
        if action == "play" and set(body) == {"card"} and not card.get("has_target"):
            return f"play {body['card']}"
        if action == "play_target" and set(body) == {"card", "target"} and card.get("has_target"):
            if 0 <= body["target"] < len(state["monsters"]):
                target = state["monsters"][body["target"]]
                if targetable(target):
                    return f"play {body['card']} {body['target']}"
    raise Rejected(400)


class SpireBridge:
    def __init__(self, send):
        self.send = send
        self.lock = threading.Lock()
        self.update("connecting", "等待 Mod 提供局面", {}, [])

    def update(self, scene, summary, state, actions):
        self.current = {"scene": scene, "summary": summary, "state": state,
                        "actions": actions, "revision": secrets.token_hex(12)}

    def receive(self, message):
        with self.lock:
            if message.get("error"):
                # Request one fresh state after a rejected command. Never replay the action.
                refresh = self.current["scene"] != "rejected"
                self.update("rejected", "Mod 拒绝了操作, 等待刷新", {}, [])
                if refresh:
                    self.send("state")
            else:
                self.update(*describe(message))

    def snapshot(self):
        with self.lock:
            return self.current

    def act(self, path, body, revision):
        with self.lock:
            if revision != self.current["revision"]:
                raise Rejected(412)
            command = command_for(self.current, path, body)
            self.update("pending", "已发送操作, 等待 Mod 回传下一帧", {}, [])
            self.send(command)
            return {"summary": "已发给 CommunicationMod, 请等待新局面确认结果"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    bridge = SpireBridge(lambda command: print(command, flush=True))
    with BridgeServer(bridge, args.port, "ALICE_SPIRE_TOKEN") as server:
        print(f"CommunicationMod on 127.0.0.1:{server.server_port}", file=sys.stderr, flush=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            bridge.send("ready")
            while True:
                line = sys.stdin.buffer.readline(2 * 1024 * 1024 + 1)
                if not line:
                    break
                if len(line) > 2 * 1024 * 1024:
                    raise ValueError("CommunicationMod message too large")
                bridge.receive(json.loads(line.decode("utf-8")))
        finally:
            server.shutdown()
            thread.join(timeout=4)


if __name__ == "__main__":
    main()

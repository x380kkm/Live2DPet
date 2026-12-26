"""Expose one preselected Gymnasium Discrete environment to AliceVTB over loopback."""

import argparse
import io
import math
import os
import re
import secrets
import sys

from loopback import BridgeServer, Rejected


def action_table(entries, space):
    result = {}
    for entry in entries:
        name, sep, number = entry.partition("=")
        if (not sep or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,63}", name)
                or name in result or name in ("reset", "constructor", "prototype")
                or not re.fullmatch(r"-?[0-9]{1,15}", number) or not space.contains(int(number))):
            raise ValueError(f"Invalid discrete mapping: {entry}")
        result[name] = int(number)
    if not 1 <= len(result) <= 127:
        raise ValueError("Expected 1 to 127 actions")
    return result


def compact(value, depth=0):
    """Small observations are sent as JSON. Pixel tensors belong to the frame channel."""
    if depth > 5 or getattr(value, "size", 0) > 256:
        return {"shape": list(getattr(value, "shape", ())), "omitted": True}
    if hasattr(value, "tolist"):
        value = value.tolist()
    if isinstance(value, dict):
        return {str(k)[:64]: compact(v, depth + 1) for k, v in list(value.items())[:32]}
    if isinstance(value, (list, tuple)):
        return [compact(v, depth + 1) for v in value[:256]]
    if isinstance(value, float):
        return round(value, 7) if math.isfinite(value) else None
    if isinstance(value, str):
        return value[:256]
    if value is None or isinstance(value, (int, bool)):
        return value
    return None


class GymBridge:
    def __init__(self, env, name, actions, seed):
        self.env = env
        self.name = name
        self.actions = actions
        self.run = secrets.token_hex(8)
        self.counter = self.episode = 0
        self.reset(seed)

    def reset(self, seed=None):
        self.observation, self.info = self.env.reset(seed=seed)
        self.episode += 1
        self.step = 0
        self.reward = self.total = 0.0
        self.terminated = self.truncated = False
        self.needs_reset = False

    def available(self):
        if self.needs_reset or self.terminated or self.truncated:
            return ["reset"]
        mask = self.info.get("action_mask")
        start = int(getattr(self.env.action_space, "start", 0))
        return [name for name, value in self.actions.items() if mask is None or mask[value - start]] + ["reset"]

    @property
    def revision(self):
        return f"{self.run}-{self.counter}"

    def snapshot(self):
        if self.needs_reset:
            return {
                "scene": f"{self.name}.error",
                "summary": "上次环境调用失败, 当前状态未知, 请先重置",
                "state": {"needsReset": True}, "actions": ["reset"], "revision": self.revision,
            }
        phase = "terminated" if self.terminated else "truncated" if self.truncated else "active"
        obs = compact(self.observation)
        if self.name == "CartPole-v1" and isinstance(obs, list) and len(obs) == 4:
            obs = dict(zip(("cartPosition", "cartVelocity", "poleAngle", "poleAngularVelocity"), obs))
        return {
            "scene": f"{self.name}.{phase}",
            "summary": f"{self.name} · 第 {self.episode} 局 · 第 {self.step} 步 · 累计奖励 {self.total:g}",
            "state": {"observation": obs, "episode": self.episode, "step": self.step,
                      "reward": self.reward, "totalReward": self.total,
                      "terminated": self.terminated, "truncated": self.truncated},
            "actions": self.available(),
            "revision": self.revision,
        }

    def act(self, path, body, revision):
        if revision != self.revision:
            raise Rejected(412)
        if path == "/reset" and body == {}:
            self.counter += 1
            self.needs_reset = True
            self.reset()
            return {"summary": f"已开始第 {self.episode} 局"}
        if path != "/step" or set(body) != {"action"} or type(body["action"]) is not int:
            raise Rejected(400)
        allowed = self.available()
        if not any(name in allowed and number == body["action"] for name, number in self.actions.items()):
            raise Rejected(409)
        # A third-party environment can raise after mutating. Never serve the old state as current.
        self.needs_reset = True
        self.counter += 1
        obs, reward, terminated, truncated, info = self.env.step(body["action"])
        self.observation, self.info = obs, info
        self.terminated, self.truncated = bool(terminated), bool(truncated)
        self.reward = float(reward)
        self.total += self.reward
        self.step += 1
        self.needs_reset = False
        return {"summary": f"第 {self.step} 步完成, 奖励 {self.reward:g}"}

    def capture(self):
        if self.needs_reset:
            raise Rejected(409)
        if self.env.render_mode != "rgb_array":
            raise Rejected(404)
        from PIL import Image
        frame = Image.fromarray(self.env.render())
        frame.thumbnail((1280, 720))
        data = io.BytesIO()
        frame.save(data, format="PNG")
        return data.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--env", default="CartPole-v1")
    parser.add_argument("--actions", nargs="+", help="Names and Discrete values, e.g. left=0 right=1")
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--no-frames", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_/-]{1,100}", args.env):
        parser.error("Use a registered environment ID")
    if args.env != "CartPole-v1" and not args.actions:
        parser.error("Specify --actions for this environment")
    os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
    os.environ.setdefault("SDL_AUDIODRIVER", "dummy")
    os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT", "1")
    import gymnasium as gym
    env = gym.make(args.env, render_mode=None if args.no_frames else "rgb_array")
    try:
        if not isinstance(env.action_space, gym.spaces.Discrete):
            parser.error("Only Discrete action spaces are supported")
        table = action_table(args.actions or ["left=0", "right=1"], env.action_space)
        game = GymBridge(env, args.env, table, args.seed)
        with BridgeServer(game, args.port, "ALICE_GYM_TOKEN") as server:
            print(f"Gymnasium {args.env} on 127.0.0.1:{server.server_port}", file=sys.stderr, flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        env.close()


if __name__ == "__main__":
    main()

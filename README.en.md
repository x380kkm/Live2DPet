# AliceVTB

Let your AI play games and talk while it plays. AliceVTB is a local MCP server that gives an AI hands for web pages and windows, and a desktop character with a voice.

[中文](README.md) · [Download](https://github.com/x380kkm/Live2DPet/releases/latest)

![Illustration: a program parks a car on the practice page while the character comments](docs/images/play.png)

The picture is an illustration. For the real thing, [watch an AI clear all 48 levels of *I'm Not a Robot*](https://www.bilibili.com/video/BV1dWSLz1ETd/) (Japanese voice, Chinese captions).

The tool descriptions, the rules for playing and most documents are in Chinese. To change the way the AI plays or talks, write your own rules, see below.

## Install

You need 64-bit Windows 10 or 11 and [Node.js](https://nodejs.org) 22.13 or newer.

```powershell
git clone https://github.com/x380kkm/Live2DPet.git alicevtb
cd alicevtb
npm ci
npm start
```

The first start downloads Electron, about 150 MB. Then a character appears in the lower right corner. `npm start` keeps running, so use another terminal in the same folder for the rest. An agent should start it with `Start-Process node -ArgumentList 'launch.js' -WorkingDirectory $PWD -WindowStyle Hidden`, so that it does not end together with the agent's session.

Add it to your client, then open a new session:

```powershell
claude mcp add --scope user alicevtb -- node "$PWD/bin/alice-mcp.cjs"
codex mcp add alicevtb -- node "$PWD/bin/alice-mcp.cjs"
```

For Codex, add the line `tool_timeout_sec = 180` below `[mcp_servers.alicevtb]` in `~/.codex/config.toml`, because `look` can wait for up to 110 seconds. For other clients, `node bin/alice.cjs config` prints a ready `mcpServers` entry.

## Play

```powershell
node bin/alice.cjs open https://neal.fun/not-a-robot/
node bin/alice.cjs windows
node bin/alice.cjs play 1 --minutes 30 --scripts --live
```

`open` starts a browser of its own that knows nothing about your accounts. Other games you start yourself. `windows` lists them, `pid` is the number that `play` takes. `play` hands one window to the AI for a limited time. Now tell your AI: "Play this window with alicevtb."

| Command | Effect |
| --- | --- |
| `--scripts` | The AI may write small programs to operate the game |
| `--live` | Play it as a show, and remind the AI before it falls silent |
| `node bin/alice.cjs tell "not that one"` | Talk to the AI while it plays |
| `node bin/alice.cjs stop` | Stop at once. It goes on after you speak again |
| `node bin/alice.cjs release` | Take the window back |

## Tools

| Tool | Purpose |
| --- | --- |
| `look` | See the window, hear the user, wait for a condition |
| `act` | One to five steps. Each step finds its target again and checks what happened |
| `say` | Speak through the character |
| `table` | Spreadsheets that can read numbers from the screen |
| `script` | JavaScript for anything repetitive or fast |

Only `hit` means success. MCP has no way to grant a window. An AI with a shell could run the `play` command itself. Its rules forbid that, but nothing stops it.

## Make it yours

- Character: [PNG parts or Live2D](docs/avatar.md), which needs parts that you get from Live2D. Voice: Windows voices or [VOICEVOX](docs/speech.md), which only speaks Japanese.
- Rules: `node bin/alice.cjs rules own` gives you a copy to edit. `rules off` turns them off.
- Code: [AGENTS.md](AGENTS.md) explains the structure and how to add to it.

## Limits

- Best for puzzles, management, turn-based and idle games. An AI needs seconds for every thought. Not for online matches or games with anti-cheat.
- The show above plays web pages. Hands for Windows windows have only been tested on a test window of this project, and games that only accept a real mouse and keyboard do not respond to them.
- Text drawn on a canvas can only be read from pictures.
- What the AI sees goes to the provider of your AI client. AliceVTB itself uploads nothing and needs no keys. Do not share the folder `~/.alicevtb`, it also holds the logins of the browser that `open` starts.

The original Live2DPet lives on in the [main branch](https://github.com/x380kkm/Live2DPet/tree/main) and the [legacy1.0](https://github.com/x380kkm/Live2DPet/releases/tag/legacy1.0) release.

[MIT](LICENSE), with [third-party notices](THIRD-PARTY-NOTICES). The files in [characters](characters/README.md) are fan works with their own terms.

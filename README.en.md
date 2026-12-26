# AliceVTB

**English** | **[日本語](README.ja.md)** | **[中文](README.md)**

Let your AI play games and talk while it plays. AliceVTB is a local MCP server that gives an AI hands for web pages and windows, and a desktop character with a voice.

[Connect by MCP](docs/mcp.en.md) · [Change the code](AGENTS.md) · [Download](https://github.com/x380kkm/Live2DPet/releases/latest)

![Illustration: a program parks a car on the practice page while the character comments](docs/images/play.png)

The picture is an illustration. For the real thing, watch [an AI clear all 48 levels of *I'm Not a Robot*](https://www.bilibili.com/video/BV1dWSLz1ETd/) (Japanese voice, Chinese captions).

## Install

You need 64-bit Windows 10 or 11 and [Node.js](https://nodejs.org) 22.13 or newer.

```powershell
git clone https://github.com/x380kkm/Live2DPet.git alicevtb
cd alicevtb
npm ci
npm start
```

The first start downloads Electron, about 150 MB. It is ready when a character appears in the lower right corner. `npm start` keeps this terminal busy, so use another one in the same folder for the rest.

Add it to Claude Code, then open a new session:

```powershell
claude mcp add --scope user alicevtb -- node "$PWD/bin/alice-mcp.cjs"
```

For Codex, Claude Desktop, Cursor and VS Code see [Connect by MCP](docs/mcp.en.md#add-it-to-a-client). If you downloaded `AliceVTB.exe`, read [this part](docs/mcp.en.md#the-ready-made-program).

Or let the AI install it. Send it this:

> Install AliceVTB as described in https://github.com/x380kkm/Live2DPet/blob/alicevtb/docs/mcp.en.md, connect it to yourself, and tell me how to start.

## Play

Open web pages with `open`, start other games yourself. Then look up the number, which is `pid`:

```powershell
node bin/alice.cjs open https://neal.fun/not-a-robot/
node bin/alice.cjs windows
```

Hand window 1 to the AI for 30 minutes:

```powershell
node bin/alice.cjs play 1 --minutes 30 --scripts --live
```

Then tell the AI: "Play this window with alicevtb."

| Command | Effect |
| --- | --- |
| `--scripts` | The AI may write small programs to operate the game |
| `--live` | Play it as a show, and remind the AI before it falls silent |
| `node bin/alice.cjs tell not that one` | Talk to the AI |
| `node bin/alice.cjs stop` | Stop. It goes on after you speak again |
| `node bin/alice.cjs release` | Take the window back |

`node bin/alice.cjs help` lists all commands.

## What it can play

| | How it sees | How it acts | What does not work |
| --- | --- | --- | --- |
| Web pages | Reads texts, shapes and colours directly | Keyboard, mouse, dragging, touch, dozens of times a second | Text on a canvas can only be seen in pictures |
| Windows programs | Captures the window and reads its text on your computer | Sends input in the background, your mouse stays free | Games that only accept a real mouse and keyboard. Japanese kana are not recognized |

The shows play web pages. As for Windows programs, a 3D action game made with Godot 4 has been tried, other engines have not, see [Hands](docs/hands.md).

An AI needs a few seconds up to a dozen for every thought, which suits puzzles, management, turn-based and idle games. Where speed counts, let it write programs. Do not use it for online matches or games with anti-cheat.

## Make it yours

- Language: choose English, 日本語 or 中文 at the top of the settings, or run `node bin/alice.cjs language en`. What the AI is told changes along with it.
- Character: [PNG parts or Live2D](docs/avatar.md). Name and persona are in the settings. Live2D needs parts that you install yourself.
- Voice: [the voices of Windows, or VOICEVOX](docs/speech.md). VOICEVOX only speaks Japanese.
- Way of playing: the AI gets the [default rules](runtime/play/rules.en.md) when it first looks at a window. `node bin/alice.cjs rules own` gives you a copy to edit, `rules off` turns them off.
- Code: [AGENTS.md](AGENTS.md) explains the structure and how to add to it.

Apart from this page and [Connect by MCP](docs/mcp.en.md), the documents are in Chinese.

## Data

- MCP has no way to grant a window or to extend the time. You hand windows over on the command line. An AI with a shell could run that command itself. The rules forbid it, but nothing stops it.
- Pictures and texts are only taken from the window that you chose, and your AI client sends them to its provider. AliceVTB uploads nothing and needs no keys.
- Settings, tables, programs that the AI wrote and the logins of the browser for the AI are in `~/.alicevtb`. Do not give this folder to anybody.

## The old version

The original Live2DPet is in the [main branch](https://github.com/x380kkm/Live2DPet/tree/main) and in [legacy1.0](https://github.com/x380kkm/Live2DPet/releases/tag/legacy1.0). An earlier set of tools that gives advice, reads saves and connects to mods still starts with `node launch.js --classic`. It only speaks Chinese, see [the old tools](docs/classic.md).

## License

The code is under [MIT](LICENSE). See the [third-party notices](THIRD-PARTY-NOTICES) for other parts, and [characters](characters/README.md) for the characters.

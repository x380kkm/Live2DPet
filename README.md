# AliceVTB

**[English](README.en.md)** | **[日本語](README.ja.md)** | **中文**

让你的 AI 玩游戏, 边玩边说. AliceVTB 是一个本机 MCP: 给 AI 一双能操作网页和窗口的手, 和一个会说话的桌面角色.

[接入 MCP](docs/mcp.md) · [改代码](AGENTS.md) · [下载](https://github.com/x380kkm/Live2DPet/releases/latest)

![示意图: 一段程序在练习页上停车, 角色在旁边解说](docs/images/play.png)

图是示意. 实况看这里: [护士机器人 TT 挑战《我不是机器人》](https://www.bilibili.com/video/BV1dWSLz1ETd/), 48 关, AI 自己打.

## 安装

需要 64 位的 Windows 10 或 11, 和 [Node.js](https://nodejs.org) 22.13 以上.

```powershell
git clone https://github.com/x380kkm/Live2DPet.git alicevtb
cd alicevtb
npm ci
npm start
```

第一次启动会下载 Electron, 约 150 MB. 桌面右下角出现角色就好了. `npm start` 会占住这个终端, 后面的命令换一个终端, 也在这个目录里运行.

接到 Claude Code 上, 然后新开一个会话:

```powershell
claude mcp add --scope user alicevtb -- node "$PWD/bin/alice-mcp.cjs"
```

Codex, Claude Desktop, Cursor 和 VS Code 见 [接入 MCP](docs/mcp.md#接到客户端). 下载 `AliceVTB.exe` 来用的, 看[这一段](docs/mcp.md#用打包好的程序).

也可以让 AI 自己装, 把这句话发给它:

> 按 https://github.com/x380kkm/Live2DPet/blob/alicevtb/docs/mcp.md 装好 AliceVTB 并接到你自己上, 然后告诉我怎么开始.

## 开始玩

网页用 `open` 打开, 其他游戏自己启动. 再看一眼编号, 就是 `pid`:

```powershell
node bin/alice.cjs open https://neal.fun/not-a-robot/
node bin/alice.cjs windows
```

把编号为 1 的窗口交给 AI 30 分钟:

```powershell
node bin/alice.cjs play 1 --minutes 30 --scripts --live
```

最后对 AI 说 "用 alicevtb 玩这个窗口".

| 命令 | 作用 |
| --- | --- |
| `--scripts` | 允许 AI 自己写小程序来操作 |
| `--live` | 当成实况来玩, 快冷场时提醒 AI 接着说 |
| `node bin/alice.cjs tell 别点那个` | 插话 |
| `node bin/alice.cjs stop` | 停手, 再次说话后才继续 |
| `node bin/alice.cjs release` | 收回窗口 |

其他命令见 [命令行](docs/cli.md).

## 能玩什么

| | 怎么看 | 怎么操作 | 不行的 |
| --- | --- | --- | --- |
| 网页 | 直接读文字, 图形和颜色 | 键盘, 鼠标, 拖动, 触摸, 一秒几十次 | 画布里的文字只能看图 |
| Windows 窗口 | 截图, 本机识别文字 | 发到后台, 不抢鼠标 | 只认真实鼠标键盘的游戏 |

实况里玩的都是网页. Windows 窗口试过一个 Godot 4 的 3D 动作游戏, 其他引擎还没试过, [细节在这里](docs/hands.md).

AI 想一轮要几秒到十几秒, 适合解谜, 经营, 回合制和放置. 要求快的地方让它写程序. 不要用在联网对战和带反作弊的游戏上.

## 换成你的

- 语言: 在角色设置顶上选中文, English 或 日本語, 也可以运行 `node bin/alice.cjs language zh`. 给 AI 的说明和规则一起换.
- 角色: [PNG 立绘或 Live2D](docs/avatar.md), 名字和人设在角色设置里写. Live2D 要另外装组件.
- 声音: [Windows 自带的语音, 或 VOICEVOX](docs/speech.md). VOICEVOX 只会说日语.
- 玩法: AI 第一次看窗口时会收到[默认游玩规则](runtime/play/rules.md). `node bin/alice.cjs rules own` 复制一份给你改, `rules off` 关掉.
- 代码: [AGENTS.md](AGENTS.md) 写了结构和怎么加东西.

## 数据

- MCP 里没有授权和延长时间的办法, 窗口由你在命令行里交出去. 有命令行权限的 AI 技术上也能运行那条命令, 规则里写了不许, 但拦不住.
- 画面和文字只取自你选的窗口, 经你的 AI 客户端发给它的服务商. AliceVTB 不上传任何东西, 也不需要密钥.
- 设置, 表格, AI 写的程序, 和给 AI 用的浏览器的登录状态都在 `~/.alicevtb`. 这个文件夹不要发给别人.

## 旧版

原来的 Live2DPet 桌宠在 [main 分支](https://github.com/x380kkm/Live2DPet/tree/main)和 [legacy1.0](https://github.com/x380kkm/Live2DPet/releases/tag/legacy1.0). 早先的一套陪玩工具 (给建议, 读存档, 接 Mod) 还在, 用 `node launch.js --classic` 启动, 见 [旧工具](docs/classic.md).

## 许可

代码是 [MIT](LICENSE). 随附的其他组件见 [第三方说明](THIRD-PARTY-NOTICES), 角色设定见 [characters](characters/README.md).

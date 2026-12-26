# 旧工具

AliceVTB 最早的一套工具, 用来陪玩: 你自己操作, AI 看你分享的内容给建议. 现在默认的[五个工具](mcp.md)取代了它. 它们还能用, 不再加新功能, 也只有中文.

```powershell
node launch.js --classic
node bin/service.cjs --classic
```

两套工具不能同时开. 换用以后, 让 MCP 客户端重新连接.

## 能做什么

| 功能 | 说明 |
| --- | --- |
| 读存档和日志 | 只读你授权的字段, 见 [存档](data.md) |
| 浮窗和按钮 | AI 编写的选择题, 菜单和卡片, 见 [浮窗](panels.md) |
| 手记和计划 | 按游戏保存, 见 [手记](notebook.md) |
| 资料来源和 Skill | 见 [来源和 Skill](skills.md) |
| 接 Mod 或环境 | 本机 HTTP 桥, 见 [桥接协议](bridges.md) |
| 接游戏专用 MCP | 见 [专用 MCP](special-mcp.md) |
| Universal Game MCP | 见 [安装和演练](universal.md) |

## 工作方式

| `--mode` | 谁操作 |
| --- | --- |
| `assistant` 助手, `coach` 教练, `commentator` 解说 | 你. AI 只读 |
| `player` 主控 | AI, 只能用当前局面允许的动作 |

主控只能由本机命令打开, 重启后不恢复.

## 命令

`alice` 是 `node bin/alice.cjs` 的简写. 输入和返回的格式见 [命令行](cli.md#输入和返回).

| 用途 | 命令 |
| --- | --- |
| 游戏配置 | `alice profiles list`, `alice profiles show ID`, `alice profiles import JSON [--replace]` |
| 选游戏和工作方式 | `alice use ID [--mode MODE]`, `alice mode MODE` |
| 连接, 暂停 | `alice connect [ID] [--mode MODE]`, `alice disconnect`, `alice pause`, `alice resume` |
| 自定义工作方式 | `alice presets list`, `alice presets set [ID] JSON`, `alice presets remove ID` |
| 专用 MCP | `alice connectors list`, `alice connectors set ID JSON [--replace]`, `alice connectors remove ID` |
| 分享和提问 | `alice share [TEXT] [--image FILE]`, `alice ask TEXT`, `alice answer ID TEXT` |
| 局面和截图 | `alice context [JSON]`, `alice observe [JSON]`, `alice frame [JSON] [--out FILE]` |
| 浮窗 | `alice panel [JSON]`, `alice events [JSON]`, `alice choose PANEL_ID BUTTON_ID REVISION`, `alice dismiss PANEL_ID REVISION` |
| 存档 | `alice data list`, `alice data inspect FILE`, `alice data bind FILE --label NAME [--field KEY ...]`, `alice data unbind ID` |
| 来源 | `alice sources list`, `alice sources set JSON_ARRAY` |
| Skill | `alice skill pending`, `alice skill approve ID`, `alice skill discard ID`, `alice skill import FILE --goal TEXT` |
| 手记和计划 | `alice history [JSON]`, `alice note JSON`, `alice plan JSON`, `alice notebook clear PROFILE_ID` |
| 让 AI 决定何时收音 | `alice mic allow`, `alice mic deny` |

不连接游戏就能试:

```powershell
node bin/alice.cjs use general --mode coach
node bin/alice.cjs data bind examples/data/progress.json --label '修桥进度' --fields goal.name,goal.requiredWood,inventory.wood
node bin/alice.cjs ask '修理木桥还差多少木材?'
node bin/alice.cjs panel '@examples/panels/coach.json'
```

## MCP 工具

| 工具 | 用途 |
| --- | --- |
| `game_context` | 先调用. 返回游戏, 角色, 待答问题, 资料, 文件, 手记和浮窗的摘要 |
| `game_status` | 连接, 授权和最近的操作, 不重新取图 |
| `game_session` | `catalog`, `select`, `connect`, `disconnect` |
| `game_observe` | 局面和允许的动作. `fresh` 重新取, `after` 加 `waitMs` 等变化 |
| `game_query` | 游戏提供的只读查询 |
| `game_frame` | 截图, 可以只取一块 |
| `game_act` | 主控时发送当前 `actions` 中的一项 |
| `game_pause` | 停止后续操作. 只有本机的 `alice resume` 能恢复 |
| `game_ask`, `game_events`, `game_answer` | 提问, 等待输入, 回答 |
| `game_read` | 读授权的存档字段 |
| `game_history`, `game_note`, `game_plan` | 历史, 手记, 计划 |
| `skill_draft`, `skill_read` | 提交和读取游戏 Skill |
| `vtb_avatar`, `vtb_say`, `vtb_panel` | 角色, 台词, 浮窗 |
| `voice_input` | 收音, 需要本机先授权 |

给 AI 用的完整说明在 [SKILL.md](../skills/alicevtb-play/SKILL.md).

- `game_act` 要带刚取得的 `observationId` 和一个没用过的 `requestId`. 重试同一个动作时参数全部不变, 不会重复点击.
- 收到 `OUTCOME_UNKNOWN` 或超时, 先重新观察, 不换号补发.
- `game_events` 从 `status.event` 开始, 之后用返回的 `latest` 往后取. `hasMore` 为真时马上取下一页.

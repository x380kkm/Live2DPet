# 命令行

命令行是用户的一侧: 交出窗口, 插话, 停手, 设置角色. 有命令行的 AI 也能用它代替 MCP 调用工具.

每条命令只发一个请求, 连接当前正在运行的 AliceVTB. 在仓库里运行 `node bin/alice.cjs`, 别的地方用 `node "$HOME/.alicevtb/bin/alice.cjs"`. 下文简写为 `alice`.

## 玩游戏

| 用途 | 命令 |
| --- | --- |
| 在给 AI 的浏览器里打开网页 | `alice open URL` |
| 列出网页和窗口 | `alice windows` |
| 把一个窗口交给 AI | `alice play PID [--minutes 30] [--title TEXT] [--scripts] [--live] [--awake]` |
| 只许看, 不能操作 | `alice play PID --watch` |
| 对 AI 说话 | `alice tell TEXT` |
| 停手并静音, 不收回窗口 | `alice stop` |
| 收回窗口 | `alice release` |
| 看, 关掉或更换[默认游玩规则](play-loop.md#默认游玩规则) | `alice rules`, `alice rules off`, `alice rules own`, `alice rules default` |

- `--minutes` 默认 30, 最长 480. 到时, 执行 `release`, 服务重启, 或者 AI 动过手以后离开 2 分钟, 都会收回窗口.
- `--scripts` 允许 AI 运行自己写的程序. `--live` 表示在录实况, 快冷场时提醒它接着说. `--awake` 给切到别的窗口就停下的游戏用, 见 [Windows 窗口](hands.md#windows-窗口).
- 一个进程有几个窗口时, 用 `--title` 写出标题或其中一段.
- `stop` 之后, 用户再说一句话, AI 才能继续.
- `tell` 返回的 `ai` 说明 AI 在不在: `listening` 在等, `acting` 在操作, `thinking` 是 2 分钟内有过调用, `offline` 是不在. 不在时这句话留到它下次调用.

## 角色和声音

| 用途 | 命令 |
| --- | --- |
| 说一句话 | `alice say TEXT [--emotion happy] [--speech-text TEXT]` |
| 看和改设置 | `alice avatar get`, `alice avatar set JSON` |
| 换语言 | `alice language zh`, `alice language en`, `alice language ja` |
| 显示, 隐藏, 停止说话 | `alice avatar show`, `alice avatar hide`, `alice avatar stop` |
| 列出声音 | `alice voices [system\|voicevox]` |
| 查看和安装 [Live2D 组件](avatar.md#使用-live2d-模型) | `alice live2d`, `alice live2d accept` |
| 用麦克风对 AI 说话 | `alice mic once`, `alice mic start`, `alice mic stop`, `alice mic status` |

`avatar set` 只改写到的项: `character`, `persona`, `modelFile`, `petSize`, `followCursor`, `captions`, `inputs`, `background`, `provider`, `voice`, `rate`, `volume`, `inputLanguage` 和 `uiLanguage`. `modelFile` 是本机的 `.model3.json` 或 `.pngtuber.json`, 写 `null` 恢复内置角色. 角色设定可以在 `i18n` 里带上其他语言的 `character` 和 `persona`.

换语言立即生效: 窗口, 命令行, 给 AI 的说明和规则, 自动选的声音, 还有没有改过的人设和收音语言. 自己写的人设不变.

## 服务和工具

| 用途 | 命令 |
| --- | --- |
| 状态, 退出 | `alice status`, `alice quit` |
| 给 MCP 客户端的配置 | `alice config` |
| 列出工具和参数 | `alice tools` |
| 调用一个工具 | `alice call TOOL [JSON] [--out FILE]` |
| 等用户说话 | `alice look --wait` |

- `look --wait` 不限时, 用户说话时输出一行 JSON 并退出. 服务重启后自动重连. AI 可以把它放在后台.
- `--out` 把 `look` 返回的图片存成新文件.

## 输入和返回

- JSON 参数可以直接写, 写 `-` 从标准输入读, 写 `@文件名` 从 UTF-8 文件读. PowerShell 里给 `@` 参数加单引号. Windows 自带的 PowerShell 5.1 会吃掉参数里的双引号, 在那里用文件.
- 以 `--` 开头的文字放在 `--` 后面: `alice tell -- --停`.
- 成功时标准输出是一行 JSON, 退出码 `0`. 失败时标准错误是一行 `{"code":"...","message":"..."}`. 用法或输入有误返回 `2`, 其他错误返回 `1`.
- `--home PATH` 指定数据目录, 默认是 `ALICEVTB_HOME` 或 `~/.alicevtb`, 要和正在运行的服务一致.
- 需要放到别处时, 把 `alice.cjs`, `alice-client.cjs` 和 `alice-texts.cjs` 一起复制过去. 不用安装 npm 包.

读存档, 教练菜单, 手记这些命令见[旧工具](classic.md).

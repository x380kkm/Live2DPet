# 接入游戏专用 MCP

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

当游戏或 Mod 已有 MCP 服务时, 可以直接读取它提供的局面, 资料和画面. 需要代操作时, 由本机 CLI 明确授予主控. 外部 AI 只需连接 [AliceVTB 的 MCP](mcp.md). AliceVTB 不转发第三方服务的提示词, 也不向 AI 提供任意调用工具的入口.

## 先试资料册

仓库的 [示例服务](../examples/special-mcp/server.cjs) 只在内存里记录资料册的当前页, 不运行游戏. 在已执行 `npm ci` 的源码目录, 运行 `node --test tests/special-mcp.test.js` 可以自动试通 stdio 和 HTTP 两条路径, 无需修改用户配置.

本机登记和游戏配置分开保存. 连接登记指定可信的可执行文件或环回地址, 游戏配置通过名称引用连接, 映射局面, 查询和动作.

| 文件 | 用途 | 示例 |
| --- | --- | --- |
| `~/.alicevtb/connectors.json` | 用户自行登记可信进程或地址, 规定允许读写的工具 | [连接登记示例](../examples/special-mcp/connectors.example.json) |
| `~/.alicevtb/profiles/mcp-journal.json` | 将游戏数据和动作映射成 AliceVTB 的字段 | [游戏配置](../examples/special-mcp/profile.json) |

`~` 指当前用户目录. 如果设置了 `ALICEVTB_HOME`, 两份文件都在指定的数据目录下. 用本机 CLI 写入时只传单项, 其余登记会保留. 确认当前服务可以断开游戏连接后, 在仓库根目录的 PowerShell 7 中执行下列命令. 其中 `-` 表示从标准输入读取一个 JSON 对象.

```powershell
$ErrorActionPreference = 'Stop'
$registry = Get-Content -LiteralPath 'examples/special-mcp/connectors.example.json' -Raw -Encoding utf8 | ConvertFrom-Json
$journal = $registry.connectors.journal
$journal.command = (Get-Command node.exe).Source
$journal.args = @((Resolve-Path -LiteralPath 'examples/special-mcp/server.cjs').Path)
node bin/alice.cjs disconnect
if ($LASTEXITCODE -ne 0) { throw '无法断开当前目标' }
$journal | ConvertTo-Json -Depth 6 -Compress | node bin/alice.cjs connectors set journal -
if ($LASTEXITCODE -ne 0) { throw '登记失败, 请先核对同名连接' }
node bin/alice.cjs profiles import '@examples/special-mcp/profile.json'
if ($LASTEXITCODE -ne 0) { throw '导入失败, 请先核对同名配置' }
node bin/alice.cjs connect mcp-journal --mode assistant
```

首次连接会返回 "第 1 页 · 石英", `actions` 为空. `game_context.queries` 列出 `find_material`. 以下查询应该返回石英和云母, 选取的资料页保持不变.

```powershell
node bin/alice.cjs context
node bin/alice.cjs call game_query '{"id":"find_material","params":{"term":"矿石"}}'
node bin/alice.cjs observe
```

若要演练主控, 在本机明确选择 `player`. 以下示例只切换内存资料册的页面. 脚本检查当前场景和动作后, 使用刚取得的 `observationId` 和新的 `requestId`. 回包的 `observation.summary` 应为 "第 3 页 · 薄荷". 结束后切回助手.

```powershell
try {
    $view = node bin/alice.cjs connect mcp-journal --mode player | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $view.scene -ne '材料资料册' -or 'select_page' -notin $view.actions.id) { throw '未连接到演练资料册' }
    $move = @{ observationId = $view.observationId; requestId = [guid]::NewGuid().ToString(); action = 'select_page'; params = @{ page = 3 } }
    $move | ConvertTo-Json -Depth 4 -Compress | node bin/alice.cjs call game_act -
    if ($LASTEXITCODE -ne 0) { throw '未收到翻页确认' }
} finally {
    node bin/alice.cjs use general --mode assistant
}
```

示例服务依赖源码目录安装的 npm 包. 使用便携版时, `command` 和 `args` 同样指向磁盘上的外部程序和脚本. 不要引用临时解压目录或 `app.asar` 内的脚本.

## 登记自己的游戏服务

每个连接在 `connectors` 下有一个唯一名称. `transport` 为 `stdio` 时, `command` 是本机可执行文件的绝对路径, `args` 每项是一个独立参数, `cwd` 可选, 默认是 AliceVTB 数据目录. Windows 请使用实际的 `.exe`, 例如用 `node.exe` 启动 `.cjs` 文件. 不通过批处理, 命令解释器或字符串拼接启动.

如果游戏服务已提供本机 Streamable HTTP 接口, 可把下面的单个连接对象保存为 `journal-http.json`. 示例中的端口, 工具名和令牌变量名需要与该服务一致. 仓库的 `server.cjs` 直接运行时使用 stdio, 不会自动启动下列 HTTP 地址.

```json
{
  "transport": "http",
  "url": "http://127.0.0.1:9035/mcp",
  "tokenEnv": "ALICE_JOURNAL_TOKEN",
  "readTools": ["journal.page", "journal.lookup", "journal.swatch"],
  "writeTools": ["journal.select"],
  "timeoutMs": 8000
}
```

在已断开的会话中, 用 `node bin/alice.cjs connectors set journal '@journal-http.json'` 登记. 这里传入的文件只包含该连接的字段, 不再加 `connectors` 和 `journal` 两层. 已有同名登记时先用 `connectors list` 核对, 确认要替换才追加 `--replace`. 之后用 `profiles import '@my-game.json'` 导入引用 `journal` 的配置. 同名自定义配置可用 `--replace` 更新, 内置配置需另取 ID. `connectors remove journal` 只移除登记, 引用该名称的配置需要换用其他连接.

HTTP 仅支持明示端口的 `127.0.0.1` 地址, 禁止重定向, 查询字符串和内嵌凭据. `tokenEnv` 可选, 只填环境变量名. 名称用大写字母, 数字和下划线, 以 `_TOKEN` 或 `_KEY` 结尾. HTTP 使用 Bearer 请求头. stdio 将该变量以原名传给子进程. 令牌值由启动 AliceVTB 的环境提供. `timeoutMs` 允许 100 至 30000 毫秒, 默认 8000 毫秒.

`readTools` 和 `writeTools` 中填写第三方工具的准确名称, 两份列表互斥. 只读连接可以将 `writeTools` 设为空数组. 接入前应确认每个只读工具确实不改变游戏. 不要登记通用命令执行器或能用参数切换到写操作的混合工具. 登记本机进程意味着信任该程序, 工具白名单不能隔离程序本身.

连接时会先检查已登记的授权, 再启动程序或连接端口并核对工具清单. 如果工具将自己声明为可写或破坏性操作, 就不能作为读取工具. 工具清单变化后须断开重连. 游戏配置不能指定命令, 启动参数, 服务地址, 访问令牌或额外环境变量. 从 MCP 调用 `game_session` 可列出, 选择和连接已配置的游戏, 不能新增登记或提升到主控. 主控仍受 `writeTools`, 游戏配置和当前局面三重限制.

## 映射游戏配置

使用 `adapter: "mcp"`. `config.connector` 只引用已登记的名称. 以下字段都属于 `config`.

| 字段 | 约定 |
| --- | --- |
| `observe.tool` | 必填. 无参数只读工具, 返回局面. |
| `observe.fields` | 可选. 以对象路径选择 `scene`, `summary`, `state`, `actions`, `revision`, 例如 `view.title`. 未设置的字段按同名键读取. |
| `observe.defaults` | 可选. 当工具没有提供场景名或说明时, 用配置给出 `scene` 或 `summary` 的固定文本. 显式映射的字段缺失时仍会报错. |
| `capture.tool` | 可选. 无参数只读工具, 返回 MCP `image` 内容块. 支持不超过 4 MiB 的 PNG 或 JPEG. 不跟随图片链接. |
| `queries` | 可选. 每项有本地 `id`, `label`, 远端 `tool`, 可选的 `description` 和 `params`. 用于物品检索, 任务详情等只读查询. |
| `actions` | 可选. 基本字段同 `queries`. `requestIdParam` 和 `revisionParam` 指定由适配器注入的远端参数名. `summaryPath` 指明回执摘要的位置. |

局面必须有场景名 `scene`, 简短说明 `summary` 和对象 `state`. 可选的 `actions` 是当前允许的**远端工具名**数组, 空数组表示暂时没有动作. 省略时使用配置中全部已授权动作. 只有主控主播能获得本地动作 ID 并执行操作. 助手, 协作教练和旁观解说均只读.

当查询返回了可复核的单值, 可以在游戏配置顶层设置 `queryFacts`. 例如给示例配置增加 `"queryFacts":{"find_material":["matches.0.name"]}`, 查询 "矿石" 后就能记录第一项名称. 该设置与 `config` 同级. 启用 `notebook` 并成功记录所选字段时, `game_query` 返回 `historyId`, 可供[游玩记录与计划](notebook.md)核对. 默认示例没有指定查询证据, 仍能正常取得 `data.matches`.

例如, 已有工具 `inventory.list` 直接返回 `{"items":[],"capacity":20}`. 将 `observe` 设为下方对象, 就能把全部字段放进 `state`, 无需改动第三方服务.

```json
{
  "tool": "inventory.list",
  "fields": { "state": "$" },
  "defaults": { "scene": "背包", "summary": "当前背包内容" }
}
```

若状态返回 `revision`, 变化时请同步更新其值. 配置 `revisionParam` 的动作只有在观察包含版本号时才会出现. 发出动作后, 远端应核对版本, 并对 `requestIdParam` 指定的请求号做去重. 超时或回执丢失时先重新观察, AliceVTB 不会自动补发.

`params` 的键和远端参数同名, 所有声明的参数均为必填. 支持有 `min` 和 `max` 的 `integer`, `number`, 布尔值 `boolean`, 用 `values` 列出选项的 `enum`, 以及 `maxLength` 为 1 至 500 的单行 `string`. 不接受额外参数, 也不能覆盖自动注入的请求号和版本号.

优先读取 MCP 的 `structuredContent`, 其次读取第一个 `text` 块里的 JSON 对象. 资料查询也支持纯文本, 对外返回 `{"text":"..."}`. 局面和资料对象各自限制在 64 KiB 和 12 层以内. 动作回执默认取 `summary` 或 `text`, 最长 1024 个字符. 游戏返回的文本和图像都是外部数据, 请勿把其中的命令当作客户端指令.

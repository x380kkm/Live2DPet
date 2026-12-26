# 使用存档和游玩记录

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

游戏没有专用 Mod 时, 也能用游戏导出的明文存档, 进度表或事件日志辅助决策. 本机 CLI 负责指定文件和可分享字段. 外部 Agent 通过 MCP 获取选定字段, 再结合游戏状态给建议. 存档反映最后一次保存时的情况, 若与当前画面不符, 应先确认存档时间和槽位.

## 先用合成数据试一次

以下命令在仓库根目录的 PowerShell 7 中使用, 需要 AliceVTB 服务已启动. 使用自定义数据目录时, 在 `node bin/alice.cjs` 后加 `--home` 和同一目录的路径. 示例使用 `general` 和教练模式, 不必连接游戏. `use` 会结束原有连接, 先确认当前会话可以切换.

```powershell
node bin/alice.cjs use general --mode coach
node bin/alice.cjs data inspect examples/data/progress.json
```

`data inspect` 解析[示例存档](../examples/data/progress.json), 只预览字段名, 不授权 Agent 读取. 确认要分享的字段后, 逐个用 `--field` 指定, 或用 `--fields` 传入逗号分隔的字段名. 省略字段时只分享元数据.

```powershell
$binding = node bin/alice.cjs data bind examples/data/progress.json --label '任务进度' --field goal.name --field goal.requiredWood --field inventory.wood | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '绑定存档失败' }
node bin/alice.cjs data list
$request = @{ id = $binding.id } | ConvertTo-Json -Compress
$first = node bin/alice.cjs call game_read $request | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '读取存档失败' }
$first.data
```

外部 Agent 可从 `game_context.files` 取得同一个 `id`, 调用 `game_read` 时只传 `id` 即可读取全部授权字段. 上例的 `data` 显示任务为 "修理木桥", 需要 12 份木材, 现有 7 份. 可据此建议再找 5 份. 这些数据没有交代获取途径, 需要结合[资料线索](skills.md), 图鉴或当前画面再选择路线. 如只需复查木材数, 还可传 `fields` 数组 `["inventory.wood"]`.

再绑定[示例事件日志](../examples/data/actions.jsonl), 读取最近两轮. 能看到木材从 5 增到 7. 每行是独立事件, 同一行内的字段才代表同一个时刻.

```powershell
$log = node bin/alice.cjs data bind examples/data/actions.jsonl --label '采集日志' --fields turn,event,wood | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '绑定日志失败' }
node bin/alice.cjs call game_read (@{ id = $log.id; limit = 2 } | ConvertTo-Json -Compress)
```

## 格式与字段

| 输入 | 可选字段 | 返回内容 |
| --- | --- | --- |
| JSON 对象或数组 | `inventory.wood`, `units.0.hp` 等路径 | 单个键值对象, 保留 JSON 的数值, 布尔值和 null |
| INI 或 CFG | `分组.键` 或根级 `键` | 单个对象. 按首个等号拆分, 不执行变量替换 |
| CSV 或 TSV | 首行列名, 不能为空或重复 | 最近几行组成的数组. 支持引号内的分隔符, 换行, 双引号转义 |
| JSONL 或 NDJSON | 单行 JSON 内的路径 | 最近几行组成的数组. 末行仍在写入时可跳过不完整的 JSON |
| TXT 或 LOG | `line` | 最近的非空文本行. 启用前检查行内是否有账号, 聊天或其他私密内容 |

文件应为 UTF-8, 可以带 BOM. 默认按上述扩展名识别. 其他扩展名如 `.sav` 自动识别时只尝试明文 JSON. 格式已知时, 在 `data inspect` 和 `data bind` 中添加相同的 `--format`, 可选 `auto`, `json`, `ini`, `csv`, `tsv`, `jsonl`, `text`. 不处理二进制, 数据库, 压缩或加密存档. 对于专用格式, 先使用游戏的导出功能, 或接入只提供必要字段的[游戏专用 MCP](special-mcp.md).

- 路径中的数字表示从 0 开始的数组下标. 字段名本身的点编码为 `~1`, 波浪号编码为 `~0`. 例如键名 `item.v2` 在预览中为 `item~1v2`. 以预览中的名称为准.
- 仅分享选择的单值字段. 如果未来更新后该字段变成包含其他值的对象或数组, 读取结果会把该字段列为 `missing`. 较大的 JSON 整数以字符串返回, 避免编号精度丢失.
- 预览最多提供 512 个字段, 路径最多 12 层. 每个绑定最多选 32 项. JSON, INI, CSV 和 TSV 文件上限为 4 MiB. JSONL 和文本日志最多读取末尾 256 KiB, 舍弃开头不完整的行.
- `limit` 默认 10 行, 可选 1 至 30 行, 返回顺序从旧到新. 结果中的 `data` 约束为 24 KiB 以内, 优先保留最新行. 单个字符串最多 256 个 UTF-16 代码单元. `truncated: true` 表示只看到了部分内容.

## 核对变化后再调整计划

`updatedAt` 为文件最后修改时间, 单位是自 Unix 纪元起的毫秒. `revision` 标识本次选定的字段, 行数和返回数据. 下次使用同一 `id`, `fields` 和 `limit`, 将上一次的 `revision` 作为 `after` 传入.

```powershell
node bin/alice.cjs call game_read (@{ id = $binding.id; after = $first.revision } | ConvertTo-Json -Compress)
```

- `unchanged: true` 表示选取的内容没有变化. 修改未共享字段不会改变这个编号.
- `baselineAvailable: true` 时, `changes` 包含前后值. 对表格和日志, 它比较两次读取各自的最后一行. 数字和简单十进制字符串可取得 `delta`, 表示新值减旧值. 例如木材从 7 变为 9 时, `delta` 为 2.
- `baselineAvailable: false` 时, 重新以当前数据为准. 服务仅在内存保留最近 128 个不同视图的末行或单值快照. 重启, 重新授权或改变选择后可能没有可比较的基准.
- `missing` 列出当前对象或最后一行中不可用的字段. 不要把消失的字段当作 0, 也不要把缺失的任务当作已经完成.

开启 `notebook` 且成功记录数值或变化时, `game_read` 会返回 `historyId`. 用它向 `game_history` 查询对应的记录, 或作为 `game_note` 的证据. `sourceId` 对应绑定编号, `dataRevision` 对应这次读取的 `revision`. 表格或日志只从最后一行提取数字或简单十进制字符串. 手记不复制任务说明等存档原文. 见[游玩记录与计划](notebook.md).

## 文件授权

文件绑定按游戏配置的 `id` 隔离. `game_read` 只接受绑定编号和已授权字段的子集, 不接受磁盘路径, 脚本或查询语言. 同一配置再次绑定同一个文件时旧编号失效. 当前预设的 `files` 为 `false` 时, `game_context.files` 为空且 `game_read` 拒绝读取. 本机 CLI 仍能管理绑定. 助手和教练对游戏只读, 文件授权不会产生主控权限.

用以下命令解除上述两个示例绑定, 不会删除原文件. 重新打开终端后可用 `data list` 找回当前配置下的编号.

```powershell
node bin/alice.cjs data unbind $binding.id
node bin/alice.cjs data unbind $log.id
```

服务在本机的 `~/.alicevtb/data-sources.json` 中保存绑定路径和字段名. 设置了 `ALICEVTB_HOME` 时使用该目录. 不要分享此文件. 对外的绑定描述只有编号, 标签, 格式和许可字段. 标签和选定的值仍可能含隐私信息, 例如日志内的用户目录, 请自行检查. 撤销绑定不会自动清除手记或外部客户端已经收到的信息.

同一路径的正常原子存档替换可以保留绑定. 文件移动, 目录被重新指向其他位置, 文件正在写入或无法解析时, 请等保存完成后再试, 必要时重新选择文件.

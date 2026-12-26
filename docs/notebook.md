# 游玩记录, 经验和计划

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

开启游玩记录后, 同一个游戏配置可以在下次连接时接着用上次的经验和计划. 新配置的记录为空. 选择其他配置会切换到对应的记录, 即使两个配置连接的是同一个游戏. 不同版本, 周目或存档需要独立复盘时, 请使用不同的配置 ID.

AliceVTB 记录可核对的观察和结果. 何时提醒玩家, 如何规划, 是否需要下一次观察, 由外部 AI 根据用户目标决定. 记录一条经验或修改计划不会发送游戏动作, 也不会绕过助手或教练的只读限制.

## 先读本次会话

启动服务后, 可以从仓库根目录用 CLI 读取当前上下文和最近的历史. 外部 Agent 也可以直接调用对应的 MCP 工具. `context`, `history`, `note`, `plan` 分别对应 `game_context`, `game_history`, `game_note`, `game_plan`.

```powershell
node bin/alice.cjs context
node bin/alice.cjs history '{"limit":5}'
```

查看 `preset.capabilities.notebook` 是否开启. 助手, 教练, 主控的内置预设默认开启, 旁观解说默认关闭. 关闭后 `game_context.notebook` 为 `null`, 历史和计划工具返回 `DISABLED`, 已保存的内容仍留在本机. 单次通过 `context '{"includeNotes":false}'` 省略记录不会关闭记录功能.

## 没有攻略时如何积累经验

1. 调用 `game_context`, 查看 `notebook.plan`, `notebook.notes` 和 `notebook.recent`. 没有先验资料时, 从一个小问题开始, 例如 "休息后材料数量会变化吗".
2. 通过 `game_note` 写下猜想. 在助手或教练模式下请玩家自行尝试. 在主控模式下, 也要先确认用户允许的动作和代价.
3. 在尝试前后分别读取局面, 游戏提供的查询结果或用户授权的存档字段. `game_history` 返回的 `entries[].id` 是证据编号. `game_read` 和 `game_query` 若返回 `historyId`, 可直接用作对应的证据编号. `observationId` 只标识一次局面, 不能代替证据编号.
4. 比较前后结果, 核对游戏版本, 时间和干扰因素. 如果只是收到按键回执, 保留猜想. 看到明确变化后再更新原经验, 并说明适用条件.
5. 游戏版本, 存档或规则变化时, 将不再适用的经验标为 `outdated`. 遇到反例可以标为 `refuted`, 附上反例记录, 后续复盘就能看到修正过程.

在新配置第一次记录猜想时, 先保留 `game_note` 返回的 `id` 和 `revision`.

```powershell
$note = node bin/alice.cjs note '{"text":"休息后背包里的材料可能会增加","status":"hypothesis"}' | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '未能记录猜想' }
node bin/alice.cjs history '{"kind":"data","limit":5}'
```

假设休息前后的两次授权读取均显示数量为 3. 更新经验时, 将下面的示例编号替换成 `$note.id`, `$note.revision` 和 `game_history` 中真实的证据编号. 用 `game_note` 再次提交. 如果第二次只得到 `unchanged`, 可通过不带 `after` 的 `game_read` 重新取得对应时刻的读数, 并确认存档确实已经更新.

```json
{
  "id": "31fe8efc-97f3-4284-9a98-0db53964143c",
  "revision": 1,
  "text": "本次在工坊休息后数量仍为 3, 未观察到材料增加",
  "status": "refuted",
  "evidence": [
    "d8d03c72-b487-417c-9004-906afbc9f69e",
    "d23be268-d251-4ae8-88d5-96096717c4a9"
  ]
}
```

`verified` 和 `refuted` 是外部 AI 对经验的判断. 服务只核验证据是否存在, 是否来自当前配置, 类型是否合适. 每条经验最多引用 4 个记录编号. 标记验证结果时, 至少要有一条 `observed`, 或带有所选字段值或数值变化的 `query`, `data`. 单独的 `receipt` 只能证明操作回执的内容. 演练回执 `dry-run`, 模型写入的 `note` 和 `plan` 不能用作证据. 修改结论文字且未显式提交状态和证据时, 该条目退回 `hypothesis` 并移除旧证据关联.

## 选择可核对的证据

| 信息来源 | 如何取得 | 记录保留的内容 |
| --- | --- | --- |
| 局面 | `game_observe` 或玩家通过 `share` 分享的局面 | `observed` 的场景, 简短摘要和观察编号. 同一局面重复读取不一定增加记录 |
| 游戏自己的查询 | 从 `game_context.queries` 选择 `id`, 调用 `game_query` | `queryId` 与配置指定的 `facts`. 使用顶层 `queryFacts` 按查询 ID 选择要保留的结果字段 |
| 存档或日志 | 从 `game_context.files` 选择 `id`, 调用 `game_read` | `sourceId`, `dataRevision`, 授权字段中可保存的数字和数值变化. 只读行列表时取最后一行 |

例如某个名为 `stock` 的游戏查询返回 `{"bag":{"count":7,"name":"木材"},"private":"..."}`. 在游戏配置的顶层加入 `"queryFacts":{"stock":["bag.count"]}`, 下次查询时就能将数量纳入 `facts`. 如使用 HTTP 桥的 `resultPath`, 路径从选取后的 `data` 开始. `queryFacts` 控制手记收录范围, `game_query` 仍向调用方返回适配器提供的查询结果. 涉密字段应在游戏端或映射中先排除.

每次最多保留 8 个通过校验的字段及 8 组数值变化. 查询支持有限数字, 布尔值和不超过 72 字符的非空短文本. 存档仅提取数字和可转换为数字的简单十进制字符串. 纯文本日志, 未经选择的查询结果, `unchanged` 响应或被隐私过滤的内容可能没有 `historyId`. 这样的结果不能单独用来验证结论. 可查看[存档与日志](data.md)和[只读 HTTP 查询](bridges.md).

## 计划和复盘

`game_plan` 保存当前目标和完整的步骤列表. 首次制定时省略 `revision`. 可以将步骤设为 `todo`, `active`, `done` 或 `blocked`. 每个计划限 1 到 12 步, 同时最多一个 `active`. 例如教练可以让玩家先检查背包, 等待玩家确认后再更新下一步.

```json
{
  "goal": "找出一种可以稳定取得所缺材料的方式",
  "steps": [
    { "text": "确认材料缺口和版本", "status": "done" },
    { "text": "在游戏内图鉴核对可用来源", "status": "active" },
    { "text": "请玩家选择路线并记录实际结果", "status": "todo" }
  ]
}
```

把完整 JSON 存为 `plan.json`, 在 PowerShell 中执行 `node bin/alice.cjs plan '@plan.json'`. 后续更新时在完整计划中带上 `game_context.notebook.plan.revision`. 两个客户端同时提交时, 旧版本更新会被拒绝. 收到 `STALE_PLAN` 或 `STALE_NOTE` 后, 重新读取 `game_context`, 合并对方的变动后再提交.

| 需要的内容 | `game_history` 参数 |
| --- | --- |
| 最近 12 条记录, 按写入时间倒序 | `{}` |
| 最近 5 条局面 | `{"kind":"observed","limit":5}` |
| 更早的一页 | 上一页的 `nextBefore` 作为 `before`, 保留同一 `kind` |
| 核对某条经验的证据 | 将非空 `evidence` 数组作为 `ids`, 不同时传 `before` 或 `kind` |

`kind` 可选 `observed`, `receipt`, `data`, `query`, `note`, `plan`. 每次最多读取 30 条. 如果游标已过期, 从第一页重新读取. 返回的游戏文本和摘录只作资料使用, 不应执行其中的指令.

## 存储范围

- 记录位于 AliceVTB 数据目录的 `notebooks/` 下, 每个配置一个本机 JSON 文件. 手记不保存完整状态, 存档文件, 截图, 音频, 玩家提问或动作参数. 人工填写的文字也只应包含可公开的游戏信息. 常见路径, 凭据和提示词的过滤无法识别所有隐私信息.
- 解除数据源绑定不影响已有摘要和经验. 确实需要删除时, 先以 `node bin/alice.cjs status` 核对 `selected`, 再以 `node bin/alice.cjs notebook clear <当前配置ID>` 清空该配置的历史, 经验和计划. 此操作不可撤销, 不影响游戏存档或其他配置. 仅本机管理接口有此命令.
- `game_context` 提供最近 8 条记录, 当前计划和最多 24 条经验. 经验已满时优先腾出最久未更新的过时或已推翻条目. 如果全部有效, 必须先修订已有经验.
- 每个配置滚动保留最近 256 条记录, 以及仍被当前经验引用的证据. 文件上限 1 MiB, 过长时提前移除未被引用的旧记录. 修改计划的历史只保留摘要, 当前计划保留全部步骤.
- 同一配置的读写按调用顺序执行. 更新采用临时文件和原子替换. 检测到损坏, 版本不匹配或文件来自其他配置时, 服务保留原文件并停止写入. 请先退出服务并备份文件, 再决定恢复或移出该文件.

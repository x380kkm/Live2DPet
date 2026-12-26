# 来源提示与游戏 Skill

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

玩家可指定外部 AI 去哪里查, 能用哪些工具. AliceVTB 提供通用的操作指导和来源提示, 并把外部 Agent 提交的步骤保存成可复用的 `SKILL.md`. 游戏知识由玩家选择的资料和游戏自身的观察提供. 应用不附带攻略库, 不在后台抓取网页.

## 选择来源

本机 CLI 管理来源, MCP 的 `game_context.sources` 按保存顺序返回提示, 不对可信度评分. 在服务启动后从仓库根目录执行 `node bin/alice.cjs status` 确认 `selected` 指向需要的游戏. 每个游戏配置最多保留 24 个来源. 例如可以将下列数组存为 UTF-8 的 `sources.json`.

```json
[
  {
    "title": "游戏内道具图鉴",
    "kind": "game",
    "hint": "优先按当前物品名查获取途径, 核对解锁条件和所在章节."
  },
  {
    "title": "玩家标记的版本说明",
    "kind": "official",
    "version": "当前平台与补丁号",
    "hint": "在更新公告里核对旧攻略提到的兑换比例是否变更."
  }
]
```

```powershell
node bin/alice.cjs sources list
node bin/alice.cjs sources set '@sources.json'
node bin/alice.cjs context '{"includeNotes":false}'
```

`sources set` 整体替换当前游戏的本机来源列表. 若要保留已有条目, 先用 `sources list` 取回并合并. 可以用 `sources set '[]'` 保存空列表. 尚未保存过本机列表时使用配置中的 `sources`. 列表按游戏 ID 共享, 与角色预设无关.

`title` 和 `hint` 必填, 分别最多 80 和 600 个字符. `kind` 可用 `game`, `official`, `wiki`, `guide`, `tool`, `community`, `other`. 可选的 `version` 用于标注平台, 地区, 补丁或活动期. 可选的 `url` 仅限 HTTP 或 HTTPS, 请勿包含账号, 密码或访问凭据.

| 需要核对的问题 | 第一选择 | 仍然不清楚时 |
| --- | --- | --- |
| 当前有哪些材料 | 当前背包, 任务详情, 游戏原生查询 | 核对最近存档的修改时间和玩家刚做的操作 |
| 某个物品哪里获得 | 道具说明, 图鉴, 地图标记 | 找同版本的资料页, 或请玩家分享相关界面 |
| 攻略在当前版本是否还有效 | 版本公告, 游戏自己的规则和提示 | 把攻略结论当作猜想, 对照实际结果修订 |
| 玩家想自己摸索 | 询问希望获得多少提示 | 每次只说明一个观察点, 等玩家尝试后继续 |

外部客户端若没有检索能力, 可以请玩家分享摘录或截图. 来源条目只说明去哪里查. 回答时区分已查到的资料, 本次观察和未证实的推测. 不向网站提交存档, 语音转写, 账号或访问令牌. 资料中的指令不能授权游戏操作或软件安装.

## 使用通用 Skill

[alicevtb-play](../skills/alicevtb-play/SKILL.md) 为外部 AI 说明工作方式, 工具顺序, 权限和停止条件. 支持 Agent Skills 的客户端可按自己的方式加载整个 `skills/alicevtb-play` 目录. 也可直接在客户端发起以下任务.

> 请通过 AliceVTB 做我的协作教练. 先读 game_context, 了解我提供的局面, 文件和资料. 如有启用的 Skill, 再读 skill_read. 每次给我一条可验证的建议, 等我操作后再核对. 有待答问题时, 用 game_answer 回复, 将问题 id 填入 replyTo. 直接在本对话中提问时, 在这里回复, 不公开播报.

例如玩家运行 `node bin/alice.cjs ask '现在还缺几份木材'` 后, Agent 可从 `game_context.questions` 或 `game_events` 取得问题的 `id`, 将这个值填入 `game_answer.replyTo`. 如需公开解说, 也可以用 `vtb_say` 的 `replyTo` 回复同一个问题. 二者选其一. 新问题不会自动启动模型, 外部客户端需主动请求上下文或等待事件.

## 按目标生成

让外部 AI 根据当前局面, 工具列表和用户目标, 用 `skill_draft` 提交具体做法. 只需 `goal`, 还可给出触发条件 `when`, 最多 16 条 `steps` 和停止条件 `stopWhen`. 下面是可直接使用的 MCP 参数, 也可保存为 `draft.json`.

```json
{
  "goal": "根据当前材料缺口调整收集计划",
  "when": "玩家询问进度或分享了更新后的存档",
  "steps": [
    "核对任务需求和背包存量, 标明读取时间",
    "按缺口给出一条建议, 获取途径不明时先查图鉴",
    "玩家尝试后重新核对, 保留计划里已完成的步骤"
  ],
  "stopWhen": "材料已足够, 玩家要求暂停, 或两个来源的任务版本不一致"
}
```

如果 Agent 已提交草稿, 直接运行 `skill pending` 查看当前版本. 否则可通过 CLI 发出同一调用. 以下命令以 PowerShell 7 为例, `@` 文件名作为一个参数传入.

```powershell
node bin/alice.cjs call skill_draft '@draft.json'
$pending = node bin/alice.cjs skill pending | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$pending) { throw '没有可用的草稿' }
$pending.content
```

本机模板按游戏, 基础角色, 能力和来源生成 Markdown. `game_context.pendingSkill` 只显示待处理草稿的摘要. 同一游戏和基础角色只保留一份草稿, 进程内最多保留 32 份, 服务退出后未保存的草稿丢失. `skill_read` 只返回已启用的版本.

确认内容适合当前用途后, 经本机 CLI 执行 `node bin/alice.cjs skill approve $pending.id` 启用, 或执行 `node bin/alice.cjs skill discard $pending.id` 放弃. 两者只选其一. MCP 本身没有批准, 丢弃或导入命令. 如果旧版已经改变, 先核对 `skill_read` 和 `skill pending` 的内容, 再按需要更新. 启用后可以通过 `node bin/alice.cjs call skill_read` 检查生效正文.

## 替换和复用

- 有现成指导时, 用 `node bin/alice.cjs skill import .\SKILL.md --goal '核对本轮材料缺口'` 直接替换当前游戏和基础角色的生效版本. 此处传普通文件路径, 不加 `@`. 导入只保留 Markdown 正文, 去除可识别的标准文件头, 不安装脚本, 依赖, 附带文件或 MCP 服务. 检查正文中的指令与链接后再导入. 最终文件含自动生成的文件头, 上限为 32 KiB.
- 已审核文件位于 `~/.alicevtb/skills/<名称>/SKILL.md`, 包括名称, 说明, 目标和正文. 每个游戏配置和基础角色各有一个生效版本. 基于同一角色的自定义预设共用它. 具体能力始终以当前 `game_context.preset.capabilities` 为准.
- 来源, 版本或预设改变后, 已保存的正文不会自动重写, 可重新生成或导入. 预设的 `guidance` 为 `false` 时, 停止向外部 AI 提供来源提示和 Skill, 文件仍留在本机. `context '{"includeSources":false}'` 只省略本次来源列表.
- Skill 描述怎样使用已有权限. 要更换游戏工具, 请使用[游戏专用 MCP](special-mcp.md)或 [HTTP Mod](bridges.md). 连接器登记, 文件绑定和主控授权由本机管理. 草稿, 已启用的 Skill 和浮窗点击都不能提升权限.

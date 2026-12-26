# Agent 互动浮窗

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

Agent 可以在运行中创建独立的桌面浮窗, 直接决定正文、排版、配色、按钮和更新节奏. 玩家可以拖动标题栏、收起或关闭浮窗. 常驻设置窗口不参与交互. 在无界面服务中, 同一份内容保存在会话里, 玩家可用 CLI 查看并选择.

![内置角色、主题选择题和自定义 HTML 菜单](images/panels.png)

## 先跑一个菜单

从仓库根目录执行下列 PowerShell 7 命令. 先启动桌面程序或无界面服务. 这组示例无须连接游戏, 不会发送游戏动作.

```powershell
$ErrorActionPreference = 'Stop'
$Alice = Join-Path $HOME '.alicevtb/bin/alice.cjs'
$menu = node $Alice panel '@examples/panels/toolbox.json' | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '菜单创建失败' }
$cursor = $menu.latest
node $Alice panel '@examples/panels/coach.json'
if ($LASTEXITCODE -ne 0) { throw '选择题创建失败' }
node $Alice panel '@examples/panels/progress.json'
if ($LASTEXITCODE -ne 0) { throw '菜单更新失败' }
```

[工具菜单](../examples/panels/toolbox.json) 可重复点击. [协作选择题](../examples/panels/coach.json) 选一次就关闭. [更新示例](../examples/panels/progress.json) 改写菜单中的 HTML 和强调色, 保留其余样式和按钮. 两张浮窗互不覆盖. 无界面时玩家可运行 `node $Alice panel` 读取当前内容和版本, 再用 `node $Alice choose coach hint 版本号` 选择提示.

## Agent 如何更新内容

MCP 使用 `vtb_panel`, CLI 使用 `node bin/alice.cjs panel JSON`. 两者接受相同的参数. 浮窗 ID 和按钮 ID 以英文字母开头, 可含英数字、下划线或短横线, 最多 64 个字符.

| `op` | 行为 |
| --- | --- |
| `set` | 创建或整体替换指定 `id`. 每次需提供 `title`, 默认 `kind` 为 `menu` |
| `patch` | 局部编辑已存在的浮窗. 只更新提供的字段. `theme` 合并, `buttons` 和 `blocks` 各自整体替换. 将 `html` 或 `css` 设为空串可以清除它 |
| `list` | 返回当前完整定义, 可按 `id` 筛选. CLI 省略 JSON 时默认执行此操作 |
| `remove` | 关闭指定 `id`. 任务结束优先使用此操作 |
| `clear` | 关闭全部浮窗, 会影响其他客户端创建的菜单 |

`set`、`patch` 和 `remove` 可传 `ifRevision` 检查预期版本. 所有编辑均生成新的 `revision`. 遇到 `STALE_PANEL` 先读取当前版本, 合并玩家或其他客户端已经做出的变化. `NO_PANEL` 表示编辑的目标已关闭, 不应自动重开玩家刚关闭的选择题.

下面的更新只替换文字和进度, 不用重新发送按钮或主题.

```json
{
  "op": "patch",
  "id": "coach",
  "text": "又找到了 3 份木材, 还差 2 份.",
  "blocks": [{"type":"progress","label":"已收集","value":10,"max":12}],
  "theme": {"accent":"#2260aa"}
}
```

### 组件与样式

- `kind` 可为 `choice`、`menu` 或 `card`. 前两种需要按钮. `card` 适合纯展示, 例如倒计时、下一步、任务进度或角色台词旁的资料说明.
- `title` 最多 96 个字符. `text` 是可选的引言, 最多 1800 个字符. `blocks` 最多 16 个, 支持 `heading` 和 `text` 的 `text`, `list` 的 `items`, `metric` 的 `label`、`value` 和可选的 `detail`, `progress` 的 `label`、`value` 和 `max`, 以及 `divider`.
- `buttons` 最多 12 个. 每个按钮含唯一的 `id`、`label`, 还可以有 `hint`、`disabled` 和 `style`. `style` 支持 `primary`、`normal`、`quiet` 和 `danger`. 建议用简短动词说明点击的结果.
- `theme.palette` 支持 `light`、`night`、`mint` 和 `rose`. 可以逐个覆盖 `background`、`color`、`accent`、`muted`、`button`、`buttonText`, 接受 `#RGB`、`#RRGGBB` 或 `#RRGGBBAA`.
- `theme.font` 支持 `system`、`serif` 和 `mono`. `fontSize` 为 11 到 24, `radius` 为 0 到 30, `gap` 为 2 到 24, `padding` 为 6 到 28, `width` 为 220 到 640, 尺寸使用设备无关像素. `columns` 为 1 到 4. `position` 支持 `auto`、`center` 和 `top-left`、`top-right`、`bottom-left`、`bottom-right`.
- 一个浮窗最多 32 KiB, 最多同时显示 4 个. `ttlMs` 可设为 0 到 86400000, 0 表示不自动到期. 省略 `ttlMs` 的 `patch` 保留原到期时间. 暂停、断开、切换配置或关闭服务会清理已有浮窗.

### 自定义 HTML 和 CSS

`html` 最多 12000 个字符. `css` 最多 8000 个字符. 使用标题、段落、表格、列表、强调、代码和普通容器标签, 例如 `section`、`div`、`h3`、`span`、`strong`、`ul`、`li`. 用简短的英文类名组织样式. 下面的内容可独立作为自定义卡片提交.

```json
{
  "op": "set",
  "id": "route",
  "kind": "menu",
  "title": "下一步",
  "html": "<section class=\"route\"><span>玩家目标</span><h3>先查道具图鉴</h3><button class=\"go\" data-action=\"lookup\"></button></section>",
  "css": ".route { display:grid; gap:10px; padding:16px; border-radius:14px; background:linear-gradient(125deg,#213a51,#37305f); color:#fff; } .route span { font-size:12px; color:#c3dbef; } .go { background:#9be0d5; color:#173e39; }",
  "buttons": [{"id":"lookup","label":"核对获取条件"}],
  "theme": {"palette":"night","width":320}
}
```

`button[data-action]` 只放置 `buttons` 中已声明的按钮. 文字、提示和禁用状态取自声明. 未放置的按钮依次排到正文下方. 自定义 DOM 按允许的标签与类名重新构建, 超过 400 个节点或 14 层的部分会省略. 不支持任意属性、表单、脚本、外部资源和内联 `style`.

样式只影响当前浮窗的内容区. 可以用 `.title`、`.description`、`.content`、`.custom`、`.actions`、`.action`、`.primary`、`.metric`、`.progress` 或自定义类选择元素. 支持常用字体、颜色、渐变、边框、间距、Flexbox 和 Grid 属性. 只处理前 64 条规则, 不支持 `@` 规则、资源地址、定位覆盖、脚本、跨作用域选择器或复杂选择器. 不在允许范围内的规则会被拒绝或忽略. 标题栏的关闭、折叠和拖动区域由应用保留.

## 等待玩家的选择

玩家点击只会产生 `panel_action` 事件. 事件含 `panelId`、`revision`、`buttonId`、`label` 和 `source`. `source` 为 `desktop` 或 `cli`. 有游戏连接时, `presentedObservationId` 和 `observationId` 分别描述展示和点击时的观察. 两者不同或已过期时, 先重新读取局面. 收到 `panel_closed` 表示用户关闭、窗口退出或等待到期, 不代表用户选择了某个答案.

1. 已有 `game_events` 消费游标时沿用它. 还没有时可用创建第一个浮窗返回的 `latest` 初始化. 以下命令接续本页开头的示例.

   ```powershell
   $request = @{after=$cursor; interactionsOnly=$true; waitMs=20000} | ConvertTo-Json -Compress
   $page = $request | node $Alice events - | ConvertFrom-Json
   if ($LASTEXITCODE -ne 0) { throw '等待玩家输入失败' }
   $page.events
   $cursor = $page.latest
   ```

2. 消费后只使用 `game_events.latest` 前进. `hasMore` 为真时立即取下一页. 新建或更新另一张浮窗不能替代消费事件. `truncated` 为真时重新核对当前状态, 不推断丢失的选择.
3. 核对事件所属的浮窗和版本. 玩家选择题已关闭时仍可用之前保存的选项定义解释事件. 由 Agent 决定查资料、更新计划、讲解或调整样式. 玩家点击不会直接触发脚本、游戏动作、麦克风或权限变更.

需要持续响应时, 外部 Agent 必须主动等待并处理事件. AliceVTB 不会在客户端闲置时启动推理.

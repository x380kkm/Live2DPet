# 主循环和五个工具

五个工具的全部参数, 返回值和规则, 以及手和角色要实现的接口. 只想接上来玩, 看 [接入 MCP](mcp.md).

## 三个部分

| 部分 | 目录 | 只负责 |
| --- | --- | --- |
| 手 | `adapters/maa`, `adapters/web` | 看一个窗口或网页, 找目标, 发输入. 不懂台词, 用户和 AI |
| 主循环 | `runtime/play` | 版本号, 授权, 逐步执行和核对, 用户输入, 表格, 小脚本, 五个 MCP 工具 |
| 表演 | `studio` | 台词, 字幕, 声音, 动作, AI 状态. 不影响动作的执行 |

表演失败或没有桌面窗口时, 主循环照常工作.

## 手

```js
const hands = await createHands({ window: { pid, title }, signal, awake });
```

`awake` 为真表示用户加了 `--awake`. 用不上的手可以不管.

坐标都是相对窗口客户区的 0 到 1 小数. 框为 `{ x, y, w, h }`, `x` 和 `y` 是左上角.

| 方法 | 返回 |
| --- | --- |
| `listWindows()` (模块级函数) | `[{ pid, title, site, width, height }]`, 只含可见且有标题的窗口. `site` 是网页的地址, 其他窗口没有. 网页没有进程号, `pid` 是从 1 开始的编号 |
| `open(url)` (模块级函数, 可选) | 打开一个网页, 返回和 `listWindows` 中一样的一项 |
| `view({ signal })` | `{ frame, width, height, image, items }`. `frame` 是唯一编号, `image` 是 PNG 或 JPEG, `items` 为 `[{ n, text, box, off }]`, 编号从 1 开始. `off` 表示灰色不可点, 看不出来时省略. 传入 `picture: true` 时必须带图, 其他时候 `image` 可以省略. `area` 表示只要这一处并放大, `wide` 是图片够用的宽度 |
| `locate(target, { signal })` | 在当前画面重新寻找. `{ status: 'found', box }`, `{ status: 'missing' }` 或 `{ status: 'ambiguous', boxes }` |
| `perform(action, { signal })` | `{ sent: true, on }`. `on` 是点到的东西上的文字, 看不出来时省略. 没有发出时抛出 `code: 'NOT_SENT'` 的错误, 无法判断时抛出 `code: 'UNKNOWN'` |
| `changed(region, since, { signal })` | 与 `since` 画面相比, 该区域是否有明显变化 |
| `notices()` (可选) | 刚发生过, AI 应该知道的事, 例如网页弹出的确认框已自动取消. 每件只返回一次 |
| `hold({ keys, at, by, down, button }, { signal })` (可选) | 从现在起按着这些键, 指针在这里, 按下或松开. 没有写到的保持原样. `by` 是从现在的位置再移动多少, 可以走出窗口, 用来转视角, 目前只有 Windows 窗口支持. `button` 是 `left`, `middle` 或 `right` |
| `raw(method, params, { signal })` (可选) | 直接发一条底层的输入消息, 目前只有网页支持 |
| `shapes()` (可选) | `{ t, width, height, shapes: [{ id, kind, x, y, w, h, angle }] }`, 看得见但没有文字的东西, 整个被别的图片或色块盖住的不算. `x` 和 `y` 是中心, 同一个东西编号不变 |
| `pixels(area, columns)` (可选) | `{ width, height, data }`, 一小块画面的颜色, 每点 3 个字节 |
| `release()` | 松开所有按住的键和鼠标. 可以重复调用, 100 ms 内完成 |
| `close()` | 断开. 不关闭目标窗口 |

- `box` 框住整段文字时指那段文字, 只框到一处时就是那一处, 例如图片上的一点.
- `target` 是 `{ frame, n }`, `{ frame, box }` 或 `{ text }`. 带 `frame` 时, 用当时画面里那一小块的样子和文字到当前画面中寻找, 目标移动后仍要能找到. 背景动画不能影响结果.
- `action` 是 `{ do: 'click' | 'double' | 'hover', at }`, `{ do: 'scroll', at, by }` (`by` 是屏数, 正数向下), `{ do: 'swipe', at, to 或 path, ms }`, `{ do: 'key', key, ms }` 或 `{ do: 'type', text }`. `at` 和 `to` 是 `{ x, y }`. `click`, `double` 和 `swipe` 可以带 `button: 'middle' | 'right'`, `click` 和 `key` 可以带 `answer`, 网页接着弹出框问一句话时填上它, `type` 可以带 `replace: true` 先清空.
- 点击带有 `burst` 时后面还有连点, 可以不等回执. 最后一次点击要等全部回执.
- 网页的手直接读取页面上看得见的文字, 不认字. 同一行里的名称, 数字和单位合成一段, 可以点的按钮单独成段. 用画布绘制的游戏没有这些文字, 不适用.
- 网页的画面是截下整个窗口再裁出要看的一处, 所以 AI 看得再频繁, 正在录像或直播的浏览器窗口也不会跳动. 窗口没有显示出来或网络很慢时整窗要好几秒, 才改成让浏览器只截一处, 那样窗口里的网页会短暂缩小.
- 与浏览器的连接断开后一直自动重连同一个页面. 期间看不到画面, `note` 说明已经断了多久. 只有浏览器答复没有这个页面时才算窗口关闭.
- 出错时抛出带 `code` 的错误, `code` 是大写字母和下划线. `message` 会交给用户和 AI, 用 `i18n` 里的 `t()` 取文字, 不带路径.
- 默认使用不移动系统鼠标, 不激活窗口的输入方式. 目标窗口不支持时报错说明, 不自动换成会抢鼠标的方式.
- 最近的画面至少保留 8 张, 更早的 `frame` 返回 `missing`.

## 主循环

### 版本号

`v` 从 1 开始, 只在用户输入, 停止或授权变化时加一. 游戏画面变化不改变 `v`.

- `act` 必须带 `v`. 与当前值不同则一步也不执行, 返回 `outdated: true` 和用户的新输入.
- 执行中 `v` 变化时, 立即 `release()`, 剩余步骤作废.
- 用户输入一直附在工具返回中, 直到 AI 在 `act` 或 `say` 中带上不小于它的 `v`.

### `look`

输入: `image` (`none`, `plain`, `numbered`, `grid`, 默认 `none`), `area` (只取图上的一处并放大), `frames` 和 `every` (连拍几张, 每隔多少毫秒), `wait` (0 到 110 秒, 默认 0), `until` (和 `wait` 一起用的条件, 写法同表格公式), `script: true` (和 `wait` 一起用, 专心等脚本结束, 不受快没话说了的提醒影响), `rules: true` (再取一次[游玩规则](#默认游玩规则)).

返回 `{ v, grant, window, frame, items, heard, results, ai }`. 给 AI 的 `items` 每行是一段文字, 前面是编号, 末尾的 `(灰)` 表示现在点不了. 坐标会让返回大一倍, 所以不带. 小脚本里的 `look()` 给出 `[{ n, text, at, off }]`, `at` 是中心点 `[x, y]`. `heard` 为 `[{ id, v, text, source, at }]`. `results` 是 AI 尚未看到的步骤结果.

`wait` 大于 0 时挂起, 直到用户输入, 停止, 授权变化, 小脚本结束或到时. 已有未处理的输入时立即返回. `until` 成立时提前返回 `met: true`. 到时返回 `idle: true`. 授权带 `live` 时, 角色快没话说了也会返回, 带 `quiet: true`. 至少提前 10 秒, AI 续话较慢时按它最近几次的用时提前, 最多 25 秒, 并在 `note` 里说明这一段至少要说多久. 每段话只提醒一次, 一直不续时再提醒. 这几种情况都附上正在显示的表 `board`, 和上次一样时省略. 已授权但暂时看不到画面时返回 `unseen: true` 和原因. 没有选定窗口也可以调用, 此时没有画面字段.

### `act`

输入 `{ v, frame, steps }`, 1 到 5 步. 每步:

```json
{
  "target": { "n": 7 },
  "do": "click",
  "expect": { "appear": "已领取", "within": 3000 },
  "thought": "先把奖励拿了, 后面要用",
  "say": { "before": "这个先领掉", "hit": "拿到了", "miss": "咦, 没反应" }
}
```

- `do` 是 `click`, `double`, `hover`, `scroll`, `swipe`, `key`, `type` 或 `wait`. `hover` 不写预期时, `appeared` 按远近列出新出现的文字, 用来看提示和价格.
- `swipe` 用 `path` 写出中间经过的点时不走直线. `click` 和 `key` 写 `ms` 就一直按着. `key` 可以用 `+` 连起几个一起按的键.
- `click` 可以写 `times` 连点, 上限 50. 每次点击前都检查 `v` 和授权, 每 10 次重新找一次目标. 结果中的 `clicks` 是真正发出的次数, 核对在最后做一次.
- `target` 是 `{ n }`, `{ text }` 或 `{ box }`. 同样的文字有几处时加上 `row`, 写同一行的另一段文字, 或加上 `nth`, 从上到下数, 同一行从左到右. `key`, `type` 和 `wait` 不需要目标.
- `expect` 是 `appear`, `gone` (文字) 或 `change: true` 之一, 可带 `within` 毫秒, 默认 2000, 上限 15000.
- 画面本来就有动画时, 是否有变化只看目标附近.
- `before` 只能说打算, `hit` 和 `miss` 由真实结果选择.

每步依次: 检查 `v` 和授权, 重新寻找目标, 播 `thought` 和 `before`, 再次检查 `v`, 发出动作, 核对, 播 `hit` 或 `miss`. 播放不阻塞动作.

| 结果 | 含义 | 后续步骤 |
| --- | --- | --- |
| `hit` | 看到了写明的预期 | 继续 |
| `changed` | 画面有变化, 但没写预期或与预期不符. `appeared` 列出新出现的文字, 最多 5 段 | 没写预期时继续, 否则停止 |
| `none` | 已发出, 到时没有变化 | 停止 |
| `not_sent` | 没有发出, 附 `reason`: `missing`, `ambiguous`, `outdated`, `stopped`, `no_grant`, `window_gone`, `failed`, `cancelled` | 停止 |
| `unknown` | 可能已经发出, 无法确认 | 停止 |

返回 `{ v, results, heard, frame, items }`. 只有 `hit` 可以说成功. 同一时间只执行一个 `act`, 其他请求返回 `busy: true`.

### `script`

可选. 主控时 AI 可以自己写 JavaScript 代替重复的 `act`, 也用它补上缺少的能力. 它在本机连续操作, AI 同时可以说话或想下一步.

输入 `{ v, name, code, args, seconds }`, `seconds` 默认 120, 上限 600. 只写用过的 `name` 就按原来的代码和时长再启动一次. 立即返回. 之后各工具的返回带有 `script: { name, state, seconds, steps, log, missed, value, error, reason }`, 结束状态只报告一次. `missed` 是最近 3 个没有成功的步骤. `{ v, stop: true }` 结束正在运行的脚本.

- 代码里只有 `look()`, `act()`, `say()`, `table()`, `calc()`, `until()`, `sleep()`, `log()` 和 `number()`, 以及下面几个实时的. `act` 与工具相同, 每一步同样检查授权, 重新找目标并核对结果.
- 开车, 接东西这类操作要一边看一边改, 等不了逐步核对. `keys()` 和 `mouse()` 一直保持到脚本改动它或结束, `shapes()` 给出没有文字的东西的位置和角度, `pixels()` 取颜色并找出颜色相近的一块块, `now()` 计时. 它们只检查授权, 不核对结果. 脚本以任何方式结束时, 按着的键和鼠标立即松开. 浏览器和脚本在同一台空闲的电脑上时, 看一眼约 1 毫秒, 取颜色约 50 毫秒.
- `shot()` 拍下某一刻, 最多 9 张, 脚本结束后随下一次返回拼成一张图, `shots` 是它们的名字. `args` 是启动时传的数据, 重新启动时可以换. `log` 的每一行只返回一次, 一次最多 40 行.
- 只有用户授权时写了 `--scripts` 才能运行. AI 不能自己打开.
- 脚本绑定启动时的 `v`, 授权和窗口. 用户说话, 停止, 收回授权, 到时, 新的 `act` 或 `script`, 以及 AI 离线都会立即结束它.
- 脚本运行不算 AI 在线. AI 动过手或开过口以后, 超过 120 秒没有动静就收回授权. 只看过画面时可能还在准备, 不收回.
- 脚本在单独的线程里运行, 拿不到文件, 网络, 模块和计时器, 没有 `await` 的死循环会被掐断. 这用来约束正常的程序, 不能当作抵御恶意代码的安全边界.
- 起了名字的脚本都是工具. 只写名字就再启动一次, 别的脚本用 `await run(名字, 数据)` 调用它并得到返回值. 它们和表格存在同一个文件夹的 `scripts.json`, 最多 100 个, 满了先去掉最久没有启动也没有被别的脚本调用的. 下次玩同一个游戏时随规则一起列出名字.
- 现成的函数拼不出来的动作, 网页里可以用 `raw(方法, 参数)` 直接发浏览器的输入消息, 例如多点触摸和缩放. 只限输入, 不能执行网页里的代码, 也不能读网页的内部状态. 脚本结束时按着的会松开.

### `table`

AI 用来记账和定计划的表格, 让思考过程看得见. 不需要授权, 也不影响 `v`.

- 写法和 Excel 一样. 第 1 行是列名, 数据从第 2 行开始, `=` 开头是公式, `计划!B2` 引用别的表. 支持四则运算, 比较, `&` 和常用函数, 例如 `IF`, `SUM`, `MIN`, `ROUND`, `RANK`, `INDEX`, `MATCH`, `IFERROR`. 出错时显示 `#N/A` 这类结果.
- `SCREEN(名字, 第几个)` 是画面上这个名字后面的数字, 看不见时用最后一次看到的. 后面没有数字时是 `#N/A`, 不会借用右边另一个名字的数字. `RATE(名字)` 是它每秒的变化, 取最近两分钟的中位数, 不受突然的花费影响. `TIME()` 是开始后的秒数.
- 写入带公式的表时返回整张算好的结果, 没有公式时只返回新加的行.
- 引用画面的表会自己更新. 没有人看窗口时, 主循环最多每 4 秒看一次, 看一次很慢的窗口会看得更少.
- `record` 把公式的当前结果记成一行, 之后不再变化. 加上 `every` 就定时自动记录, 只保留最近 40 行.
- 同时只显示一张. 桌面用浮窗显示在角色旁边, 变化的格子会突出. 用户关掉后不再自动弹出, 直到 AI 换一张.
- 最多 8 张, 每张最多 10 列 40 行. 存放在 `games/<窗口标题>/`, 网页按地址存放. `tables.json` 是原始内容, 每张表另有一个可以用 Excel 打开的 CSV. 下次玩同一个游戏时接着用.

### `say`

输入 `{ v?, text, speech?, emotion?, motion?, thought?, reply? }`. `speech` 是与字幕不同的朗读文字. `thought: true` 只显示不出声. `reply` 是所回答的 `heard` 编号.

连着说几句时用 `lines` 代替 `text`, 最多 8 句, 例如一个段子或一段解说. 每句有自己的 `text`, `speech`, `emotion`, `motion`, 以及说之前停几秒的 `pause`, 默认 0.3.

- 角色名和人设写在 `say` 的工具说明里, 由用户在 [角色设置](avatar.md) 中决定. 修改后重新连接的客户端才会看到.
- 配音和字幕语言不同时 (VOICEVOX 只说日语, 而界面是中文或英文), 说明会要求每句同时写 `text` 和 `speech`. 没写 `speech` 的台词只有字幕, 返回的 `note` 会提醒.
- 各工具的返回带有 `speaking`, 是角色还要说几秒. AI 据此安排下一句. 不到 2 秒时省略, 录实况时总是带上.

### 语言

工具说明, 规则, 提示和报错都用设置里的 `uiLanguage` (`zh`, `en`, `ja`). 中途更换时, 下一次 `look` 带上新语言的规则, `language` 说明台词该用哪种语言. 工具说明由客户端保存, 重新连接后才会变.

### 默认游玩规则

[rules.md](../runtime/play/rules.md), [rules.en.md](../runtime/play/rules.en.md) 和 [rules.ja.md](../runtime/play/rules.ja.md) 是交给 AI 的一套通用玩法, 不针对某一款游戏: 学会新游戏, 每一轮怎么做, 怎么省 token, 怎么说话. `# 录实况`, `# Recording a show` 或 `# 実況を録る` 以下的部分只在授权带 `live` 时给出.

- 用户选定窗口后, AI 第一次 `look` 立即返回, 带 `rules`. 每次授权和每个新连接的客户端各给一次, 不重复占用上下文.
- 用户可以关掉, 也可以改用自己的 `rules.md`, 命令见 [命令行](cli.md#玩游戏). 选择存放在 `preferences.json`. 最多交出 8000 字.
- 中途更换时, 下一次 `look` 带上新的规则, 或说明已经关掉.
- 授权, 核对结果和用户优先这些边界由工具保证, 与规则无关.

### 用户一侧

只走本机管理通道和 CLI, MCP 不能调用:

| 命令 | 作用 |
| --- | --- |
| `alice open <网址>` | 在给 AI 的浏览器里打开网页 |
| `alice windows` | 列出窗口 |
| `alice play <pid> --minutes 30` | 选定窗口并授权主控, 到时收回. `--watch` 只看不动, `--scripts` 允许 AI 运行小脚本, `--live` 表示正在录实况或直播, 快冷场时提醒 AI. `--awake` 让游戏以为自己还在前台 |
| `alice tell <文字>` | 对 AI 说话 |
| `alice stop` | 立即停手并静音, 保留授权. 用户再次说话之前, `act` 一律返回 `not_sent` 和 `stopped` |
| `alice release` | 收回授权 |
| `alice look --wait` | 供 AI 在后台运行. 一直等到有用户输入才输出一行 JSON 并退出 |

服务重启后没有授权. AI 离线时收回授权.

### AI 状态

| 状态 | 条件 |
| --- | --- |
| `listening` | 有挂起的 `look` 或 `alice look --wait` |
| `acting` | 正在执行 `act`, 或 AI 在线时有小脚本在运行 |
| `thinking` | 最近 120 秒内有过调用, 且不属于以上两种 |
| `offline` | 其他情况 |

## 表演

主循环通过 `presentation` 通知桌面, 缺少某个方法时跳过. 这些方法都立即返回, 不抛出错误.

| 方法 | 含义 |
| --- | --- |
| `prepare(cues)` | 提前合成 `[{ id, cue }]` |
| `perform({ id, kind, cue, talk?, pause? })` | 播放. `kind` 为 `reply`, `hit`, `miss`, `before`, `say` 或 `thought`. `talk` 相同的几句是一段话, `pause` 是说之前停几秒 |
| `discard(ids)` | 丢弃不会用到的预备台词 |
| `heard({ text })` | 用户刚说完话, 0.3 秒内给出可见的应声 |
| `ai(state)` | AI 状态变化 |
| `stop()` | 100 ms 内静音并清空队列 |
| `board(table)` | 显示中的表有变化. `table` 为 `null` 时收起 |
| `program(view)` | 脚本开始, 有新日志或结束. `view` 有 `id`, `name`, `code`, `args`, `state`, `log`, `error`, `value`, `line` 是出错的那一行, `live` 表示有观众在看. 桌面程序只在录实况时用浮窗显示代码和输出 |
| `input(state)` | 手上的动作有变化. `move` 是最近用的一组方向键 (`wasd` 或 `arrows`), `keys` 是这个游戏用过的其他键, `down` 是正在按的键和 `click`, `drag`, `scroll`, `type`. 收回窗口时为 `null` |

`cue` 为 `{ text, speech?, emotion?, motion? }`.

- 已经出声的台词会说完, 只有 `reply` 能打断它. 排队的按 `reply`, `hit` 和 `miss`, `before`, `say` 的顺序播放.
- 还没出声的 `before`, `hit` 和 `miss` 会被同级或更高级的新台词取代. 排队的 `say` 最多保留两段.
- 一段话按顺序说完, 中间可以插进操作的结果. 只有 `reply` 会让剩下的作废.
- `emotion` 也影响 VOICEVOX 的语速, 音高和语调. 只看 AI 明写的 `emotion`, 自动补的表情不影响声音.
- `thought` 用不出声的小气泡显示, 不占用语音队列.
- 找不到 `motion` 时使用 `emotion` 的参数表情.

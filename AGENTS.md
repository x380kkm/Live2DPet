# 给改代码的 agent

AliceVTB 是一个本机 MCP. 它给外部 AI 提供手 (看和操作一个窗口) 和表演 (桌面角色说话). 自己不含模型, 不做决定.

只是想用它来玩, 读 [接入 MCP](docs/mcp.md), 不用读这里.

## 命令

```powershell
npm ci                   # 安装
npx install-electron     # 下载 Electron, 不运行时第一次 npm start 会下载
npm start                # 桌面角色和服务
npm run service          # 只要服务, 没有角色, 事件一行一条 JSON 写到标准输出
npm test                 # 单元测试, 约两分钟
npm run test:studio      # 隐藏窗口里的桌面测试, 不出声
npm run test:hands       # 操作 Windows 窗口, 打开一个屏幕外的测试窗口
npm run build            # 生成 dist/AliceVTB.exe
npm run test:portable    # 检查打包好的程序
```

开发时用单独的数据目录, 先运行 `$env:ALICEVTB_HOME = "$PWD/.local/home"`. 这样不动用户的设置, 也能和用户正在用的那个同时开. `.local` 不进 git.

## 结构

```text
bin/alice-mcp.cjs     stdio 连接器, 把请求转给正在运行的服务. 只用 Node 自带的模块
bin/alice.cjs         命令行, 用户的一侧
i18n/locales.js       中英日三种语言的全部文字
runtime/service.js    装配: 传输, 工具, 主循环, 角色
runtime/transport/    本机 HTTP 和两份凭据. /mcp 给 AI, /control 给用户
runtime/play/         主循环和五个工具
studio/               Electron: 桌宠, 气泡, 浮窗, 台词的先后
adapters/web/         网页的手, 走浏览器调试协议
adapters/maa/         Windows 窗口的手, 用 MaaFramework 截图和识别文字, 输入由 messages.js 发
```

`runtime/play` 里面:

| 文件 | 负责 |
| --- | --- |
| `loop.js` | 授权, 版本号, 用户的话, 五个工具各一个同名方法 |
| `steps.js` | `act` 的一步: 找目标, 动手, 核对结果 |
| `schema.js`, `tools.js` | 工具的参数, 交给 AI 的说明 |
| `script.js`, `script-worker.js` | AI 自己写的程序, 在单独的线程里运行 |
| `tables.js`, `formula.js`, `readings.js` | 表格, 公式, 画面上的数字 |
| `rules.md`, `rules.en.md`, `rules.ja.md` | 默认游玩规则 |

`runtime/` 其余的文件由两套工具共用, 或者属于[旧工具](docs/classic.md). `adapters/bridge`, `mcp`, `ugm`, `manual` 和 `profiles/` 只有旧工具用, 但每次启动都会加载, 不能删.

一次操作的顺序: AI 调用 `act` → `loop.js` 核对版本号和授权 → `steps.js` 逐步执行 → `adapters` 发出输入 → 再看一眼画面核对 → 通过 `presentation` 告诉桌面该说哪一句.

## 加东西

**一种新的手**, 例如安卓模拟器或某个引擎的 Mod:

1. 写一个 `adapters/<名字>/index.js`, 导出 `listWindows()` 和 `createHands({ window, signal })`. 必须有的方法是 `view`, `locate`, `perform`, `changed`, `release`, `close`, 含义见 [play-loop.md](docs/play-loop.md#手). `tests/fixtures/play.js` 里的 `fakeWindow` 是最小的例子.
2. 在 `runtime/play/index.js` 的 `installed` 里接上: 列进 `listWindows`, 并按 `window.pid` 分给对应的 `createHands`.
3. `hold`, `shapes`, `pixels` 和 `raw` 是可选的. 没有时脚本里对应的函数会抛出写明原因的错误.

**一个新的 MCP 工具**:

1. `schema.js` 的 `inputs` 加参数, `tools.js` 的 `descriptions` 加说明. 说明写给 AI 看, 越短越好.
2. `loop.js` 的 `PlayLoop` 加同名方法 `(input, signal)`, 用 `this.reply({...})` 返回, 这样会带上版本号和用户的话.
3. 工具名的清单在 `tests/play-service.test.js`, `tests/studio/performance.cjs`, `tests/studio/claude.cjs` 和 `scripts/check-portable.cjs`, 一起改.

**脚本里的一个新函数**: `script-worker.js` 里给出函数, `loop.js` 的 `launch` 里实现同名的 `calls`, 再写进 `script` 工具的说明.

**一个角色**: 不用改代码, 见 [角色与模型](docs/avatar.md).

**一个语音引擎**: 仿照 `runtime/speech/voicevox.js` 写 `listVoices` 和 `synthesize`, 在 `runtime/speech/index.js` 的 `engine` 里登记, 再加进 `runtime/library.js` 的 `provider` 和 `studio/index.html` 的选项.

**玩法**: 改 `runtime/play/rules.md` 和另外两种语言的两份. 每份最多 8000 字, `# 录实况` 以下的部分只在用户加了 `--live` 时给出.

**一段文字**: 用户和 AI 能看到的文字都在 `i18n/locales.js`, 三种语言各写一条.

- 程序里用 `t('键')`, 值依次填进 `{0}`, `{1}`. 页面里给元素写 `data-i18n`, 属性写 `data-i18n-title`, `data-i18n-label` 和 `data-i18n-ph`, 脚本用 `aliceText.t()`.
- 命令行用自己的 `bin/alice-texts.cjs`.
- `tests/i18n.test.js` 会指出漏写的语言, 对不上的 `{0}` 和没有用到的键. 工具说明每条不超过 2048 个字符, `ai.instructions` 不超过 512 个, 更长的会被客户端截掉.
- 只给开发者看的错误直接写英文. 旧工具不翻译.

**一种语言**: 在上面两个文件里各加一整块, 再写 `runtime/play/rules.<语言>.md`, 并把其中的 "录实况" 标题加进 `rules.js` 的 `SHOW`. 语言的选单会自己多出一项.

## 不能破坏的

- 授权只走 `/control`. MCP 里不能有任何办法得到授权, 延长时间或取消停止.
- 没有看到预期就不能报告 `hit`. 输入可能已经送出时报告 `unknown`, 不自动重发.
- 用户说话, 停止和收回授权在同一个 tick 里让旧计划作废, 并松开所有按键.
- 角色出错不影响操作. `presentation` 的每个方法都可以缺, 都立即返回.
- `bin/` 里的 `alice-mcp.cjs`, `alice.cjs`, `alice-client.cjs` 和 `alice-texts.cjs` 会复制到用户目录单独运行, 不能引用仓库里的其他文件和 npm 包.
- 标准输出留给协议. 日志写到标准错误.
- 交给 AI 的错误只写原因, 不带本机路径和凭据.

## 约定

- JavaScript, CommonJS, 4 个空格缩进, 单引号. 没有构建步骤, 不加 TypeScript 和格式化工具.
- 注释只写约束, 单位和为什么这样做. 沿用所在文件的语言. 中文用半角标点, 与字母和数字之间留一个空格.
- 改了行为就补一条测试, 测试的名字写成一句结论.
- 需要窗口的测试一律隐藏并静音, 不抢焦点, 不移动真实的鼠标.
- 不提交别人的立绘, 模型, 语音, 游戏素材和存档, 也不提交本机路径和凭据. Live2D 的组件不能放进仓库和安装包, 由用户自己安装.

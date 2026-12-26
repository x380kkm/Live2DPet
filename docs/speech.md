# 本机语音

外部 AI 提交面向观众的台词. AliceVTB 按原文合成, 不做翻译或续写. 字幕独立于音频, 合成失败时仍可显示. 语音模块只返回 WAV, 不直接使用扬声器.

## 谁先说

台词按优先级播放, 从高到低为回答用户, 动作结果, 准备动手和讲解. 已经出声的那句会说完, 只有回答用户能打断它.

- 结果出来后, 还没说出口的 "准备动手" 直接作废. 等得太久的台词也不再播放: 准备动手 1.5 秒, 成功 4 秒, 失败 12 秒, 讲解 15 秒. 讲解最多排两句.
- 成功和失败的台词在动手前依次合成好, 只播放真实结果对应的那一句. 播放前换了声音或语速时重新合成.
- 引擎太久没有给出声音就只显示字幕并结束这句, 不耽误后面的台词. 准备动手和成功等 8 秒, 失败 12 秒, 讲解和回答 15 秒. 很短的台词说完后, 字幕会多留一会儿.
- 想法不出声, 不影响正在说的话. 停止会在 0.1 秒内静音, 并清空等待和预备的台词.

原有的解说事件和设置页的试播仍按顺序播放, 最多等待三句.

## Windows 语音输入

收音默认关闭, 角色设置中没有麦克风开关. 用 `node bin/alice.cjs mic once` 听一句后停止, 用 `mic start` 连续收音, 用 `mic stop` 立即停止. `mic status` 查看状态. 可以加 `--language zh-CN` 或通过 `avatar set` 指定 `inputLanguage`, 没改过时跟着界面语言. 角色播报时释放收音设备并丢弃未完成的句子, 播报结束后只恢复用户仍然开启的会话.

若玩家希望 Agent 控制收音时机, 由玩家用 `mic allow` 授予本次服务运行期间的权限, 或在启动时使用 `--allow-mic`. 这两者都不会立刻打开设备. 只有[旧工具](classic.md)的 `voice_input` 会用到它. `mic deny` 收回权限并停止收音. 退出后不保留授权.

输入依赖 Windows `System.Speech` 和本机已安装的对应语言识别器, 例如 `zh-CN`. 能播放中文语音不一定代表已经安装中文识别器. 若缺少组件、设备不可用或系统禁止使用麦克风, 可改用文字输入. 不会自动安装语言包或调用在线识别服务.

语音输入模块不写录音文件, 返回单句文本和 0 到 1 的识别置信度. 识别文本可能存在错字, 它属于外部输入, 不直接触发游戏操作. 接入的 AI 客户端能读取提交的文本, 其处理方式由该客户端决定.

## Windows 播报

默认使用 Windows 的 `System.Speech`. 机器已装对应语言的语音包时可以离线工作, 不需要下载引擎. 未指定声音时先找和界面语言地区相同的, 再找语言相同的, 都没有就用第一个已安装的. 设置窗口会提示没有对应语言的语音. 机器缺少相应语言时, 可以在 Windows 的语音设置里自行添加. 选择其他语言的声音可能生成空音频.

模块优先使用 `Program Files\PowerShell\7` 中带 `System.Speech.dll` 的 PowerShell 7, 也支持系统自带的 Windows PowerShell 5.1. 两者列出的声音可能不同. 只有准备说话时才启动无窗口的辅助进程. 冷启动需要一秒以上, 所以 AI 一开始活动或用户说了话就提前启动它. 连续台词复用同一进程, 空闲 90 秒后退出. 台词通过标准输入传递, 不进入命令行或脚本. 系统语音在句尾附带的长静音会被裁掉.

## VOICEVOX 日语

已有 [VOICEVOX Engine](https://github.com/VOICEVOX/voicevox_engine) 时, 只需在本机 `127.0.0.1:50021` 启动它. 使用其他系统时也可以自行安装兼容的本机引擎. AliceVTB 不连接其他语音服务器, 不跟随 HTTP 重定向. 引擎的本机访问日志可能包含日语原文.

Windows 源码版可在项目根目录运行下面的 PowerShell 7 命令. 首次下载官方 CPU 版 0.26.2, 约 1.9 GB, 解压过程中建议预留 5 GB. 脚本校验 SHA-256, 将文件放入 `.local/speech/`, 不加入应用安装包. 之后重复运行只启动已有引擎. `Ctrl+C` 停止服务. 去掉 `-Run` 只准备文件.

```powershell
pwsh -File scripts/setup-speech.ps1 -Run
```

默认日语样式 ID 为 `3`, 即 `ずんだもん (ノーマル)`. 使用其音频时标注 `VOICEVOX:ずんだもん`. 选其他声音时按实际角色署名, 发布前核对 [VOICEVOX 使用条款](https://voicevox.hiroshiba.jp/term/) 及对应声音库条款.

VOICEVOX 只会读日语. 界面是中文或英文时, 台词没有日语的 `speech` 就只显示字幕, 不会拿别的语言去朗读. 界面是日语时字幕和声音是同一句话, 不用另写 `speech`.

台词写了 `emotion` 时, 语速, 音高和语调随之变化, 数值在 `runtime/speech/voicevox.js` 的 `moods` 中. 没写时沿用引擎给出的默认值.

## 调试

在仓库根目录的 Node.js REPL 中可以列出当前声音并生成一段 WAV 到内存.

```js
const { listVoices, synthesize } = require('./runtime/speech')
await listVoices()
const wav = await synthesize('前面还有分岔路, 先打开地图看看.', { rate: 1.1 })
wav.length
await listVoices({ provider: 'voicevox' })
```

`provider` 支持 `system` 和 `voicevox`. `voice` 使用 `listVoices()` 返回的字符串 `id`, 留空自动选择. `rate` 接受 0.5 到 2, 默认 1. Windows 将倍率近似换算成整数语速档位. 单条文本上限 500 个 UTF-16 代码单元, 建议每次只给一句短评.

两个函数都接受 `signal` 用于取消. 枚举最多等待 8 秒, 合成最多等待 30 秒. 取消会终止相应的 Windows 辅助进程或中断本机 HTTP 请求, VOICEVOX 可能仍在引擎内完成已收到的合成. 角色的台词不使用这种取消, 已经开始的合成会做完并丢弃结果, 这样辅助进程不必重新启动. 空 WAV、损坏的结果、声音不可用和超时均返回错误, 不换用在线声音.

验证输入时, 可将上一段代码生成的 `wav` 直接传给离线识别器. `transcribeWav` 接受不大于 4 MiB 的单句 WAV Buffer, 无识别结果时返回 `null`. 文件识别路径不会访问麦克风.

```js
const { transcribeWav } = require('./runtime/listen')
await transcribeWav(wav, { language: 'zh-CN' })
```

`node --test tests/listen.test.js` 使用模拟事件测试收音控制, 在具备简体中文合成和识别组件的 Windows 上另用合成 WAV 做离线识别测试. 不会打开麦克风或播放声音.

`node --test tests/performance.test.js` 用假的引擎检查优先级, 打断, 预备和停止. 默认语音合成测试覆盖本机系统合成和 VOICEVOX 接口契约. 若要加入真实日语合成, 在本机引擎启动后从另一个终端执行以下命令. 测试不会播放声音.

```powershell
$env:ALICE_TEST_VOICEVOX = '1'
node --test tests/speech.test.js
```

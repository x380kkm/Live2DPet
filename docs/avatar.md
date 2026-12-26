# 角色与模型

首次打开会显示内置的原创矢量角色. 它带有眨眼, 呼吸, 表情和口型, 不需要网络或模型文件. 自己的 Live2D 模型加载失败时, 桌宠会保留这个角色, 字幕和解说可以继续使用.

## 角色设置

![角色设置窗口](images/settings.png)

点击桌宠或托盘图标打开设置. 在形象旁编辑角色名, 在人设中写明性格, 说话语气和称呼. 窗口还可以调整尺寸, 背景, 目光跟随, 字幕气泡和声音. 标题栏右边换语言, 选了立即生效. 点击 "保存设置" 或按 `Ctrl+S` 应用修改. 点击 "收起到托盘" 或按 `Esc` 可收起设置窗, 桌宠仍可继续显示.

语音可选系统语音, 本机 VOICEVOX 或静音. 语音引擎暂时不可用时, 启动它后点击 "重试". 输入试播台词或留空使用示例. "试播" 会保存当前设置并在桌宠隐藏时重新显示它. 播报时再次点击可停止. 静音时也可通过开启字幕气泡预览台词.

## 现成的角色

[characters](../characters) 中的设定可以直接应用, 包含角色名, 人设和配套的声音. 立绘要自己下载, 再转换成 [PNGTuber](#使用图片做的角色). 名字和人设有中, 英, 日三种, 跟着界面语言换. 自己写设定时, 其他语言的 `character` 和 `persona` 放在 `i18n` 里, 没有就一直用原来的.

| 设定 | 声音 | 立绘 | 作品中的署名 |
| --- | --- | --- | --- |
| `tsumugi.json` 春日部つむぎ | [本机 VOICEVOX](speech.md#voicevox-日语), 样式 `8` | 坂本アヒル的 [春日部つむぎ立ち絵素材 3.0](https://tachie.net/w/z7PAuEP0Pi), 免费 | `VOICEVOX:春日部つむぎ`. 立绘的署名随意 |

从下载页取得 ZIP 并解压, 然后在源码目录运行. `D:\素材\春日部.psd` 换成实际路径.

```powershell
node scripts/build-pngtuber.cjs "D:\素材\春日部.psd" characters/tsumugi.psd.json .local/avatar/tsumugi
node bin/alice.cjs avatar set "@characters/tsumugi.json"
node bin/alice.cjs avatar set '{"modelFile":".local/avatar/tsumugi/tsumugi.pngtuber.json"}'
```

春日部つむぎ的年龄, 称呼和性格取自 [VOICEVOX 的角色页](https://voicevox.hiroshiba.jp/dormitory/kasukabe_tsumugi/). 立绘不能再分发, 所以仓库只包含部件的对应关系. 发布作品前请查看下载页和 [角色官网](https://tsumugi-official.studio.site/rule) 的规则, 二次创作限于个人和非营利, 并且不能让人误以为是官方内容.

## 操作桌宠

桌宠初次显示在主屏工作区右下角. 按住角色可拖到其他显示器. 鼠标移到角色上时, 右下角显示缩小, 放大, 设置和隐藏按钮. 滚轮也能调整尺寸. 右键菜单提供 200, 300, 400 和 500 四档大小, 可以将桌宠移回主屏. 隐藏只关闭桌宠和气泡窗口.

透明背景下只有画出来的部分接收鼠标, 其余位置的点击直接落到下面的窗口. 绿幕和深蓝背景的整个窗口都接收鼠标.

开启鼠标跟随后, 角色会转头看向指针. 指针在桌宠之外时, 桌宠页面只接收归一化后的方向. 点击角色打开表现设置, 拖动和缩放均不触发游戏动作. 

启用字幕时, 角色的话和想法显示在两种气泡里. 鼠标点击可以穿过它们, 靠近屏幕边缘时会换到有空间的一侧. 如果需要在录制中同时展示, 请注意桌宠和两种气泡是三个单独的窗口. 窗口背景可用透明, 绿幕或深蓝.

| 气泡 | 样子 | 用途 |
| --- | --- | --- |
| 说话 | 原桌宠的粉色花边框, 在头顶 | 说出口的话和公开目标. 根据实际字宽自动翻页, 有声音时按语音长度翻 |
| 想法 | 淡紫色圆角小框, 带两个小圆点, 在头侧 | 不出声的思路. 可以和说话气泡同时出现 |

## 玩游戏时的表现

角色用姿态和头边的小标记表现 AI 的状态.

| 状态 | 表现 |
| --- | --- |
| 在听 | 耳机灯起伏, 头边有声波 |
| 在想 | 抬眼看向一侧, 头边冒出省略号. 有想法气泡时省略号收起 |
| 在操作 | 拿起手柄, 看向游戏或正要点的位置 |
| 不在线 | 闭眼打盹. 说话时会睁眼 |

- 用户说完话, 角色马上点头并应一声 "嗯!". AI 不在线时改为说明 "AI 不在线", 不代替它回答.
- 台词没有指定表情和动作时, 准备动手显得专注, 成功会高兴, 失败会疑惑或失望.

### 按键显示

在设置中打开 "按键显示" 后, 角色脚下会列出 AI 正在用的键和鼠标, 按下时变亮. 默认关闭, 也可以用 `alice avatar set '{"inputs":true}'` 切换.

- 只列出这个游戏用到的键. 用过 WASD 或方向键中的一个就显示整组, 另外最多显示 6 个最近用的键. 换了游戏重新开始.
- 打字只显示 "打字", 不显示打了什么.

## 使用图片做的角色

PNGTuber 由一组 PNG 部件组成, 用 `.pngtuber.json` 说明怎么拼. 嘴型跟随音量切换, 眼睛会眨并跟随视线, 手和表情随台词变化. 在角色设置中点击 "选择模型" 打开这个文件.

PSDTool 格式的立绘 (可以切换图层的 PSD) 能直接转换. 先写一份部件配方, 例如 [tsumugi.psd.json](../characters/tsumugi.psd.json), 再运行 `scripts/build-pngtuber.cjs`. 只支持 8 位 RGB, 混合模式可以是普通, 正片叠底和线性减淡, 后两种只影响同一个部件里下面的图层. 图层名不写开头的 `!` 和 `*`.

| 字段 | 含义 |
| --- | --- |
| `layers` | 从后到前的图层 |
| `parts` | 每层可用的部件. 配方中写 PSD 的图层名, 清单中写 `file`, `x`, `y` |
| `view` | 显示画布的哪一块, 通常是上半身. 底边固定在窗口底部 |
| `rest` | 平时每层用哪个部件. 不写的图层不显示 |
| `faces` | `neutral`, `happy`, `focused`, `surprised`, `sad` 各自替换的部件. `mouth` 可以写成一组, 从闭到开, 按音量选 |
| `states` | AI 在 `thinking`, `listening`, `acting`, `offline` 时替换的部件, 说话时不用 |
| `poses` | 手势和特别的表情, 名字会告诉 AI, 供台词的 `motion` 使用. 与 `nod`, `cheer` 等同名时一起做 |
| `moves` | 做某个 `poses` 时附带的简单动作, 例如 `"shock": "startle"` |
| `gaze` | 不同视线方向用哪种 `eyes`. `x` 向右, `y` 向下, 从 -1 到 1 |
| `blink` | 闭眼的部件, 以及哪些 `eyes` 会眨 |
| `sway` | 会摆动的图层, 例如马尾: 支点, 角度和周期 |

## 使用 Live2D 模型

Live2D 的组件有自己的条款, 本项目不附带, 要自己安装一次. 第一条命令列出条款的网址. 看过并同意后运行第二条, 会从 Live2D 官网和 npm 的镜像下载两个文件, 共 0.3 MB, 放进 `~/.alicevtb/live2d`. AI 可以把命令写给你, 条款要你自己看过再决定.

```powershell
node bin/alice.cjs live2d
node bin/alice.cjs live2d accept
```

然后在角色设置中点击 "选择模型", 打开本机的 `.model3.json`. 选择后立即应用, 也可点击 "恢复内置" 切换回来. 请保留导出时的目录结构, 包括 `.moc3`, 纹理, 物理和动作文件. 选择前确认模型允许用于预期的录制和直播场景.

- 渲染用 Cubism Core 和 `pixi-live2d-display` 0.4.0. 还没有安装时, 选择 Live2D 模型会退回内置角色并给出说明.
- 仅支持当前模型目录内的相对文件路径. 外部地址, 绝对路径, 父目录跳转, 反斜杠和 URL 转义路径会被拒绝. 文件名中的空格和中文直接保留.
- 优先按模型 `Groups` 中的 `LipSync` 列表驱动口型, 缺省时使用 `ParamMouthOpenY`. 表情映射到常见的眉毛, 嘴角, 眼睛, 脸颊和头部角度参数. 未定义的参数会被跳过. 动作附带的声音不会与解说叠加.
- 台词的 `motion` 可以是模型的动作组名, `组名:序号`, 动作文件名或表情名, 不区分大小写. 清单没有登记动作或表情时, 自动使用模型目录和下一级目录里的 `.motion3.json` 与 `.exp3.json`. 只在内存中补全清单, 不改写模型文件.
- 所有角色都支持 `nod`, `shake`, `tilt`, `cheer`, `startle` 和 `droop` 六种简单动作. 模型有同名动作时用模型自己的. 都找不到时只使用 `emotion`.
- 模型带有 `Smile`, `开心` 这类常见名称的表情文件时, 对应的 `emotion` 使用该文件, 其他情况使用参数表情.
- 透明画布随容器尺寸自动调整. 全身模型优先展示头部和上身. OBS 可以单独采集桌宠窗口.

## 下载技术验证样本

在源码目录使用 Node.js 22.13 或以上版本执行以下命令.

```powershell
npm run avatar:sample
```

脚本从 [Live2D 官方 CubismWebSamples 固定版本](https://github.com/Live2D/CubismWebSamples/tree/b1de66b0b1f1cb881d95fb6158622aeb6a2827bd/Samples/Resources/Hiyori) 下载 Hiyori Momose 的 18 个文件, 合计约 4.7 MiB. 完成后在角色设置中选择 `.local/avatar/Hiyori/Hiyori.model3.json`. 脚本核对文件长度和 SHA-256, 重复运行只补齐缺失文件. 已有同名文件的内容不一致时停止并保留它.

样本不随仓库或便携包分发. Hiyori Momose 的角色设计不可改动. 使用前请查看 [官方样本许可说明](https://github.com/Live2D/CubismWebSamples/blob/b1de66b0b1f1cb881d95fb6158622aeb6a2827bd/LICENSE.md), [免费素材许可协议](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) 和 [样本数据使用条款](https://www.live2d.com/eula/live2d-sample-model-terms_en.html). 录制或发布使用样本的作品时, 请按条款中 Copyright Notice 一节标注版权. 直播简介等有足够空间的位置使用官方长版声明. 仅在没有简介位置等难以注明长版时使用官方短版.

> This content uses sample data owned and copyrighted by Live2D Inc.

## 舞台接口

页面按顺序引入 `i18n/locales.js`, `studio/i18n.js`, `libs/pixi.min.js`, `studio/avatar/pixi-safe.js`, `studio/avatar/acting.js`, `studio/avatar/puppet.js`, `studio/avatar/avatar.js`, 再加载 `studio/avatar/avatar.css`. 容器需要明确的宽和高. `pixi-safe.js` 来自 [@pixi/unsafe-eval 7.4.3](https://www.npmjs.com/package/@pixi/unsafe-eval/v/7.4.3), 使用包内 `dist/unsafe-eval.min.js` 并附带其 MIT 许可. 它让 Pixi 在不允许动态编译 JavaScript 的页面中运行.

```js
const avatar = new AliceAvatar(document.querySelector('#avatar'));
const result = await avatar.load(null);
avatar.cue({ emotion: 'focused', motion: 'nod' });
avatar.pose('thinking');
avatar.look(-0.4, 0.1);
avatar.setMouth(0.65);
avatar.setMouth(0);
avatar.destroy();
```

`load(null)` 使用内置角色. 加载模型时由桌面主进程为用户选择的文件生成 `alice-model://current/<文件名>` 地址. `load` 返回 `{ type: 'live2d' }`, `{ type: 'pngtuber' }` 或 `{ type: 'fallback', error?: string }`. 支持 `neutral`, `happy`, `focused`, `surprised` 和 `sad` 五种表情. `pose` 接受 `listening`, `thinking`, `acting` 和 `offline`, 其他值恢复平常姿态. 口型值限制在 0 至 1. `look(x, y)` 在两轴上使用 -1 至 1 的屏幕方向, 向右和向下为正. `solidAt(x, y)` 判断页面上的一点是否画有角色. 调用 `destroy()` 释放绘制和尺寸监听资源.

动作和四种状态的姿态在 `studio/avatar/acting.js` 中用头部角度描述, 内置角色和 Live2D 共用. 台词的优先级和预备由 `studio/director.js` 处理, 见 [语音](speech.md).

主进程通过 `presentation` 接收 [主循环](play-loop.md#表演) 的通知. 除约定的方法外还提供以下能力.

- `status().motions`: 当前角色可用的 `motion` 名称.
- `avoid({ x, y, w, h })`: 供调用方在动手前让出目标位置, 角色同时看向那里. 坐标是物理像素, 与 `GetWindowRect` 等系统接口一致. 桌宠, 气泡, 浮窗和打开的设置窗口立即移到旁边, 返回 `true` 表示刚才有窗口挡住. 屏幕内容在一两帧后更新, 需要截图时稍等约 50 ms. 没有地方可让时, 桌宠留在原处并让点击穿过.

桌宠让开后, 原来的位置两分钟没有再用到就会自己回去. 用户拖动桌宠会重新确定它的位置.

`npm run test:studio` 在隐藏并静音的窗口中检查上述表现, 检查图写入 `.local/checks`.

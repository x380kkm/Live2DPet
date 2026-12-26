# Universal Game MCP

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

在没有专用 Mod 时, 可以用 [Universal Game MCP](https://github.com/QuafdaPoet/universal-game-mcp/tree/85abd3e093d6856125744a0a89d96f158c895e22) 观察目标游戏窗口. 外部 Agent 只连接 AliceVTB. AliceVTB 在连接配置时启动一个独立的 UGM 进程, 通过标准输入输出调用指定工具. 游戏目标, 可执行动作和是否开放坐标点击由本机配置决定.

## 先用静态图试通

在 Windows x64 上准备 Git, PowerShell 7 和 `uv`. 从源码目录执行以下命令. 安装脚本使用独立的 Python 3.12 虚拟环境, 自动下载指定版本的 UGM, RapidOCR 和上游提供的合成测试图. 不需要模型密钥, 游戏, 模拟器或显卡.

```powershell
pwsh -File scripts/setup-ugm.ps1
pwsh -File scripts/setup-ugm.ps1 -CheckOnly
```

默认安装位置是 `~/.alicevtb/integrations/ugm`. 更改 `ALICEVTB_HOME` 后, 安装脚本和应用都会在对应数据目录下找 `integrations/ugm`. 若要单独指定安装位置, 在安装和启动 AliceVTB 的环境里都设置绝对路径 `ALICEVTB_UGM_HOME`. `-InstallRoot` 只影响这一次安装.

启动 AliceVTB 服务后, 从仓库根目录连接内置的[静态图演练配置](../profiles/universal.json). 它使用上游的 `sim_fixture.png` 并强制 `--dry-run`. 文件缺失或校验失败时不会回退到真实屏幕. 若原会话已有连接, 切换目标会结束原连接.

```powershell
node bin/alice.cjs connect universal --mode assistant
node bin/alice.cjs observe
node bin/alice.cjs frame '{"width":640}' --out alice-fixture.jpg
```

`game_observe` 返回的 `state.source` 应为 `fixture`, `state.labels` 可见类似 `GOLD:500` 的文本. 每个标签包含识别置信度和相对整幅画面的中心坐标. `game_frame` 从 900 × 550 的图像按需缩放或裁剪, 返回 JPEG. `--out` 只写入新文件, 若已经存在请换文件名.

只读模式的 `actions` 为空. 如要验证动作回执, 可在本机明确授权静态图演练. 以下 PowerShell 命令先确认目标是固定图片, 再将 `game_act` 请求交给服务. `receipt.outcome` 应为 `dry-run`, 没有设备输入, 画面保持不变. 结束后切回助手, 同时关闭连接和 UGM 子进程.

```powershell
try {
    $view = node bin/alice.cjs connect universal --mode player | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $view.state.source -ne 'fixture' -or 'practice_pause' -notin $view.actions.id) { throw '静态图演练未就绪' }
    $step = @{ requestId = [guid]::NewGuid().ToString(); observationId = $view.observationId; action = 'practice_pause' }
    $step | ConvertTo-Json -Compress | node bin/alice.cjs call game_act -
    if ($LASTEXITCODE -ne 0) { throw '静态图演练失败' }
} finally {
    node bin/alice.cjs use general --mode assistant
}
```

安装后也可以独立检验 UGM 的 MCP 通信. 下面的测试仅使用固定图片和内存中的窗口协议夹具.

```powershell
$previous = $env:ALICEVTB_TEST_UGM
try {
    $env:ALICEVTB_TEST_UGM = '1'
    node --test tests/ugm.test.js
    if ($LASTEXITCODE -ne 0) { throw 'UGM 协议验证失败' }
} finally {
    $env:ALICEVTB_TEST_UGM = $previous
}
```

## 为自己的游戏配置窗口

仅用于允许自动化的离线单机环境. 将以下完整 JSON 存为 `my-local-game.json`, 使用唯一 `id`. 把 `process` 换成游戏进程的文件名, 把 `title` 换成游戏窗口的完整标题. 示例不配置任何动作, 主控也无法发送输入.

```json
{
  "id": "my_local_game",
  "name": "我的离线游戏",
  "adapter": "ugm",
  "cacheMs": 400,
  "pollMs": 700,
  "maxAgeMs": 30000,
  "config": {
    "target": {
      "type": "window",
      "process": "MyGame.exe",
      "title": "My Game"
    },
    "ocr": true,
    "roi": { "x": 0, "y": 0, "w": 1, "h": 0.2 },
    "verify": true,
    "allowPointer": false,
    "actions": []
  }
}
```

在已断开的会话中, 从本机导入配置并选用只读预设. `use` 只选定配置, 不会抓图.

```powershell
node bin/alice.cjs profiles import '@my-local-game.json'
node bin/alice.cjs use my_local_game --mode assistant
```

让目标游戏保持在前台, 再由外部 Agent 调用 `game_session` 并传 `{"action":"connect"}`. 本机也可以在不抢占游戏焦点的条件下运行 `node bin/alice.cjs connect`. 进程名匹配时忽略大小写, 窗口标题必须完全一致. 连接只绑定一次, 不会自动切换到另一个窗口. 上游会检查窗口句柄, 进程, 焦点, 最小化状态和客户区几何. 切换到其他窗口, 调整分辨率, 窗口丢失或画面对比基线失效时, 先重新观察, 必要时断开再连接.

- `ocr` 默认为 `true`. `roi` 只限定文字识别区域, 示例选择顶部 20%. 省略 `roi` 可返回全画面文字. 关闭 OCR 时还需移除 `roi`. `state.labels` 最多包含 48 项, 数字与形似字母可能混淆, 重要操作前请结合原图复核.
- `actions` 是游戏专用动作表. 将示例中的空数组替换成下方数组即可声明两个无参数动作. 只允许一次固定位置的左键单击, 或一个明确指定的单键. 按键支持 `a` 到 `z`, 数字, 方向键, `space`, `enter`, `escape` 和 `tab`. 不支持组合键, 任意文字, 脚本或宏.
- `allowPointer` 默认为 `false`. 当用户明确设为 `true` 且选择了主控模式, 可用 `tap` 的 `x` 和 `y` 单击当前目标窗口. 从 0 到 1 计量整个游戏客户区, 原点位于左上角. 即使 AI 拿到的是裁剪图, 也需先还原为整幅画面坐标. 例如裁剪区域 `x=0.25,w=0.5`, 裁剪图内横坐标为 `0.8` 的点在整幅图中为 `0.25 + 0.5 × 0.8 = 0.65`.
- `verify` 默认为 `true`, 控制下发后是否再次对比画面. 关闭它仍然会在下发前检查观察是否过期. 只有 `player` 主控模式且配置赋予相应权限时, 才允许动作. 其他模式强制使用上游 `--dry-run`, 同时隐藏并拒绝动作.

```json
[
  { "id": "pause", "label": "切换暂停", "type": "key", "key": "space" },
  { "id": "open_map", "label": "查看地图", "type": "click", "x": 0.91, "y": 0.12 }
]
```

更新本机自定义配置时, 先断开游戏, 核对 `profiles show my_local_game`, 再用 `profiles import '@my-local-game.json' --replace`. 需要实操时, 先在本机使用 `node bin/alice.cjs use my_local_game --mode player` 明确授予该目标主控, 再切回游戏并由 Agent 连接. MCP 无法自行提升到 `player`. `pause` 后须经本机 `resume` 才能继续, 结束代操作时切回助手.

如果游戏有 Mod 可以直接读取背包, 人物和回合信息, 可换用 [HTTP Mod](bridges.md) 或[游戏专用 MCP](special-mcp.md). 它们可使用游戏自身的版本号或回合号拦截过期操作.

## 画面复核与限制

连接时, AliceVTB 会核对 UGM 版本和 `tools/list` 返回的工具参数. 仅允许调用 `get_game_window`, `capture_screen`, `read_text`, `verify_state`, `click_target` 和 `press_keys`. 导入的配置无法修改解释器, 工作目录, 启动参数, 存档路径或工具名称. 上游数据集采集和自动探索不对外部 AI 开放.

普通观察让 UGM 在子进程内保留一帧, 只传回小块预览和结构化文字. 再次观察时用 `verify_state` 对比画面, 没有明显变化即可复用文字, 只有 `game_frame` 才传送整帧 PNG. 上游基线最多保留 60 秒, 也会因缓存空间或窗口变化提前失效. 基线不可用时只读. 持续动画可能导致旧动作被拦截, 这种场景更适合提供确定状态的 Mod. 复核只说明像素是否发生明显变化, 无法证明具体游戏目标已经完成.

原生窗口入口使用 Windows `PrintWindow` 读取指定窗口的客户区. 只要该窗口未聚焦, 返回黑帧或不支持该方式, 操作就会失败. 不会回退到全桌面, 显示器复制或其他窗口. 部分独占全屏和硬件加速游戏无法使用这个入口. 静态图测试覆盖实际 UGM 子进程和 OCR, 原生窗口操作仅用内存协议夹具测试, 不代表某款游戏已实测兼容.

上游版本和校验值见 [release.json](../adapters/ugm/release.json). UGM 使用 [MIT 许可](https://github.com/QuafdaPoet/universal-game-mcp/blob/85abd3e093d6856125744a0a89d96f158c895e22/LICENSE), 版权所有 2026 Universal Game MCP Contributors. 安装目录中的 `source/LICENSE` 和 `source/THIRD_PARTY_LICENSES.md` 保留原有许可和依赖声明. 本项目没有把上游虚拟环境, 模型或测试图打入应用包.

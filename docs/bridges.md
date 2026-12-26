# 用游戏配置接入框架和 Mod

> 属于[旧工具](classic.md), 启动时要加 `--classic`.

外部 AI 可以用 `game_observe` 读取局面, 用 `game_query` 查询游戏已有的功能. AliceVTB 按本机导入的配置映射固定 HTTP 接口. 游戏侧可以直接实现接口, 也可以用独立脚本把 Mod 协议转换为 HTTP. 两个 Python 示例都没有模型依赖.

以下 CLI 命令在已启动 AliceVTB 的电脑上从仓库根目录执行. 适配器默认只读. Agent 经 `game_session` 选择已配置的游戏时不能自行升级到主控. 要让 AI 实际操作, 需本机明确指定 `--mode player`. `game_act` 仍然只能执行最新观察列出的动作.

## 先接只读查询

如果 Mod 已能返回状态和资料, 可以省略顶层 `actions` 与 `config.actions`. 下面的配置即使在主控下也不会向游戏发送动作. 将它保存为 `journal.json`. 示例假设游戏桥在 `127.0.0.1:8801` 提供 `/state` 和 `/journal` 两个只读接口.

```json
{
  "id": "journal",
  "name": "物品图鉴",
  "adapter": "bridge",
  "queryFacts": { "items": ["stock"] },
  "config": {
    "baseUrl": "http://127.0.0.1:8801",
    "observe": { "path": "/state" },
    "queries": [
      {
        "id": "items",
        "label": "查图鉴",
        "path": "/journal",
        "params": { "name": { "type": "string", "maxLength": 18 } },
        "resultPath": "result"
      }
    ]
  }
}
```

`/state` 可以返回 `{"scene":"bag","summary":"背包","state":{}}`. `/journal` 按物品名返回 `{"result":{"stock":5},"other":"..."}`. 先核对现有连接可以断开, 再执行以下命令.

```powershell
node bin/alice.cjs disconnect
node bin/alice.cjs profiles import '@journal.json'
node bin/alice.cjs connect journal --mode coach
node bin/alice.cjs context
node bin/alice.cjs call game_query '{"id":"items","params":{"name":"木材"}}'
```

在 `game_context.queries` 中核对本次开放的查询. `game_query` 只接受已声明的 ID 和参数, `name` 按查询字符串编码, 生成的请求为 `GET /journal?name=%E6%9C%A8%E6%9D%90`. `resultPath` 选择响应中的对象或数组, 外部 AI 在 `data.stock` 读到 5. 省略 `resultPath` 时, 整个 JSON 对象会交给调用方. 接入前确认目标 GET 确实只读, 避免将可改变游戏的命令映射为查询.

`queryFacts` 位于配置顶层, 按查询 ID 选择写入[游玩记录](notebook.md)的字段, 路径从 `resultPath` 选出的结果开始. 它只限制手记的内容, 不会过滤 Agent 读取到的 `data`. 开启 `notebook` 且成功保存有效字段时, 查询回包包含可引用的 `historyId`. 不需要记录时可以省略 `queryFacts`.

## Gymnasium

[CartPole 配置](../profiles/cartpole.json) 支持 `Discrete` 动作空间, 适用于 [Gymnasium 环境](https://gymnasium.farama.org/api/env/) 的 `reset`, `step` 和可选的 `rgb_array` 画面. 下面的命令在运行环境的那台电脑上运行, 建议使用 Python 3.9 至 3.12. 复制 `examples/bridge` 到 Mac 后在该目录执行.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python gymnasium_bridge.py --seed 42
```

环境只监听那台电脑的 `127.0.0.1:8765`. 在 AliceVTB 所在的电脑上开 SSH 转发, 把 `<SSH 别名>` 替换成已有的 SSH 别名. 请保留两端相同的端口号, 示例会校验 `Host` 请求头.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8765:127.0.0.1:8765 <SSH 别名>
```

1. 运行 `node bin/alice.cjs connect cartpole --mode assistant`. 对全新启动的示例, 首次读取返回第 1 局第 0 步, `state.observation` 包含小车位置, 速度, 杆角度和角速度. [CartPole 的角度单位为弧度](https://gymnasium.farama.org/environments/classic_control/cart_pole/).
2. 若要让 Agent 操作, 运行 `node bin/alice.cjs connect cartpole --mode player`. 外部 AI 先调用 `game_observe`, 再用新 `requestId` 和当前 `observationId` 执行 `left` 或 `right`. 下一次 `state.step` 应递增一次. 只有请求画面时, 脚本才把环境的渲染结果编码为 PNG.
3. 当 `terminated` 或 `truncated` 为真时, 主控只得到 `reset`. 当前局内也可显式重开. 初始种子只用于第一次 `reset`, 后续局继续使用环境的随机数序列.
4. 运行 `node bin/alice.cjs use general --mode assistant` 断开并撤回主控, 再用 `Ctrl+C` 结束脚本和 SSH 转发.

接入另一个环境时, 在游戏机上指定已注册的环境 ID, 从该环境的说明中核对整数动作. 例如下面的配置把三种操作映射给 `MountainCar-v0`.

```sh
.venv/bin/python gymnasium_bridge.py --env MountainCar-v0 --actions left=0 coast=1 right=2 --no-frames
```

复制 CartPole 的完整配置, 修改 `id` 和 `name`. 把外层 `actions` 和内层 `config.actions` 都改成 `left`, `coast`, `right`, `reset`. 三个移动动作的 `body.action` 分别为 `0`, `1`, `2`. 使用 `--no-frames` 时移除 `config.capture`. 在断开游戏后用 `node bin/alice.cjs profiles import '@mountain-car.json'` 导入新的配置文件. 如果环境提供 `info.action_mask`, 桥接脚本会过滤当前不可用的值. 超过 256 个元素的 NumPy 数组仅返回维度, 避免把像素矩阵塞给语言模型. 需要连续控制或专用观测时, 在游戏侧实现动作和状态转换.

## Slay the Spire 的 CommunicationMod

[CommunicationMod](https://github.com/ForgottenArbiter/CommunicationMod) 是社区 Mod. `spire_bridge.py` 作为它的子进程, 使用标准输入接收局面, 通过标准输出发送单条命令. 此接法不需要修改游戏或 Mod 源码, 也不需要 Gymnasium. 这里的验证覆盖协议夹具和子进程握手, 尚未验证具体游戏及 Mod 版本组合.

1. 在游戏机上按 Mod 的说明安装依赖并启用 CommunicationMod. 把 `spire_bridge.py` 和 `loopback.py` 放在同一目录. 退出游戏后修改 CommunicationMod 的 `config.properties`, 将 `command` 设为 Python 和脚本的绝对路径. 避免路径中的空格. 例如在 Mac 上可使用下面的值, 按实际用户名和 Python 路径替换.

   ```properties
   command=/usr/bin/python3 /Users/example/alice-bridge/spire_bridge.py
   autoStart=true
   ```

2. 由 Mod 启动脚本. 跨机使用时, 把上方 SSH 示例的两个端口都换成 `8766`. 用 `node bin/alice.cjs connect spire --mode coach` 连接内置的 [Slay the Spire 配置](../profiles/spire.json). 需要先在游戏中开始或继续一局. 在主菜单只返回状态.
3. 教练模式由玩家操作. 需要 AI 代打时, 本机使用 `node bin/alice.cjs connect spire --mode player` 重新连接. 只使用当前观察列出的命令. 提交后短暂出现 `pending` 表示 Mod 还没送来下一帧. 此时等待变化即可. 收到 Mod 的拒绝回执时, 脚本只请求一次新状态, 不会补发操作.

| 动作 | 参数 | 实际语义 |
| --- | --- | --- |
| `play` | `card` 为 1 到 10 | 使用当前可打出且不需要目标的手牌 |
| `play_target` | `card` 从 1 开始, `target` 从 0 开始 | 打出指定牌, 目标编号取自 `state.monsters` |
| `choose` | `index` 从 0 开始 | 选择 `state.choices` 中的一项 |
| `end` | 无 | 结束当前回合 |
| `proceed` | 无 | 根据当前界面继续或确认 |
| `cancel` | 无 | 根据当前界面取消, 返回, 离开或跳过, 可能放弃奖励 |

这组映射仅开放表中的操作. 游戏侧会再次核对当前手牌, 目标存活情况和选项范围.

## 对接已有的 HTTP Mod

以下为包含操作的完整配置. 假设 Mod 的 `/v1/status` 返回嵌套的房间信息, `/v1/select` 接受 `{"op":"select","item":3}`, 并返回 `{"result":{"line":"已选择第 3 项"}}`. 把配置存成 UTF-8 的 `workshop.json`, 在断开游戏后用 `node bin/alice.cjs profiles import '@workshop.json'` 导入, 首次连接用 `node bin/alice.cjs connect workshop --mode assistant` 核对局面和权限. 示例使用令牌, 两端都需提前配置 `ALICE_WORKSHOP_TOKEN`.

```json
{
  "id": "workshop",
  "name": "工坊 · 本机 Mod",
  "adapter": "bridge",
  "actions": [
    {
      "id": "pick",
      "label": "选择物品",
      "params": { "slot": { "type": "integer", "min": 0, "max": 11 } }
    }
  ],
  "config": {
    "baseUrl": "http://127.0.0.1:8767",
    "tokenEnv": "ALICE_WORKSHOP_TOKEN",
    "timeoutMs": 3000,
    "observe": {
      "path": "/v1/status",
      "fields": {
        "scene": "room.id",
        "summary": "room.title",
        "state": "room.data",
        "actions": "moves",
        "revision": "turn"
      }
    },
    "actions": {
      "pick": {
        "path": "/v1/select",
        "body": { "op": "select" },
        "params": { "slot": "item" },
        "summaryPath": "result.line"
      }
    }
  }
}
```

对应的观察回包如下. `room.data` 只应包含面向外部 AI 的游戏状态, 配置映射未选择的顶层字段不会转发.

```json
{
  "room": { "id": "inventory", "title": "背包", "data": { "count": 4 } },
  "moves": ["pick"],
  "turn": "save1-42"
}
```

外层 `actions` 定义可见说明和参数类型, 内层 `config.actions` 定义协议映射. 两处的动作名和输入参数名必须逐一对应. `body` 只允许固定的 JSON 标量值, `params` 把外层必填参数改名后放入请求体. 不允许两个来源写同一键. 例如外部请求 `pick` 并传 `{"slot":3}` 时, 服务只能向该配置的 `/v1/select` 发送 `{"op":"select","item":3}`.

### 接口约定

| 请求 | 响应及限制 |
| --- | --- |
| `GET` 到 `observe.path` | 必须有 `scene` 和 `summary` 非空字符串, 以及 `state` 对象. 可按 `observe.fields` 的点路径取嵌套字段. 显式声明的字段必须存在 |
| `GET` 到 `queries[].path` | 可选. 参数来自 `params` 声明, 编码后的查询字符串至多 4096 个字符. 顶层返回 JSON 对象, 可用 `resultPath` 选择其中的对象或数组 |
| `POST` 到动作的 `path` | 接受 `application/json`, 最多 16 KiB. 返回 `{"summary":"已接收操作"}` 或通过 `summaryPath` 映射回执文字. 失败应返回非 2xx |
| `GET` 到 `capture.path` | 可选. 返回最多 4 MiB 的正向 PNG 或 JPEG 原始字节. 不配置 `capture` 时不提供画面能力 |

- 观察回包省略 `actions` 时, 主控可使用配置允许的全部动作. 空数组表示当前无动作. 服务返回的多余动作名会被过滤. 没有声明任何操作映射的配置始终只读.
- `revision` 推荐使用随局面变化的短字符串, 例如 `save1-42`. 接受 1 到 128 个英数字, 点, 下划线, 冒号和短横线, 也接受非负安全整数. 同一局面返回同一值, 重开和切换存档应更换前缀. 发送动作时以 `If-Match: "save1-42"` 传递. 游戏侧应在执行前原子检查, 旧局面返回 HTTP 412. 不提供此字段时, 游戏侧无法用该机制拦截过期请求.
- 每次动作都有 `Idempotency-Key`. 示例保留最近 128 个请求的回执, 同一请求号携带不同操作或不同局面时返回 HTTP 409. 请求超时后先重新观察, 避免给已执行的动作换号再发.
- JSON 回包最多 64 KiB, `state` 最多嵌套 12 层. `timeoutMs` 默认 3000, 可设为 100 到 15000. 脚本保持短连接, AliceVTB 不跟随重定向.
- `baseUrl` 仅允许显式端口的 `http://127.0.0.1` 或 `http://[::1]`. 路径由 `/`, 英数字, 下划线和短横线组成. 不允许在 `path` 中拼接查询串和路径模板. 两个 Python 示例只监听 IPv4 环回, 拒绝所有携带 `Origin` 或 `Sec-Fetch-Site` 的浏览器请求, 不启用跨域访问.
- 环回连接仍可被本机其他进程访问. 建议给脚本和 AliceVTB 服务的启动环境配置同一随机令牌, 在配置中只写环境变量名 `tokenEnv`. 示例分别读取 `ALICE_GYM_TOKEN` 和 `ALICE_SPIRE_TOKEN`. CommunicationMod 子进程会继承启动游戏时的环境. 自建桥可使用 `ALICE_` 开头, `_TOKEN` 结尾的专用大写变量. 已声明但找不到令牌时连接会失败. 未使用令牌时应同时移除两端配置.

### 仅检验协议

下面两个命令只启动本地测试接口和脚本夹具. 不加载 Gymnasium, 不启动游戏或模拟器. Python 测试只用标准库. 在仓库根目录运行.

```sh
node --test tests/bridge.test.js
python3 -B examples/bridge/test_contract.py -v
```

'use strict';

const { z } = require('zod');

// Checked here instead of by a pattern, which would be repeated in every schema sent to the client.
const printable = value => !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(value);
const text = max => z.string().trim().min(1).max(max).refine(printable, '不能包含控制字符');
const unit = z.number().min(0).max(1);
const box = z.strictObject({ x: unit, y: unit, w: unit, h: unit });
const emotion = z.enum(['neutral', 'happy', 'focused', 'surprised', 'sad']);
const line = z.union([text(280), z.strictObject({
    text: text(280), speech: text(500).optional(), emotion: emotion.optional(), motion: text(64).optional()
})]);
const only = (...names) => value => names.filter(name => value[name] !== undefined).length === 1;

const target = z.strictObject({
    n: z.number().int().positive().optional().describe('items 中的编号.'),
    text: text(120).optional().describe('画面上的一段文字.'),
    row: text(120).optional().describe('同样的 text 有几处时, 写同一行的另一段文字来选出那一行, 例如 {"text": "[+]", "row": "矿工"}.'),
    nth: z.number().int().min(1).max(50).optional().describe('同样的 text 有几处时选第几处, 从上到下数, 同一行从左到右.'),
    box: box.optional().describe('没有文字时用, 例如图片上的一处, 点的是框的中心. 坐标是相对窗口的 0 到 1 小数, 先取 grid 图来量.')
}).refine(only('n', 'text', 'box'), 'target 只写 n, text 或 box 其中一项')
    .refine(({ text, nth, row }) => text || !(nth || row), 'nth 和 row 要和 text 一起写');
const expect = z.strictObject({
    appear: text(120).optional().describe('应当新出现的文字. 忽略空格和全角半角的差别.'),
    gone: text(120).optional().describe('应当消失的文字.'),
    change: z.literal(true).optional().describe('目标附近应当变化. 有动画的地方不可靠, 优先用文字.'),
    within: z.number().int().min(0).max(15000).default(2000).describe('最多等多少毫秒.')
}).refine(only('appear', 'gone', 'change'), 'expect 只写 appear, gone 或 change 其中一项');
const step = z.strictObject({
    target: target.optional().describe('click, double, hover, scroll 和 swipe 需要目标.'),
    do: z.enum(['click', 'double', 'hover', 'scroll', 'swipe', 'key', 'type', 'wait'])
        .describe('hover 只移过去不点, 用来看提示和价格. wait 不发出操作, 只等 expect.'),
    to: z.strictObject({ x: unit, y: unit }).optional().describe('swipe 的终点.'),
    path: z.array(z.strictObject({ x: unit, y: unit })).min(1).max(100).optional().describe('swipe 不走直线时, 依次经过的点, 最后一个是终点. 用来画线, 签名, 走迷宫.'),
    ms: z.number().int().min(50).max(15000).optional().describe('swipe 的时长, 或 key 和 click 按住的时长.'),
    by: z.number().min(-5).max(5).optional().describe('scroll 滚动几屏, 正数向下.'),
    times: z.number().int().min(1).max(50).optional().describe('click 连点的次数, 随时可以被用户打断. 花钱或不可撤销的按钮不要连点.'),
    key: z.string().regex(/^[\x21-\x7E]{1,32}$/u).optional().describe('key 按下的键, 例如 Enter, Escape 或 a. 几个键一起按时用 + 连起来, 例如 up+left. 网页画面坏了可以按 F5 刷新, 没存的进度会丢.'),
    text: z.string().min(1).max(500).optional().describe('type 输入的文字.'),
    replace: z.literal(true).optional().describe('type 之前先清空输入框.'),
    button: z.enum(['middle', 'right']).optional().describe('click, double 和 swipe 改用中键或右键.'),
    answer: text(200).optional().describe('click 或 key 之后网页会弹出框问一句话时, 例如名字, 填进去的回答. 不写就自动取消.'),
    expect: expect.optional(),
    thought: text(120).optional().describe('公开的想法, 显示为不出声的小气泡.'),
    say: z.strictObject({
        before: line.optional().describe('动手前说, 只能说打算. 要短, 长的分析用 say 工具说.'),
        hit: line.optional().describe('看到预期后才说, 要短.'),
        miss: line.optional().describe('没有看到预期时说, 要短.')
    }).optional().describe('台词直接写文字. 配音语言不同或要指定表情, 动作时写成对象.')
}).superRefine((value, context) => {
    const issue = message => context.addIssue({ code: 'custom', message });
    if (['click', 'double', 'hover', 'scroll', 'swipe'].includes(value.do) && !value.target) issue(`${value.do} 需要 target`);
    if (value.do === 'swipe' && !value.to === !value.path) issue('swipe 写 to 或 path 其中一项');
    if (value.do === 'scroll' && !value.by) issue('scroll 需要 by');
    if (value.times > 1 && value.do !== 'click') issue('只有 click 可以写 times');
    if (value.do === 'key' && !value.key) issue('key 需要 key');
    if (value.do === 'type' && !value.text) issue('type 需要 text');
    if (value.replace && value.do !== 'type') issue('只有 type 可以写 replace');
    if (value.answer && !['click', 'key'].includes(value.do)) issue('只有 click 和 key 可以写 answer');
    if (value.button && !['click', 'double', 'swipe'].includes(value.do)) issue('只有 click, double 和 swipe 可以写 button');
});

const lastSeen = z.number().int().positive();
const sentence = z.strictObject({
    text: text(280), speech: text(500).optional(), emotion: emotion.optional(), motion: text(64).optional().describe('同外面的 motion.'),
    pause: z.number().min(0).max(4).optional().describe('说这句之前停几秒, 默认 0.3. 抖包袱前可以停 0.6 到 1.')
});
const steps = z.array(step).min(1).max(5);
const cell = z.union([z.number(), z.boolean(), z.null(), z.string().max(200).refine(printable, '不能包含控制字符')]);
const row = z.array(cell).min(1).max(10);
const inputs = {
    look: z.strictObject({
        image: z.enum(['none', 'plain', 'numbered', 'grid']).default('none').describe('numbered 在图上标出 items 的编号. grid 画出刻度, 数字是百分之几, 45 就是 0.45, 要用 box 指图片上的某一处时用.'),
        area: box.optional().describe('只取图上的这一处并放大, 用来看清小的东西. 刻度仍然按整个窗口算.'),
        frames: z.number().int().min(2).max(9).optional().describe('连拍几张拼在一起, 按编号先后, 用来看会动的东西.'),
        every: z.number().int().min(50).max(2000).default(300).describe('连拍时每隔多少毫秒一张.'),
        wait: z.number().min(0).max(110).default(0).describe('挂起等用户的秒数. 客户端的调用时限较短时传更小的值.'),
        rules: z.literal(true).optional().describe('再取一次用户选用的游玩规则和已有的脚本名, 忘了时用.'),
        script: z.literal(true).optional().describe('和 wait 一起用, 专心等小脚本结束, 不被快没话说了的提醒叫醒.'),
        until: text(200).optional().describe('和 wait 一起用的叫醒条件, 写法同表格公式, 例如 SCREEN("金币")>=400 或 OR(SCREEN("燃料")<30, 计划!E2<=0).')
    }),
    act: z.strictObject({
        v: lastSeen.describe('最近一次返回的 v.'),
        frame: z.union([z.string().min(1).max(128), z.number()]).optional().describe('n 或 box 所在画面的 frame.'),
        steps
    }).refine(({ frame, steps }) => frame !== undefined || steps.every(item => !item.target || item.target.text),
        '用 n 或 box 指定目标时要带上 frame'),
    say: z.strictObject({
        v: lastSeen.optional().describe('带上最近的 v, 表示已经处理到这个版本的输入.'),
        text: text(280).optional().describe('只说一句时写这里.'),
        speech: text(500).optional().describe('朗读的文字和字幕不同时填写, 例如用日语配音.'),
        emotion: emotion.optional(),
        motion: text(64).optional().describe('模型的动作或表情名, 没有对应的动作时使用 emotion.'),
        thought: z.boolean().optional().describe('只显示为想法, 不出声.'),
        reply: z.string().min(1).max(64).optional().describe('所回答的 heard 编号.'),
        lines: z.array(sentence).min(1).max(8).optional().describe('连着说几句时写这里, 例如一个段子或一段解说. 每句有自己的字幕, 表情和停顿, 中间可以插进操作的结果.')
    }),
    script: z.strictObject({
        v: lastSeen.describe('最近一次返回的 v.'),
        name: text(40).optional().describe('给脚本起的短名字. 起了名字就留下来, 下次玩这个游戏还在: 只写名字就再启动一次, 别的脚本用 await run(名字, 数据) 调用它.'),
        code: z.string().min(1).max(8000).optional().describe('JavaScript 异步函数的内容.'),
        args: z.record(z.string().max(40), z.unknown()).refine(value => JSON.stringify(value).length <= 4000, 'args 太长').optional().describe('交给代码的数据, 代码里读 args. 只写 name 重新启动时可以换, 不写沿用上次的.'),
        seconds: z.number().int().min(5).max(600).optional().describe('最长运行多少秒, 默认 120. 只写 name 重新启动时沿用上次的.'),
        stop: z.literal(true).optional().describe('结束正在运行的脚本.')
    }).refine(({ name, code, stop }) => stop ? !code : !!(code || name), '写 code 启动脚本, 只写 name 重新启动用过的脚本, 或写 stop 结束它'),
    table: z.strictObject({
        name: z.string().regex(/^[\p{L}\p{N}_]{1,20}$/u).describe('表名, 不带空格和符号. 只写 name 就是读取算好的结果.'),
        columns: z.array(text(24)).min(1).max(10).optional().describe('列名, 占第 1 行. 写了就新建或重写整张表.'),
        rows: z.array(row).max(40).optional().describe('全部数据, 从第 2 行开始. 格子是文字, 数字或 "=" 开头的公式.'),
        append: z.array(row).max(40).optional().describe('在末尾加几行.'),
        set: z.record(z.string().regex(/^[A-J][1-9]\d?$/), cell).optional().describe('只改几格, 例如 {"C3": 12, "D3": "=B3-C3"}.'),
        remove: z.array(z.number().int().min(2).max(41)).max(40).optional().describe('删除这些行号.'),
        record: row.optional().describe('按这些公式的当前结果记一行, 记下后不再变化, 用来留下历史.'),
        every: z.number().int().min(0).max(600).optional().describe('每隔几秒自动按 record 记一行, 至少 10, 写 0 停止.'),
        note: text(200).optional().describe('表下面的一句话, 写现在的策略或结论.'),
        focus: z.number().int().min(2).max(41).optional().describe('标出正在做的那一行.'),
        show: z.boolean().optional().describe('显示在角色旁边给观众看. 同时只显示一张.'),
        drop: z.literal(true).optional().describe('删掉这张表.')
    }).refine(({ every }) => !every || every >= 10, 'every 至少 10 秒')
};

// What a program does many times in a second. It comes from code, so it is checked as well.
const direct = {
    hold: z.strictObject({ keys: z.array(z.string().max(16)).max(8).optional(), at: z.strictObject({ x: unit, y: unit }).optional(), down: z.boolean().optional(), button: z.enum(['left', 'middle', 'right']).optional() }),
    pixels: z.strictObject({ area: box, columns: z.number().int().min(4).max(400) }),
    shot: z.strictObject({ name: z.string().max(40), area: box.optional() })
};

// The names of motions depend on the character, so this check is added after they are filled in.
const complete = {
    say: shape => shape.refine(only('text', 'lines'), '只说一句写 text, 连着说几句写 lines, 不要同时写')
        .refine(({ lines, thought, speech, emotion, motion }) => !lines || !(thought || speech || emotion || motion), 'speech, emotion 和 motion 写在 lines 的每一句里')
};

module.exports = { inputs, steps, text, complete, direct };

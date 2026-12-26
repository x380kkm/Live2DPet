'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');
const { createHands, listWindows } = require('../adapters/maa');
const { openTestWindow } = require('../tools/testwindow');

const output = path.resolve(__dirname, '..', '.local', 'checks');
const CLICKS = 100;
const BEHIND = 6;
// 移动和固定的按钮各占一半. 固定的里面有半透明, 忽明忽暗和很小的.
const moving = { merchant: '流动商人', chest: '漂浮宝箱' };
const fixed = { start: '开始冒险', herb: '采集草药', map: '查看地图', next: '点击继续', help: '帮助' };

const middle = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const percentile = (values, part) =>
    Math.round(values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))]);
const spread = values => `中位 ${percentile(values, 0.5)} ms, 九成在 ${percentile(values, 0.9)} ms 内`;

let failures = 0;
function report(passed, line) {
    if (!passed) failures++;
    console.log(`${passed ? '通过' : '不通过'}  ${line}`);
}

async function timed(times, run) {
    const start = performance.now();
    const result = await run();
    times.push(performance.now() - start);
    return result;
}

const numberOf = (seen, text) => seen.items.find(item => item.text === text)?.n;

// 等到窗口画面上出现某段文字.
async function appears(hands, text, within) {
    const start = performance.now();
    while (performance.now() - start < within) {
        if ((await hands.locate({ text })).status !== 'missing') return Math.round(performance.now() - start);
    }
    return null;
}

async function movingShare(hands) {
    const pixels = async () => (await sharp((await hands.view()).image).removeAlpha().raw().toBuffer({ resolveWithObject: true }));
    const [a, b] = [await pixels(), await pixels()];
    let changed = 0;
    for (let i = 0; i < a.data.length; i += 3) {
        if ([0, 1, 2].some(c => Math.abs(a.data[i + c] - b.data[i + c]) > 8)) changed++;
    }
    return changed * 3 / a.data.length;
}

// 和主循环的用法相同: 每次动手前看一眼, 目标用 AI 几步之前看到的编号.
async function clickTargets(hands, window) {
    const ids = [moving, fixed].map(group => Object.keys(group));
    const names = { ...moving, ...fixed };
    const aimed = [], times = { view: [], locate: [], perform: [] };
    const skipped = {};
    const seen = [await hands.view()];
    for (let i = 0; i < CLICKS; i++) {
        const group = ids[i % 2];
        const id = group[Math.floor(i / 2) % group.length];
        let reason;
        try {
            seen.push(await timed(times.view, () => hands.view()));
            const old = seen.slice(0, Math.max(1, seen.length - BEHIND)).findLast(view => numberOf(view, names[id]));
            const place = await timed(times.locate, () => hands.locate({ frame: old.frame, n: numberOf(old, names[id]) }));
            if (place.status === 'found') await timed(times.perform, () => hands.perform({ do: 'click', at: middle(place.box) }));
            else reason = place.status;
        } catch (error) { reason = error.code ?? error.message; }
        if (!reason) aimed.push(id);
        else skipped[`${names[id]} ${reason}`] = (skipped[`${names[id]} ${reason}`] ?? 0) + 1;
    }
    await wait(200);
    const events = window.events();
    const downs = events.filter(event => event.type === 'down');
    const clicks = events.filter(event => event.type === 'click');
    const wrong = downs.filter((event, index) => event.control !== aimed[index]).length + Math.abs(downs.length - aimed.length);
    const offsets = downs.filter(event => event.control in moving).map(event => Math.hypot(event.dx, event.dy));
    const rest = Object.entries(skipped).map(([reason, times]) => `, ${reason} ${times} 次`).join('');
    report(!wrong && clicks.length === aimed.length, `点错 ${wrong} 次. 窗口收到 ${downs.length} 次按下, ${clicks.length} 次完整点击`);
    report(aimed.length >= CLICKS * 0.95, `${CLICKS} 次中成功发出 ${aimed.length} 次${rest}`);
    console.log(`      看一眼: ${spread(times.view)}. 重新寻找: ${spread(times.locate)}. 点击: ${spread(times.perform)}`);
    console.log(`      移动按钮的落点离中心: 中位 ${percentile(offsets, 0.5)} 像素, 最大 ${percentile(offsets, 1)} 像素`);
}

async function checkAmbiguous(hands, window) {
    const before = window.events().filter(event => event.type === 'down').length;
    const seen = await hands.view();
    const twins = seen.items.filter(item => item.text === '确认');
    const targets = [{ text: '确认' }, ...twins.flatMap(({ n, box }) => [{ frame: seen.frame, n }, { frame: seen.frame, box }])];
    const results = [];
    for (const target of targets) results.push(await hands.locate(target));
    const after = window.events().filter(event => event.type === 'down').length;
    report(twins.length === 2 && results.every(({ status, boxes }) => status === 'ambiguous' && boxes.length === 2) && after === before,
        `两个一样的按钮: ${results.map(result => result.status).join(', ')}`);
}

async function checkMissing(hands) {
    const seen = await hands.view();
    const gift = seen.items.find(item => item.text === '限时礼包');
    const targets = [{ frame: seen.frame, n: gift.n }, { frame: seen.frame, box: gift.box }, { text: '限时礼包' }];
    await hands.perform({ do: 'click', at: middle((await hands.locate(targets[0])).box) });
    await wait(100);
    const gone = [];
    for (const target of targets) gone.push((await hands.locate(target)).status);
    report(gone.every(status => status === 'missing'), `点掉的目标: ${gone.join(', ')}`);
    // 它几秒后会再出现, 等待时先做别的检查.
    return async () => {
        const back = await appears(hands, '限时礼包', 8000);
        report(back !== null && (await hands.locate(targets[0])).status === 'found', '目标重新出现后又能找到');
    };
}

async function press(hands, text) {
    const place = await hands.locate({ text });
    if (place.status !== 'found') throw new Error(`没有找到 ${text}: ${place.status}`);
    await hands.perform({ do: 'click', at: middle(place.box) });
    return place.box;
}

async function checkResponses(hands) {
    const seen = await hands.view();
    const door = await press(hands, '锁住的门');
    await wait(400);
    const silent = !await hands.changed(door, seen.frame);
    await press(hands, '远程召唤');
    const early = (await hands.locate({ text: '召唤完成 1 次' })).status;
    const late = await appears(hands, '召唤完成 1 次', 5000);
    report(silent && early === 'missing' && late !== null,
        `没反应的按钮: ${silent ? '没有变化' : '有变化'}. 延迟的按钮: 点完先是 ${early}, 约 ${late} ms 后看到结果`);
}

async function checkTyping(hands, window) {
    const label = await hands.locate({ text: '名字' });
    await hands.perform({ do: 'click', at: { x: label.box.x + label.box.w + 0.08, y: middle(label.box).y } });
    await hands.perform({ do: 'type', text: '小爱 Alice 7' });
    await hands.perform({ do: 'key', key: 'enter' });
    // 收到的内容以窗口记录为准. 中英混排的整句偶尔会认错一两个字, 所以画面上只找开头.
    const shown = await appears(hands, '你好', 3000);
    const { value } = window.events().findLast(event => event.type === 'register') ?? {};
    report(value === '小爱 Alice 7' && shown !== null, `文本框收到 "${value}", 回车生效`);
}

// 滚轮要落在指着的地方, 键要是键盘上的那一个. 窗口没有真的被激活时也不能对它说谎.
async function checkOthers(hands, window) {
    const before = window.events().length;
    await hands.perform({ do: 'scroll', at: { x: 0.25, y: 0.5 }, by: 0.4 });
    await hands.perform({ do: 'scroll', at: { x: 0.5, y: 0.25 }, by: -0.2 });
    for (const key of ['shift', 'up', 'delete', 'w']) await hands.perform({ do: 'key', key });
    await wait(100);
    const events = window.events().slice(before);
    const wheels = events.filter(event => event.type === 'wheel').map(({ x, y, delta }) => `${x},${y},${delta}`).join(' ');
    const keys = events.filter(event => event.type === 'keydown').map(({ key, scan, gray }) => `${key} ${scan.toString(16)}${gray ? '+' : ''}`).join(', ');
    report(wheels === '320,360,-120 320,360,-120 640,180,120', `滚轮: ${wheels}`);
    report(keys === 'ShiftKey 2a, Up 48+, Delete 53+, W 11', `按键: ${keys}`);
    report(!window.events().some(event => event.type === 'activate'), '没有假装激活窗口');
}

async function checkTask(hands, window) {
    for (const text of ['领取材料', '蓝色药水', '合成']) await press(hands, text);
    const made = await appears(hands, '合成完成', 4000);
    await press(hands, '提交');
    const done = await appears(hands, '委托完成', 3000);
    const steps = window.events().filter(event => event.type === 'task').map(event => `${event.step}${event.ok ? '' : ' 失败'}`);
    report(made !== null && done !== null && steps.join() === 'take,recipe,brew,submit', `多步任务: ${steps.join(', ')}`);
}

async function checkRelease(hands, window) {
    const times = [], delays = [];
    for (let i = 0; i < 10; i++) {
        const swipe = hands.perform({ do: 'swipe', at: { x: 0.3, y: 0.85 }, to: { x: 0.6, y: 0.85 }, ms: 3000 }).catch(error => error.code);
        await wait(120);
        const asked = Date.now();
        await timed(times, () => hands.release());
        if (await swipe !== 'UNKNOWN') throw new Error('中断的滑动没有如实报告');
        await wait(60);
        delays.push(window.events().findLast(event => event.type === 'up').t - asked);
    }
    const last = window.events().filter(event => ['down', 'up', 'move'].includes(event.type)).at(-1).type;
    report(Math.max(...times, ...delays) < 100 && last === 'up',
        `滑动途中松手 10 次: 最慢 ${Math.round(Math.max(...times))} ms 返回, 窗口最迟 ${Math.max(...delays)} ms 收到松开`);
}

async function run() {
    const started = performance.now();
    fs.mkdirSync(output, { recursive: true });
    const window = await openTestWindow({ log: path.join(output, 'hands.jsonl') });
    let hands;
    try {
        const listing = listWindows();
        const opening = [];
        hands = await timed(opening, () => createHands({ window: { pid: window.pid, title: window.title } }));
        const listed = (await listing).find(item => item.pid === window.pid);
        report(listed?.title === window.title && listed.width === window.width && listed.height === window.height, '能列出测试窗口');
        const share = await movingShare(hands);
        report(share >= 0.2, `连上窗口用了 ${Math.round(opening[0])} ms. 两张相邻画面有 ${Math.round(share * 100)}% 的像素不同`);
        await clickTargets(hands, window);
        await checkAmbiguous(hands, window);
        const checkBack = await checkMissing(hands);
        await checkResponses(hands);
        await checkBack();
        await checkTyping(hands, window);
        await checkOthers(hands, window);
        await checkTask(hands, window);
        await checkRelease(hands, window);
        const stolen = window.events().filter(event => event.foreground).length;
        report(!stolen, `测试窗口从未成为前台窗口`);
    } finally {
        await hands?.close();
        await window.close();
    }
    console.log(`用时 ${Math.round((performance.now() - started) / 1000)} 秒. 窗口记录: ${window.log}`);
}

run().catch(error => {
    console.error(error);
    failures++;
}).finally(() => { process.exitCode = failures ? 1 : 0; });

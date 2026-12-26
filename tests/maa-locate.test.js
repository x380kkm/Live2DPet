'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { WIDE, HIGH, connect, button, numbered, near } = require('./maa-screen.test');

test('a picture that was just read is reused, and the target is still checked on the current screen', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 60), button('背包', 380, 240)], { animated: true });
    const seen = await hands.view();
    await hands.view();
    near(await hands.locate({ frame: seen.frame, n: numbered(seen, '开始') }), 430, 76);
    assert.equal(screen.reads, 2);
    screen.elements = [button('背包', 380, 240)];
    assert.deepEqual(await hands.locate({ frame: seen.frame, n: numbered(seen, '开始') }), { status: 'missing' });
});

test('a target is followed to its new place, also while the background moves through it', async t => {
    const target = button('草药', 60, 40, { clear: 0.35 });
    const { hands, screen } = await connect(t, [target, button('地图', 380, 240)], { animated: true });
    const seen = await hands.view();
    const old = { frame: seen.frame, n: numbered(seen, '草药') };
    near(await hands.locate(old), 110, 56);
    screen.elements = [{ ...target, x: 420, y: 120 }, button('地图', 380, 240)];
    near(await hands.locate(old), 470, 136);
    near(await hands.locate({ text: '草药' }), 470, 136);
});

test('a moving target is reported where it will be when the input arrives', async t => {
    const path = time => 40 + Math.abs((time * 0.08 + 440) % 880 - 440);
    const begin = performance.now();
    const { hands } = await connect(t, [button('远方来的商人', 0, 60, { move: time => ({ x: path(time), y: 0 }) })]);
    const seen = await hands.view();
    let checked = 0;
    for (let i = 0; i < 5; i++) {
        const result = await hands.locate({ frame: seen.frame, n: 1 });
        const here = path(performance.now() - begin) + 50;
        // 电脑很忙时宁可报找不到.
        if (result.status === 'missing') continue;
        checked++;
        near(result, here, 76, 25);
    }
    assert.ok(checked >= 3);
});

test('a moving target is not pressed once its position is too old', async t => {
    const path = time => 40 + Math.abs((time * 0.2 + 440) % 880 - 440);
    const merchant = button('远方来的商人', 0, 60, { move: time => ({ x: path(time), y: 0 }) });
    const { hands, screen } = await connect(t, [merchant, button('地图', 380, 240)]);
    const press = async (text, delay) => {
        const { box } = await hands.locate({ text });
        await wait(delay);
        return hands.perform({ do: 'click', at: { x: box.x + box.w / 2, y: box.y + box.h / 2 } });
    };
    assert.deepEqual(await press('远方来的商人', 0), { sent: true });
    screen.sent.length = 0;
    await assert.rejects(press('远方来的商人', 400), { code: 'NOT_SENT' });
    assert.deepEqual(screen.sent, []);
    assert.deepEqual(await press('地图', 400), { sent: true });
});

test('two alike buttons are never told apart by position', async t => {
    const { hands, screen } = await connect(t, [button('确认', 20, 220), button('确认', 500, 220), button('地图', 260, 40)]);
    const seen = await hands.view();
    const [left, right] = seen.items.filter(item => item.text === '确认');
    const { frame } = seen;
    for (const target of [{ text: '确认' }, { frame, n: left.n }, { frame, n: right.n }, { frame, box: left.box }]) {
        const result = await hands.locate(target);
        assert.equal(result.status, 'ambiguous', JSON.stringify(target));
        assert.equal(result.boxes.length, 2);
    }
    // 目标消失后, 剩下的那个也不能当成它.
    screen.elements = screen.elements.slice(1);
    assert.notEqual((await hands.locate({ frame: seen.frame, n: left.n })).status, 'found');
});

test('identical buttons in a list are told apart by what stands next to them, also after the list moved', async t => {
    const rows = shift => ['每日登录', '每周任务', '成就奖励'].flatMap((name, index) =>
        [button(name, 40, 20 + index * 90 + shift, { w: 160 }), button('领取', 260, 20 + index * 90 + shift)]);
    const { hands, screen } = await connect(t, rows(0));
    const seen = await hands.view();
    const second = seen.items.filter(item => item.text === '领取')[1];
    near(await hands.locate({ frame: seen.frame, n: second.n }), 310, 126);
    screen.elements = rows(50);
    near(await hands.locate({ frame: seen.frame, n: second.n }), 310, 176);
    // 整行换了内容, 位置没变.
    screen.elements = rows(0).map(item => item.text === '每周任务' ? { ...item, text: '限时挑战' } : item);
    assert.notEqual((await hands.locate({ frame: seen.frame, n: second.n })).status, 'found');
    assert.equal((await hands.locate({ text: '领取' })).status, 'ambiguous');
});

test('a target that vanished or changed its text is missing', async t => {
    const { hands, screen } = await connect(t, [button('领取', 60, 220), button('地图', 380, 240)]);
    const seen = await hands.view();
    const old = { frame: seen.frame, n: numbered(seen, '领取') };
    screen.elements = [button('已领取', 60, 220), button('地图', 380, 240)];
    assert.deepEqual(await hands.locate(old), { status: 'missing' });
    screen.elements = [button('地图', 380, 240)];
    assert.deepEqual(await hands.locate(old), { status: 'missing' });
    assert.deepEqual(await hands.locate({ frame: seen.frame, box: seen.items.find(item => item.text === '领取').box }), { status: 'missing' });
    assert.deepEqual(await hands.locate({ text: '领取' }), { status: 'missing' });
    assert.deepEqual(await hands.locate({ text: ' ' }), { status: 'missing' });
});

test('a text prefers the whole line and otherwise points at its part of the line', async t => {
    const { hands, screen } = await connect(t, [button('合成台', 40, 40), button('合成', 300, 40), button('确认取消', 300, 240)]);
    near(await hands.locate({ text: '合成' }), 350, 56);
    near(await hands.locate({ text: ' 取 消 ' }), 362, 256);
    screen.elements = [button('确认', 40, 40), button('再次确认', 300, 40), button('确认确认', 300, 240)];
    near(await hands.locate({ text: '确认' }), 90, 56);
    screen.elements = screen.elements.slice(1);
    assert.equal((await hands.locate({ text: '确认' })).boxes.length, 3);
});

test('an icon is found by its look', async t => {
    const icon = { x: 80, y: 230, w: 30, h: 30, mark: 2654435 };
    const { hands, screen } = await connect(t, [icon, { ...icon, x: 200, mark: 777767777 }, button('地图', 380, 240)]);
    const seen = await hands.view();
    const box = { x: 80 / WIDE, y: 230 / HIGH, w: 30 / WIDE, h: 30 / HIGH };
    near(await hands.locate({ frame: seen.frame, box }), 95, 245);
    screen.elements = [{ ...icon, x: 500, y: 60 }, { ...icon, x: 200, mark: 777767777 }];
    near(await hands.locate({ frame: seen.frame, box }), 515, 75);
    screen.elements = [{ ...icon, x: 500, y: 60 }, icon];
    assert.equal((await hands.locate({ frame: seen.frame, box })).status, 'ambiguous');
    for (const bad of [{ x: 0.9, y: 0, w: 0.3, h: 0.1 }, { x: 0, y: 0, w: 0, h: 0.1 }, { x: NaN, y: 0, w: 1, h: 1 }, undefined]) {
        await assert.rejects(hands.locate({ frame: seen.frame, box: bad }), /目标/);
    }
});

test('a loose box still finds its target while the background moves behind it', async t => {
    const icon = { x: 80, y: 50, w: 44, h: 30, mark: 2654435 };
    const { hands, screen } = await connect(t, [icon, button('商人', 300, 50)], { animated: true });
    const seen = await hands.view();
    const loose = ({ x, y, w, h }, by) => ({ x: (x - by) / WIDE, y: (y - by) / HIGH, w: (w + by * 2) / WIDE, h: (h + by * 2) / HIGH });
    const boxes = [loose(icon, 8), loose(button('商人', 300, 50), 24)];
    await wait(40);
    near(await hands.locate({ frame: seen.frame, box: boxes[0] }), 102, 65);
    near(await hands.locate({ frame: seen.frame, box: boxes[1] }), 350, 66);
    screen.elements = [{ ...icon, x: 480 }, button('商人', 200, 100)];
    near(await hands.locate({ frame: seen.frame, box: boxes[0] }), 502, 65);
    near(await hands.locate({ frame: seen.frame, box: boxes[1] }), 250, 116);
});

test('a box with several texts is only the same while all of them are', async t => {
    const card = (price, x) => [button('购买', x, 200), button(price, x, 236)];
    const { hands, screen } = await connect(t, [...card('一百金币', 80), button('地图', 380, 240)]);
    const seen = await hands.view();
    const box = { x: 80 / WIDE, y: 200 / HIGH, w: 100 / WIDE, h: 68 / HIGH };
    near(await hands.locate({ frame: seen.frame, box }), 130, 234);
    screen.elements = [...card('一百金币', 240), button('地图', 460, 240)];
    near(await hands.locate({ frame: seen.frame, box }), 290, 234);
    screen.elements = [...card('五百金币', 80), button('地图', 380, 240)];
    assert.deepEqual(await hands.locate({ frame: seen.frame, box }), { status: 'missing' });
});

test('an empty field is found by what surrounds it, and a place with nothing around is not a target', async t => {
    const field = { x: 200, y: 230, w: 160, h: 30, fill: [12, 14, 20] };
    const { hands, screen } = await connect(t, [button('名字', 90, 230), field]);
    const seen = await hands.view();
    const inside = { x: 230 / WIDE, y: 236 / HIGH, w: 60 / WIDE, h: 16 / HIGH };
    near(await hands.locate({ frame: seen.frame, box: inside }), 260, 244);
    screen.elements = [button('名字', 90, 200), { ...field, y: 200 }];
    near(await hands.locate({ frame: seen.frame, box: inside }), 260, 214);
    // 移到画面边缘后, 用来定位的四周已经不完整.
    screen.elements = [button('名字', 90, 325), { ...field, y: 325 }];
    assert.deepEqual(await hands.locate({ frame: seen.frame, box: inside }), { status: 'missing' });
    screen.elements = [button('名字', 90, 230)];
    assert.deepEqual(await hands.locate({ frame: seen.frame, box: inside }), { status: 'missing' });
    const nowhere = await hands.locate({ frame: seen.frame, box: { x: 0.9, y: 0.02, w: 0.05, h: 0.05 } });
    assert.equal(nowhere.status, 'ambiguous');
});

test('a button that keeps changing its look is accepted once it was read twice in one place', async t => {
    const { hands, screen } = await connect(t, [button('地图', 40, 240)]);
    let shade = 0;
    // 每次画出来都在深字浅底和浅底深字之间来回变.
    screen.elements = {
        *[Symbol.iterator]() {
            shade = (shade + 1) % 2;
            yield button('继续', 380, 240, shade ? { fill: [250, 250, 250], clear: 0.1 } : { fill: [20, 30, 40] });
        }
    };
    near(await hands.locate({ text: '继续' }), 430, 256);
});

test('an interruption ends a search at once, even when the window hangs', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)]);
    const seen = await hands.view();
    screen.elements = [];
    const { track } = screen.engine;
    const stop = new AbortController();
    screen.engine.track = async (...args) => { stop.abort(); return track(...args); };
    const { reads } = screen;
    await assert.rejects(hands.locate({ frame: seen.frame, n: 1 }, { signal: stop.signal }), { name: 'AbortError' });
    assert.equal(screen.reads, reads);
    screen.engine.capture = () => new Promise(() => {});
    const start = performance.now();
    await assert.rejects(hands.view({ signal: AbortSignal.timeout(30) }), { name: 'TimeoutError' });
    assert.ok(performance.now() - start < 1000);
});

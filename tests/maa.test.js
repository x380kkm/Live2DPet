'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');
const { createHands } = require('../adapters/maa');
const { openEngine, checkModel } = require('../adapters/maa/engine');
const { pickWindow } = require('../adapters/maa/windows');
const { keyCode } = require('../adapters/maa/keys');
const release = require('../adapters/maa/release.json');
const { WIDE, HIGH, window, fakeScreen, connect, button, near } = require('./maa-screen.test');

test('the binding is a pinned stable release and every model file has a fixed official source and digest', () => {
    const { dependencies } = require('../package.json');
    const locked = require('../package-lock.json').packages['node_modules/@maaxyz/maa-node'];
    assert.match(release.maaNode, /^\d+\.\d+\.\d+$/);
    assert.deepEqual([dependencies['@maaxyz/maa-node'], locked.version], [release.maaNode, release.maaNode]);
    assert.match(release.ocr.source, /^https:\/\/raw\.githubusercontent\.com\/MaaXYZ\/MaaCommonAssets\/[0-9a-f]{40}\/OCR\//);
    assert.deepEqual(Object.keys(release.ocr.files).sort(), ['det.onnx', 'keys.txt', 'rec.onnx']);
    for (const digest of Object.values(release.ocr.files)) assert.match(digest, /^[0-9a-f]{64}$/);
});

test('the bundled model is the official one, and missing or altered files are refused', async t => {
    await checkModel();
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-maa-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const refused = { code: 'NOT_INSTALLED', message: /重新取得/ };
    await assert.rejects(checkModel(folder), refused);
    for (const name of Object.keys(release.ocr.files)) await fs.writeFile(path.join(folder, name), 'other content');
    await assert.rejects(checkModel(folder), refused);
});

test('a window is chosen by process and exact title, never by a guess', () => {
    const list = [{ pid: 7, title: '游戏', handle: '1' }, { pid: 7, title: '设置', handle: '2' }, { pid: 8, title: '游戏', handle: '3' }];
    assert.equal(pickWindow(list, { pid: 7, title: '游戏' }).handle, '1');
    assert.equal(pickWindow(list, { pid: 8 }).handle, '3');
    assert.throws(() => pickWindow(list, { pid: 7 }), { code: 'WINDOW_AMBIGUOUS' });
    for (const wanted of [{ pid: 9 }, { pid: 7, title: '游' }, {}, undefined]) assert.throws(() => pickWindow(list, wanted), { code: 'WINDOW_GONE' });
});

test('a view numbers the texts in reading order and old frames expire', async t => {
    const { hands, screen } = await connect(t, [button('丁', 400, 214), button('乙', 300, 40), button('甲', 20, 44), button('丙', 20, 210)]);
    const first = await hands.view();
    assert.deepEqual([first.width, first.height], [WIDE, HIGH]);
    assert.equal((await sharp(first.image).metadata()).format, 'png');
    assert.deepEqual(first.items.map(({ n, text }) => `${n}${text}`), ['1甲', '2乙', '3丙', '4丁']);
    assert.ok(first.items.every(({ box }) => box.x > 0 && box.x + box.w < 1 && box.y > 0 && box.y + box.h < 1));
    const ids = new Set([first.frame]);
    for (let i = 0; i < 8; i++) ids.add((await hands.view()).frame);
    assert.equal(ids.size, 9);
    near(await hands.locate({ frame: first.frame, n: 1 }), 70, 60);
    for (let i = 0; i < 8; i++) await hands.view();
    const { reads } = screen;
    assert.deepEqual(await hands.locate({ frame: first.frame, n: 1 }), { status: 'missing' });
    assert.deepEqual(await hands.locate({ frame: 'elsewhere-1', n: 1 }), { status: 'missing' });
    assert.deepEqual(await hands.locate({ frame: [...ids].at(-1), n: 9 }), { status: 'missing' });
    assert.equal(screen.reads, reads);
    await assert.rejects(hands.changed({ x: 0, y: 0, w: 1, h: 1 }, first.frame), { code: 'FRAME_GONE' });
});

test('only a visible difference inside the region counts as a change', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)], { animated: true });
    const { frame } = await hands.view();
    const region = { x: 370 / WIDE, y: 230 / HIGH, w: 120 / WIDE, h: 52 / HIGH };
    await wait(60);
    assert.equal(await hands.changed(region, frame), false);
    assert.equal(await hands.changed({ x: 0, y: 0, w: 1, h: 1 }, frame), true);
    screen.elements = [button('停止', 380, 240)];
    assert.equal(await hands.changed(region, frame), true);
    screen.elements = [button('开始', 380, 240), button('提示', 40, 300)];
    assert.equal(await hands.changed(region, frame), false);
    assert.equal(await hands.changed({ x: 0, y: 0.55, w: 1, h: 0.45 }, frame), true);
});

test('actions reach the window as raw client pixels in the right order', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)]);
    const run = async action => {
        screen.sent.length = 0;
        assert.deepEqual(await hands.perform(action), { sent: true });
        return structuredClone(screen.sent);
    };
    assert.deepEqual(await run({ do: 'click', at: { x: 0.5, y: 0.25 } }), [['down', 960, 270, 0], ['up', 0]]);
    // The number of the contact is the mouse button.
    assert.deepEqual(await run({ do: 'click', at: { x: 0.5, y: 0.25 }, button: 'right' }), [['down', 960, 270, 1], ['up', 1]]);
    assert.deepEqual(await run({ do: 'click', at: { x: 1, y: 1 } }), [['down', 1919, 1079, 0], ['up', 0]]);
    assert.deepEqual(await run({ do: 'double', at: { x: 0, y: 0 } }), [['down', 0, 0, 0], ['up', 0], ['down', 0, 0, 0], ['up', 0]]);
    assert.deepEqual(await run({ do: 'key', key: 'Enter' }), [['keyDown', 13], ['keyUp', 13]]);
    assert.deepEqual(await run({ do: 'type', text: 'a你' }), [['type', 'a'], ['type', '你']]);
    const swipe = await run({ do: 'swipe', at: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, ms: 120 });
    assert.deepEqual([swipe[0], swipe.at(-1)], [['down', 384, 540, 0], ['up', 0]]);
    const steps = swipe.slice(1, -1);
    assert.ok(steps.length >= 3 && steps.every(([name, , y]) => name === 'move' && y === 540));
    assert.ok(steps.every(([, x], index) => !index || x >= steps[index - 1][1]));
    assert.deepEqual(steps.at(-1), ['move', 1536, 540]);
    // A wheel only turns in notches, and a little is still one of them.
    assert.deepEqual(await run({ do: 'scroll', at: { x: 0.5, y: 0.25 }, by: 0.4 }), [['scroll', 960, 270, 1], ['scroll', 960, 270, 1]]);
    assert.deepEqual(await run({ do: 'scroll', at: { x: 0.5, y: 0.25 }, by: -0.01 }), [['scroll', 960, 270, -1]]);
    assert.deepEqual(await run({ do: 'key', key: 'shift+w' }), [['keyDown', 16], ['keyDown', 87], ['keyUp', 87], ['keyUp', 16]]);
});

test('the view turns by how far the mouse moves, which may be further than the window is wide', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)]);
    const run = async state => {
        screen.sent.length = 0;
        await hands.hold(state);
        return structuredClone(screen.sent);
    };
    assert.deepEqual(await run({ by: { x: 0.25, y: 0 } }), [['move', 1440, 540]], 'it begins in the middle');
    assert.deepEqual(await run({ by: { x: 1, y: -1 } }), [['move', 3360, -540]]);
    assert.deepEqual(await run({ down: true }), [['down', 3360, -540, 0]], 'pressing does not turn it back');
    assert.deepEqual(await run({ down: false }), [['up', 0]]);
    await hands.perform({ do: 'click', at: { x: 0.5, y: 0.5 } });
    assert.deepEqual(await run({ by: { x: 0.1, y: 0 } }), [['move', 1152, 540]], 'it goes on from the last click');
    for (let i = 0; i < 6; i++) await hands.hold({ by: { x: 5, y: 0 } });
    assert.deepEqual(await run({ by: { x: 5, y: 0 } }), [['move', 32767, 540]], 'a message has no room for more');
});

test('key names cover the common single keys', () => {
    const known = { shift: 16, Control: 17, alt: 18, a: 65, Z: 90, 0: 48, f1: 112, F12: 123, ' ': 32, space: 32, Esc: 27, ArrowUp: 38, delete: 46 };
    for (const [name, code] of Object.entries(known)) assert.equal(keyCode(name), code, name);
    for (const name of ['win', 'ctrl+c', 'f13', '', 'constructor', undefined, 5]) assert.equal(keyCode(name), undefined, String(name));
});

test('what was never sent is reported as such, and what may have been sent never is', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)]);
    const at = { x: 0.5, y: 0.5 };
    for (const action of [undefined, {}, { do: 'click' }, { do: 'click', at: { x: 2, y: 0 } },
        { do: 'swipe', at }, { do: 'swipe', at, to: at, ms: -1 }, { do: 'key', key: 'win+r' },
        { do: 'type', text: '' }, { do: 'type', text: 'a\nb' }, { do: 'type', text: 'a', replace: true }, { do: 'click', at, button: 'other' }, { do: 'scroll', at }]) {
        await assert.rejects(hands.perform(action), { code: 'NOT_SENT' }, JSON.stringify(action));
    }
    await assert.rejects(hands.perform({ do: 'click', at }, { signal: AbortSignal.abort() }), { code: 'NOT_SENT' });
    assert.deepEqual(screen.sent, []);

    screen.refuse.add('down');
    await assert.rejects(hands.perform({ do: 'click', at }), { code: 'NOT_SENT', message: /管理员/ });
    screen.refuse = new Set(['up']);
    await assert.rejects(hands.perform({ do: 'click', at }), { code: 'UNKNOWN' });
    screen.refuse = new Set();
    const long = [{ do: 'double', at }, { do: 'swipe', at, to: { x: 0.9, y: 0.9 }, ms: 400 }, { do: 'type', text: '一二三四五六七八九十' }];
    for (const action of long) {
        screen.sent.length = 0;
        screen.delay = 15;
        await assert.rejects(hands.perform(action, { signal: AbortSignal.timeout(90) }), { code: 'UNKNOWN' }, action.do);
        const presses = screen.sent.filter(([name]) => name === 'down').length;
        assert.equal(screen.sent.filter(([name]) => name === 'up').length, presses, 'the button never stays pressed');
    }
    screen.alive = false;
    screen.sent.length = 0;
    await assert.rejects(hands.perform({ do: 'click', at }), { code: 'NOT_SENT', reason: 'window_gone' });
    assert.deepEqual(screen.sent, []);
    await assert.rejects(hands.view(), { code: 'WINDOW_GONE' });
});

test('release lets go within 100 ms, ends the running action and can be repeated', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)]);
    screen.delay = 10;
    const swipe = { do: 'swipe', at: { x: 0, y: 0 }, to: { x: 1, y: 1 }, ms: 3000 };
    for (const [action, release] of [[swipe, 'up'], [{ do: 'key', key: 'a' }, 'keyUp']]) {
        screen.sent.length = 0;
        const running = hands.perform(action).then(() => 'sent', error => error.code);
        await wait(30);
        const start = performance.now();
        await hands.release();
        assert.ok(performance.now() - start < 100);
        assert.equal(screen.sent.at(-1)[0], release);
        const count = screen.sent.length;
        await hands.release();
        assert.equal(await running, action.do === 'swipe' ? 'UNKNOWN' : 'sent');
        assert.equal(screen.sent.length, count, 'nothing follows the release');
    }
    screen.sent.length = 0;
    await hands.perform({ do: 'click', at: { x: 0.5, y: 0.5 } });
    assert.equal(screen.sent.length, 2);
});

test('closing lets go, stops further work and leaves the window alone', async t => {
    const { hands, screen } = await connect(t, [button('开始', 380, 240)]);
    const running = hands.perform({ do: 'swipe', at: { x: 0, y: 0 }, to: { x: 1, y: 1 }, ms: 3000 }).catch(error => error.code);
    await wait(30);
    await Promise.all([hands.close(), hands.close()]);
    assert.equal(await running, 'UNKNOWN');
    assert.equal(screen.sent.at(-1)[0], 'up');
    assert.deepEqual([screen.closed, screen.alive], [true, true]);
    await assert.rejects(hands.view(), /断开/);
    await assert.rejects(hands.locate({ text: '开始' }), /断开/);
    await assert.rejects(hands.perform({ do: 'click', at: { x: 0, y: 0 } }), { code: 'NOT_SENT' });
});

test('an aborted, blank or failed connection leaves nothing open', async () => {
    const find = async () => ({ handle: '1' });
    const never = { find, open: async () => assert.fail('must not open') };
    await assert.rejects(createHands({ window, signal: AbortSignal.abort() }, never), { name: 'AbortError' });
    for (const [alive, code] of [[true, 'NO_PICTURE'], [false, 'WINDOW_GONE']]) {
        const screen = Object.assign(fakeScreen([]), { alive });
        await assert.rejects(createHands({ window }, { find, open: async () => screen.engine }), { code });
        assert.equal(screen.closed, true);
    }
});

// 真实的识别只需要模型, 不需要窗口.
test('the installed MaaFramework reads and finds a drawn text without any window', { skip: process.platform !== 'win32' && 'MaaFramework 的窗口操作需要 Windows' }, async t => {
    const engine = await openEngine();
    t.after(() => engine.close());
    const text = { text: '<span foreground="white">领取奖励</span>', font: 'Microsoft YaHei UI 18', rgba: true, dpi: 96 };
    const { data: label, info } = await sharp({ text }).png().toBuffer({ resolveWithObject: true });
    const picture = (left, top) => sharp({ create: { width: 800, height: 450, channels: 3, background: '#26304a' } })
        .composite([{ input: label, left, top }]).png().toBuffer();
    const [first, second] = await Promise.all([picture(120, 90), picture(503, 301)]);
    const [item, ...rest] = await engine.read(first);
    assert.deepEqual([item.text, rest.length], ['领取奖励', 0]);
    assert.ok(Math.abs(item.x + item.w / 2 - 120 - info.width / 2) < 8 && Math.abs(item.y + item.h / 2 - 90 - info.height / 2) < 8);
    const patch = await sharp(first).extract({ left: 120, top: 90, width: info.width, height: info.height }).png().toBuffer();
    const [best] = (await engine.match(second, patch)).sort((a, b) => b.score - a.score);
    assert.deepEqual([best.x, best.y], [503, 301]);
    assert.ok(best.score > 0.99);
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { pageHands } = require('../adapters/web');
const { createCamera } = require('../adapters/web/camera');

const lost = Object.assign(new Error('与浏览器的连接断了'), { delivered: true });
const refused = new Error('正在重连');
// Records what a page receives. `answer` decides how and when the browser confirms it.
function fakePage(answer = async () => ({})) {
    const sent = [];
    return { sent, alive: () => true, size: { width: 1000, height: 500 }, send: (_, params) => { sent.push(params); return answer(params); } };
}
const at = { x: 0.5, y: 0.2 };

test('a click goes out in one piece and uses the pixels of the page', async () => {
    const page = fakePage();
    await pageHands(page).perform({ do: 'click', at });
    assert.deepEqual(page.sent.map(({ type, x, y, buttons }) => [type, x, y, buttons]),
        [['mouseMoved', 500, 100, undefined], ['mousePressed', 500, 100, 1], ['mouseReleased', 500, 100, undefined]]);
});

test('the answer to a question of the page is ready before the click that brings it up', async () => {
    const page = fakePage(), order = [];
    const { send } = page;
    Object.assign(page, { answering: text => order.push(text), send: (method, params) => { order.push(params.type); return send(method, params); } });
    const hands = pageHands(page);
    await hands.perform({ do: 'click', at, answer: 'TT' });
    assert.deepEqual(order, ['TT', 'mouseMoved', 'mousePressed', 'mouseReleased']);
    order.length = 0;
    await hands.perform({ do: 'click', at });
    assert.equal(order[0], 'mouseMoved');
});

test('resting and scrolling press nothing', async () => {
    const page = fakePage();
    const hands = pageHands(page);
    await hands.perform({ do: 'hover', at });
    await hands.perform({ do: 'scroll', at, by: -1 });
    assert.deepEqual(page.sent.map(({ type, deltaY, buttons }) => [type, deltaY, buttons]), [['mouseMoved', undefined, undefined], ['mouseWheel', -400, undefined]]);
});

test('a series of clicks does not wait for the network each time, but its last click confirms them all', async () => {
    let confirmed = 0;
    const page = fakePage(() => new Promise(resolve => setTimeout(() => { confirmed++; resolve({}); }, 60)));
    const hands = pageHands(page);
    const started = performance.now();
    for (let i = 0; i < 3; i++) await hands.perform({ do: 'click', at, burst: true });
    assert(performance.now() - started < 50);
    await hands.perform({ do: 'click', at });
    assert.equal(confirmed, 12);
});

test('an input that may have reached the page is never reported as not sent', async () => {
    for (const [error, code] of [[lost, 'UNKNOWN'], [refused, 'NOT_SENT']]) {
        const page = fakePage(async ({ type }) => { if (type === 'mousePressed') throw error; });
        await assert.rejects(pageHands(page).perform({ do: 'click', at }), { code });
    }
    const page = fakePage(async () => { throw lost; });
    const hands = pageHands(page);
    await hands.perform({ do: 'click', at, burst: true });
    await assert.rejects(hands.perform({ do: 'click', at }), { code: 'UNKNOWN' });
});

test('a series that was cut off does not spoil the clicks after it', async () => {
    let broken = true;
    const page = fakePage(async () => { if (broken) throw lost; });
    const hands = pageHands(page);
    for (let i = 0; i < 3; i++) await hands.perform({ do: 'click', at, burst: true });
    await assert.rejects(hands.perform({ do: 'click', at, burst: true }), { code: 'UNKNOWN' });
    broken = false;
    assert.deepEqual(await hands.perform({ do: 'click', at }), { sent: true });
});

test('a drag follows a path, and a key tells its name and can be held', async () => {
    const page = fakePage();
    const hands = pageHands(page);
    await hands.perform({ do: 'swipe', at: { x: 0, y: 0 }, path: [{ x: 1, y: 0 }, { x: 1, y: 1 }], ms: 400 });
    const [, down, ...moves] = page.sent.slice(0, -1);
    assert.equal(down.type, 'mousePressed');
    assert(moves.length >= 3 && moves.every(({ x, y }) => y === 0 || x === 999), 'along the edges, not across');
    assert.deepEqual([page.sent.at(-1).type, page.sent.at(-1).x, page.sent.at(-1).y], ['mouseReleased', 999, 499]);
    page.sent.length = 0;
    const started = performance.now();
    await hands.perform({ do: 'key', key: 'right', ms: 150 });
    assert(performance.now() - started > 120);
    assert.deepEqual(page.sent.map(({ type, key, code, windowsVirtualKeyCode }) => [type, key, code, windowsVirtualKeyCode]), [['rawKeyDown', 'ArrowRight', 'ArrowRight', 39], ['keyUp', 'ArrowRight', 'ArrowRight', 39]]);
    page.sent.length = 0;
    await hands.perform({ do: 'key', key: 'w' });
    assert.deepEqual(page.sent.map(({ type, key, code, text }) => [type, key, code, text]), [['keyDown', 'w', 'KeyW', 'w'], ['keyUp', 'w', 'KeyW', undefined]]);
    page.sent.length = 0;
    const holding = assert.rejects(hands.perform({ do: 'key', key: 'a', ms: 5000 }, { signal: AbortSignal.timeout(60) }), { code: 'UNKNOWN' });
    await holding;
    assert.deepEqual(page.sent.map(({ type }) => type), ['keyDown', 'keyUp']);
});

test('an interrupted click is not sent, and an interrupted swipe lets go', async () => {
    const page = fakePage();
    const hands = pageHands(page);
    await assert.rejects(hands.perform({ do: 'click', at }, { signal: AbortSignal.abort() }), { code: 'NOT_SENT' });
    assert.equal(page.sent.length, 0);
    const swipe = assert.rejects(hands.perform({ do: 'swipe', at, to: { x: 0.9, y: 0.2 }, ms: 3000 }), { code: 'UNKNOWN' });
    await new Promise(resolve => setTimeout(resolve, 70));
    await hands.release();
    await swipe;
    assert.equal(page.sent.at(-1).type, 'mouseReleased');
});

// A window of 1000 by 500 on a screen with two dots for every pixel. The lower right quarter is violet.
async function fakeWindow({ delay = () => 0, stuck = false, ...options } = {}) {
    const violet = { create: { width: 1000, height: 500, channels: 3, background: '#8a2be2' } };
    const picture = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#fff' } }).composite([{ input: violet, left: 1000, top: 500 }]).jpeg({ quality: 90 }).toBuffer();
    const asked = [];
    const send = async (method, params) => {
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0 }, cssLayoutViewport: { clientWidth: 1000 } };
        asked.push(params.clip ? 'part' : 'whole');
        await new Promise(resolve => setTimeout(resolve, params.clip ? 0 : delay()));
        if (!params.clip && stuck) throw lost;
        if (!params.clip) return { data: picture.toString('base64') };
        const { x, y, width, height } = params.clip;
        return { data: (await sharp(picture).extract({ left: x * 2, top: y * 2, width: width * 2, height: height * 2 }).resize({ width: Math.round(width * 2 * params.clip.scale) }).png().toBuffer()).toString('base64') };
    };
    return { asked, camera: createCamera({ send, size: { width: 1000, height: 500 }, ratio: 2, ...options }) };
}
const corner = { x: 0.75, y: 0.75, w: 0.1, h: 0.1 };
const isViolet = ([r, g, b]) => Math.abs(r - 138) < 6 && Math.abs(g - 43) < 6 && Math.abs(b - 226) < 6;

test('a picture of one place is cut out of the whole window, so that the window does not jump for those who watch', async () => {
    const { asked, camera } = await fakeWindow();
    const { width, height, data } = await camera.pixels({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, 50);
    assert.deepEqual([width, height, data.length], [50, 25, 50 * 25 * 3]);
    assert.deepEqual([...data.subarray(0, 3)], [255, 255, 255]);
    assert(isViolet(data.subarray(-3)), data.subarray(-3).join());
    const close = await sharp(await camera.photo({ area: corner })).metadata(), all = await sharp(await camera.photo()).metadata();
    assert.deepEqual([close.width, close.height], [1200, 600]);
    assert.deepEqual([all.width, all.height], [1000, 500]);
    assert.deepEqual(asked, ['whole', 'whole', 'whole']);
});

test('a window that is slow to show itself whole is asked for the place alone, until a later look finds it quick again', async () => {
    let delay = 150;
    const { asked, camera } = await fakeWindow({ delay: () => delay, slowMs: 100, retryMs: 300 });
    for (let k = 0; k < 3; k++) assert(isViolet((await camera.pixels(corner, 20)).data));
    assert.deepEqual(asked.splice(0), ['whole', 'whole', 'part']);
    delay = 0;
    await camera.photo({ area: corner });
    assert.deepEqual(asked.splice(0), ['part']);
    await new Promise(resolve => setTimeout(resolve, 320));
    await camera.pixels(corner, 20);
    await camera.photo({ area: corner });
    await camera.pixels(corner, 20);
    assert.deepEqual(asked, ['part', 'whole', 'whole'], 'a program that steers is never held up by the attempt');
});

test('a window that never shows itself whole is still seen, but a lost connection is reported', async () => {
    const { asked, camera } = await fakeWindow({ stuck: true, delay: () => 150, slowMs: 100 });
    assert(isViolet((await camera.pixels(corner, 20)).data));
    await camera.pixels(corner, 20);
    assert.deepEqual(asked, ['whole', 'part', 'part']);
    await assert.rejects((await fakeWindow({ stuck: true })).camera.pixels(corner, 20), lost);
});

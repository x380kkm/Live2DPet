'use strict';

// Can a program steer? It drives a car up to a line, moves a slider and drops a card, all in a hidden page and through
// the same loop that an AI uses. Parking takes a computer that is not busy, see `drive` in the fixture.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const sharp = require('sharp');
const { createPlay } = require('../../runtime/play');
const { webHands } = require('../../adapters/web');
const { page, forward, slide } = require('../fixtures/practice');

const DEBUG_PORT = 9378;
app.setPath('userData', path.join(process.env.ALICEVTB_CHECK_DIR, 'realtime'));
app.commandLine.appendSwitch('remote-debugging-port', String(DEBUG_PORT));
app.on('window-all-closed', () => {});

async function run() {
    await app.whenReady();
    const win = new BrowserWindow({ show: false, width: 1000, height: 700, useContentSize: true, webPreferences: { sandbox: true, backgroundThrottling: false } });
    const server = require('node:http').createServer((_, reply) => reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)).listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    const play = createPlay({ hands: webHands({ endpoint: `http://127.0.0.1:${DEBUG_PORT}` }) });
    await play.grant({ pid: 1, scripts: true });
    const { v } = await play.look();
    const texts = async () => Object.fromEntries((await play.look()).items.map(({ text }) => text.split(': ')).filter(pair => pair.length === 2));
    // A busy computer shows the result of a step later.
    const shows = async (name, value) => {
        let seen;
        for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 200))) if ((seen = (await texts())[name]) === value) return;
        assert.equal(seen, value, name);
    };
    const program = async (name, code, args = {}) => {
        let { script } = await play.script({ v, name, code, args, seconds: 60 });
        while (script.state === 'running') ({ script } = await play.look({ wait: 5 }));
        assert.equal(script.state, 'done', `${name}: ${script.error}`);
        return script.value;
    };
    const { from, to, rounds } = JSON.parse(await program('开过去', forward));
    assert.ok(from > 380 && to < 262 && to > 60, `from ${from} to ${to} in ${rounds} rounds`);
    let seen = await texts();
    assert.equal(seen['撞墙'], '0');
    await program('滑块', slide);
    seen = await texts();
    assert.ok(Math.abs(Number(seen['滑块']) - 72) <= 6, `slider ${seen['滑块']}`);

    const { frame } = await play.look();
    const spot = (x, y) => ({ x: x / 1000 - 0.01, y: y / 700 - 0.01, w: 0.02, h: 0.02 });
    await play.act({ v, frame, steps: [{ do: 'swipe', target: { box: spot(690, 350) }, to: { x: 0.9, y: 0.5 }, ms: 500 }] });
    await shows('卡片', '放好了卡片');
    const { frame: now } = await play.look();
    const written = await play.act({ v, frame: now, steps: [{ do: 'click', target: { box: spot(740, 420) } }, { do: 'type', text: 'Not a robot 你好' }] });
    assert.deepEqual(written.results.map(({ result }) => result), ['changed', 'changed']);
    await shows('按键', '12');
    assert.equal(await win.webContents.executeJavaScript('document.getElementById("name").value'), 'Not a robot 你好');
    // Clearing the field first, the right button, and two fingers that no function offers but a program can put together.
    const { frame: later } = await play.look();
    await play.act({ v, frame: later, steps: [{ do: 'click', target: { box: spot(740, 420) } }, { do: 'type', text: '新的', replace: true }] });
    assert.equal(await win.webContents.executeJavaScript('document.getElementById("name").value'), '新的');
    await play.act({ v, frame: later, steps: [{ do: 'click', target: { box: spot(900, 350) }, button: 'right' }] });
    await shows('右键', '1');
    await program('右键', 'await mouse({ x: args.x, y: args.y }); await mouse({ down: true, button: "right" }); await mouse({ down: false });', { x: 0.9, y: 0.5 });
    await shows('右键', '2');
    await program('两指', 'const touchPoints = [{ x: 880, y: 340, id: 0 }, { x: 920, y: 360, id: 1 }]; await raw("Input.dispatchTouchEvent", { type: "touchStart", touchPoints }); await sleep(100);');
    await shows('触摸', '2');
    assert.match(await play.script({ v, name: '越界', code: 'await raw("Runtime.evaluate", { expression: "1" })', seconds: 30 }).then(async ({ script }) => script.error ?? (await play.look({ wait: 20 })).script.error), /只能发输入消息/);
    // A program that ends leaves no key behind.
    await program('松手', 'await keys("left"); return 1;');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await win.webContents.executeJavaScript('down.size'), 0);
    // Pictures show the part of the page that is in view, also after scrolling.
    await win.webContents.executeJavaScript('scrollTo(0, 900)');
    // A busy computer paints the new place later. Colors come out of a compressed picture, so they may be a shade off.
    assert.ok(await program('看颜色', `
        let off = 999;
        for (const began = now(); now() - began < 20000 && off > 12; await sleep(200)) {
            const [r, g, b] = (await pixels({ x: 0.1, y: 0.5, w: 0.3, h: 0.5 }, 60)).at(0.2, 0.85);
            off = Math.abs(r - 138) + Math.abs(g - 43) + Math.abs(b - 226);
        }
        return off;`) <= 12, 'violet after scrolling');
    let taken = await play.script({ v, name: '拍照', code: 'await shot("紫色", { x: 0.12, y: 0.85, w: 0.02, h: 0.02 }); await shot("旁边", { x: 0.6, y: 0.85, w: 0.02, h: 0.02 });', seconds: 120 });
    while (taken.script.state === 'running') taken = await play.look({ wait: 20 });
    const { picture, shots, script: { state, error } } = taken;
    assert.deepEqual({ state, error, shots }, { state: 'done', error: undefined, shots: ['紫色', '旁边'] });
    // A hidden window that is short of time may still show the place before, so only the size is certain.
    const { width, height } = await sharp(picture.data).metadata();
    assert.ok(width > 900 && height > 300, `${width}x${height}`);
    await win.webContents.executeJavaScript('scrollTo(0, 0)');
    // The page starts anew, and the same connection goes on with it.
    const { results: [{ result }] } = await play.act({ v, steps: [{ do: 'key', key: 'F5' }] });
    assert.equal(result, 'changed');
    await shows('卡片', '没放');
    await play.close();
    server.close();
    console.log(`Drove from ${from} to ${to} in ${rounds} rounds, set the slider to ${seen['滑块']}, dropped the card and typed.`);
}

run().then(() => app.exit(0), error => { console.error(error.stack); app.exit(1); });

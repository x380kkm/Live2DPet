'use strict';

// Checks the lines, bubbles, poses and reactions of the character in hidden, muted windows with an isolated home.
const { app, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const execFile = promisify(require('node:child_process').execFile);
const { createVoices } = require('../../runtime/speech/prepare');
const { mcp } = require('../../bin/alice-client.cjs');

const output = process.env.ALICEVTB_CHECK_DIR;
const home = fs.mkdtempSync(path.join(output, 'performance-'));
const sample = path.resolve(__dirname, '../../.local/avatar/Hiyori'), parts = path.resolve(__dirname, '../../.local/live2d');
app.setPath('userData', home);
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('force-device-scale-factor', process.env.ALICEVTB_CHECK_DPI || '1');
const { boot } = require(process.env.ALICEVTB_TEST_ASAR ?
    path.join(process.env.ALICEVTB_TEST_ASAR, 'studio', 'main.js') : '../../studio/main');
const faults = [];
app.on('web-contents-created', (_event, web) => {
    web.on('console-message', event => { if (event.level === 'error') faults.push(event.message); });
    web.on('render-process-gone', (_event, detail) => faults.push(detail.reason));
    web.on('preload-error', (_event, _file, error) => faults.push(error.message));
});

// A steady tone, so that silence can only come from stopping it.
function tone(seconds) {
    const samples = 24000 * seconds;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(24000, 24);
    wav.writeUInt32LE(48000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(9000 * Math.sin(i / 9)), 44 + i * 2);
    return wav;
}

async function poll(condition, label, limit = 9000) {
    const end = performance.now() + limit;
    while (performance.now() < end) {
        if (await condition()) return;
        await wait(20);
    }
    throw new Error(`Timed out at ${label}. ${faults.join(', ')}`);
}

const js = (win, code) => win.webContents.executeJavaScript(code);

async function capture(win) {
    for (let attempt = 0; ; attempt++) {
        // A window that has just been resized may not have a frame yet.
        try { return await win.webContents.capturePage(); }
        catch (error) { if (attempt === 9) throw error; }
        await wait(60);
    }
}

// Hidden windows draw about one frame per second on their own. A capture draws the next one right away.
async function drawn(win, code) {
    await capture(win);
    return js(win, code);
}

async function shot(name, win) {
    for (let i = 0; i < 3; i++) {
        await capture(win);
        await wait(110);
    }
    fs.writeFileSync(path.join(output, name + '.png'), (await capture(win)).toPNG());
}

function covers(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

let mark = performance.now();
function lap(label) {
    if (process.env.ALICEVTB_CHECK_VERBOSE) console.log(label, Math.round(performance.now() - mark), 'ms');
    mark = performance.now();
}

async function run() {
    const { main, pet, presentation, director, service, close } =
        await boot({ home, show: false, withTray: false, tools: 'play' });
    const page = code => js(pet.window(), code);
    const spoken = [];
    const played = [];
    const { play } = director;
    // When the last line ended and when the next one could be heard.
    const turn = {};
    const finish = director.finish.bind(director);
    director.finish = sequence => { turn.ended = performance.now(); finish(sequence); };
    director.play = entry => { turn.began = performance.now(); played.push(entry.sequence); play(entry); };
    director.voices = createVoices({ speak: async text => { spoken.push(text); return tone(text === '这个先领掉' ? 1.5 : 6); } });

    async function states() {
        for (const state of ['listening', 'thinking', 'acting', 'offline']) {
            presentation.ai(state);
            await poll(() => page(`document.body.dataset.ai === '${state}'`), state);
            assert.equal(await page('document.querySelector(".alice-avatar").dataset.pose'), state);
            await poll(() => drawn(pet.window(), `[...document.querySelectorAll('.mark')].every(mark => {
                const { opacity, visibility } = getComputedStyle(mark);
                return mark.matches('.${state}') ? opacity === '1' : visibility === 'hidden';
            })`), `${state} mark`);
            await shot(`state-${state}`, pet.window());
        }
    }

    async function acknowledgement() {
        // The balloon appears in the upper left corner, which is empty before.
        const covered = image => {
            const { width } = image.getSize();
            const pixels = image.crop({ x: 0, y: 0, width: Math.round(width * 0.17), height: Math.round(width * 0.12) }).toBitmap();
            let count = 0;
            for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 200) count++;
            return count / (pixels.length / 4);
        };
        presentation.ai('listening');
        await wait(200);
        assert.ok(covered(await capture(pet.window())) < 0.2);
        const asked = performance.now();
        presentation.heard({ text: '别点那个' });
        await poll(async () => covered(await capture(pet.window())) > 0.45, 'visible acknowledgement', 2000);
        const reaction = performance.now() - asked;
        assert.ok(reaction < 300, `The user was acknowledged after ${Math.round(reaction)} ms`);
        await shot('heard', pet.window());
        presentation.ai('offline');
        presentation.heard({ text: '在吗' });
        await poll(() => page('document.getElementById("heard").textContent.includes("不在线")'), 'offline note');
        presentation.ai('thinking');
        await poll(() => page('document.getElementById("heard").dataset.shown === "false"'), 'note withdrawn');
        return reaction;
    }

    async function lines() {
        presentation.ai('acting');
        presentation.prepare([{ id: 'hit', cue: { text: '拿到了' } }, { id: 'miss', cue: { text: '咦, 没反应' } }]);
        await poll(() => spoken.length === 2, 'prepared results');
        presentation.perform({ id: 'why', kind: 'thought', cue: { text: '先把奖励拿了, 后面要用' } });
        presentation.perform({ id: 'plan', kind: 'before', cue: { text: '这个先领掉' } });
        await poll(async () => pet.bubble() && pet.thought() &&
            await js(pet.bubble(), 'document.body.dataset.shown === "true"') &&
            await js(pet.thought(), 'document.body.dataset.shown === "true"'), 'both bubbles');
        assert.equal(await js(pet.bubble(), 'document.getElementById("message-text").textContent'), '这个先领掉');
        assert.equal(await js(pet.thought(), 'document.getElementById("message-text").textContent'), '先把奖励拿了, 后面要用');
        assert.ok(!covers(pet.bubble().getBounds(), pet.thought().getBounds()));
        const style = win => js(win, 'getComputedStyle(document.querySelector(".sheet")).borderRadius + getComputedStyle(document.getElementById("message-text")).color');
        assert.notEqual(await style(pet.bubble()), await style(pet.thought()));
        await shot('bubble-speech', pet.bubble());
        await shot('bubble-thought', pet.thought());
        await poll(() => played.length === 1, 'plan is spoken');
        const window = pet.bubble();
        presentation.perform({ id: 'hit', kind: 'hit', cue: { text: '拿到了' } });
        presentation.discard(['miss']);
        // The plan is finished first. The result has been prepared and follows without a pause.
        assert.deepEqual([played.length, presentation.status().queued], [1, 1]);
        await poll(() => played.length === 2, 'result is spoken');
        const delay = turn.began - turn.ended;
        assert.ok(delay >= 0 && delay < 100, `The prepared result started ${Math.round(delay)} ms after the plan`);
        assert.deepEqual(spoken, ['拿到了', '咦, 没反应', '这个先领掉']);
        assert.equal(pet.bubble(), window);
        await poll(() => js(window, 'document.getElementById("message-text").textContent === "拿到了"'), 'result caption');
        assert.equal(await page('document.querySelector(".alice-avatar").dataset.emotion'), 'happy');
        await poll(() => page('Number(document.querySelector(".alice-avatar").style.getPropertyValue("--voice")) > 0.2'), 'moving lips');
        await shot('hit', pet.window());
        presentation.perform({ kind: 'say', cue: { text: '等一下再说' } });
        assert.equal(presentation.status().queued, 1);
    }

    // Listens to the signal behind the volume control. The device itself is muted for the whole test.
    async function silence() {
        await js(main, `(() => {
            const connect = AudioNode.prototype.connect;
            AudioNode.prototype.connect = function (target, ...rest) {
                if (target === this.context.destination) connect.call(this, window.tap ??= this.context.createAnalyser());
                return connect.call(this, target, ...rest);
            };
            window.loudness = () => {
                if (!window.tap) return 0;
                window.tap.fftSize = 256;
                const samples = new Float32Array(256);
                window.tap.getFloatTimeDomainData(samples);
                return Math.max(...samples.map(Math.abs));
            };
        })()`);
        presentation.perform({ kind: 'reply', cue: { text: '好, 我换右边那个' } });
        presentation.perform({ kind: 'thought', cue: { text: '右边的更安全' } });
        presentation.perform({ kind: 'say', cue: { text: '还没轮到的话' } });
        await poll(() => js(main, 'window.loudness() > 0.1'), 'audible line');
        await poll(() => pet.bubble() && js(pet.bubble(), 'document.body.dataset.shown === "true"'), 'visible line');
        const [bubble, thought] = [pet.bubble(), pet.thought()];
        const quiet = js(main, `new Promise(resolve => {
            const timer = setInterval(() => { if (window.loudness() < 0.002) { clearInterval(timer); resolve(Date.now()); } }, 2);
        })`);
        const hidden = win => js(win, `new Promise(resolve => {
            const timer = setInterval(() => { if (document.body.dataset.shown === 'false') { clearInterval(timer); resolve(Date.now()); } }, 2);
        })`);
        const gone = Promise.all([bubble, thought].map(hidden));
        await wait(120);
        const asked = Date.now();
        presentation.stop();
        const mute = await quiet - asked;
        const clear = Math.max(...await gone) - asked;
        assert.ok(mute < 100, `Audio stopped after ${mute} ms`);
        assert.ok(clear < 100, `Bubbles were cleared after ${clear} ms`);
        assert.equal(pet.bubble() || pet.thought(), null);
        assert.equal(presentation.status().queued, 0);
        assert.equal(presentation.status().speaking, false);
        const count = played.length;
        await wait(400);
        assert.equal(played.length, count);
        assert.equal(await js(main, 'window.loudness() < 0.002'), true);
        return { mute, clear };
    }

    async function clickThrough(label) {
        const win = pet.window();
        const { x, y, width, height } = win.getBounds();
        const ignored = [];
        const { setIgnoreMouseEvents } = win;
        win.setIgnoreMouseEvents = value => { ignored.push(value); setIgnoreMouseEvents.call(win, value); };
        const { getCursorScreenPoint } = screen;
        const move = async (u, v, expected) => {
            screen.getCursorScreenPoint = () => ({ x: Math.round(x + width * u), y: Math.round(y + height * v) });
            await poll(() => ignored.at(-1) === expected, `${label} cursor at ${u}, ${v}`);
        };
        try {
            await move(0.5, 0.5, false);
            assert.equal(await page('getComputedStyle(document.querySelector(".controls")).pointerEvents'), 'auto');
            await move(0.02, 0.3, true);
            await move(0.5, 0.8, false);
            await move(1.4, 0.8, true);
            assert.equal(await page('document.body.dataset.near'), 'false');
        } finally {
            Object.assign(screen, { getCursorScreenPoint });
            delete win.setIgnoreMouseEvents;
        }
    }

    async function makeRoom() {
        const pixels = rect => {
            const { x, y, width, height } = process.platform === 'win32' ? screen.dipToScreenRect(null, rect) : rect;
            return { x, y, w: width, h: height };
        };
        presentation.perform({ kind: 'say', cue: { text: '我让一下' } });
        await poll(() => pet.bubble(), 'caption');
        const before = pet.window().getBounds();
        const target = { x: before.x + 60, y: before.y + 200, width: 90, height: 40 };
        assert.equal(presentation.avoid(pixels(target)), true);
        assert.ok(!covers(pet.window().getBounds(), target));
        const { workArea } = screen.getDisplayMatching(before);
        const after = pet.window().getBounds();
        assert.ok(after.x >= workArea.x && after.x + after.width <= workArea.x + workArea.width);
        assert.equal(presentation.avoid(pixels(target)), false);
        const above = { x: after.x + 100, y: after.y - 60, width: 80, height: 30 };
        await poll(() => js(pet.bubble(), 'document.body.dataset.shown === "true"'), 'caption');
        presentation.avoid(pixels(above));
        await poll(() => !covers(pet.bubble().getBounds(), above) && !covers(pet.window().getBounds(), above), 'caption moved');
        presentation.stop();
        // Without any room beside the target the pet stays, but lets the click through.
        assert.equal(presentation.avoid(pixels(workArea)), false);
        const ignored = [];
        const win = pet.window();
        win.setIgnoreMouseEvents = value => ignored.push(value);
        const { getCursorScreenPoint } = screen;
        const place = win.getBounds();
        screen.getCursorScreenPoint = () => ({ x: place.x + 150, y: place.y + 150 });
        await wait(250);
        Object.assign(screen, { getCursorScreenPoint });
        delete win.setIgnoreMouseEvents;
        assert.ok(!ignored.includes(false));
        presentation.avoid(pixels({ ...workArea, width: 1, height: 1 }));
    }

    async function withoutWindow() {
        const warnings = [];
        const { warn } = console;
        console.warn = (...args) => warnings.push(args);
        const everything = () => {
            presentation.ai('acting');
            presentation.prepare([{ id: 'x', cue: { text: '准备' } }]);
            for (const kind of ['reply', 'hit', 'miss', 'before', 'say', 'thought', 'unknown']) {
                assert.equal(presentation.perform({ id: 'x', kind, cue: { text: '台词' } }), undefined);
            }
            presentation.heard({ text: '你好' });
            presentation.avoid({ x: 0, y: 0, w: 50, h: 50 });
            presentation.discard(['x']);
            presentation.stop();
        };
        try {
            pet.hide();
            everything();
            assert.equal(warnings.length, 0);
            for (const method of ['prepare', 'perform', 'discard', 'avoid']) {
                for (const input of [undefined, null, {}, [{}]]) assert.doesNotThrow(() => presentation[method](input));
            }
        } finally { console.warn = warn; }
        await presentation.show();
        await poll(() => page('document.body.dataset.ai === "acting"'), 'state after reopening');
        await poll(() => page('document.body.dataset.model === "fallback"'), 'character after reopening');
    }

    async function live2d() {
        const dir = path.join(home, 'model');
        fs.cpSync(sample, dir, { recursive: true });
        fs.cpSync(parts, path.join(home, 'live2d'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'expressions'));
        fs.writeFileSync(path.join(dir, 'expressions', '星星眼.exp3.json'), JSON.stringify({
            Type: 'Live2D Expression', FadeInTime: 0, FadeOutTime: 0, Parameters: [{ Id: 'ParamBrowLY', Value: 1, Blend: 'Add' }]
        }));
        const file = path.join(dir, 'Hiyori.model3.json');
        const original = fs.readFileSync(file);
        await service.character.set({ modelFile: file }, true);
        await poll(() => page('document.body.dataset.model === "live2d"'), 'Live2D model', 20000);
        await page(`(() => {
            const model = PIXI.live2d.Live2DModel.prototype;
            const { motion } = model;
            window.motions = [];
            model.motion = function (...args) {
                window.live = this;
                return motion.apply(this, args).then(started => { window.motions.push([args[0], started]); return started; });
            };
        })()`);
        presentation.perform({ kind: 'say', cue: { text: '看我的', motion: 'TapBody' } });
        await poll(() => drawn(pet.window(), 'window.motions.length === 1'), 'model motion');
        assert.deepEqual(await page('window.motions'), [['TapBody', true]]);
        presentation.perform({ kind: 'say', cue: { text: '好耶', motion: '星星眼' } });
        const expression = 'window.live.internalModel.motionManager.expressionManager';
        await poll(() => drawn(pet.window(), `${expression}.currentExpression !== ${expression}.defaultExpression`), 'model expression');
        presentation.stop();
        await poll(() => page(`${expression}.currentExpression === ${expression}.defaultExpression`), 'expression reset');
        assert.equal(await page('window.motions.length'), 1);
        await clickThrough('Live2D');
        presentation.ai('acting');
        await shot('state-live2d', pet.window());
        assert.deepEqual(fs.readFileSync(file), original);
    }

    // The path of a real AI client and of the user in a terminal.
    async function connected() {
        const cli = (...args) => execFile('node', [path.join(home, 'bin', 'alice.cjs'), '--home', home, ...args], { windowsHide: true });
        const { tools } = await mcp(home, 'tools/list');
        assert.deepEqual(tools.map(tool => tool.name).sort(), ['act', 'look', 'say', 'script', 'table']);
        assert.match(JSON.stringify(tools.find(tool => tool.name === 'say')), /nod/);
        await mcp(home, 'tools/call', { name: 'say', arguments: { text: '准备好了', motion: 'nod' } });
        await poll(() => pet.bubble() && js(pet.bubble(), 'document.getElementById("message-text").textContent === "准备好了"'), 'line of the AI');
        await poll(() => page('document.body.dataset.ai === "thinking"'), 'presence of the AI');
        await cli('tell', '先别点那个');
        await poll(() => page('document.getElementById("heard").textContent === "嗯!"'), 'words of the user');
        await cli('stop');
        await poll(() => !pet.bubble(), 'stop of the user', 1000);
    }

    try {
        await poll(() => page('document.body.dataset.model === "fallback"'), 'built-in character');
        await poll(() => js(main, 'document.body.dataset.ready === "true"'), 'audio owner');
        assert.equal(main.isVisible() || pet.window().isVisible(), false);
        lap('boot');
        await states();
        lap('states');
        const reaction = await acknowledgement();
        lap('acknowledgement');
        await lines();
        lap('lines');
        const { mute, clear } = await silence();
        lap('silence');
        await clickThrough('built-in');
        lap('click-through');
        await makeRoom();
        lap('room');
        await withoutWindow();
        lap('no window');
        await connected();
        lap('connected');
        if (fs.existsSync(sample) && fs.existsSync(parts)) await live2d();
        lap('Live2D');
        assert.equal([main, pet.window(), pet.bubble(), pet.thought()].some(win => win?.isVisible()), false);
        assert.deepEqual(faults, []);
        console.log(`Lines, thoughts, AI states and stepping aside passed. Acknowledged in ${Math.round(reaction)} ms, ` +
            `silent in ${mute} ms, cleared in ${clear} ms.`);
    } finally { await close(); }
}

run().then(() => app.exit(0)).catch(error => { console.error(error, faults); app.exit(1); });

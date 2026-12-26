'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Toolbox } = require('../runtime/play/toolbox');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { fakeClock, fakeWindow, fakeStage, ready } = require('./fixtures/play');

const allowed = { pid: 42, scripts: true };
async function until(condition, label, limit = 5000) {
    for (const end = performance.now() + limit; performance.now() < end; await delay(5)) if (condition()) return;
    assert.fail(`timed out: ${label}`);
}
// A field that grows by one with every click.
const farm = () => Object.assign(fakeWindow({ texts: ['采集', '木材 0/50'],
    onInput: (_, state) => { state.texts = ['采集', `木材 ${state.inputs.length}/50`]; } }), { moved: true });

test('a program looks, decides, acts and speaks through the same steps, and its end wakes the AI', async t => {
    const { play, window, stage } = await ready(t, { window: farm(), grant: allowed });
    const { script } = await play.script({ v: 2, name: '攒木材', seconds: 60, code: `
        for (;;) {
            const { items } = await look();
            const wood = number(items[1].text);
            log('木材', wood);
            if (wood >= 6) { await say('木材够了'); return wood; }
            const result = await act({ do: 'click', target: { n: 1 }, times: 2 });
            if (result.result !== 'changed' && result.result !== 'none') throw new Error(result.result);
        }` });
    assert.equal(script.name, '攒木材');
    const seen = script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
    // Every line is told once, in the reply that comes first.
    const lines = [...new Set([script, seen])].flatMap(({ log = [] }) => log);
    assert.deepEqual([seen.state, seen.value, lines.at(-1), new Set(lines).size], ['done', '6', '木材 6', lines.length]);
    assert.equal(window.inputs.length, 6);
    assert(stage.spoken().includes('say: 木材够了'));
    assert.equal((await play.look()).script, undefined, 'the end is told once');
});

test('100 words of the user at random moments end a running program without a single later input', async t => {
    const { play, window } = await ready(t, { window: farm(), grant: allowed });
    let running = 0;
    for (let round = 0; round < 100; round++) {
        const { v } = play.status();
        const { script } = await play.script({ v, seconds: 60, code: 'for (;;) await act({ do: "click", target: { text: "采集" }, times: 3 });' });
        if (script.state === 'running') running++;
        await delay(Math.random() * 12);
        play.tell({ text: `第 ${round} 句` });
        const sent = window.inputs.length;
        await delay(6);
        assert.equal(window.inputs.length, sent, `round ${round}`);
        const { script: end } = await play.look();
        assert.deepEqual([end.state, end.reason], ['stopped', 'outdated']);
        play.say({ v: play.status().v, text: '好' });
    }
    assert.equal(running, 100);
});

test('a program that is started again by its name runs as long as before', async t => {
    const { play } = await ready(t, { window: farm(), grant: allowed });
    const left = async input => {
        const started = performance.now();
        const { script } = await play.script({ v: 2, name: '采集', ...input });
        const end = script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
        assert.equal(end.state, 'done');
        return performance.now() - started;
    };
    // The program itself cannot see its limit, so the loop is asked.
    const limits = [];
    const launch = play.launch.bind(play);
    play.launch = options => { limits.push(options.seconds); return launch(options); };
    await left({ code: 'return 1', seconds: 600 });
    await left({});
    await left({ seconds: 60 });
    await left({});
    await left({ code: 'return 2' });
    assert.deepEqual(limits, [600, 600, 60, 60, 120]);
});

test('a program reports the steps that went wrong, not those without an expectation', async t => {
    const { play } = await ready(t, { window: farm(), grant: allowed });
    const { script } = await play.script({ v: 2, seconds: 60, code: `
        await act({ do: 'click', target: { text: '采集' } });
        await act({ do: 'click', target: { text: '采集' }, expect: { appear: '没有这个', within: 20 } });
        await act({ do: 'click', target: { text: '不存在' } });` });
    const { steps, missed } = script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
    assert.deepEqual(steps, { changed: 2, not_sent: 1 });
    assert.deepEqual(missed.map(({ result }) => result), ['changed', 'not_sent']);
});

test('stopping, taking back the window, running out of time and a new act all end a program', async t => {
    const endless = { seconds: 60, code: 'for (;;) await act({ do: "click", target: { text: "采集" } });' };
    for (const [label, finish, state, reason] of [
        ['stop', play => play.stop(), 'stopped', 'outdated'], ['release', play => play.release(), 'stopped', 'no_grant'],
        ['stop by the AI', play => play.script({ v: 2, stop: true }), 'stopped', 'stopped'],
        ['act', play => play.act({ v: 2, frame: 'f1', steps: [{ do: 'click', target: { n: 1 } }] }), 'stopped', 'replaced'],
        ['another program', play => play.script({ v: 2, code: 'return 1', seconds: 5 }), undefined, undefined]
    ]) {
        const { play, window } = await ready(t, { window: farm(), grant: allowed });
        await play.script({ v: 2, ...endless });
        await until(() => window.inputs.length > 2, label);
        const reply = await finish(play);
        let { script } = reply.script ? reply : await play.look();
        if (script.state === 'running') ({ script } = await play.look({ wait: 20 }));
        if (state) assert.deepEqual([script.state, script.reason], [state, reason], label);
        else assert.deepEqual([script.state, script.value], ['done', '1'], label);
        const sent = window.inputs.length;
        await delay(40);
        assert.equal(window.inputs.length, sent, `${label} leaves nothing behind`);
    }
    const { play } = await ready(t, { window: farm(), grant: allowed });
    await play.script({ v: 2, code: 'await sleep(60000)', seconds: 5 });
    play.program.end({ state: 'timeout' });
    assert.equal((await play.look({ wait: 5 })).script.state, 'timeout');
});

test('only a grant that allows it lets a program run, and the AI can not give it to itself', async t => {
    for (const [grant, reason] of [[{ pid: 42 }, 'scripts_off'], [{ pid: 42, watch: true, scripts: true }, 'no_grant'], [null, 'no_grant']]) {
        const { play, window, seen } = await ready(t, { window: farm(), grant });
        assert.equal(seen.grant.scripts, undefined);
        const reply = await play.script({ v: seen.v, code: 'await act({ do: "click", target: { text: "采集" } })', seconds: 5 });
        assert.deepEqual([reply.script.state, reply.script.reason], ['refused', reason]);
        assert.equal(window.inputs.length, 0);
    }
    const { play } = await ready(t, { window: farm(), grant: allowed });
    assert.equal((await play.look()).grant.scripts, true);
    await play.stop();
    const { v } = play.status();
    assert.equal((await play.script({ v, code: '1', seconds: 5 })).script.reason, 'stopped');
    assert.equal((await play.script({ v: v - 1, code: '1', seconds: 5 })).outdated, true);
});

test('a program reaches nothing but its few calls, and its mistakes are explained', async t => {
    const { play, window } = await ready(t, { window: farm(), grant: allowed });
    const run = async code => {
        const { script } = await play.script({ v: 2, code, seconds: 30 });
        return script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
    };
    assert.equal((await run('return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof module, typeof WebSocket].join()')).value,
        Array(6).fill('undefined').join());
    for (const escape of ["return globalThis.constructor.constructor('return process')()", "return look.constructor('return process')()",
        "return (await import('node:fs')).readdirSync('.')", "return eval('1')"]) {
        assert.equal((await run(escape)).state, 'failed', escape);
    }
    assert.match((await run('const a = 1;\nconst b = ;')).error, /^第 2 行: 语法错误/);
    assert.match((await run('const a = 1;\n\nthrow new Error("没找到按钮")')).error, /^第 3 行: 没找到按钮$/);
    assert.match((await run('await act({ do: "click" })')).error, /步骤写错了/);
    assert.match((await run('await act({ do: "click", target: { n: 1 } })')).error, /先 await look/);
    assert.match((await run('await new Promise(() => {})')).error, /不会完成/);
    // Nobody waited for the call that failed.
    assert.match((await run('act({ do: "click" });\nawait sleep(5000)')).error, /步骤写错了/);
    assert.equal((await run('return [number("木材 1.2K/5K"), number("１,２３４.５"), number("3万"), number("没有"), number("$ .25"), number("Lv.5")].join()')).value, '1200,1234.5,30000,NaN,0.25,5');
    assert.equal((await run('return [number("5 gold"), number("1.5B"), number("3億"), number("3 B级")].join()')).value, '5,1500000000,300000000,3');
    assert.equal(window.inputs.length, 0);
});

test('a loop that never waits is cut off, and the user is heard meanwhile', async t => {
    const { play } = await ready(t, { window: farm(), grant: allowed });
    const { script } = await play.script({ v: 2, code: 'while (true) {}', seconds: 60 });
    assert.equal(script.state, 'running');
    const started = performance.now();
    play.tell({ text: '停一下' });
    assert.equal((await play.look()).script.state, 'stopped');
    assert(performance.now() - started < 500);
});

test('a program does not keep the window when the AI is gone', async t => {
    const clock = fakeClock();
    const stage = fakeStage();
    const { play, window } = await ready(t, { window: farm(), stage, clock, grant: { ...allowed, minutes: 30 } });
    await play.script({ v: 2, seconds: 600, code: 'for (;;) await act({ do: "click", target: { text: "采集" } });' });
    await until(() => window.inputs.length > 2, 'the program works');
    assert.equal(play.status().ai, 'acting');
    clock.advance(121_000);
    assert.deepEqual([play.status().ai, play.status().grant], ['offline', { mode: 'none', ended: 'offline' }]);
    const sent = window.inputs.length;
    await delay(40);
    assert.equal(window.inputs.length, sent);
});

test('programs with a name are the tools of others, and the next session has them again', async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-toolbox-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const options = { grant: allowed, folder: title => path.join(folder, title) };
    const first = await ready(t, { window: farm(), ...options });
    const finish = async (play, input) => {
        const { script } = await play.script({ v: play.status().v, seconds: 30, ...input });
        return script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
    };
    assert.equal((await finish(first.play, { name: '采', code: 'const args2 = args; for (let k = 0; k < args.times; k++) await act({ do: "click", target: { text: "采集" } }); return { made: args2.times };', args: { times: 1 } })).value, '{"made":1}');
    await finish(first.play, { name: '坏的', code: 'const a = 1;\nthrow new Error("没有草了");' });
    await finish(first.play, { name: '写错的', code: 'const = 3' });
    // A tool gives back whatever it returns, and its data is its own.
    const made = await finish(first.play, { name: '采两次', code: 'const args3 = args; const { made } = await run("采", { times: 2 }); return made * 10 + args3.more;', args: { more: 3 } });
    assert.deepEqual([made.state, made.value, first.window.inputs.length], ['done', '23', 3], made.error);
    for (const [name, message] of [['坏的', /^第 1 行: 坏的 里第 2 行: 没有草了$/], ['写错的', /写错的 里.*语法错误/], ['没写过', /还没有叫 没写过 的脚本. 现在有: .*采/]]) {
        assert.match((await finish(first.play, { name: '试', code: `await run(${JSON.stringify(name)});` })).error, message);
    }
    await first.play.close();
    await first.play.toolbox.saving;
    const second = await ready(t, { window: farm(), rules: async () => '规则', ...options });
    const { scripts } = await second.play.look({ rules: true });
    assert.deepEqual(scripts, ['采', '采两次', '坏的', '写错的', '试'], 'what others call counts as used');
    assert.equal((await finish(second.play, { name: '采两次', args: { more: 5 } })).value, '25');
    assert.equal((await second.play.look()).scripts, undefined, 'the list only comes with the rules');
});

test('a small tool that others are built on is not the first to go when there are too many', () => {
    const box = new Toolbox(), tool = code => ({ code, args: {}, seconds: 10 });
    box.keep('看', tool('return await look();'));
    box.keep('没人用', tool('return 1;'));
    box.keep('找', tool('return await run("看");'));
    for (let k = 0; k < 99; k++) box.keep(`第${k}个`, tool("await run('找', { k: 1 });"));
    assert.deepEqual([box.names.length, box.get('没人用'), box.get('第0个')], [100, undefined, undefined]);
    assert(box.get('看') && box.get('找'), 'they were called all the time, one of them only by the other');
});

test('photos of a program come in order, together with its end', async t => {
    const window = fakeWindow({ texts: ['采集'] }), { view } = window.hands;
    const plain = async color => sharp({ create: { width: 60, height: 40, channels: 3, background: color } }).png().toBuffer();
    window.hands.view = async options => ({ ...await view(options), ...(options.picture ? { image: await plain(options.area.x < 0.5 ? '#ff0000' : '#0000ff') } : {}) });
    const { play } = await ready(t, { window, grant: allowed });
    let reply = await play.script({ v: 2, seconds: 30, code: 'await shot("左", { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }); await shot("右", { x: 0.7, y: 0.1, w: 0.2, h: 0.2 });' });
    if (reply.script.state === 'running') reply = await play.look({ wait: 20 });
    assert.deepEqual([reply.script.state, reply.shots], ['done', ['左', '右']]);
    const { data, info } = await sharp(reply.picture.data).raw().toBuffer({ resolveWithObject: true });
    const color = x => [...data.subarray((Math.round(info.height * 0.7) * info.width + Math.round(x * info.width)) * 3)].slice(0, 3).map(value => Math.round(value / 255)).join('');
    assert.deepEqual([color(0.25), color(0.75)], ['100', '001']);
    assert.equal((await play.look()).shots, undefined, 'the photos come once');
});

test('a program gets data, tells every line once and finds what is new in a picture', async t => {
    const window = fakeWindow({ texts: ['采集'] });
    // A white line that is always there, and a long car that comes later. It leans to the lower right.
    const [width, height] = [40, 30];
    let car = false;
    const paint = () => {
        const data = Buffer.alloc(width * height * 3);
        const dot = (x, y) => data.fill(255, (y * width + x) * 3, (y * width + x) * 3 + 3);
        for (let y = 0; y < height; y++) dot(2, y);
        if (car) for (let k = 0; k < 12; k++) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) dot(15 + k + dx, 8 + k + dy);
        car = true;
        return { width, height, data };
    };
    window.hands.pixels = async () => paint();
    const { play } = await ready(t, { window, grant: allowed });
    const code = `
        const area = { x: 0, y: 0, w: 1, h: 1 }, still = await pixels(area, 40);
        for (let k = 0; k < args.lines; k++) log(k);
        const [found, ...others] = (await pixels(area, 40)).blobs([255, 255, 255], 30, still);
        return JSON.stringify({ angle: Math.round(found.angle), x: Math.round(found.x * 40), others: others.length, name: args.name });`;
    const finish = async input => {
        const { script } = await play.script({ v: play.status().v, seconds: 30, ...input });
        const last = script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
        return { ...last, log: [...new Set([script, last])].flatMap(({ log = [] }) => log) };
    };
    const first = await finish({ name: '找车', code, args: { lines: 3, name: '甲' } });
    assert.equal(first.state, 'done', first.error);
    assert.deepEqual([first.log, JSON.parse(first.value)], [['0', '1', '2'], { angle: 45, x: 21, others: 0, name: '甲' }]);
    car = false;
    const second = await finish({ name: '找车', args: { lines: 60, name: '乙' } });
    assert.deepEqual([second.log.length, second.log[0], second.log.at(-1), JSON.parse(second.value).name], [41, '(前面还有 20 行)', '59', '乙']);
});

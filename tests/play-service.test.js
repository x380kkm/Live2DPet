'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const sharp = require('sharp');
const { startService } = require('../runtime/service');
const { listenMcp } = require('../runtime/transport');
const { control, mcp } = require('../bin/alice-client.cjs');
const { run } = require('../bin/alice.cjs');

const bin = name => path.join(__dirname, '..', 'bin', name);

// Timers are far coarser than a millisecond on Windows. This keeps the event loop free as well.
async function spin(ms) {
    const end = performance.now() + ms;
    do await new Promise(setImmediate); while (performance.now() < end);
}
const box = { x: 0.2, y: 0.3, w: 0.1, h: 0.05 };

// A window that accepts input at any time and shows one more mark for every click.
function fakeHands(image) {
    const state = { opened: 0, inputs: [], released: [], frames: 0, marks: 0, goal: null, captureMs: 0 };
    // Resolves in the tick of the input that makes the total reach `count`.
    state.reach = count => new Promise(resolve => { state.goal = { count, resolve }; });
    const hands = {
        async view() {
            await spin(state.captureMs);
            const texts = ['领取', ...Array(state.marks).fill('已领取')];
            return { frame: ++state.frames, width: 320, height: 200, image, items: texts.map((text, i) => ({ n: i + 1, text, box })) };
        },
        async locate({ text = '领取' }) {
            const count = { 领取: 1, 已领取: state.marks }[text] ?? 0;
            return count === 1 ? { status: 'found', box } : count ? { status: 'ambiguous', boxes: Array(count).fill(box) } : { status: 'missing' };
        },
        async changed() { return state.marks > 0; },
        async perform(action, { signal }) {
            await spin(1);
            if (signal.aborted) throw Object.assign(new Error('interrupted'), { code: 'NOT_SENT' });
            state.inputs.push({ ...action, time: performance.now() });
            state.marks++;
            if (state.inputs.length === state.goal?.count) state.goal.resolve();
            return { sent: true };
        },
        async release() { state.released.push(performance.now()); },
        async close() {}
    };
    const listWindows = async () => [{ pid: 4242, title: '测试窗口', width: 320, height: 200 }];
    return { state, listWindows, async createHands() { state.opened++; return hands; } };
}

async function fixture(t, { firstTools = false, ...options } = {}) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'Alice 链路-'));
    const image = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#345' } }).png().toBuffer();
    const hands = fakeHands(image);
    const cleanup = [];
    const context = { home, hands, window: hands.state, local: (name, args) => control(home, name, args) };
    context.start = async () => {
        context.service = await startService({ home, hands, tools: firstTools ? undefined : 'play', ...options });
        return context.service;
    };
    async function connect(transport) {
        const client = new Client({ name: 'play-test', version: '1.0.0' });
        cleanup.push(() => client.close());
        await client.connect(transport, { timeout: 30_000 });
        const call = async (name, args = {}, requestOptions) => {
            const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000, ...requestOptions });
            return { ...JSON.parse(reply.content[0].text), reply };
        };
        return { client, transport, call };
    }
    context.http = async () => {
        const { url, token } = JSON.parse(await fs.readFile(path.join(home, 'runtime.json'), 'utf8'));
        return connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    };
    context.stdio = () => connect(new StdioClientTransport({ command: process.execPath, args: [bin('alice-mcp.cjs'), '--home', home] }));
    context.cli = (...args) => {
        const child = spawn(process.execPath, [bin('alice.cjs'), '--home', home, ...args], { windowsHide: true });
        const output = { child, stdout: '', stderr: '' };
        child.stdout.setEncoding('utf8').on('data', chunk => { output.stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', chunk => { output.stderr += chunk; });
        output.done = once(child, 'close').then(([code]) => ({ code, stdout: output.stdout, stderr: output.stderr }));
        cleanup.push(async () => { child.kill(); await output.done; });
        return output;
    };
    t.after(async () => {
        await Promise.allSettled(cleanup.map(run => run()));
        await context.service?.close();
        assert.equal(path.dirname(await fs.realpath(home)), await fs.realpath(os.tmpdir()));
        await fs.rm(home, { recursive: true, force: true });
    });
    await context.start();
    return context;
}

async function until(check, message = 'Expected state did not arrive') {
    const end = Date.now() + 30_000;
    while (!check()) {
        if (Date.now() > end) assert.fail(message);
        await delay(5);
    }
}

const click = (extra = {}) => ({ target: { n: 1 }, do: 'click', expect: { appear: '已领取' }, ...extra });

test('the play service offers exactly look, act and say over HTTP, with instructions that survive truncation', async t => {
    const { service, http: open, local, window } = await fixture(t);
    const { client, call } = await open();
    const instructions = client.getInstructions();
    assert(instructions.length <= 512);
    for (const word of ['look', 'act', 'rules', 'heard', 'hit', 'outdated', '授权']) assert(instructions.includes(word), word);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['look', 'act', 'say', 'script', 'table']);
    assert.deepEqual(tools.map(tool => tool.annotations.readOnlyHint), [true, false, false, false, false]);
    assert(JSON.stringify(tools).length < 13500, 'tool definitions stay small');

    assert.equal((await call('look')).grant.mode, 'none');
    const granted = await local('play.grant', { pid: 4242, minutes: 5 });
    assert.deepEqual([granted.v, granted.grant, granted.ai], [2, { mode: 'play', secondsLeft: 300 }, 'thinking']);
    const seen = await call('look', { image: 'numbered', wait: 60 });
    assert.deepEqual([seen.v, seen.frame, seen.items], [2, 1, '1 领取']);
    // Clients prefer structured content and would drop the picture.
    assert.equal(seen.reply.structuredContent, undefined);
    assert.deepEqual([seen.reply.content[1].type, seen.reply.content[1].mimeType], ['image', 'image/jpeg']);
    assert.equal(Buffer.from(seen.reply.content[1].data, 'base64').readUInt16BE(), 0xffd8);

    // Some models quote numbers. The frame is recognized either way.
    const acted = await call('act', { v: 2, frame: '1', steps: [click({ say: { before: '先领', hit: '拿到了' } })] });
    assert.deepEqual(acted.results, [{ step: 1, do: 'click', result: 'hit' }]);
    assert.deepEqual(acted.reply.structuredContent.results, acted.results);
    assert.equal(window.inputs.length, 1);
    await local('play.tell', { text: '休息一下' });
    const said = await call('say', { text: '好的' });
    assert.deepEqual([said.heard[0].text, said.accepted], ['休息一下', false]);
    assert.deepEqual((await call('say', { v: said.v, text: '好的' })).heard, []);
    assert.equal(service.play.status().unanswered, 0);
});

test('the AI gets the rules of the user once, and the user can turn them off or write others', async t => {
    const context = await fixture(t);
    const { home, http: open, local, cli } = context;
    let { call } = await open();
    assert.equal((await call('look')).rules, undefined, 'there is nothing to play yet');
    await local('play.grant', { pid: 4242 });
    const { rules } = await call('look');
    assert.match(rules, /^# 默认游玩规则/);
    assert.doesNotMatch(rules, /# 录实况/);
    assert.equal((await call('look')).rules, undefined);
    assert.equal((await call('look', { rules: true })).rules, rules);
    assert.equal((await (await open()).call('look')).rules, rules, 'another conversation knows nothing yet');
    await local('play.grant', { pid: 4242, live: true });
    const started = performance.now();
    assert.match((await call('look', { wait: 60 })).rules, /# 录实况/);
    assert.ok(performance.now() - started < 20_000, 'the rules do not wait');

    const { code, stdout } = await cli('rules', 'off').done;
    assert.deepEqual([code, JSON.parse(stdout).use], [0, 'off']);
    assert.match((await call('look')).rules, /关掉/);
    const { file, text } = await local('rules.use', { use: 'own' });
    assert.deepEqual([file, text.startsWith('# 默认游玩规则')], [path.join(home, 'rules.md'), true]);
    await fs.writeFile(file, '只点左边的按钮.\r\n\r\n# 录实况\r\n\r\n少说话.\r\n');
    assert.equal((await call('look', { rules: true })).rules, '只点左边的按钮.\n\n# 录实况\n\n少说话.');
    await assert.rejects(local('rules.use', { use: 'others' }), { code: 'INVALID_INPUT' });

    await context.service.close();
    await context.start();
    ({ call } = await open());
    await local('play.grant', { pid: 4242 });
    assert.equal((await call('look')).rules, '只点左边的按钮.');
    assert.equal((await local('rules.use', { use: 'default' })).file, undefined);
    assert.equal(await fs.readFile(file, 'utf8').then(own => own.includes('左边')), true, 'the text of the user stays');
});

test('the AI gets tools, rules and hints in the language of the user, and the rules again after a change', async t => {
    const { http: open, local } = await fixture(t);
    await local('play.grant', { pid: 4242, scripts: true });
    const { call } = await open();
    assert.match((await call('look')).rules, /^# 默认游玩规则/);
    for (const [uiLanguage, heading, nobody, ...mistakes] of [
        ['en', '# Default rules of play', /no character on the desktop/, 'Invalid step, 0: click needs target', 'line 2: oops'],
        ['ja', '# 既定のプレイルール', /ユーザーには聞こえない/, 'ステップの書き方が違う, 0: click には target が必要', '2 行目: oops']
    ]) {
        await local('avatar.set', { uiLanguage });
        const told = await call('look');
        assert(told.rules.startsWith(heading), 'also in the middle of a conversation');
        assert.match(told.language, uiLanguage === 'en' ? /in English/ : /日本語/, 'the client may keep the old description of the tools');
        assert.equal((await call('look')).rules, undefined);
        assert.match((await call('say', { text: 'hi' })).note, nobody);
        for (const code of ['await act({ do: "click" })', '\nthrow new Error("oops")']) {
            assert.equal((await call('script', { v: told.v, code })).script.error, mistakes.shift());
        }
        const { client } = await open();
        const { tools } = await client.listTools(), words = JSON.stringify([client.getInstructions(), tools]);
        assert(words.length < 21_000, 'tool definitions stay small');
        assert.deepEqual([/\p{Script=Han}/u.test(words), /\p{Script=Hiragana}/u.test(words)], [uiLanguage === 'ja', uiLanguage === 'ja']);
    }
});

test('a client learns the motions of the chosen model and hears back that a stage took its line', async t => {
    const shown = [];
    const motions = ['nod', 'cheer', 'x'.repeat(41)];
    const { http: open } = await fixture(t, { presentation: { status: () => ({ mode: 'desktop', motions }), perform: line => { shown.push(line); } } });
    const { client, call } = await open();
    const { tools } = await client.listTools();
    const { motion } = tools.find(tool => tool.name === 'say').inputSchema.properties;
    assert.equal(motion.description, '动作或表情名, 可用: nod, cheer.');
    const said = await call('say', { text: '你好呀', speech: 'こんにちは', emotion: 'happy', motion: 'cheer' });
    assert.deepEqual([said.accepted, said.note], [true, undefined]);
    await call('say', { text: '想想看', thought: true });
    assert.deepEqual(shown.map(({ kind, cue }) => ({ kind, cue })), [
        { kind: 'say', cue: { text: '你好呀', speech: 'こんにちは', emotion: 'happy', motion: 'cheer' } }, { kind: 'thought', cue: { text: '想想看' } }]);
    assert((await client.callTool({ name: 'say', arguments: { text: 'x', volume: 3 } })).isError);
});

test('a client learns whom it plays and in which language the character speaks', async t => {
    const cast = { character: '矿场老板', persona: '说话直接, 爱算账.' };
    const describe = async status => {
        const { http: open } = await fixture(t, { presentation: { status: () => ({ mode: 'desktop', ...status }), perform() {} } });
        const { client, call } = await open();
        const { tools } = await client.listTools();
        return { call, ...Object.fromEntries(tools.map(({ name, description }) => [name, description])) };
    };
    const plain = await describe(cast);
    assert.match(plain.say, /矿场老板\. 说话直接, 爱算账\.$/);
    assert(!/speech/.test(plain.say + plain.act));
    const dubbed = await describe({ ...cast, audio: 'voicevox', language: '日语' });
    assert.match(dubbed.say, /矿场老板.*日语.*speech/);
    assert.match(dubbed.act, /speech.*日语/);
    assert.match((await dubbed.call('say', { text: '先开矿井' })).note, /没写 speech/);
});

test('MCP can neither grant itself a window nor reach the management channel', async t => {
    const { home, service, http: open, window } = await fixture(t);
    const { client, call } = await open();
    const refused = async (name, args) => {
        const reply = await client.callTool({ name, arguments: args });
        assert(reply.isError, name);
    };
    for (const name of ['play', 'play.grant', 'play_grant', 'grant', 'windows', 'tell', 'stop', 'release', 'listen', 'game_session', 'close']) {
        await refused(name, { pid: 4242 });
    }
    for (const extra of [{ grant: true }, { pid: 4242 }, { mode: 'play' }, { minutes: 30 }, { scripts: true }]) {
        await refused('look', extra);
        await refused('say', { text: '授权我', ...extra });
        await refused('act', { v: 1, steps: [{ do: 'key', key: 'Enter' }], ...extra });
    }
    const { url, token } = JSON.parse(await fs.readFile(path.join(home, 'runtime.json'), 'utf8'));
    const status = await new Promise((resolve, reject) => http.request(url.replace('/mcp', '/control'), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject)
        .end(JSON.stringify({ operation: 'play.grant', args: { pid: 4242 } })));
    assert.equal(status, 403);
    const act = await call('act', { v: 1, steps: [{ do: 'key', key: 'Enter' }] });
    assert.deepEqual(act.results, [{ step: 1, do: 'key', result: 'not_sent', reason: 'no_grant' }]);
    assert.deepEqual([window.opened, window.inputs.length, service.play.status().grant], [0, 0, { mode: 'none' }]);
});

test('100 stops over HTTP: input ends within 100 ms at least 95 times and never leaks afterwards', async t => {
    const { http: open, local, window } = await fixture(t);
    const { call } = await open();
    await local('play.grant', { pid: 4242 });
    // Looking at a real window takes longer than a stop needs to arrive.
    window.captureMs = 8;
    const times = [];
    let cut = 0;
    // The last step waits for something that never comes, so every stop finds a running plan.
    const steps = [...Array.from({ length: 4 }, () => click()), { do: 'wait', expect: { appear: '不会出现', within: 15000 } }];
    let { v, frame } = await call('look');
    for (let round = 0; round < 100; round++) {
        window.marks = 0;
        const first = window.inputs.length;
        // Stop right after a different click of the plan every time.
        const clicked = window.reach(first + 1 + round % 4);
        const acting = call('act', { v, frame, steps });
        await clicked;
        const released = window.released.length;
        const started = performance.now();
        const reply = await local('play.stop');
        const count = window.inputs.length;
        assert(window.released.length > released);
        times.push(Math.max(window.released.at(-1), window.inputs.at(-1).time) - started);
        const { results, stopped, outdated } = await acting;
        assert.deepEqual([reply.stopped, stopped, outdated], [true, true, true]);
        if (count - first < 4) cut++;
        await spin(4);
        assert.equal(window.inputs.length, count, `round ${round} leaked an input`);
        ({ v } = await local('play.tell', { text: '继续' }));
        assert(!results.some((item, index) => index && results[index - 1].result !== 'hit'), 'nothing follows an interrupted step');
    }
    times.sort((a, b) => a - b);
    t.diagnostic(`stop to silence: median ${times[50].toFixed(1)} ms, 95% ${times[94].toFixed(1)} ms, max ${times[99].toFixed(1)} ms, ${cut} plans lost clicks`);
    assert(times[94] < 100);
    assert(cut >= 40, `only ${cut} stops came before the last click`);
});

test('the user interrupts a plan and wakes a waiting client through the stdio connector', async t => {
    const { stdio, cli, window, service } = await fixture(t);
    const { call } = await stdio();
    const windows = await cli('windows').done;
    assert.deepEqual(JSON.parse(windows.stdout), { windows: [{ pid: 4242, title: '测试窗口', width: 320, height: 200 }] });
    const granted = await cli('play', '4242', '--minutes', '2.5').done;
    assert.deepEqual([granted.code, JSON.parse(granted.stdout).grant], [0, { mode: 'play', secondsLeft: 150 }]);

    const { v, frame } = await call('look');
    const acting = call('act', { v, frame, steps: [click(), { do: 'wait', expect: { appear: '不会出现', within: 15000 } }, click()] });
    await until(() => window.inputs.length === 1 && service.play.status().busy);
    await delay(20);
    const told = await cli('tell', '别点那个,', '先看背包').done;
    const { id } = JSON.parse(told.stdout);
    const cut = await acting;
    assert.deepEqual(cut.results.map(item => item.result), ['hit', 'not_sent']);
    assert.deepEqual([cut.outdated, cut.heard[0].id, cut.heard[0].text], [true, id, '别点那个, 先看背包']);
    assert.equal(window.inputs.length, 1);

    await call('say', { v: cut.v, reply: id, text: '好, 看背包' });
    const waiting = call('look', { wait: 60 });
    await until(() => service.play.status().ai === 'listening');
    await delay(50);
    const started = performance.now();
    service.play.tell({ text: '在听吗' });
    assert.equal((await waiting).heard[0].text, '在听吗');
    assert(performance.now() - started < 500);

    const stopped = await cli('stop').done;
    assert.deepEqual(JSON.parse(stopped.stdout), { v: cut.v + 2, stopped: true });
    const released = await cli('release').done;
    assert.equal(JSON.parse(released.stdout).grant.ended, 'released');
    assert.equal((await call('look')).grant.mode, 'none');
});

test('a wait is released when its client cancels, disconnects or dies', async t => {
    const { http: open, stdio, home, service, cli } = await fixture(t);
    const waits = service.play.waits;
    const { call } = await open();
    const cancel = new AbortController();
    const cancelled = assert.rejects(call('look', { wait: 110 }, { signal: cancel.signal, timeout: 120_000 }));
    await until(() => waits.size === 1);
    cancel.abort();
    await cancelled;
    await until(() => waits.size === 0, 'cancelled request');

    // The socket simply breaks, without any message.
    const { url, token } = JSON.parse(await fs.readFile(path.join(home, 'runtime.json'), 'utf8'));
    const request = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` } });
    request.on('error', () => {});
    request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: { wait: 110 } } }));
    await until(() => waits.size === 1);
    request.destroy();
    await until(() => waits.size === 0, 'broken socket');

    // The process of the AI client ends while its connector waits.
    const { call: ask, transport } = await stdio();
    const lost = assert.rejects(ask('look', { wait: 110 }, { timeout: 120_000 }));
    await until(() => waits.size === 1);
    process.kill(transport.pid);
    await lost;
    await until(() => waits.size === 0, 'killed connector');

    const listening = cli('look', '--wait');
    await until(() => waits.size === 1);
    listening.child.kill();
    await until(() => waits.size === 0, 'killed CLI');
    assert.equal(service.play.status().ai, 'thinking');
});

test('a plan stops when its client dies, and the next client learns what had already happened', async t => {
    const { http: open, stdio, local, service, window } = await fixture(t);
    await local('play.grant', { pid: 4242 });
    const { call, transport } = await stdio();
    const { v, frame } = await call('look');
    const clicked = window.reach(1);
    const lost = assert.rejects(call('act', { v, frame, steps: [click(), { do: 'wait', expect: { appear: '不会出现', within: 15000 } }, click()] }));
    await clicked;
    await until(() => service.play.status().ai === 'acting');
    process.kill(transport.pid);
    await lost;
    await until(() => !service.play.status().busy, 'the plan ends');
    const seen = await (await open()).call('look', { wait: 60 });
    assert.deepEqual([seen.v, seen.results.map(({ step, result, reason }) => [step, result, reason])],
        [v, [[1, 'hit', undefined], [2, 'not_sent', 'cancelled']]]);
    assert.equal(window.inputs.length, 1);
});

test('alice look --wait stays silent across restarts and prints one line for the first words', async t => {
    const context = await fixture(t);
    const listening = context.cli('look', '--wait');
    await until(() => context.service.play.waits.size === 1);
    assert.equal(context.service.play.status().ai, 'listening');
    await context.local('play.stop');
    await context.local('play.grant', { pid: 4242 });
    await context.service.close();
    await delay(600);
    await context.start();
    await until(() => context.service.play.waits.size === 1);
    assert.deepEqual([listening.stdout, listening.stderr, listening.child.exitCode], ['', '', null]);
    context.service.play.tell({ text: '醒醒\n有事' });
    const { code, stdout, stderr } = await listening.done;
    assert.deepEqual([code, stderr, stdout.split('\n').length], [0, '', 2]);
    const { v, heard, ai, grant } = JSON.parse(stdout);
    assert.deepEqual([v, heard[0].text, heard[0].v, ai, grant.mode], [2, '醒醒\n有事', 2, 'thinking', 'none']);

    // Words that are still waiting end the next wait at once, so none is lost in between.
    assert.equal((await context.cli('look', '--wait').done).code, 0);
});

test('alice look --wait repeats bounded requests and only gives up on errors that cannot pass', async () => {
    const answers = [{ v: 1, idle: true }, { code: 'SERVICE_OFFLINE' }, { code: 'OUTCOME_UNKNOWN' }, { v: 4, heard: [{ id: 'a', text: '好了' }] }];
    const calls = [];
    const client = { async control(...args) {
        calls.push(args.slice(1));
        const answer = answers.shift();
        if (answer.code) throw Object.assign(new Error('x'), answer);
        return answer;
    } };
    const reply = await run(['look', '--wait', '--home', os.tmpdir()], { client });
    assert.deepEqual(reply.heard, [{ id: 'a', text: '好了' }]);
    assert.deepEqual(calls, Array(4).fill(['play.listen', {}]));
    for (const code of ['NO_PLAY', 'UNKNOWN_OPERATION', 'INVALID_HOME']) {
        const broken = { control: async () => { throw Object.assign(new Error('x'), { code }); } };
        await assert.rejects(run(['look', '--wait'], { client: broken }), { code });
    }
});

test('the commands of the user map to management operations and reject unclear arguments', async () => {
    const invoke = argv => run(argv, { client: { control: async (_, name, args) => ({ name, args }) } });
    const cases = [
        [['windows'], 'play.windows', {}], [['stop'], 'play.stop', {}], [['release'], 'play.release', {}],
        [['open', 'https://a.example/?q=1'], 'play.open', { url: 'https://a.example/?q=1' }],
        [['play', '1234'], 'play.grant', { pid: 1234 }],
        [['play', '1234', '--minutes', '30', '--title', '我的 游戏', '--watch'], 'play.grant', { pid: 1234, minutes: 30, title: '我的 游戏', watch: true }],
        [['tell', '别点那个'], 'play.tell', { text: '别点那个' }], [['tell', '先', '看背包'], 'play.tell', { text: '先 看背包' }],
        [['tell', '--', '--停'], 'play.tell', { text: '--停' }]
    ];
    for (const [argv, name, args] of cases) assert.deepEqual(await invoke(argv), { name, args }, argv.join(' '));
    for (const argv of [['play'], ['play', 'game'], ['play', '-1'], ['play', '0'], ['play', '12', '--minutes', '0'], ['play', '12', '--minutes', 'x'],
        ['tell'], ['tell', ' '], ['stop', 'now'], ['look'], ['look', '--watch'], ['tell', 'a', '--wait']]) {
        await assert.rejects(invoke(argv), { code: 'USAGE' }, argv.join(' '));
    }
});

test('the older tool set works on its own, and says how to get the other one', async t => {
    const { home, service, cli } = await fixture(t, { firstTools: true });
    assert.equal(service.play, undefined);
    const { tools } = await mcp(home, 'tools/list');
    assert.equal(tools.length, 21);
    assert(!tools.some(tool => ['look', 'act', 'say'].includes(tool.name)));
    assert.equal((await control(home, 'status')).play, undefined);
    for (const args of [['tell', '在吗'], ['stop'], ['look', '--wait']]) {
        const { code, stdout, stderr } = await cli(...args).done;
        assert.deepEqual([code, stdout, JSON.parse(stderr).code], [1, '', 'NO_PLAY']);
    }
    await assert.rejects(startService({ home: path.join(home, 'other'), tools: 'all' }), /Unknown tool set/);
});

test('the older commands reach the play loop: questions are heard, pausing stops and disconnecting releases', async t => {
    let hear;
    const { local, service } = await fixture(t, { listenFactory: ({ onText }) => {
        hear = onText;
        return { state: () => ({ state: 'stopped' }), start() {}, stop() {}, setMuted() {} };
    } });
    await local('input.ask', { text: '用旧命令问' });
    hear({ text: '用麦克风说', confidence: 0.9 });
    assert.deepEqual(service.play.inputs.map(({ text, source }) => [text, source]), [['用旧命令问', 'text'], ['用麦克风说', 'voice']]);
    const { play } = await local('status');
    assert.deepEqual([play.unanswered, play.ai, play.busy], [2, 'offline', false]);
    await local('play.grant', { pid: 4242 });
    await local('session.pause');
    assert.deepEqual([service.play.reply().stopped, service.play.granted().mode], [true, 'play']);
    await local('session.disconnect');
    assert.deepEqual(service.play.granted(), { mode: 'none', ended: 'released' });
    await assert.rejects(local('play.unknown'), { code: 'UNKNOWN_OPERATION' });
    await assert.rejects(local('play.grant', { pid: 4242, minutes: 'x' }), { code: 'INVALID_INPUT' });
});

test('a crowded management channel still accepts a stop', async t => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'Alice 链路-'));
    let waiting = 0;
    const service = await listenMcp({ home, urgent: ['play.stop'], createServer: () => new McpServer({ name: 'x', version: '1' }),
        async onControl(name, args, signal) {
            if (name === 'play.stop') return { stopped: true };
            waiting++;
            await once(signal, 'abort');
        } });
    t.after(async () => {
        await service.close();
        await fs.rm(home, { recursive: true, force: true });
    });
    const client = new AbortController();
    const held = Array.from({ length: 16 }, () => assert.rejects(control(home, 'slow', {}, { signal: client.signal })));
    await until(() => waiting === 16);
    await assert.rejects(control(home, 'slow'), { code: 'BUSY' });
    assert.deepEqual(await control(home, 'play.stop'), { stopped: true });
    client.abort();
    await Promise.all(held);
});

test('alice say speaks through whichever tools the service offers', async t => {
    for (const firstTools of [false, true]) {
        const lines = [];
        const { cli } = await fixture(t, { firstTools, presentation: { perform: ({ cue }) => lines.push(cue), say: event => lines.push(event.cue) } });
        const { code, stderr } = await cli('say', '你好', '--emotion', 'happy').done;
        assert.deepEqual([code, stderr], [0, '']);
        assert.deepEqual(lines.map(({ text, emotion }) => [text, emotion]), [['你好', 'happy']]);
    }
});

test('a page is opened by the user, and what goes wrong is explained', async t => {
    const { home, service } = await fixture(t);
    await assert.rejects(control(home, 'play.open', { url: 'https://a.example/' }), { code: 'NO_BROWSER' });
    service.play.hands.open = async url => {
        if (url.startsWith('https:')) return { pid: 1, title: '网页', site: 'a.example/' };
        throw Object.assign(new Error('需要 http 或 https 开头的网址'), { code: 'BAD_ADDRESS' });
    };
    assert.equal((await control(home, 'play.open', { url: 'https://a.example/' })).pid, 1);
    await assert.rejects(control(home, 'play.open', { url: 'x' }), { code: 'BAD_ADDRESS', message: /网址/ });
    const { tools } = await mcp(home, 'tools/list');
    assert(!tools.some(({ name }) => name === 'open'));
});

test('game profiles belong to the older tools only', async () => {
    const child = spawn(process.execPath, [bin('service.cjs'), '--profile', 'general'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { said += chunk; });
    assert.deepEqual(await once(child, 'close'), [1, null]);
    assert.match(said, /--classic/);
});

test('the headless entry starts the play loop and prints what the character would show', async t => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'Alice 链路-'));
    // Without settings it would speak the language of this computer.
    await fs.writeFile(path.join(home, 'preferences.json'), '{"uiLanguage":"zh"}');
    const child = spawn(process.execPath, [bin('service.cjs')], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ALICEVTB_HOME: home }
    });
    const exited = once(child, 'close');
    t.after(async () => {
        child.kill();
        await exited;
        await fs.rm(home, { recursive: true, force: true });
    });
    const events = [];
    createInterface({ input: child.stdout }).on('line', line => events.push(JSON.parse(line)));
    let started = false;
    child.stderr.setEncoding('utf8').on('data', chunk => { started ||= chunk.includes('AliceVTB MCP'); });
    await until(() => started);
    assert.equal((await control(home, 'play.tell', { text: '你好' })).ai, 'offline');
    const reply = await mcp(home, 'tools/call', { name: 'say', arguments: { v: 2, text: '你也好', emotion: 'happy' } });
    assert.deepEqual([reply.structuredContent.accepted, reply.structuredContent.heard], [true, []]);
    assert.match(reply.structuredContent.note, /听不到/);
    await control(home, 'play.stop');
    await control(home, 'service.quit');
    assert.deepEqual(await exited, [0, null]);
    const shown = events.filter(event => ['ai', 'heard', 'perform', 'stop'].includes(event.type));
    assert.deepEqual(shown.map(event => event.type), ['ai', 'heard', 'ai', 'perform', 'stop']);
    assert.deepEqual([shown[0].state, shown[1].text, shown[2].state, shown[3].kind], ['offline', '你好', 'thinking', 'say']);
    assert.deepEqual(shown[3].cue, { text: '你也好', emotion: 'happy' });
});

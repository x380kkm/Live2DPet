'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { run } = require('../bin/alice.cjs');

const cwd = process.cwd();
const home = path.join(cwd, '本机 数据');
const env = { ALICEVTB_HOME: '本机 数据' };
const client = {
    async control(directory, operation, args) {
        assert.equal(directory, home);
        return { operation, args };
    },
    async mcp(directory, method, params) {
        assert.equal(directory, home);
        if (method === 'tools/list') {
            assert.deepEqual(params, {});
            return { tools: [{ name: 'game_context' }] };
        }
        assert.equal(method, 'tools/call');
        return { structuredContent: params, content: [{ type: 'text', text: 'not the result' }] };
    }
};
const invoke = (argv, options = {}) => run(argv, { env, client, ...options });
const control = async (argv, operation, args = {}, options) =>
    assert.deepEqual(await invoke(argv, options), { operation, args }, argv.join(' '));
const tool = async (argv, name, args = {}, options) =>
    assert.deepEqual(await invoke(argv, options), { name, arguments: args }, argv.join(' '));

async function tempDir(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-cli-'));
    t.after(async () => {
        assert.equal(path.dirname(await fs.realpath(dir)), await fs.realpath(os.tmpdir()));
        assert(path.basename(dir).startsWith('alice-cli-'));
        await fs.rm(dir, { recursive: true, force: true });
    });
    return dir;
}

test('help is JSON, works offline and identifies the correct subcommands', async () => {
    const help = await run([]);
    assert(help.commands.includes('profiles list'));
    assert(help.commands.includes('panel [JSON]'));
    assert.deepEqual(help, await run(['--help']));
    assert.deepEqual(await run(['help', 'data']), await run(['data', '-h']));
    const data = await run(['data', 'bind', '--help']);
    assert.equal(data.commands.length, 1);
    assert.match(data.commands[0], /^data bind .*--label/u);
    assert.deepEqual(await run(['call', 'game_status', '--help']), await run(['help', 'call']));
    await assert.rejects(run(['help', 'unknown']), { code: 'USAGE' });
});

test('uses the explicit home before the environment and never passes a shell command', async () => {
    const echo = { control: async (directory, name, data) => ({ directory, name, data }) };
    assert.deepEqual(await invoke(['status'], { client: echo, env: {} }),
        { directory: path.resolve(os.homedir(), '.alicevtb'), name: 'status', data: {} });
    await control(['--home', home, 'config'], 'mcp.config', {}, { env: { ALICEVTB_HOME: 'unused' } });
    await control(['control', 'profiles.show', '{"id":"x"}', `--home=${home}`], 'profiles.show', { id: 'x' });
    await control(['control', 'status'], 'status');
    await control(['ask', '$(`example`) & 中文？'], 'input.ask', { text: '$(`example`) & 中文？' });
    await control(['ask', '--', '--help'], 'input.ask', { text: '--help' });
    await tool(['say', '@file'], 'vtb_say', { text: '@file' });
});

test('profile, connector and preset management preserve replace and optional ids', async () => {
    for (const group of ['profiles', 'connectors', 'presets', 'sources', 'data']) {
        await control([group, 'list'], `${group}.list`);
    }
    const profile = { name: '测试', targets: [{ id: 'x', read: true }] };
    const input = JSON.stringify(profile);
    await control(['profiles', 'show', 'x'], 'profiles.show', { id: 'x' });
    await control(['profiles', 'import', input], 'profiles.import', { profile, replace: false });
    await control(['profiles', 'import', '--replace', input], 'profiles.import', { profile, replace: true });
    await control(['connectors', 'set', 'mod', input], 'connectors.set', { id: 'mod', target: profile, replace: false });
    await control(['connectors', 'set', 'mod', input, '--replace'], 'connectors.set', { id: 'mod', target: profile, replace: true });
    await control(['connectors', 'remove', 'mod'], 'connectors.remove', { id: 'mod' });
    await control(['presets', 'set', input], 'presets.set', { preset: profile });
    await control(['presets', 'set', 'companion', input], 'presets.set', { preset: profile, id: 'companion' });
    await control(['presets', 'remove', 'companion'], 'presets.remove', { id: 'companion' });
    await control(['sources', 'set', '[{"title":"攻略"}]'], 'sources.set', { sources: [{ title: '攻略' }] });
    await control(['sources', 'set', '[]'], 'sources.set', { sources: [] });
    await control(['notebook', 'clear', 'x'], 'notebook.clear', { id: 'x' });
});

test('choosing control mode, connecting and operating a microphone are distinct explicit calls', async () => {
    await control(['use', 'general'], 'session.select', { id: 'general' });
    await control(['use', 'general', '--mode', 'coach'], 'session.select', { id: 'general', preset: 'coach' });
    await control(['mode', 'my-coach'], 'session.select', { preset: 'my-coach' });
    await control(['connect'], 'session.connect');
    await control(['connect', 'mod'], 'session.connect', { id: 'mod' });
    await control(['connect', '--mode=assistant'], 'session.connect', { preset: 'assistant' });
    await control(['connect', 'x', '--mode', 'player'], 'session.connect', { id: 'x', preset: 'player' });
    for (const action of ['disconnect', 'pause', 'resume']) await control([action], `session.${action}`);
    for (const action of ['allow', 'deny', 'once', 'start', 'stop', 'status']) {
        await control(['mic', action], 'input.mic', { action });
    }
    await control(['mic', 'once', '--language', 'zh-CN'], 'input.mic', { action: 'once', language: 'zh-CN' });
});

test('resolves only local file arguments and preserves nullable model selection and false settings', async () => {
    const image = '图像/测试 截图.png';
    const avatar = { modelFile: 'Model/Alice.model3.json', character: 'Alice', volume: 0, followCursor: false };
    await control(['share', '测试画面'], 'input.share', { text: '测试画面' });
    await control(['share', '--image', image], 'input.share', { text: '', image: path.resolve(image) });
    await control(['share', '图像', '--image', image], 'input.share', { text: '图像', image: path.resolve(image) });
    for (const sub of ['get', 'show', 'hide', 'stop']) await control(['avatar', sub], `avatar.${sub}`);
    await control(['avatar', 'set', JSON.stringify(avatar)], 'avatar.set', { ...avatar, modelFile: path.resolve(avatar.modelFile) });
    await control(['avatar', 'set', '{"modelFile":null}'], 'avatar.set', { modelFile: null });
    await control(['voices'], 'avatar.voices');
    await control(['voices', 'system'], 'avatar.voices', { provider: 'system' });
    const file = path.resolve('测试 存档.json');
    await control(['data', 'inspect', '测试 存档.json', '--format', 'json'], 'data.inspect', { file, format: 'json' });
    await control(['data', 'bind', file, '--label', '示例'], 'data.bind', { file, label: '示例', fields: [] });
    await control(['data', 'bind', file, '--label', '示例', '--field', 'a,b', '--field', 'c.d', '--format', 'csv'],
        'data.bind', { file, label: '示例', fields: ['a,b', 'c.d'], format: 'csv' });
    await control(['data', 'bind', file, '--label', '示例', '--fields', 'a.b, c'], 'data.bind',
        { file, label: '示例', fields: ['a.b', 'c'] });
    await control(['data', 'unbind', 'bound'], 'data.unbind', { id: 'bound' });
});

test('UTF-8 stdin, JSON files, BOM and Markdown imports work with spaces and Chinese characters', async t => {
    const dir = await tempDir(t);
    const input = { title: '从哪里找材料？' };
    const data = Buffer.from('\uFEFF' + JSON.stringify(input) + '\r\n');
    const file = path.join(dir, '我的 预设.json');
    await fs.writeFile(file, data);
    await control(['presets', 'set', '@' + file], 'presets.set', { preset: input });
    await tool(['call', 'game_context', '-'], 'game_context', input,
        { stdin: Readable.from([...data].map(byte => Buffer.from([byte]))) });
    await control(['sources', 'set', '-'], 'sources.set', { sources: [input] },
        { stdin: Readable.from([JSON.stringify([input])]) });
    const skill = path.join(dir, '我的 SKILL.md');
    const content = '# 角色说明\r\n\r\n只读检查.\r\n';
    await fs.writeFile(skill, '\uFEFF' + content, 'utf8');
    await control(['skill', 'import', skill, '--goal', '核对材料'], 'skill.import', { content, goal: '核对材料' });
    await control(['skill', 'import', '-', '--goal', '核对材料'], 'skill.import', { content, goal: '核对材料' },
        { stdin: Readable.from([content]) });
    await control(['skill', 'pending'], 'skill.pending');
    await control(['skill', 'approve', 'draft'], 'skill.approve', { id: 'draft' });
    await control(['skill', 'discard', 'draft'], 'skill.discard', { id: 'draft' });
});

test('tools, tool shortcuts and parameter names match the MCP contract', async () => {
    assert.deepEqual(await invoke(['tools']), { tools: [{ name: 'game_context' }] });
    const buttons = { op: 'set', id: 'hint', kind: 'choice', title: '下一步？', buttons: [{ id: 'next', label: '提示' }] };
    await tool(['panel'], 'vtb_panel', { op: 'list' });
    await tool(['panel', JSON.stringify(buttons)], 'vtb_panel', buttons);
    await tool(['events', '{"interactionsOnly":true}'], 'game_events', { interactionsOnly: true });
    await tool(['context'], 'game_context');
    await tool(['observe', '{"fresh":true}'], 'game_observe', { fresh: true });
    await tool(['history'], 'game_history');
    await tool(['note', '{"text":"草药不足"}'], 'game_note', { text: '草药不足' });
    await tool(['plan', '{"goal":"修桥"}'], 'game_plan', { goal: '修桥' });
    await tool(['call', 'game_status'], 'game_status');
    await tool(['say', '下午好', '--intent', '欢迎', '--emotion', 'happy', '--speech-text', 'こんにちは', '--reply-to', 'q'],
        'vtb_say', { text: '下午好', emotion: 'happy', intent: '欢迎', speechText: 'こんにちは', replyTo: 'q' });
    await tool(['answer', 'q', '向左走'], 'game_answer', { replyTo: 'q', text: '向左走' });
});

test('CLI-only players can choose or dismiss a specific panel revision and stop the service', async () => {
    await control(['choose', 'hint', 'next', '7'], 'panel.choose', { id: 'hint', buttonId: 'next', revision: 7 });
    await control(['dismiss', 'hint', '3'], 'panel.dismiss', { id: 'hint', revision: 3 });
    await control(['quit'], 'service.quit');
    for (const revision of ['', '-1', '0', '2.5', '1e2', '0x10', 'NaN', '1x', '9007199254740992']) {
        for (const args of [['choose', 'hint', 'next', revision], ['dismiss', 'hint', revision]]) {
            await assert.rejects(invoke(args, { client: {} }), { code: 'USAGE' });
        }
    }
    for (const args of [['choose', 'hint', 'next'], ['dismiss', 'hint'], ['quit', 'extra']]) {
        await assert.rejects(invoke(args, { client: {} }), { code: 'USAGE' });
    }
});

test('missing, conflicting and unrelated arguments are rejected before invoking any transport', async () => {
    const invalid = [
        ['missing'], ['--replace'], ['status', 'extra'], ['data'], ['connectors', 'set', 'id'],
        ['mode'], ['connect', 'x', 'y'], ['say', 'text', '--mode', 'player'], ['ask', '  '],
        ['share'], ['data', 'bind', 'one.json'], ['notes', 'clear'], ['notebook', 'clear'],
        ['data', 'bind', 'file', '--label', 'x', '--fields', 'a,'], ['sources', 'set', ''],
        ['data', 'bind', 'file', '--label', 'x', '--fields', 'a,b', '--field', 'c'],
        ['mic', 'grant'], ['call', 'game_act', '{}', '--out', 'file'], ['call'],
        ['skill', 'import', 'SKILL.md'], ['skill', 'approve', ''], ['avatar', 'set', '{"modelFile":123}'],
        ['say', 'example', '--intent', 'x', '--intent', 'y'], ['status', '--home'], ['status', '--home='],
        ['status', '--force'], ['connect', '--mode', '--wrong']
    ];
    for (const args of invalid) await assert.rejects(invoke(args, { client: {} }), { code: 'USAGE' }, args.join(' '));
    for (const raw of ['1', '[]', 'false', 'null', '{"token":"x" ...', '{"count":1e999}', '{"__proto__":{}}']) {
        await assert.rejects(invoke(['call', 'game_observe', raw]), { code: 'INVALID_JSON' });
    }
    await assert.rejects(invoke(['sources', 'set', '{}']), { code: 'INVALID_JSON' });
    await assert.rejects(invoke(['control', 'status', '-'], { stdin: { isTTY: true } }), { code: 'USAGE' });
});

test('rejects missing, non-file, malformed UTF-8 and oversized file or stdin input', async t => {
    const dir = await tempDir(t);
    const file = path.join(dir, 'source.json');
    for (const name of [dir, file]) {
        await assert.rejects(invoke(['profiles', 'import', '@' + name]), { code: 'INPUT_FILE' });
    }
    await fs.writeFile(file, Buffer.from([0x7b, 0x22, 0x80, 0x22, 0x7d]));
    await assert.rejects(invoke(['call', 'test', '@' + file]), { code: 'INVALID_UTF8' });
    const big = Buffer.alloc(256 * 1024 + 1, 0x20);
    await fs.writeFile(file, big);
    await assert.rejects(invoke(['call', 'test', '@' + file]), { code: 'INPUT_TOO_LARGE' });
    await assert.rejects(invoke(['panel', '-'], { stdin: Readable.from([big]) }), { code: 'INPUT_TOO_LARGE' });
});

test('frame preserves raw content without --out and uses exclusive creation when saving', async t => {
    const file = path.join(await tempDir(t), '测试画面.png');
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k2MwAAAAASUVORK5CYII=';
    const image = { type: 'image', mimeType: 'image/png', data: png };
    const metadata = { width: 1, height: 1, observationId: 'sample' };
    const reply = { content: [{ type: 'text', text: 'metadata' }, image], structuredContent: metadata };
    let calls = 0;
    const io = { client: { mcp: async (directory, method, params) => {
        calls++;
        assert.equal(directory, home);
        assert.equal(method, 'tools/call');
        assert.equal(params.name, 'game_frame');
        return reply;
    } } };
    assert.deepEqual(await invoke(['frame'], io), reply);
    const output = await invoke(['call', 'game_frame', '{}', '--out', file], io);
    assert.deepEqual(output, { ...metadata, file, bytes: Buffer.from(png, 'base64').length, mimeType: 'image/png' });
    assert.equal((await fs.readFile(file)).toString('base64'), png);
    await fs.writeFile(file, 'keep existing', 'utf8');
    await assert.rejects(invoke(['frame', '--out', file], io), { code: 'OUTPUT_EXISTS' });
    assert.equal(calls, 2);
    assert.equal(await fs.readFile(file, 'utf8'), 'keep existing');
    image.data = 'not base64';
    await assert.rejects(invoke(['frame', '--out', file + '.new'], io), { code: 'INVALID_FRAME' });
    await assert.rejects(fs.stat(file + '.new'), { code: 'ENOENT' });
});

test('MCP tool failures keep structured codes and never retry', async () => {
    for (const [reply, code] of [
        [{ isError: true, structuredContent: { code: 'READ_ONLY', message: '当前只读' } }, 'READ_ONLY'],
        [{ isError: true, content: [{ type: 'text', text: '{"code":"STALE","message":"重新观察"}' }] }, 'STALE'],
        [{ isError: true, content: [{ type: 'text', text: 'invalid tool arguments' }] }, 'TOOL_ERROR'],
        [undefined, 'INVALID_RESPONSE']
    ]) {
        let calls = 0;
        const io = { client: { mcp: async () => { calls++; return reply; } } };
        await assert.rejects(invoke(['call', 'game_act'], io), { code });
        assert.equal(calls, 1);
    }
});

test('a standalone CLI and client produce a single UTF-8 JSON per process on the correct stream', async t => {
    const dir = await tempDir(t);
    for (const name of ['alice.cjs', 'alice-client.cjs', 'alice-texts.cjs']) {
        await fs.copyFile(path.join(__dirname, '..', 'bin', name), path.join(dir, name));
    }
    function runCopy(args, input) {
        const child = spawnSync(process.execPath, ['alice.cjs', '--home', dir, ...args],
            { cwd: dir, input, windowsHide: true, encoding: 'utf8', timeout: 5000 });
        if (child.error) throw child.error;
        const [json, end] = (child.status ? child.stderr : child.stdout).split('\n');
        assert.equal(end, '');
        assert.equal(child.status ? child.stdout : child.stderr, '');
        return { status: child.status, result: JSON.parse(json) };
    }
    assert.equal(runCopy(['help']).status, 0);
    const offline = runCopy(['status']);
    assert.equal(offline.status, 1);
    assert.equal(offline.result.code, 'SERVICE_OFFLINE');
    const invalid = runCopy(['call', 'game_status', '-'], '坏 JSON 不能泄露');
    assert.equal(invalid.status, 2);
    assert.equal(invalid.result.code, 'INVALID_JSON');
    assert(!invalid.result.message.includes('不能泄露'));
});

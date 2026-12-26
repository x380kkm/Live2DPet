'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { listenMcp } = require('../runtime/transport');
const { GameSession } = require('../runtime/session');
const { parseProfile } = require('../runtime/profiles');
const { presetFor } = require('../runtime/modes');
const { mcpConfig, mcpActions, createMcpAdapter } = require('../adapters/mcp');
const { createJournal } = require('../examples/special-mcp/server.cjs');
const { config } = require('../examples/special-mcp/profile.json');
const sampleConnector = require('../examples/special-mcp/connectors.example.json').connectors.journal;

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), '专用 MCP-'));
    const adapters = [];
    const services = [];
    const tokenEnv = `ALICE_MCP_TEST_${process.pid}_TOKEN`;
    const previous = process.env[tokenEnv];
    t.after(async () => {
        await Promise.all(adapters.map(adapter => adapter.close()));
        await Promise.all(services.map(service => service.close()));
        if (previous === undefined) delete process.env[tokenEnv];
        else process.env[tokenEnv] = previous;
        await fs.rm(home, { recursive: true, force: true });
    });
    async function register(record) {
        await fs.writeFile(path.join(home, 'connectors.json'), JSON.stringify({ connectors: { journal: record } }), 'utf8');
    }
    async function serve(createServer = createJournal, overrides = {}, onActivity) {
        const service = await listenMcp({ home, createServer, onActivity });
        services.push(service);
        const { token, url } = JSON.parse(await fs.readFile(service.runtimePath, 'utf8'));
        process.env[tokenEnv] = token;
        const record = {
            transport: 'http', url, tokenEnv, readTools: sampleConnector.readTools,
            writeTools: sampleConnector.writeTools, ...overrides
        };
        await register(record);
        return record;
    }
    function create(mode, binding = config) {
        const adapter = createMcpAdapter(binding, { home, mode });
        adapters.push(adapter);
        return adapter;
    }
    return { home, register, serve, create };
}

const stdio = {
    ...sampleConnector,
    command: process.execPath,
    args: [require.resolve('../examples/special-mcp/server.cjs')]
};

test('declares only local IDs and rejects launch settings, duplicates and metadata collisions in profiles', () => {
    assert.deepEqual(mcpActions(config), [{
        id: 'select_page', label: '选择资料页', params: { page: { type: 'integer', min: 1, max: 3 } }
    }]);
    for (const extra of [
        { command: process.execPath }, { url: 'http://127.0.0.1:7000/mcp' },
        { tokenEnv: 'API_TOKEN' }, { args: ['--eval'] }, { connector: '../journal' },
        { observe: { tool: 'journal.page', fields: { scene: '__proto__.value' } } },
        { capture: { tool: 'journal.swatch', command: 'cmd.exe' } },
        { actions: [...config.actions, ...config.actions] },
        { queries: [...config.queries, ...config.queries] },
        { actions: [{ ...config.actions[0], requestIdParam: 'page' }] },
        { actions: [{ ...config.actions[0], revisionParam: 'operation' }] }
    ]) assert.equal(mcpConfig.safeParse({ ...config, ...extra }).success, false);
});

for (const transport of ['stdio', 'http']) {
    test(`${transport} SDK binds a state, read-only lookup, image and revision-checked action`, async t => {
        const { register, serve, create } = await fixture(t);
        const state = { page: 1, version: 0 };
        if (transport === 'stdio') await register(stdio);
        else await serve(() => createJournal(state));
        const adapter = create('player');
        await adapter.connect();
        assert.deepEqual(adapter.queries(), [{
            id: 'find_material', label: '查询材料资料', description: config.queries[0].description,
            params: { term: { type: 'string', maxLength: 32 } }
        }]);
        const initial = await adapter.observe();
        assert.equal(initial.scene, '材料资料册');
        assert.equal(initial.state.page, 1);
        assert.equal(initial.revision, '0');
        assert.deepEqual(initial.actions, ['select_page']);
        const items = await adapter.query('find_material', { term: '矿石' });
        assert.deepEqual(items.matches.map(item => item.name), ['石英', '云母']);
        assert.equal((await adapter.capture()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        const move = (page, revision = '0') => adapter.act('select_page', { page }, { requestId: 'test-1', revision });
        await assert.rejects(move(4), /参数/);
        await assert.rejects(move(2, 'old'), /版本/);
        assert.deepEqual(await move(2), { summary: '已选择第 2 页' });
        await assert.rejects(move(3), /当前观察/);
        const next = await adapter.observe();
        assert.equal(next.state.name, '云母');
        assert.equal(next.revision, '1');
        await adapter.close();
        await assert.rejects(adapter.observe(), /未连接/);
    });
}

test('all non-player roles are read-only even when the remote exposes a permitted write', async t => {
    const { serve, create } = await fixture(t);
    const state = { page: 1, version: 0 };
    await serve(() => createJournal(state));
    for (const mode of [undefined, 'assistant', 'coach', 'commentator', 'PLAYER']) {
        const adapter = create(mode);
        await adapter.connect();
        assert.deepEqual((await adapter.observe()).actions, []);
        await assert.rejects(adapter.act('select_page', { page: 3 }, { requestId: 'blocked' }), /仅可读取/);
        await assert.rejects(adapter.query('journal.select', { page: 3 }), /查询名/);
        assert.equal((await adapter.query('find_material', { term: '薄荷' })).matches.length, 1);
        await adapter.close();
    }
    assert.deepEqual(state, { page: 1, version: 0 });
});

test('AliceVTB session shares an MCP target across observation, query, frame and one-shot action', async t => {
    const { serve, home } = await fixture(t);
    const profile = parseProfile(require('../examples/special-mcp/profile.json'));
    const state = { page: 1, version: 0 };
    await serve(() => createJournal(state));
    const session = new GameSession({ home });
    try {
        const view = await session.connect(profile);
        assert.deepEqual(view.actions, []);
        assert.equal(view.queries[0].id, 'find_material');
        assert.throws(() => session.act({}), { code: 'READ_ONLY' });
        const materials = await session.query('find_material', { term: '矿石' });
        assert.equal(materials.data.matches.length, 2);
        const frame = await session.frame({ width: 160 });
        assert.equal(frame.observationId, view.observationId);
        assert.equal(frame.mimeType, 'image/jpeg');
        await session.disconnect();
        session.configure(profile, presetFor('player'));
        const active = await session.connect(profile);
        assert.equal(active.actions[0].id, 'select_page');
        const input = { action: 'select_page', params: { page: 3 },
            observationId: active.observationId, requestId: 'turn-1' };
        const result = await session.act(input);
        assert.equal(result.observation.state.name, '薄荷');
        assert.notEqual(result.observation.observationId, active.observationId);
        assert.deepEqual(await session.act(input), result);
        assert.equal(state.version, 1);
        session.pause();
        await assert.rejects(session.query('find_material', { term: '矿石' }), { code: 'PAUSED' });
    } finally {
        await session.disconnect();
    }
});

test('a profile cannot repurpose a write, launch a process before authorization, or authorize itself', async t => {
    const { register, create, home } = await fixture(t);
    const marker = path.join(home, 'launched.txt');
    await register({ ...stdio, args: ['-e', 'require("node:fs").writeFileSync(process.argv[1],"started")', marker] });
    for (const unsafe of [
        { observe: { tool: 'journal.select' } },
        { capture: { tool: 'journal.select' } },
        { queries: [{ ...config.queries[0], tool: 'journal.select' }] },
        { actions: [{ ...config.actions[0], tool: 'journal.page' }] }
    ]) {
        await assert.rejects(create('player', { ...config, ...unsafe }).connect(), /未获授权/);
    }
    await assert.rejects(fs.access(marker), { code: 'ENOENT' });
    await register({ ...stdio, readTools: [...stdio.readTools, 'journal.select'] });
    await assert.rejects(create('player').connect(), /connectors.json/);
    await register({ ...stdio, writeTools: [] });
    await assert.rejects(create('player').connect(), /未获授权/);
    const coach = create('coach');
    await coach.connect();
    assert.deepEqual((await coach.observe()).actions, []);
});

test('a remote write annotation overrides a mistaken read grant, and missing tools fail at connect', async t => {
    const { serve, create } = await fixture(t);
    await serve(createJournal, { readTools: ['journal.select', 'missing'], writeTools: [] });
    for (const tool of ['journal.select', 'missing']) {
        const adapter = create('assistant', { connector: 'journal', observe: { tool } });
        assert.equal(adapter.capture, undefined);
        assert.deepEqual(adapter.queries(), []);
        await assert.rejects(adapter.connect(), /握手/);
    }
});

test('registry rejects credentials in URLs, proxy targets, relative binaries and unexpected environment keys', async t => {
    const { register, create } = await fixture(t);
    const httpTarget = { transport: 'http', readTools: stdio.readTools, writeTools: stdio.writeTools };
    for (const url of [
        'http://127.0.0.1@remote.invalid:8001/mcp', 'http://example.org:1234/mcp',
        'http://127.0.0.1:1234/mcp?token=query', 'http://127.0.0.1:70000/mcp', 'http://127.0.0.1:1234/../admin'
    ]) {
        await register({ ...httpTarget, url });
        await assert.rejects(create('player').connect(), /connectors.json/);
    }
    for (const invalid of [{ command: 'node' }, { tokenEnv: 'NODE_OPTIONS' }, { env: { SHELL: 'x' } }]) {
        await register({ ...stdio, ...invalid });
        await assert.rejects(create('player').connect(), /connectors.json/);
    }
    await register({ ...stdio, tokenEnv: `ALICE_UNSET_${process.pid}_TOKEN` });
    await assert.rejects(create('player').connect(), /令牌/);
});

test('Windows batch scripts and shell executables cannot be used as a connector', {
    skip: process.platform !== 'win32'
}, async t => {
    const { register, create, home } = await fixture(t);
    const batch = path.join(home, 'test.cmd');
    await fs.writeFile(batch, '@exit /b 1\r\n', 'utf8');
    for (const command of [batch, process.env.ComSpec]) {
        await register({ ...stdio, command });
        await assert.rejects(create('player').connect(), /可执行文件/);
    }
});

test('loopback transport refuses redirects without handing a bearer token to another path', async t => {
    const { register, create } = await fixture(t);
    const paths = [];
    const server = http.createServer((req, res) => {
        paths.push(req.url);
        res.writeHead(307, { Location: '/elsewhere' }).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    await register({
        transport: 'http', url: `http://127.0.0.1:${server.address().port}/mcp`,
        readTools: stdio.readTools, writeTools: stdio.writeTools
    });
    await assert.rejects(create('player').connect(), /握手/);
    assert.deepEqual(paths, ['/mcp']);
});

test('Streamable HTTP event-stream responses can expose an existing flat inventory without server edits', async t => {
    const { register, create } = await fixture(t);
    const failure = [];
    const service = http.createServer(async (req, res) => {
        if (req.method !== 'POST') return res.writeHead(405).end();
        const target = new McpServer({ name: 'inventory', version: '1.0.0' });
        target.registerTool('inventory.list', { inputSchema: {} }, async () => ({
            content: [{ type: 'text', text: JSON.stringify({ items: [], capacity: 20 }) }]
        }));
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: false });
        res.once('close', () => target.close());
        try {
            await target.connect(transport);
            await transport.handleRequest(req, res);
        } catch (error) {
            failure.push(error.message);
            res.destroy();
        }
    });
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    t.after(() => service.close());
    await register({
        transport: 'http', url: `http://127.0.0.1:${service.address().port}/mcp`, readTools: ['inventory.list']
    });
    const adapter = create('coach', {
        connector: 'journal', observe: { tool: 'inventory.list', fields: { state: '$' },
            defaults: { scene: '背包', summary: '当前背包内容' } }
    });
    await adapter.connect();
    assert.deepEqual(await adapter.observe(), {
        scene: '背包', summary: '当前背包内容', state: { items: [], capacity: 20 }, actions: []
    });
    assert.deepEqual(failure, []);
});

test('an empty remote action list or missing revision never reuses the last allowed action', async t => {
    const { serve, create } = await fixture(t);
    let sample = { scene: 'panel', summary: 'state', state: {}, actions: ['journal.select'], revision: '1' };
    await serve(() => {
        const server = new McpServer({ name: 'gated', version: '1.0.0' });
        server.registerTool('journal.page', {}, async () => ({ content: [], structuredContent: sample }));
        server.registerTool('journal.select', {}, async () => ({ content: [], isError: true }));
        return server;
    });
    const adapter = create('player', {
        connector: 'journal', observe: { tool: 'journal.page' }, actions: config.actions
    });
    await adapter.connect();
    assert.deepEqual((await adapter.observe()).actions, ['select_page']);
    sample = { ...sample, actions: [] };
    assert.deepEqual((await adapter.observe()).actions, []);
    await assert.rejects(adapter.act('select_page', { page: 2 }, { requestId: 'old' }), /当前观察/);
    sample = { ...sample, actions: ['journal.select'], revision: undefined };
    assert.deepEqual((await adapter.observe()).actions, []);
});

test('query inputs are constrained, failures are sanitized, and oversized or unsafe JSON is rejected', async t => {
    const { serve, create } = await fixture(t);
    let calls = 0;
    const replies = [
        { content: [{ type: 'text', text: '本机资料页' }] },
        { content: [{ type: 'text', text: '{"title":"资料"}' }] },
        { content: [{ type: 'text', text: 'x'.repeat(66000) }] },
        { content: [{ type: 'text', text: '{"nested":{"__proto__":{"flag":true}}}' }] },
        { content: [], structuredContent: { lines: ['山'.repeat(24000)] } },
        { content: [{ type: 'text', text: 'never-print-me' }], isError: true }
    ];
    await serve(() => {
        const server = new McpServer({ name: 'outputs', version: '1.0.0' });
        server.registerTool('journal.page', {}, async () => replies[calls++]);
        return server;
    });
    const observe = { tool: 'journal.page' };
    const adapter = create('coach', {
        connector: 'journal', observe,
        queries: [{ ...config.queries[0], tool: observe.tool }]
    });
    await adapter.connect();
    for (const params of [{ term: '' }, { term: 'x'.repeat(33) }, { term: 'm', extra: true }, {}, { term: 'x\ny' }]) {
        await assert.rejects(adapter.query('find_material', params), /查询名或参数/);
    }
    assert.equal(calls, 0);
    const query = () => adapter.query('find_material', { term: '词条' });
    assert.deepEqual(await query(), { text: '本机资料页' });
    assert.deepEqual(await query(), { title: '资料' });
    await assert.rejects(query(), /有效数据/);
    await assert.rejects(query(), /数据无效/);
    await assert.rejects(query(), /数据无效/);
    await assert.rejects(query(), error => !error.message.includes('never-print-me') && /返回错误/.test(error.message));
});

test('cancellation interrupts a pending read and leaves the adapter usable', async t => {
    const { serve, create } = await fixture(t);
    const entered = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    await serve(() => {
        const server = createJournal();
        server.registerTool('read_slow', { inputSchema: {}, annotations: { readOnlyHint: true } }, async (_, { signal }) => {
            entered.resolve();
            await once(signal, 'abort');
            cancelled.resolve();
            return { content: [] };
        });
        return server;
    }, { readTools: [...stdio.readTools, 'read_slow'] });
    const adapter = create('coach', { ...config, queries: [{ id: 'slow', label: '等待', tool: 'read_slow' }] });
    await adapter.connect();
    const controller = new AbortController();
    const pending = adapter.query('slow', {}, { signal: controller.signal });
    await entered.promise;
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await Promise.race([cancelled.promise, delay(2500, null, { ref: false }).then(() => assert.fail('No cancellation'))]);
    assert.equal((await adapter.observe()).state.page, 1);
});

test('finishing a read detaches its deadline and session cancellation', async t => {
    const { serve, create } = await fixture(t);
    let activity = 0;
    await serve(createJournal, { timeoutMs: 500 }, () => activity++);
    const adapter = create('commentator');
    const controller = new AbortController();
    await adapter.connect({ signal: controller.signal });
    await adapter.observe({ signal: controller.signal });
    const completed = activity;
    controller.abort();
    await delay(600);
    assert.equal(activity, completed);
});

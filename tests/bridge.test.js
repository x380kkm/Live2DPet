const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { bridgeConfig, createBridge } = require('../adapters/bridge');
const cartpole = require('../profiles/cartpole.json').config;
const spire = require('../profiles/spire.json').config;

function json(response, body, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
}

async function fixture(t, handler, config = cartpole, mode = 'player') {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    const bridge = createBridge({ ...config, baseUrl: `http://127.0.0.1:${server.address().port}` }, { mode });
    t.after(() => bridge.close());
    return bridge;
}

const snapshot = {
    scene: 'fixture',
    summary: '等待指令',
    state: { a: 12 },
    actions: ['right', 'left', 'system'],
    revision: 'session-12'
};

test('bridge profiles only allow literal loopback URLs, fixed paths and unambiguous mappings', () => {
    assert.equal(bridgeConfig.parse(cartpole).timeoutMs, 3000);
    assert.equal(typeof createBridge(spire).capture, 'undefined');
    assert.equal(typeof createBridge(cartpole).capture, 'function');
    assert.ok(bridgeConfig.safeParse({ ...cartpole, baseUrl: 'http://[::1]:9901' }).success);
    for (const baseUrl of [
        'http://example.com:80', 'https://127.0.0.1:8765', 'http://127.1:8765',
        'http://127.0.0.1:65536', 'http://127.0.0.1:0', 'http://127.0.0.1:80/suffix',
        'http://localhost:80', 'http://u@127.0.0.1:80', 'http://[::1]:80#extra'
    ]) assert.equal(bridgeConfig.safeParse({ ...cartpole, baseUrl }).success, false, baseUrl);
    for (const path of ['//evil', '/./here', '/../x', '/%2e%2e/a', '/path?a=b', '/x#hash', '/x\\path']) {
        assert.equal(bridgeConfig.safeParse({ ...cartpole, observe: { path } }).success, false, path);
    }
    for (const bad of [
        { tokenEnv: 'GITHUB_TOKEN' }, { token: 'secret' }, { timeoutMs: 0 },
        { observe: { path: '/ok', fields: { scene: 'root.constructor.class' } } },
        { actions: { constructor: { path: '/ok' } } },
        { actions: JSON.parse('{"__proto__":{"path":"/ok"},"move":{"path":"/ok"}}') },
        { actions: { move: { path: '/ok', params: { cmd: 'type' }, body: { type: 'move' } } } },
        { actions: { move: { path: '/ok', params: { index: 'id', target: 'id' } } } },
        { actions: { move: { path: '/ok', body: { nested: { x: 1 } } } } }
    ]) assert.equal(bridgeConfig.safeParse({ ...cartpole, ...bad }).success, false, JSON.stringify(bad));
});

test('a read-only HTTP Mod needs no action mappings and uses only declared GET queries', async t => {
    const { parseProfile } = require('../runtime/profiles');
    const query = { id: 'items', label: '查图鉴', params: { name: { type: 'string', maxLength: 18 } },
        path: '/journal', resultPath: 'result' };
    const profile = parseProfile({ id: 'journal', name: '图鉴', adapter: 'bridge',
        config: { baseUrl: 'http://127.0.0.1:8801', observe: { path: '/state' }, queries: [query] } });
    assert.deepEqual(profile.actions, []);
    const calls = [];
    const bridge = await fixture(t, (req, res) => {
        calls.push([req.method, req.url]);
        json(res, req.url === '/state' ? snapshot : { result: { stock: 5 }, other: 'private' });
    }, profile.config);
    assert.deepEqual((await bridge.observe()).actions, []);
    assert.equal(bridge.queries()[0].path, undefined);
    assert.deepEqual(await bridge.query('items', { name: '木&row=3' }), { stock: 5 });
    await assert.rejects(bridge.query('items', { name: '木', more: 4 }), /Invalid/);
    await assert.rejects(bridge.query('/anything'), /Invalid/);
    await assert.rejects(bridge.act('left', {}, { requestId: 'x' }), /unavailable/);
    assert.deepEqual(calls, [['GET', '/state'], ['GET', '/journal?name=%E6%9C%A8%26row%3D3']]);
    assert(!bridgeConfig.safeParse({ ...profile.config, queries: [query, query] }).success);
    assert(!bridgeConfig.safeParse({ ...profile.config, queries: [{ ...query, path: '/q?x=1' }] }).success);
});

test('an HTTP bridge never advertises or dispatches mapped input to a read-only role', async t => {
    for (const mode of ['assistant', 'coach', 'commentator']) {
        const calls = [];
        const bridge = await fixture(t, (req, res) => { calls.push(req.method); json(res, snapshot); }, cartpole, mode);
        assert.deepEqual((await bridge.observe()).actions, []);
        await assert.rejects(bridge.act('left', {}, { requestId: 'blocked' }), /仅可读取/);
        assert.deepEqual(calls, ['GET']);
    }
});

test('bridge selects only mapped data, filters actions and sends a revision-bound command', async t => {
    const calls = [];
    const tokenEnv = 'ALICE_FIXTURE_TOKEN';
    const previous = process.env[tokenEnv];
    process.env[tokenEnv] = 'local-sample-token';
    t.after(() => {
        if (previous === undefined) delete process.env[tokenEnv];
        else process.env[tokenEnv] = previous;
    });
    const config = {
        tokenEnv,
        observe: {
            path: '/v2/status',
            fields: { scene: 'room.id', summary: 'room.title', actions: 'moves', state: 'room.data', revision: 'turn' }
        },
        actions: { pick: { path: '/v2/input', body: { method: 'use' }, params: { slot: 'item' }, summaryPath: 'result.line' } }
    };
    const bridge = await fixture(t, async (req, res) => {
        let body = '';
        for await (const part of req) body += part;
        calls.push({ url: req.url, headers: req.headers, method: req.method, body });
        if (req.method === 'GET') {
            json(res, { room: { id: 'bag', title: '背包', data: { count: 4 } },
                turn: 0, moves: ['pick', 'external', 'pick'], private: 'should not escape' });
        } else {
            json(res, { result: { line: '成功', secret: 'ignored' } });
        }
    }, config);
    await bridge.connect({});
    assert.deepEqual(await bridge.observe(), {
        scene: 'bag', summary: '背包', actions: ['pick'], revision: '0', state: { count: 4 }
    });
    await assert.rejects(bridge.act('external', {}, { requestId: 'a' }), /unavailable/);
    await assert.rejects(bridge.act('pick', { slot: 1 }, { requestId: 'b', revision: 'old' }), /Stale/);
    await assert.rejects(bridge.act('pick', {}, { requestId: 'c' }), /parameters/);
    await assert.rejects(bridge.act('pick', { slot: 1, extra: 2 }, { requestId: 'd' }), /parameters/);
    await assert.rejects(bridge.act('pick', { slot: {} }, { requestId: 'e' }), /parameter slot/);
    await assert.rejects(bridge.act('pick', { slot: 1 }, { requestId: 'f\r\nX: test' }), /request ID/);
    assert.deepEqual(await bridge.act('pick', { slot: 3 }, { requestId: 'req-1', revision: '0' }), { summary: '成功' });
    await assert.rejects(bridge.act('pick', { slot: 3 }, { requestId: 'req-2' }), /unavailable/);
    assert.deepEqual(calls.map(c => [c.method, c.url]), [['GET', '/v2/status'], ['GET', '/v2/status'], ['POST', '/v2/input']]);
    assert.ok(calls.every(call => call.headers.authorization === 'Bearer local-sample-token'));
    assert.equal(calls[2].headers['if-match'], '"0"');
    assert.equal(calls[2].headers['idempotency-key'], 'req-1');
    assert.deepEqual(JSON.parse(calls[2].body), { method: 'use', item: 3 });
});

test('bridge rejects missing configured credentials and malformed tokens before network access', t => {
    const key = 'ALICE_EMPTY_TEST_TOKEN';
    const previous = process.env[key];
    t.after(() => {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
    });
    delete process.env[key];
    assert.throws(() => createBridge({ ...cartpole, tokenEnv: key }), /Missing or invalid/);
    process.env[key] = 'with a space';
    assert.throws(() => createBridge({ ...cartpole, tokenEnv: key }), /Missing or invalid/);
});

test('a failed read invalidates the last snapshot and hidden actions cannot be sent', async t => {
    let result = snapshot;
    const bridge = await fixture(t, (_req, res) => json(res, result));
    const view = await bridge.observe();
    assert.deepEqual(view.actions, ['left', 'right']);
    view.actions.push('reset');
    await assert.rejects(bridge.act('reset', {}, { requestId: 'k' }), /unavailable/);
    result = { ...snapshot, summary: '' };
    await assert.rejects(bridge.observe(), /Invalid bridge observation/);
    await assert.rejects(bridge.act('right', {}, { requestId: 'a' }), /unavailable/);
    result = { ...snapshot, actions: [] };
    assert.deepEqual((await bridge.observe()).actions, []);
    result = { ...snapshot, actions: undefined, revision: undefined };
    assert.deepEqual((await bridge.observe()).actions, ['left', 'right', 'reset']);
});

test('a slow earlier response cannot supersede the newest observation', async t => {
    const started = Promise.withResolvers();
    let first;
    const bridge = await fixture(t, (_req, res) => {
        if (!first) {
            first = res;
            started.resolve();
        } else json(res, { ...snapshot, revision: 'new' });
    });
    const older = bridge.observe();
    await started.promise;
    assert.equal((await bridge.observe()).revision, 'new');
    json(first, snapshot);
    await assert.rejects(older, /Superseded/);
});

test('bridge rejects redirects, bad content, excessive depth and oversized replies, without leaking bodies', async t => {
    let send;
    let requests = 0;
    const bridge = await fixture(t, (_req, res) => { requests++; send(res); });
    send = res => res.writeHead(307, { Location: '/elsewhere' }).end('secret');
    await assert.rejects(bridge.observe(), { message: 'Bridge HTTP 307' });
    assert.equal(requests, 1);
    send = res => res.writeHead(200, { 'Content-Type': 'text/html' }).end('secret');
    await assert.rejects(bridge.observe(), /expected application\/json/);
    send = res => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{oops');
    await assert.rejects(bridge.observe(), /invalid JSON/);
    send = res => json(res, []);
    await assert.rejects(bridge.observe(), /JSON object/);
    send = res => json(res, { ...snapshot, revision: '"inject"' });
    await assert.rejects(bridge.observe(), /Invalid bridge observation/);
    send = res => json(res, { ...snapshot, state: Array.from({ length: 14 }).reduce(a => ({ a }), {}) });
    await assert.rejects(bridge.observe(), /Invalid bridge observation/);
    send = res => res.writeHead(200, { 'Content-Length': 65537, 'Content-Type': 'application/json' }).end('x');
    await assert.rejects(bridge.observe(), /exceeds 65536/);
    send = res => json(res, { state: 'x'.repeat(70000) });
    await assert.rejects(bridge.observe(), /exceeds 65536/);
});

test('bridge exposes frame capture only by configuration and checks image type and size', async t => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    let type = 'image/png';
    let body = png;
    const bridge = await fixture(t, (req, res) => {
        if (req.url !== '/frame') return res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length }).end(body);
    });
    assert.deepEqual(await bridge.capture(), png);
    type = 'image/jpeg';
    await assert.rejects(bridge.capture(), /PNG or JPEG/);
    body = Buffer.alloc(4 * 1024 * 1024 + 1);
    await assert.rejects(bridge.capture(), /exceeds 4194304/);
});

test('lost action receipts never trigger a resend, even if the caller repeats the request', async t => {
    let writes = 0;
    const bridge = await fixture(t, (req, res) => {
        if (req.method === 'GET') return json(res, snapshot);
        writes++;
        if (writes === 1) req.socket.destroy();
        else json(res, { success: false, summary: 'untrusted', error: 'secret' });
    });
    await bridge.connect();
    await assert.rejects(bridge.act('left', {}, { requestId: 'same' }));
    await assert.rejects(bridge.act('left', {}, { requestId: 'same' }), /unavailable/);
    assert.equal(writes, 1);
    await bridge.observe();
    await assert.rejects(bridge.act('right', {}, { requestId: 'new' }), { message: 'Bridge action rejected' });
    assert.equal(writes, 2);
});

test('deadline, caller cancellation, and close terminate outstanding reads', { timeout: 5000 }, async t => {
    let arrive;
    const bridge = await fixture(t, (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"scene":');
        arrive?.();
    }, { ...cartpole, timeoutMs: 250 });
    await assert.rejects(bridge.observe());
    const cancel = new AbortController();
    const started = Promise.withResolvers();
    arrive = started.resolve;
    const pending = bridge.observe({ signal: cancel.signal });
    await started.promise;
    cancel.abort();
    await assert.rejects(pending);
    const other = bridge.observe();
    await bridge.close();
    await assert.rejects(other);
    await assert.rejects(bridge.observe(), { name: 'AbortError' });
});

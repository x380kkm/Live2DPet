'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { z } = require('zod');
const { listenMcp } = require('../runtime/transport');

const connector = path.resolve(__dirname, '../bin/alice-mcp.cjs');

async function setup(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'Alice 舞台-'));
    const clients = [];
    const stats = { requests: 0, calls: 0, waiting: 0, cancelled: 0 };
    let service;
    function createServer() {
        const server = new McpServer({ name: 'alice-test', version: '1.0.0' });
        server.registerTool('echo', { inputSchema: { text: z.string() } }, async ({ text }, extra) => {
            assert.equal(extra.requestInfo?.headers?.authorization, undefined);
            stats.calls++;
            return { content: [{ type: 'text', text }] };
        });
        server.registerTool('wait', { inputSchema: {} }, async (_, { signal }) => {
            stats.waiting++;
            await once(signal, 'abort');
            stats.cancelled++;
            return { content: [] };
        });
        return server;
    }
    async function start() {
        service = await listenMcp({ home, createServer, onActivity: () => stats.requests++ });
        return service;
    }
    async function connect(transport) {
        const client = new Client({ name: 'alice-test-client', version: '1.0.0' });
        clients.push(client);
        await client.connect(transport, { timeout: 5000 });
        return client;
    }
    t.after(async () => {
        await Promise.allSettled(clients.map(client => client.close()));
        await service?.close();
        await fs.rm(home, { recursive: true, force: true });
    });
    return { home, stats, createServer, start, connect };
}

async function runtime(service) {
    return JSON.parse(await fs.readFile(service.runtimePath, 'utf8'));
}

async function waitFor(check) {
    const end = Date.now() + 3500;
    while (!check()) {
        if (Date.now() > end) assert.fail('Expected event did not arrive');
        await delay(10);
    }
}

async function probe(url, token, { method = 'POST', headers, data = '{}' } = {}) {
    const request = http.request(url, {
        method,
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`,
            ...headers
        },
        signal: AbortSignal.timeout(3500)
    });
    const response = once(request, 'response');
    request.end(data);
    const [res] = await response;
    let text = '';
    for await (const chunk of res) text += chunk;
    assert.ok(!text.includes(token));
    return res.statusCode;
}

test('official Streamable HTTP client initializes, lists and calls tools over loopback', async t => {
    const { start, connect, stats } = await setup(t);
    const service = await start();
    const { pid, url, token } = await runtime(service);
    assert.equal(pid, process.pid);
    assert.equal(url, service.url);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    if (process.platform !== 'win32') {
        assert.equal((await fs.stat(service.runtimePath)).mode & 0o777, 0o600);
    }
    const client = await connect(new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
    }));
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['echo', 'wait']);
    const result = await client.callTool({ name: 'echo', arguments: { text: '你好, Alice' } });
    assert.equal(result.content[0].text, '你好, Alice');
    assert.equal(stats.calls, 1);
    assert.ok(stats.requests >= 4);
});

test('only authenticated same-origin POSTs with a bounded JSON body reach the SDK', async t => {
    const { start, stats } = await setup(t);
    const { url, token } = await runtime(await start());
    assert.equal(await probe(url, 'invalid'), 403);
    assert.equal(await probe(url, token, { headers: { Host: 'evil.invalid' } }), 403);
    assert.equal(await probe(url, token, { headers: { Origin: 'https://example.org' } }), 403);
    assert.equal(await probe(url, token, { headers: { Origin: 'null' } }), 403);
    assert.equal(await probe(url + '?secret', token), 404);
    assert.equal(await probe(url, token, { method: 'GET', data: '' }), 405);
    assert.equal(await probe(url, token, { headers: { 'Content-Type': 'text/plain' } }), 415);
    assert.equal(await probe(url, token, { data: '{' }), 400);
    assert.equal(await probe(url, token, { data: '[]' }), 400);
    const data = JSON.stringify({ large: 'a'.repeat(256 * 1024) });
    assert.equal(await probe(url, token, { data }), 413);
    assert.equal(await probe(url, token, { data, headers: { 'Transfer-Encoding': 'chunked' } }), 413);
    assert.equal(stats.requests, 0);
    assert.equal(stats.calls, 0);
});

test('one owner per home, stale discovery recovery and idempotent shutdown', async t => {
    const { start, home, createServer } = await setup(t);
    const file = path.join(home, 'runtime.json');
    await fs.writeFile(file, 'interrupted startup', 'utf8');
    const first = await start();
    const initial = await runtime(first);
    await assert.rejects(listenMcp({ home, createServer }), /already running/);
    assert.deepEqual(await runtime(first), initial);
    await Promise.all([first.close(), first.close()]);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    const next = await start();
    const current = await runtime(next);
    assert.notEqual(initial.token, current.token);
    assert.equal(await probe(next.url, initial.token), 403);
});

test('OS releases the home lease when the previous owner exits without cleanup', async t => {
    const { home, start } = await setup(t);
    await promisify(execFile)(process.execPath, ['-e', `
        const { listenMcp } = require(process.argv[1]);
        listenMcp({ home: process.argv[2], createServer() {} }).then(() => process.exit(0));
    `, require.resolve('../runtime/transport'), home], { windowsHide: true, timeout: 6000 });
    const old = JSON.parse(await fs.readFile(path.join(home, 'runtime.json'), 'utf8'));
    const running = await runtime(await start());
    assert.notEqual(old.pid, running.pid);
    assert.notEqual(old.token, running.token);
});

test('a failed bind releases the instance and publishes no token', async t => {
    const { home, createServer, start } = await setup(t);
    const occupied = http.createServer().listen(0, '127.0.0.1');
    await once(occupied, 'listening');
    try {
        await assert.rejects(listenMcp({ home, createServer, port: occupied.address().port }), { code: 'EADDRINUSE' });
        await assert.rejects(fs.stat(path.join(home, 'runtime.json')), { code: 'ENOENT' });
    } finally {
        occupied.close();
    }
    await start();
});

test('single-file stdio proxy keeps its SDK client alive through a service restart, without replay', async t => {
    const { home, start, connect, stats } = await setup(t);
    const first = await start();
    const standalone = path.join(home, 'bin', 'alice-mcp.cjs');
    await fs.mkdir(path.dirname(standalone));
    await fs.copyFile(connector, standalone);
    const transport = new StdioClientTransport({
        command: process.execPath, args: [standalone], env: { ALICEVTB_HOME: home }, cwd: home, stderr: 'pipe'
    });
    let diagnostics = '';
    transport.stderr.on('data', chunk => diagnostics += chunk);
    const client = await connect(transport);
    assert.equal((await client.listTools()).tools.length, 2);
    const call = text => client.callTool({ name: 'echo', arguments: { text } });
    const replies = await Promise.all(['初次连接', 'two\nlines'].map(call));
    assert.deepEqual(replies.map(reply => reply.content[0].text), ['初次连接', 'two\nlines']);
    await first.close();
    await assert.rejects(call('offline'), /Start AliceVTB/);
    await start();
    assert.equal((await call('reconnected')).content[0].text, 'reconnected');
    assert.equal(stats.calls, 3);
    assert.equal(diagnostics, '');
});

test('stdio cancellation and service shutdown abort the right pending SDK handler', async t => {
    const { home, start, connect, stats } = await setup(t);
    const service = await start();
    const client = await connect(new StdioClientTransport({
        command: process.execPath, args: [connector, '--home', home]
    }));
    const controller = new AbortController();
    const waiting = client.callTool({ name: 'wait' }, undefined, { signal: controller.signal });
    await waitFor(() => stats.waiting === 1);
    controller.abort();
    await assert.rejects(waiting);
    await waitFor(() => stats.cancelled === 1);
    const disconnected = assert.rejects(client.callTool({ name: 'wait' }), /did not confirm/);
    await waitFor(() => stats.waiting === 2);
    await service.close();
    await disconnected;
    await waitFor(() => stats.cancelled === 2);
});

test('HTTP cancellation is scoped to one client even with overlapping request IDs', async t => {
    const { start, connect, stats } = await setup(t);
    const { url, token } = await runtime(await start());
    const open = () => connect(new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
    }));
    const [clientA, clientB] = await Promise.all([open(), open()]);
    const a = new AbortController();
    const b = new AbortController();
    const first = clientA.callTool({ name: 'wait' }, undefined, { signal: a.signal });
    const second = clientB.callTool({ name: 'wait' }, undefined, { signal: b.signal });
    await waitFor(() => stats.waiting === 2);
    a.abort();
    await assert.rejects(first);
    await waitFor(() => stats.cancelled === 1);
    assert.equal(stats.cancelled, 1);
    b.abort();
    await assert.rejects(second);
    await waitFor(() => stats.cancelled === 2);
});

test('a tampered discovery record cannot redirect the stdio connector outside loopback', async t => {
    const { home, connect } = await setup(t);
    await fs.writeFile(path.join(home, 'runtime.json'), JSON.stringify({
        pid: process.pid,
        url: 'http://127.0.0.1:3210@remote.invalid/mcp',
        token: 't'.repeat(43)
    }));
    await assert.rejects(connect(new StdioClientTransport({
        command: process.execPath, args: [connector, '--home', home]
    })), /Start AliceVTB/);
});

test('stdio accepts fragmented UTF-8 and recovers after an oversized line without writing diagnostics to stdout', async t => {
    const { home, start } = await setup(t);
    const service = await start();
    const { token } = await runtime(service);
    const child = spawn(process.execPath, [connector, '--home', home], { windowsHide: true, timeout: 6000 });
    const exited = once(child, 'close');
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', value => stdout += value);
    child.stderr.setEncoding('utf8').on('data', value => stderr += value);
    child.stdin.write('a'.repeat(260 * 1024) + '\r\n');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const line = Buffer.from(JSON.stringify({
        jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'echo', arguments: { text: '例子' } }
    }));
    const split = line.indexOf(Buffer.from('例')) + 1;
    child.stdin.write(line.subarray(0, split));
    child.stdin.end(line.subarray(split));
    assert.deepEqual(await exited, [0, null]);
    assert.equal(stderr, '');
    assert.ok(!stdout.includes(token));
    const replies = stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies.length, 2);
    assert.equal(replies[0].error.code, -32600);
    assert.equal(replies[1].id, 0);
    assert.equal(replies[1].result.content[0].text, '例子');
});

test('a service that runs with more rights than its clients is still found', async t => {
    // This process belongs to the system. It exists, but may not be signalled.
    const pid = process.platform === 'win32' ? 4 : 1;
    assert.throws(() => process.kill(pid, 0), { code: 'EPERM' });
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alicevtb-rights-'));
    const server = http.createServer(async (req, res) => {
        const body = JSON.parse(Buffer.concat(await req.toArray()));
        res.setHeader('Content-Type', 'application/json').end(JSON.stringify(req.url === '/control' ? { result: { fine: true } } : { jsonrpc: '2.0', id: body.id, result: { fine: true } }));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        server.closeAllConnections();
        server.close();
        await fs.rm(home, { recursive: true, force: true });
    });
    const record = route => JSON.stringify({ pid, url: `http://127.0.0.1:${server.address().port}/${route}`, token: 'x'.repeat(43) });
    await fs.writeFile(path.join(home, 'control.json'), record('control'));
    await fs.writeFile(path.join(home, 'runtime.json'), record('mcp'));
    assert.deepEqual(await require('../bin/alice-client.cjs').control(home, 'status'), { fine: true });
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'alice-mcp.cjs'), '--home', home], { windowsHide: true });
    child.stdin.end('{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
    assert.deepEqual(JSON.parse(Buffer.concat(await child.stdout.toArray())), { jsonrpc: '2.0', id: 7, result: { fine: true } });
});

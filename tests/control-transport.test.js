'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const { listenMcp } = require('../runtime/transport');
const { SessionError } = require('../runtime/session');
const { createDataStore } = require('../runtime/data');
const { control, mcp } = require('../bin/alice-client.cjs');

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'Alice 管理-'));
    const stats = { activity: 0, management: 0, tools: 0 };
    let service;
    function createServer() {
        const server = new McpServer({ name: 'test', version: '1.0.0' });
        server.registerTool('echo', { inputSchema: { message: z.string() } }, async ({ message }) => {
            stats.tools++;
            return { content: [{ type: 'text', text: message }] };
        });
        return server;
    }
    async function start(handler = async (operation, args) => ({ operation, args })) {
        service = await listenMcp({
            home, createServer, onActivity: () => stats.activity++,
            onControl: handler ? (async (...args) => {
                stats.management++;
                return handler(...args);
            }) : undefined
        });
        const records = await Promise.all([service.runtimePath, service.controlPath].map(async file =>
            file && JSON.parse(await fs.readFile(file, 'utf8'))));
        return { service, runtime: records[0], local: records[1] };
    }
    t.after(async () => {
        await service?.close();
        await fs.rm(home, { recursive: true, force: true });
    });
    return { home, stats, start, createServer };
}

async function probe({ url, token }, { method = 'POST', headers, body = { operation: 'status' } } = {}) {
    const request = http.request(url, {
        method, agent: false, signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`, ...headers }
    });
    const response = once(request, 'response');
    request.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const [res] = await response;
    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) text += chunk;
    assert.ok(!text.includes(token));
    return { status: res.statusCode, reply: JSON.parse(text) };
}

test('one portable client module uses distinct loopback credentials for management and MCP', async t => {
    const { home, start, stats } = await fixture(t);
    const { service, local, runtime } = await start();
    assert.equal(local.pid, process.pid);
    assert.equal(local.url, runtime.url.replace('/mcp', '/control'));
    assert.notEqual(runtime.token, local.token);
    assert.equal(service.controlPath, path.join(await fs.realpath(home), 'control.json'));
    assert.deepEqual(Object.keys(local).sort(), ['pid', 'token', 'url']);
    assert.deepEqual(Object.keys(runtime).sort(), ['pid', 'token', 'url']);
    if (process.platform !== 'win32') assert.equal((await fs.stat(service.controlPath)).mode & 0o777, 0o600);
    for (const name of ['alice-client.cjs', 'alice-texts.cjs']) await fs.copyFile(path.join(__dirname, '..', 'bin', name), path.join(home, name));
    const client = require(path.join(home, 'alice-client.cjs'));
    assert.deepEqual(await client.control(home, 'session.select', { name: '中文 名称' }),
        { operation: 'session.select', args: { name: '中文 名称' } });
    assert.deepEqual(await client.control(home, 'catalog'), { operation: 'catalog', args: {} });
    assert.equal(stats.activity, 0);
    assert.equal((await client.mcp(home, 'tools/list')).tools[0].name, 'echo');
    const result = await client.mcp(home, 'tools/call', { name: 'echo', arguments: { message: '测试' } });
    assert.equal(result.content[0].text, '测试');
    await assert.rejects(mcp(home, 'unknown'), { code: -32601 });
    assert.equal(stats.management, 2);
    assert.equal(stats.tools, 1);
    const store = createDataStore(home);
    for (const file of [service.controlPath, service.runtimePath]) {
        await assert.rejects(store.preview({ file }), { code: 'PRIVATE_SOURCE' });
    }
});

test('MCP credentials cannot reach management and management credentials cannot reach MCP', async t => {
    const { start, stats } = await fixture(t);
    const { local, runtime } = await start();
    assert.equal((await probe({ ...local, token: runtime.token })).status, 403);
    assert.equal((await probe({ ...runtime, token: local.token })).status, 403);
    assert.equal((await probe(local, { headers: { Host: 'localhost' } })).status, 403);
    assert.equal((await probe(local, { headers: { Origin: 'https://evil.invalid' } })).status, 403);
    assert.equal((await probe(local, { headers: { Origin: 'null' } })).status, 403);
    assert.equal((await probe({ ...local, url: `${local.url}?x=1` })).status, 404);
    assert.equal((await probe(local, { method: 'GET', body: '' })).status, 405);
    assert.equal((await probe(local, { headers: { 'Content-Type': 'text/html' } })).status, 415);
    assert.equal((await probe(local, { body: '{' })).status, 400);
    const invalid = Buffer.concat([Buffer.from('{"operation":"set","args":{"path":"'), Buffer.from([255]), Buffer.from('"}}')]);
    for (const body of [invalid, '{"operation":"set","args":{"__proto__":{}}}', '{"operation":"set","args":{"n":1e999}}']) {
        assert.equal((await probe(local, { body })).status, 400);
    }
    for (const body of [{}, [], { operation: '../cmd' }, { operation: 'constructor' },
        { operation: 'set', args: [] }, { operation: 'set', extra: true }, { jsonrpc: '2.0', method: 'tools/list' }]) {
        assert.equal((await probe(local, { body })).status, 400);
    }
    const large = { operation: 'set', args: { value: '中'.repeat(90_000) } };
    assert.equal((await probe(local, { body: large })).status, 413);
    assert.equal((await probe(local, { body: large, headers: { 'Transfer-Encoding': 'chunked' } })).status, 413);
    assert.deepEqual(stats, { activity: 0, management: 0, tools: 0 });
});

test('the management endpoint and credentials do not exist by default', async t => {
    const { home, start } = await fixture(t);
    const { runtime } = await start(null);
    await assert.rejects(fs.stat(path.join(home, 'control.json')), { code: 'ENOENT' });
    assert.equal((await probe({ ...runtime, url: runtime.url.replace('/mcp', '/control') })).status, 404);
    await assert.rejects(control(home, 'status'), { code: 'SERVICE_OFFLINE' });
    assert.equal((await mcp(home, 'tools/list')).tools.length, 1);
});

test('only operator-facing business errors cross the management boundary', async t => {
    const { home, start } = await fixture(t);
    const { local, runtime } = await start(async operation => {
        if (operation === 'business') {
            const error = new SessionError('NO_PRESET', '未找到指定的工作方式');
            error.details = { hidden: 'do-not-send' };
            throw error;
        }
        if (operation === 'env') return { details: process.env };
        if (operation === 'sensitive') return { stack: 'do-not-send' };
        if (operation === 'token') return { nested: runtime.token };
        if (operation === 'credential') throw new SessionError('NO_AUTH', `Bearer ${local.token}`);
        if (operation === 'fs') return fs.readFile(path.join(home, 'do-not-send'));
        if (operation === 'bad-result') return { count: 5n };
        throw new Error('do-not-send');
    });
    const { reply } = await probe(local, { body: { operation: 'business' } });
    assert.deepEqual(reply, { error: { code: 'NO_PRESET', message: '未找到指定的工作方式' } });
    await assert.rejects(control(home, 'business'), reply.error);
    for (const name of ['env', 'sensitive', 'token', 'credential', 'fs', 'bad-result', 'unexpected']) {
        const answer = await probe(local, { body: { operation: name } });
        assert.deepEqual(answer.reply, { error: { code: 'CONTROL_FAILED', message: '管理操作失败, 请检查本机服务状态' } });
    }
});

test('client cancellation and service shutdown abort pending handlers but never completed calls', async t => {
    const { home, start } = await fixture(t);
    const entered = [Promise.withResolvers(), Promise.withResolvers()];
    const cancelled = [Promise.withResolvers(), Promise.withResolvers()];
    let completed;
    const { service } = await start(async (name, { n }, signal) => {
        if (name === 'status') {
            completed = signal;
            return true;
        }
        entered[n].resolve();
        await once(signal, 'abort');
        cancelled[n].resolve();
        return false;
    });
    assert.equal(await control(home, 'status'), true);
    const cancel = new AbortController();
    const first = control(home, 'wait', { n: 0 }, { signal: cancel.signal });
    await entered[0].promise;
    cancel.abort();
    await assert.rejects(first, { code: 'INTERRUPTED' });
    await cancelled[0].promise;
    const second = assert.rejects(control(home, 'wait', { n: 1 }), { code: 'OUTCOME_UNKNOWN' });
    await entered[1].promise;
    await service.close();
    await second;
    await cancelled[1].promise;
    assert.equal(completed.aborted, false);
});

test('shutdown clears both records, and restarts rotate both secrets without replay', async t => {
    const { home, start, stats } = await fixture(t);
    const first = await start();
    await control(home, 'connect');
    await Promise.all([first.service.close(), first.service.close()]);
    for (const file of [first.service.controlPath, first.service.runtimePath]) {
        await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    }
    await assert.rejects(control(home, 'connect'), { code: 'SERVICE_OFFLINE' });
    const next = await start();
    assert.notEqual(first.local.token, next.local.token);
    assert.notEqual(first.runtime.token, next.runtime.token);
    assert.equal((await probe({ ...next.local, token: first.local.token })).status, 403);
    assert.equal(stats.management, 1);
    await control(home, 'status');
    assert.equal(stats.management, 2);
});

test('publishing a partial discovery pair rolls back and frees the instance lease', async t => {
    const { home, createServer, start } = await fixture(t);
    const obstacle = path.join(home, 'runtime.json');
    await fs.mkdir(obstacle);
    await assert.rejects(listenMcp({ home, createServer, onControl: async () => true }));
    assert.deepEqual(await fs.readdir(home), ['runtime.json']);
    await fs.rmdir(obstacle);
    await start();
    assert.deepEqual(await control(home, 'status'), { operation: 'status', args: {} });
});

test('client validates discovery records, process identity and request size before dispatch', async t => {
    const { home, start, stats } = await fixture(t);
    const { service, local, runtime } = await start();
    await assert.rejects(control('.', 'status'), { code: 'INVALID_HOME' });
    await assert.rejects(control(home, 'set', { value: '中'.repeat(90_000) }), { code: 'REQUEST_TOO_LARGE' });
    await assert.rejects(control(home, 'set', { count: 1n }), { code: 'INVALID_REQUEST' });
    await assert.rejects(control(home, 'set', {}, { signal: AbortSignal.abort() }), { code: 'INTERRUPTED' });
    for (const override of [
        { url: runtime.url }, { url: 'http://127.0.0.1:8000@domain.invalid/control' },
        { url: 'http://127.0.0.1:99999/control' }, { url: `${local.url}?auth` },
        { pid: 0 }, { token: 'invalid' }, { padding: 'x'.repeat(4096) }
    ]) {
        await fs.writeFile(service.controlPath, JSON.stringify({ ...local, ...override }));
        await assert.rejects(control(home, 'status'), { code: 'INVALID_DISCOVERY' });
    }
    await fs.writeFile(service.controlPath, JSON.stringify({ ...local, pid: 0x7fffffff }));
    await assert.rejects(control(home, 'status'), { code: 'SERVICE_OFFLINE' });
    assert.equal(stats.management, 0);
});

test('the independent client does not follow redirects, retry lost writes or buffer unbounded replies', async t => {
    const { home } = await fixture(t);
    let count = 0;
    const server = http.createServer((req, res) => {
        count++;
        if (count === 1) return res.writeHead(307, { Location: '/different' }).end();
        if (count === 2) return res.destroy();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 30 * 1024 * 1024 }).end('{}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    await fs.writeFile(path.join(home, 'control.json'), JSON.stringify({
        pid: process.pid, url: `http://127.0.0.1:${server.address().port}/control`,
        token: randomBytes(32).toString('base64url')
    }));
    for (const code of ['INVALID_RESPONSE', 'OUTCOME_UNKNOWN', 'RESPONSE_TOO_LARGE']) {
        await assert.rejects(control(home, 'write'), { code });
    }
    assert.equal(count, 3);
});

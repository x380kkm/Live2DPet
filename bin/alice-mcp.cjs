#!/usr/bin/env node
'use strict';

// Keep this file self-contained so the desktop application can export it as a stdio connector.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--home' || !args[1])) {
    process.stderr.write('Usage: node alice-mcp.cjs [--home <directory>]\n');
    process.exit(2);
}
const home = args[1] || process.env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb');
const discovery = path.join(home, 'runtime.json');
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const pending = new Map();
const requests = new Set();
const maxInput = 256 * 1024;
let protocolVersion;
let stopped = false;

function readEndpoint() {
    const stat = fs.lstatSync(discovery);
    if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid discovery file');
    const { pid, url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8'));
    const match = typeof url === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/.exec(url);
    if (!match || Number(match[1]) > 65535 || typeof token !== 'string' || !/^[\w-]{43}$/.test(token)
        || !Number.isSafeInteger(pid) || pid <= 0) {
        throw new Error('Invalid AliceVTB endpoint');
    }
    // A service with more rights may not be signalled, but it is there.
    try { process.kill(pid, 0); } catch (error) { if (error.code !== 'EPERM') throw error; }
    return { port: Number(match[1]), token };
}

function write(message) {
    if (stopped) return;
    if (!process.stdout.write(JSON.stringify(message) + '\n')) process.stdin.pause();
}

function fail(id, message, code = -32000) {
    if (id !== undefined) write({ jsonrpc: '2.0', id, error: { code, message } });
}

function forward(line) {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > maxInput) return fail(null, 'Request too large', -32600);
    let body;
    try {
        body = JSON.parse(line);
    } catch {
        return fail(null, 'Invalid JSON', -32700);
    }
    if (body?.jsonrpc !== '2.0' || typeof body.method !== 'string' ||
        (body.id !== undefined && typeof body.id !== 'string' && !Number.isSafeInteger(body.id))) {
        return fail(null, 'Invalid JSON-RPC request', -32600);
    }
    const { id, method } = body;
    if (method === 'notifications/cancelled' && id === undefined) {
        pending.get(body.params?.requestId)?.abort();
        return;
    }
    if (requests.size >= 64) return fail(id, 'Too many pending requests');
    if (pending.has(id)) return fail(id, 'Duplicate request ID', -32600);
    let endpoint;
    try {
        // Rediscover on each request. A dropped game action must never be replayed after a restart.
        endpoint = readEndpoint();
    } catch {
        return fail(id, 'Start AliceVTB and check the selected ALICEVTB_HOME.');
    }
    const headers = {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(line),
        Authorization: `Bearer ${endpoint.token}`
    };
    if (protocolVersion && method !== 'initialize') headers['MCP-Protocol-Version'] = protocolVersion;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort('timeout'), 185_000);
    requests.add(controller);
    if (id !== undefined) pending.set(id, controller);

    const req = http.request({
        host: '127.0.0.1', port: endpoint.port, path: '/mcp', method: 'POST',
        headers, signal: controller.signal, agent
    });
    let done = false;
    function finish(reply) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        requests.delete(controller);
        if (id === undefined) return;
        pending.delete(id);
        if (controller.signal.aborted) {
            if (controller.signal.reason === 'timeout') fail(id, 'AliceVTB timed out. Observe again before acting.');
            return;
        }
        if (reply?.jsonrpc !== '2.0' || reply.id !== id || (!('result' in reply) && !reply.error)) {
            return fail(id, 'AliceVTB did not confirm the request. Check the service and observe again.');
        }
        if (method === 'initialize' && /^\d{4}-\d{2}-\d{2}$/.test(reply.result?.protocolVersion)) {
            protocolVersion = reply.result.protocolVersion;
        }
        write(reply);
    }
    req.on('response', async res => {
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of res) {
                size += chunk.length;
                if (size > 24 * 1024 * 1024) return finish();
                chunks.push(chunk);
            }
            if (res.statusCode !== 200 || id === undefined) return finish();
            finish(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
            finish();
        }
    });
    req.on('error', () => finish());
    req.end(line);
}

function shutdown() {
    stopped = true;
    for (const request of requests) request.abort();
    agent.destroy();
    process.stdin.destroy();
}

process.stdout.on('drain', () => process.stdin.resume());
process.stdout.on('error', shutdown);
process.stdin.on('error', shutdown);
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
let partial = '';
let overflow = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
    const lines = chunk.split('\n');
    for (const [index, piece] of lines.entries()) {
        if (!overflow) {
            partial += piece;
            if (partial.length > maxInput) {
                fail(null, 'Request too large', -32600);
                overflow = true;
            }
        }
        if (index < lines.length - 1) {
            if (!overflow) forward(partial);
            partial = '';
            overflow = false;
        }
    }
});
process.stdin.on('end', () => {
    if (!overflow && partial) forward(partial);
    if (requests.size) setTimeout(shutdown, 500).unref();
    else shutdown();
});

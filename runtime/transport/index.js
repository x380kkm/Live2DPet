'use strict';

const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { once } = require('node:events');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { acquireInstance } = require('./instance');
const { createControl } = require('./control');

const MAX_BODY = 256 * 1024;
const MAX_IN_FLIGHT = 64;
const REQUEST_DEADLINE_MS = 180_000;

function reject(res, status, message) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify(res.req.url === '/control'
        ? { error: { code: `HTTP_${status}`, message } }
        : { jsonrpc: '2.0', id: null, error: { code: -32000, message } }));
}

function authenticate(req, authority, expected) {
    const headers = req.headersDistinct;
    if (headers.host?.length !== 1 || headers.host[0] !== authority) return false;
    if (headers.origin && (headers.origin.length !== 1 || headers.origin[0] !== `http://${authority}`)) return false;
    if (headers.authorization?.length !== 1) return false;
    const actual = Buffer.from(headers.authorization[0]);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readBody(req, res) {
    if (Number(req.headers['content-length']) > MAX_BODY) return reject(res, 413, 'Request too large');
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > MAX_BODY) return reject(res, 413, 'Request too large');
        chunks.push(chunk);
    }
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        const body = JSON.parse(text, req.url === '/control' ? (key, value) => {
            if (key === '__proto__' || (typeof value === 'number' && !Number.isFinite(value))) {
                throw new Error('Invalid control value');
            }
            return value;
        } : undefined);
        if (body && !Array.isArray(body) && typeof body === 'object') return body;
    } catch {
        return reject(res, 400, 'Invalid JSON');
    }
    return reject(res, 400, 'Expected one JSON object');
}

async function listenMcp({
    createServer,
    home = process.env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb'),
    port = 0,
    onActivity = () => {},
    onControl,
    urgent = []
}) {
    if (typeof createServer !== 'function') throw new TypeError('createServer is required');
    if (onControl !== undefined && typeof onControl !== 'function') throw new TypeError('Invalid control handler');
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid port');
    const instance = await acquireInstance(home);
    const token = randomBytes(32).toString('base64url');
    const expected = Buffer.from(`Bearer ${token}`);
    const controlToken = onControl && randomBytes(32).toString('base64url');
    const controlAuth = onControl && Buffer.from(`Bearer ${controlToken}`);
    const control = onControl && createControl(onControl, [token, controlToken], REQUEST_DEADLINE_MS, urgent);
    let authority;
    let closing;
    const active = new Map();
    // An AI often thinks for longer than the usual five seconds. A request must not meet a connection that is just
    // being closed, which happens easily when the service is reached through a slow line.
    const server = http.createServer({ requestTimeout: 12_000, headersTimeout: 6_000, keepAliveTimeout: 180_000 }, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        handle(req, res).catch(() => reject(res, 500, 'MCP request failed'));
    });
    server.maxConnections = 128;

    async function handle(req, res) {
        if (closing) return reject(res, 503, 'Service stopping');
        const management = !!control && req.url === '/control';
        if (req.url !== '/mcp' && !management) return reject(res, 404, 'Not found');
        if (!authenticate(req, authority, management ? controlAuth : expected)) return reject(res, 403, 'Access denied');
        if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            return reject(res, 405, 'Only POST is supported');
        }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
            return reject(res, 415, 'Expected application/json');
        }
        const body = await readBody(req, res);
        if (!body || res.destroyed || closing) return;
        if (management) return control.handle(body, res);
        const session = req.headers['mcp-session-id'];
        const cancelling = body.method === 'notifications/cancelled' && body.id === undefined;
        if (active.size >= MAX_IN_FLIGHT && !cancelling) return reject(res, 429, 'Too many requests');

        // Stateless MCP requires a fresh SDK server per request. All of them share the game session.
        const mcp = createServer();
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true
        });
        const deadline = setTimeout(() => reject(res, 504, 'Request timed out'), REQUEST_DEADLINE_MS);
        const cleanup = () => {
            if (!active.delete(res)) return;
            clearTimeout(deadline);
            void mcp.close().catch(() => {});
        };
        active.set(res, { cleanup, session, id: body.id });
        res.once('close', cleanup);
        await mcp.connect(transport);
        if (res.destroyed || closing) return cleanup();
        const dispatch = transport.onmessage;
        transport.onmessage = (message, extra) => {
            // Game tools do not need the local transport secret in their request context.
            if (extra?.requestInfo?.headers) delete extra.requestInfo.headers.authorization;
            // Separate HTTP clients can reuse the same JSON-RPC IDs. Correlate cancellations
            // only inside one initialization, without retaining idle clients or game state.
            if (message.method === 'initialize') res.setHeader('Mcp-Session-Id', randomUUID());
            if (session && cancelling && message.params?.requestId !== undefined) {
                for (const [pending, request] of active) {
                    if (request.session === session && request.id === message.params.requestId) {
                        request.cleanup();
                        if (!pending.headersSent) pending.writeHead(202).end();
                    }
                }
            }
            onActivity();
            dispatch(message, extra);
        };
        await transport.handleRequest(req, res, body);
    }

    async function shutdown() {
        const stopped = new Promise(resolve => server.close(resolve));
        control?.close();
        for (const { cleanup } of active.values()) cleanup();
        server.closeAllConnections();
        await stopped;
        await instance.release();
    }

    try {
        await once(server.listen(port, '127.0.0.1'), 'listening');
        authority = `127.0.0.1:${server.address().port}`;
        const url = `http://${authority}/mcp`;
        await instance.publish({ pid: process.pid, url, token }, control && {
            pid: process.pid, url: `http://${authority}/control`, token: controlToken
        });
        return { url, runtimePath: instance.runtimePath, controlPath: control && instance.controlPath,
            close: () => closing ??= shutdown() };
    } catch (error) {
        await shutdown();
        throw error;
    }
}

module.exports = { listenMcp };

'use strict';

// This client is copied next to the CLI and must run without the source tree or npm packages.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_BODY = 256 * 1024;
const MAX_REPLY = 24 * 1024 * 1024;
const DEADLINE_MS = 185_000;

function problem(code, message) {
    return Object.assign(new Error(message), { code });
}

async function discover(home, route) {
    if (typeof home !== 'string' || !path.isAbsolute(home)) {
        throw problem('INVALID_HOME', '请使用 AliceVTB 数据目录的绝对路径');
    }
    const file = path.join(home, route === 'control' ? 'control.json' : 'runtime.json');
    let record;
    try {
        // Synchronous on purpose. Asynchronous reads queue for worker threads, which delays a stop
        // by more than 100 ms while a game keeps the processor busy.
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.size > 4096) throw new Error();
        record = JSON.parse(fs.readFileSync(file, 'utf8'));
        const match = typeof record?.url === 'string' &&
            /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/(mcp|control)$/.exec(record.url);
        if (!match || match[2] !== route || Number(match[1]) > 65535 ||
            typeof record.token !== 'string' || !/^[\w-]{43}$/.test(record.token) ||
            !Number.isSafeInteger(record.pid) || record.pid < 1 || record.pid > 0x7fffffff) throw new Error();
        record.port = Number(match[1]);
    } catch (error) {
        if (error.code === 'ENOENT') throw problem('SERVICE_OFFLINE', '请先启动 AliceVTB 服务并核对数据目录');
        throw problem('INVALID_DISCOVERY', '本机服务连接记录无效, 请重新启动 AliceVTB 服务');
    }
    try {
        process.kill(record.pid, 0);
    } catch (error) {
        // A service with more rights may not be signalled, but it is there.
        if (error.code !== 'EPERM') throw problem('SERVICE_OFFLINE', 'AliceVTB 服务进程已结束');
    }
    return record;
}

function encode(body) {
    let payload;
    try {
        payload = Buffer.from(JSON.stringify(body));
    } catch {
        throw problem('INVALID_REQUEST', '请求参数必须能编码为 JSON');
    }
    if (payload.length > MAX_BODY) throw problem('REQUEST_TOO_LARGE', '请求不能超过 256 KiB');
    return payload;
}

async function readReply(response, token) {
    if (response.statusCode >= 300 && response.statusCode < 400 ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers['content-type'] || '')) {
        throw problem('INVALID_RESPONSE', '本机服务未返回 JSON');
    }
    const tooLarge = () => problem('RESPONSE_TOO_LARGE', '本机服务响应超过 24 MiB');
    if (Number(response.headers['content-length']) > MAX_REPLY) throw tooLarge();
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
        size += chunk.length;
        if (size > MAX_REPLY) throw tooLarge();
        chunks.push(chunk);
    }
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        if (text.includes(token)) throw new Error();
        return JSON.parse(text);
    } catch {
        throw problem('INVALID_RESPONSE', '本机服务响应格式无效');
    }
}

async function request(home, route, body, { signal } = {}) {
    if (signal?.aborted) throw problem('INTERRUPTED', '请求已取消');
    const payload = encode(body);
    const { port, token } = await discover(home, route);
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response, reply;
    try {
        // Never repeat a write after an uncertain outcome, including redirects or broken sockets.
        response = await new Promise((resolve, reject) => {
            const req = http.request({
                hostname: '127.0.0.1', port, path: `/${route}`, method: 'POST', agent: false,
                signal: combined, maxHeaderSize: 16384,
                headers: {
                    Accept: route === 'mcp' ? 'application/json, text/event-stream' : 'application/json',
                    'Content-Type': 'application/json', 'Content-Length': payload.length,
                    Authorization: `Bearer ${token}`
                }
            }, resolve);
            req.on('error', reject);
            req.end(payload);
        });
        reply = await readReply(response, token);
    } catch (error) {
        if (signal?.aborted) throw problem('INTERRUPTED', '请求已取消');
        if (deadline.aborted) throw problem('REQUEST_TIMEOUT', '请求超时, 请先检查操作结果');
        if (['INVALID_RESPONSE', 'RESPONSE_TOO_LARGE'].includes(error.code)) throw error;
        throw problem('OUTCOME_UNKNOWN', '未收到本机服务确认, 请先检查服务和操作结果');
    } finally {
        response?.destroy();
    }
    const status = response.statusCode;
    if (reply?.error && (status !== 200 || route !== 'mcp' || reply.id === body.id)) {
        const { code, message } = reply.error;
        if ((Number.isInteger(code) || (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code))) &&
            typeof message === 'string' && message.length <= 2048) throw problem(code, message);
    }
    if (status !== 200) throw problem(`HTTP_${status}`, `本机服务返回 HTTP ${status}`);
    if (!reply || typeof reply !== 'object' || !Object.hasOwn(reply, 'result') ||
        (route === 'mcp' && (reply.jsonrpc !== '2.0' || reply.id !== body.id))) {
        throw problem('INVALID_RESPONSE', '本机服务响应与请求不匹配');
    }
    return reply.result;
}

function control(home, operation, args = {}, options) {
    return request(home, 'control', { operation, args }, options);
}

function mcp(home, method, params = {}, options) {
    return request(home, 'mcp', { jsonrpc: '2.0', id: randomUUID(), method, params }, options);
}

module.exports = { control, mcp };

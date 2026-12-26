'use strict';

const http = require('node:http');

const JSON_LIMIT = 64 * 1024;
const FRAME_LIMIT = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

function decode(bytes, type, image) {
    if (image) {
        if (type === 'image/png' && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return bytes;
        if (type === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return bytes;
        throw new Error('Bridge expected a PNG or JPEG frame');
    }
    if (type !== 'application/json') throw new Error('Bridge expected application/json');
    let result;
    try {
        result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
        throw new Error('Bridge returned invalid JSON');
    }
    if (!result || Array.isArray(result) || typeof result !== 'object') {
        throw new Error('Bridge expected a JSON object');
    }
    return result;
}

function createTransport(config) {
    const token = config.tokenEnv && process.env[config.tokenEnv];
    if (config.tokenEnv && (!token || !/^[!-~]{1,2048}$/.test(token))) {
        throw new Error(`Missing or invalid bridge token in ${config.tokenEnv}`);
    }
    const closed = new AbortController();

    async function request(path, { signal, body, requestId, revision, image = false } = {}) {
        const limit = image ? FRAME_LIMIT : JSON_LIMIT;
        const timeout = AbortSignal.timeout(config.timeoutMs);
        const combined = AbortSignal.any([closed.signal, timeout, signal].filter(Boolean));
        combined.throwIfAborted();
        const headers = {
            Host: config.baseUrl.slice('http://'.length),
            Accept: image ? 'image/png, image/jpeg' : 'application/json'
        };
        if (token) headers.Authorization = `Bearer ${token}`;
        let payload;
        if (body) {
            payload = Buffer.from(JSON.stringify(body));
            if (payload.length > 16384) throw new Error('Bridge action exceeds 16 KiB');
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = payload.length;
            headers['Idempotency-Key'] = requestId;
            if (revision !== undefined) headers['If-Match'] = `"${revision}"`;
        }

        // Never follow redirects or retry a write whose outcome is unknown.
        const response = await new Promise((resolve, reject) => {
            const request = http.request(config.baseUrl + path, {
                method: body ? 'POST' : 'GET', headers, signal: combined,
                agent: false, maxHeaderSize: 16384
            }, resolve);
            request.on('error', reject);
            request.end(payload);
        });
        try {
            if (response.statusCode < 200 || response.statusCode >= 300) {
                throw new Error(`Bridge HTTP ${response.statusCode}`);
            }
            const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            if (Number(response.headers['content-length']) > limit) {
                throw new Error(`Bridge response exceeds ${limit} bytes`);
            }
            const chunks = [];
            let size = 0;
            for await (const chunk of response) {
                size += chunk.length;
                if (size > limit) throw new Error(`Bridge response exceeds ${limit} bytes`);
                chunks.push(chunk);
            }
            return decode(Buffer.concat(chunks), type, image);
        } finally {
            response.destroy();
        }
    }

    return { request, close: () => closed.abort() };
}

module.exports = { createTransport };

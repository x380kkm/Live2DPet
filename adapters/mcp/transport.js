'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { Readable } = require('node:stream');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const MAX_MESSAGE = 8 * 1024 * 1024;

// Use a direct loopback socket for both JSON and SSE. Never follow a redirect or inherit a proxy.
function localFetch(target, token) {
    return async (url, init) => {
        if (String(url) !== target.url || !['GET', 'POST', 'DELETE'].includes(init.method)) {
            throw new Error('Invalid MCP endpoint');
        }
        const headers = new Headers(init.headers);
        if (token) headers.set('Authorization', `Bearer ${token}`);
        const timeout = init.method === 'DELETE' ? Math.min(1000, target.timeoutMs) : target.timeoutMs;
        const signal = init.method === 'GET' ? init.signal
            : AbortSignal.any([init.signal, AbortSignal.timeout(timeout)].filter(Boolean));
        const response = await new Promise((resolve, reject) => {
            const request = http.request(target.url, {
                agent: false, method: init.method, headers: Object.fromEntries(headers),
                signal, maxHeaderSize: 16384
            }, resolve);
            request.on('error', reject);
            request.setTimeout(timeout, () => request.destroy(new Error('MCP socket timed out')));
            request.end(init.body);
        });
        const status = response.statusCode;
        if (status < 200 || status >= 300 || [202, 204, 205].includes(status)) {
            response.destroy();
            if (status >= 300 && status < 400) throw new Error('MCP redirect refused');
            return new Response(null, { status });
        }
        if (Number(response.headers['content-length']) > MAX_MESSAGE) {
            response.destroy();
            throw new Error('MCP response too large');
        }
        let size = 0;
        const body = Readable.toWeb(response).pipeThrough(new TransformStream({
            transform(chunk, controller) {
                size += chunk.length;
                if (size > MAX_MESSAGE) throw new Error('MCP response too large');
                controller.enqueue(chunk);
            }
        }));
        const metadata = new Headers();
        for (const name of ['content-type', 'mcp-session-id']) {
            if (response.headers[name]) metadata.set(name, response.headers[name]);
        }
        return new Response(body, { status, headers: metadata });
    };
}

async function openTransport(target, home) {
    const token = target.tokenEnv && process.env[target.tokenEnv];
    if (target.tokenEnv && (!token || !/^[!-~]{1,2048}$/.test(token))) {
        throw new Error('专用 MCP 的访问令牌未设置或格式不正确');
    }
    if (target.transport === 'http') {
        return new StreamableHTTPClientTransport(new URL(target.url), {
            fetch: localFetch(target, token),
            reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0,
                maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 }
        });
    }
    let command;
    try {
        command = await fs.realpath(target.command);
        if (!(await fs.stat(command)).isFile()) throw new Error();
        // Windows batch files invoke cmd.exe even via some shell:false launchers.
        if (process.platform === 'win32' && (!/^[a-z]:[\\/].+\.exe$/i.test(command) ||
            ['cmd.exe', 'powershell.exe', 'pwsh.exe'].includes(path.basename(command).toLowerCase()))) {
            throw new Error();
        }
    } catch {
        throw new Error('请在 connectors.json 中指定可用的本机可执行文件');
    }
    return new StdioClientTransport({
        command, args: target.args, cwd: target.cwd || home,
        env: token ? { [target.tokenEnv]: token } : {},
        stderr: 'ignore', maxBufferSize: MAX_MESSAGE
    });
}

module.exports = { openTransport };

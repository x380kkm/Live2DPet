'use strict';

const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { ListToolsResultSchema, ToolListChangedNotificationSchema } = require('@modelcontextprotocol/sdk/types.js');
const { validateParams } = require('../../runtime/actions');
const { mcpActions, mcpConfig, publicBindings, trustedConnector } = require('./config');
const { openTransport } = require('./transport');
const { readObject, readObservation, readReceipt, readImage } = require('./results');

async function duringRequest(signal, timeout, operation) {
    signal.throwIfAborted();
    // The SDK keeps its abort listener after a successful request. Detach the parent signal
    // here so pausing a long session cannot send cancellations for already completed calls.
    const controller = new AbortController();
    const abort = () => controller.abort();
    const deadline = setTimeout(abort, timeout);
    signal.addEventListener('abort', abort, { once: true });
    try {
        const result = await operation({ signal: controller.signal, timeout });
        controller.signal.throwIfAborted();
        return result;
    } finally {
        clearTimeout(deadline);
        signal.removeEventListener('abort', abort);
    }
}

async function verifyTools(client, reads, writes, options) {
    const tools = new Map();
    let cursor;
    for (let page = 0; page < 8; page++) {
        // Inspect names and safety annotations without compiling third-party output schemas.
        const result = await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} },
            ListToolsResultSchema, options);
        for (const item of result.tools) {
            if (tools.has(item.name) || tools.size >= 2048) throw new Error('Invalid MCP tool list');
            tools.set(item.name, item.annotations || {});
        }
        cursor = result.nextCursor;
        if (!cursor) break;
    }
    if (cursor) throw new Error('MCP tool list too long');
    for (const { tool } of [...reads, ...writes]) {
        if (!tools.has(tool)) throw new Error('Missing MCP tool');
    }
    for (const { tool } of reads) {
        const hint = tools.get(tool);
        if (hint.readOnlyHint === false || hint.destructiveHint === true) throw new Error('Unsafe MCP read');
    }
}

function createMcpAdapter(input, {
    home = process.env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb'), mode
} = {}) {
    const config = mcpConfig.parse(input);
    const player = mode === 'player';
    const writes = player ? config.actions : [];
    const client = new Client({ name: 'alicevtb-game-adapter', version: require('../../package.json').version });
    const closed = new AbortController();
    let transport, timeoutMs, closing, latest;
    let started = false;
    let ready = false;
    let generation = 0;
    let acting = false;

    function close() {
        ready = false;
        closed.abort();
        latest = undefined;
        generation++;
        return closing ??= (async () => {
            if (transport?.sessionId) await transport.terminateSession?.().catch(() => {});
            await client.close();
        })();
    }

    async function connect({ signal } = {}) {
        if (started || closed.signal.aborted) throw new Error('请重新创建专用 MCP 连接');
        started = true;
        const init = AbortSignal.any([closed.signal, signal].filter(Boolean));
        init.throwIfAborted();
        const { target, reads } = await trustedConnector(home, config, player);
        init.throwIfAborted();
        transport = await openTransport(target, home);
        init.throwIfAborted();
        timeoutMs = target.timeoutMs;
        client.onclose = () => { ready = false; latest = undefined; };
        client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
            // Re-check the registry and tool classifications on the next explicit connection.
            await close();
        });
        try {
            await duringRequest(init, timeoutMs, async options => {
                await client.connect(transport, options);
                await verifyTools(client, reads, writes, options);
            });
            ready = true;
        } catch {
            await close();
            signal?.throwIfAborted();
            throw new Error('专用 MCP 握手失败, 请核对目标、工具名和只读声明');
        }
    }

    async function call(binding, args, signal) {
        if (!ready) throw new Error('专用 MCP 未连接或工具已变更, 请重新连接');
        const combined = AbortSignal.any([closed.signal, signal].filter(Boolean));
        combined.throwIfAborted();
        let result;
        try {
            result = await duringRequest(combined, timeoutMs, options =>
                client.callTool({ name: binding.tool, arguments: args }, undefined, options));
        } catch {
            combined.throwIfAborted();
            // Third-party errors can include launch paths, authorization headers or untrusted text.
            throw new Error('专用 MCP 调用失败或超时, 请重新观察');
        }
        combined.throwIfAborted();
        if (result.isError) throw new Error('专用 MCP 工具返回错误');
        return result;
    }

    async function observe({ signal } = {}) {
        if (acting) throw new Error('专用 MCP 正在执行动作');
        const current = ++generation;
        latest = undefined;
        const result = await call(config.observe, {}, signal);
        const sample = readObservation(result, config.observe, writes);
        if (current !== generation) throw new Error('专用 MCP 观察已失效');
        latest = { revision: sample.revision, actions: new Set(sample.actions) };
        if (sample.revision !== undefined) sample.revision = String(sample.revision);
        return sample;
    }

    async function act(id, params = {}, { signal, requestId, revision } = {}) {
        if (!player) throw new Error('当前模式仅可读取游戏');
        const binding = writes.find(item => item.id === id);
        if (!binding || !latest?.actions.has(id)) throw new Error('当前观察不允许此动作');
        if (!validateParams(binding, params)) throw new Error('专用 MCP 动作参数无效');
        if (typeof requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(requestId)) {
            throw new Error('专用 MCP 请求号无效');
        }
        if (revision !== undefined && String(latest.revision) !== revision) throw new Error('专用 MCP 观察版本已失效');
        const args = { ...params };
        if (binding.requestIdParam) args[binding.requestIdParam] = requestId;
        if (binding.revisionParam) args[binding.revisionParam] = latest.revision;
        latest = undefined;
        acting = true;
        try {
            return readReceipt(await call(binding, args, signal), binding.summaryPath);
        } finally {
            acting = false;
        }
    }

    async function query(id, params = {}, { signal } = {}) {
        const binding = config.queries.find(item => item.id === id);
        if (!binding || !validateParams(binding, params)) throw new Error('专用 MCP 查询名或参数无效');
        return readObject(await call(binding, { ...params }, signal), true);
    }

    const adapter = { connect, observe, act, close, queries: () => publicBindings(config.queries), query };
    if (config.capture) {
        adapter.capture = async ({ signal } = {}) => readImage(await call(config.capture, {}, signal));
    }
    return adapter;
}

module.exports = { mcpConfig, mcpActions, createMcpAdapter };

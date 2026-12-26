'use strict';

const { z } = require('zod');
const { bridgeConfig, scalar } = require('./config');
const { createTransport } = require('./transport');
const { publicBindings, validateParams } = require('../../runtime/actions');

const revisionTag = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const summary = z.string().trim().min(1).max(1024);
const observation = z.strictObject({
    scene: z.string().trim().min(1).max(160),
    summary,
    state: z.record(z.string(), z.unknown()),
    actions: z.array(z.string().max(64)).max(256).optional(),
    revision: z.union([revisionTag, z.number().int().nonnegative().transform(String)]).optional()
});

function readField(object, selector) {
    let value = object;
    for (const key of selector.split('.')) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
        value = value[key];
    }
    return value;
}

function checkState(value, depth = 0) {
    if (depth > 12) return false;
    if (typeof value === 'number') return Number.isFinite(value);
    if (!value || typeof value !== 'object') return true;
    return Object.keys(value).every(key => !['__proto__', 'prototype', 'constructor'].includes(key) &&
        checkState(value[key], depth + 1));
}

function actionBody(rule, params) {
    const mappings = Object.entries(rule.params || {});
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
        Object.keys(params).length !== mappings.length) throw new Error('Unexpected bridge parameters');
    const body = { ...rule.body };
    for (const [name, key] of mappings) {
        if (!Object.hasOwn(params, name) || !scalar.safeParse(params[name]).success) {
            throw new Error(`Missing or invalid bridge parameter ${name}`);
        }
        body[key] = params[name];
    }
    return body;
}

function createBridge(input, { mode = 'assistant' } = {}) {
    const config = bridgeConfig.parse(input);
    const transport = createTransport(config);
    const allowed = mode === 'player' ? Object.keys(config.actions) : [];
    let latest;
    let generation = 0;

    async function observe({ signal } = {}) {
        const read = ++generation;
        latest = undefined;
        const data = await transport.request(config.observe.path, { signal });
        const fields = config.observe.fields || {};
        const selected = {};
        for (const name of Object.keys(observation.shape)) {
            const value = readField(data, fields[name] || name);
            if (value !== undefined) selected[name] = value;
            else if (fields[name]) throw new Error(`Bridge response missing mapped field ${name}`);
        }
        const parsed = observation.safeParse(selected);
        if (!parsed.success || !checkState(selected.state)) throw new Error('Invalid bridge observation');
        const snapshot = parsed.data;
        const actions = allowed.filter(name => !snapshot.actions || snapshot.actions.includes(name));
        if (read !== generation) throw new Error('Superseded bridge observation');
        latest = { revision: snapshot.revision, actions };
        return { ...snapshot, actions: [...actions] };
    }

    async function query(id, params = {}, { signal } = {}) {
        const binding = config.queries.find(item => item.id === id);
        if (!binding || !validateParams(binding, params)) throw new Error('Invalid bridge query');
        const search = new URLSearchParams(params).toString();
        if (search.length > 4096) throw new Error('Bridge query too long');
        const data = await transport.request(binding.path + (search ? `?${search}` : ''), { signal });
        const result = binding.resultPath ? readField(data, binding.resultPath) : data;
        if (!result || typeof result !== 'object' || !checkState(result)) throw new Error('Invalid bridge query result');
        return result;
    }

    async function act(actionId, params = {}, { signal, requestId, revision } = {}) {
        if (mode !== 'player') throw new Error('当前模式仅可读取游戏');
        if (!Object.hasOwn(config.actions, actionId) || !latest?.actions.includes(actionId)) {
            throw new Error('Bridge action unavailable in this observation');
        }
        if (!revisionTag.safeParse(requestId).success) throw new Error('Invalid bridge request ID');
        if (revision !== undefined && latest.revision !== undefined && revision !== latest.revision) {
            throw new Error('Stale bridge observation');
        }
        const rule = config.actions[actionId];
        const body = actionBody(rule, params);
        const match = latest.revision;
        latest = undefined;
        const data = await transport.request(rule.path, { signal, body, requestId, revision: match });
        if (data.ok === false || data.success === false || data.error) throw new Error('Bridge action rejected');
        const receipt = summary.safeParse(readField(data, rule.summaryPath || 'summary'));
        if (!receipt.success) throw new Error('Invalid bridge action receipt');
        return { summary: receipt.data };
    }

    const bridge = {
        async connect(options) { await observe(options); },
        observe,
        queries: () => publicBindings(config.queries),
        query,
        act,
        async close() { generation++; latest = undefined; transport.close(); }
    };
    if (config.capture) {
        bridge.capture = async ({ signal } = {}) => transport.request(config.capture.path, { signal, image: true });
    }
    return bridge;
}

module.exports = { bridgeConfig, createBridge };

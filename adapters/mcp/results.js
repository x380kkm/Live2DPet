'use strict';

const { z } = require('zod');

const MAX_DATA = 64 * 1024;
const MAX_FRAME = 4 * 1024 * 1024;
const summary = z.string().trim().min(1).max(1024);
const observation = z.strictObject({
    scene: z.string().trim().min(1).max(160),
    summary,
    state: z.record(z.string(), z.unknown()),
    actions: z.array(z.string().min(1).max(128)).max(512).optional(),
    revision: z.union([z.string().trim().min(1).max(128), z.number().int().nonnegative()]).optional()
});

function fieldAt(data, path) {
    for (const name of path.split('.')) {
        if (!data || typeof data !== 'object' || !Object.hasOwn(data, name)) return undefined;
        data = data[name];
    }
    return data;
}

function safeJson(data, depth = 0) {
    if (depth > 12) return false;
    if (typeof data === 'number') return Number.isFinite(data);
    if (!data || typeof data !== 'object') return true;
    return Object.keys(data).every(key => !['constructor', '__proto__', 'prototype'].includes(key) &&
        safeJson(data[key], depth + 1));
}

function readObject(result, allowText = false) {
    let data = result.structuredContent;
    if (data === undefined) {
        const text = result.content.find(item => item.type === 'text')?.text;
        if (!text?.trim() || Buffer.byteLength(text) > MAX_DATA) throw new Error('专用 MCP 未返回有效数据');
        try {
            data = JSON.parse(text);
        } catch {
            if (!allowText) throw new Error('专用 MCP 需要返回结构化数据或 JSON 对象');
            data = { text };
        }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !safeJson(data) ||
        Buffer.byteLength(JSON.stringify(data)) > MAX_DATA) {
        throw new Error('专用 MCP 数据无效或超过 64 KiB');
    }
    if (data.success === false || data.ok === false || data.error) throw new Error('专用 MCP 未确认操作');
    return data;
}

function readObservation(result, { fields = {}, defaults = {} }, writes) {
    const data = readObject(result);
    const selected = {};
    for (const name of Object.keys(observation.shape)) {
        const value = fields[name] === '$' ? data : fieldAt(data, fields[name] || name);
        if (value !== undefined) selected[name] = value;
        else if (fields[name]) throw new Error(`专用 MCP 缺少状态字段 ${name}`);
        else if (Object.hasOwn(defaults, name)) selected[name] = defaults[name];
    }
    const parsed = observation.safeParse(selected);
    if (!parsed.success) throw new Error('专用 MCP 返回了无效局面');
    const { scene, summary, state, actions, revision } = parsed.data;
    // The remote list contains tool names. Only local IDs are visible to AliceVTB clients.
    const available = writes.filter(binding => (!actions || actions.includes(binding.tool)) &&
        (!binding.revisionParam || revision !== undefined)).map(binding => binding.id);
    return { scene, summary, state, actions: available, ...(revision !== undefined ? { revision } : {}) };
}

function readReceipt(result, summaryPath) {
    const data = readObject(result, true);
    const text = summaryPath ? fieldAt(data, summaryPath) : data.summary ?? data.text;
    const parsed = summary.safeParse(text);
    if (!parsed.success) throw new Error('专用 MCP 未返回有效动作回执');
    return { summary: parsed.data };
}

function readImage(result) {
    const image = result.content.find(item => item.type === 'image');
    if (image && image.data.length <= Math.ceil(MAX_FRAME / 3) * 4) {
        const bytes = Buffer.from(image.data, 'base64');
        const png = image.mimeType === 'image/png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
        const jpeg = image.mimeType === 'image/jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
        if ((png || jpeg) && bytes.length <= MAX_FRAME && bytes.toString('base64') === image.data) return bytes;
    }
    throw new Error('专用 MCP 需要返回不超过 4 MiB 的 PNG 或 JPEG 图片');
}

module.exports = { readObject, readObservation, readReceipt, readImage };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { z } = require('zod');
const { action, key, bindings, publicBindings } = require('../../runtime/actions');

const reserved = new Set(['__proto__', 'constructor', 'prototype']);
const tool = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).refine(name => !reserved.has(name));
const field = z.string().max(256).refine(value => {
    const keys = value.split('.');
    return keys.length <= 8 && keys.every(part => key.safeParse(part).success);
});
const query = z.strictObject({ ...action.shape, tool });
const write = z.strictObject({
    ...query.shape,
    requestIdParam: key.optional(),
    revisionParam: key.optional(),
    summaryPath: field.optional()
}).refine(binding => {
    const names = [...Object.keys(binding.params), binding.requestIdParam, binding.revisionParam].filter(Boolean);
    return new Set(names).size === names.length;
}, 'Duplicate MCP argument');

const mcpConfig = z.strictObject({
    connector: key,
    observe: z.strictObject({
        tool,
        defaults: z.strictObject({
            scene: z.string().trim().min(1).max(160).optional(),
            summary: z.string().trim().min(1).max(1024).optional()
        }).optional(),
        fields: z.strictObject({
            scene: field.optional(), summary: field.optional(), state: z.union([field, z.literal('$')]).optional(),
            actions: field.optional(), revision: field.optional()
        }).optional()
    }),
    capture: z.strictObject({ tool }).optional(),
    queries: bindings(query),
    actions: bindings(write)
});

function mcpActions(config) {
    return publicBindings(mcpConfig.parse(config).actions);
}

const trusted = {
    readTools: z.array(tool).min(1).max(512),
    writeTools: z.array(tool).max(512).default([]),
    tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]{0,80}_(?:TOKEN|KEY)$/).optional(),
    timeoutMs: z.number().int().min(100).max(30000).default(8000)
};
const localPath = z.string().min(1).max(2048).regex(/^[^\0\r\n]+$/)
    .refine(value => path.isAbsolute(value) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value)));
const loopback = z.string().max(512).regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[A-Za-z0-9._/-]*$/)
    .refine(value => {
        try { return new URL(value).href === value; } catch { return false; }
    });
const connector = z.discriminatedUnion('transport', [
    z.strictObject({
        ...trusted, transport: z.literal('stdio'), command: localPath, cwd: localPath.optional(),
        args: z.array(z.string().max(4096).regex(/^[^\0\r\n]*$/)).max(64).default([])
    }),
    z.strictObject({ ...trusted, transport: z.literal('http'), url: loopback })
]).refine(value => {
    const all = [...value.readTools, ...value.writeTools];
    return all.length === new Set(all).size;
}, 'Tool permissions must be unambiguous');

const registry = z.strictObject({ connectors: z.record(key, connector) });

async function readRegistry(home) {
    const file = path.join(home, 'connectors.json');
    try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024) throw new Error();
        const text = await fs.readFile(file, 'utf8');
        const raw = JSON.parse(text.replace(/^\uFEFF/, ''), (name, value) => {
            if (reserved.has(name)) throw new Error();
            return value;
        });
        registry.parse(raw);
        return { connectors: raw.connectors, revision: createHash('sha256').update(text).digest('hex') };
    } catch (error) {
        if (error.code === 'ENOENT') return { connectors: {}, revision: null };
        throw new Error('请检查用户目录的 connectors.json 及专用 MCP 读写权限');
    }
}

async function trustedConnector(home, config, player) {
    const entries = (await readRegistry(home)).connectors;
    if (!Object.hasOwn(entries, config.connector)) throw new Error('此 MCP 连接尚未在 connectors.json 登记');
    const target = connector.parse(entries[config.connector]);
    const reads = [config.observe, ...config.queries];
    if (config.capture) reads.push(config.capture);
    const writes = player ? config.actions : [];
    // Check every binding before spawning anything. A profile can never promote a write to a read.
    if (!reads.every(item => target.readTools.includes(item.tool)) ||
        !writes.every(item => target.writeTools.includes(item.tool))) {
        throw new Error('游戏配置包含未获授权的 MCP 读写工具');
    }
    return { target, reads };
}

module.exports = { mcpConfig, mcpActions, publicBindings, trustedConnector, readRegistry, connector };

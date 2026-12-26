'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { z } = require('zod');
const { bridgeConfig, createBridge } = require('../adapters/bridge');
const { key, action, validateParams } = require('./actions');
const { ugmConfig, ugmActions, createUgm } = require('../adapters/ugm');
const { mcpConfig, mcpActions, createMcpAdapter } = require('../adapters/mcp');
const { createManual } = require('../adapters/manual');

const sourceHint = z.strictObject({
    title: z.string().trim().min(1).max(80),
    kind: z.enum(['game', 'official', 'wiki', 'guide', 'tool', 'community', 'other']).default('other'),
    hint: z.string().trim().min(1).max(600),
    version: z.string().trim().max(80).optional(),
    url: z.string().max(1000).refine(value => {
        try {
            const url = new URL(value);
            return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
        } catch { return false; }
    }).optional()
});

const base = {
    id: key,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(480).default(''),
    sources: z.array(sourceHint).max(24).default([]),
    queryFacts: z.record(key, z.array(z.string().regex(/^[\p{L}][\p{L}\p{N}_.-]{0,47}$/u)).max(8)).default({}),
    gameVersion: z.string().trim().max(80).default(''),
    cacheMs: z.number().int().min(0).max(3000).default(300),
    pollMs: z.number().int().min(100).max(5000).default(500),
    maxAgeMs: z.number().int().min(3000).max(300000).default(60000),
    settleMs: z.number().int().min(0).max(5000).default(100)
};
const profileSchema = z.discriminatedUnion('adapter', [
    z.strictObject({
        ...base, adapter: z.literal('bridge'), config: bridgeConfig,
        actions: z.array(action).max(128).default([])
    }),
    z.strictObject({ ...base, adapter: z.literal('ugm'), config: ugmConfig }),
    z.strictObject({ ...base, adapter: z.literal('mcp'), config: mcpConfig }),
    z.strictObject({ ...base, adapter: z.literal('manual'), config: z.strictObject({}).default({}) })
]);

const adapters = {
    ugm: { actions: ugmActions, create: createUgm },
    mcp: { actions: mcpActions, create: createMcpAdapter },
    bridge: { create: createBridge },
    manual: { actions: () => [], create: createManual }
};

function parseProfile(input) {
    const parsed = profileSchema.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`配置项 ${issue.path.join('.') || 'profile'} 无效 (${issue.code})`);
    }
    const profile = parsed.data;
    if (/^(aux|con|nul|prn|com[1-9]|lpt[1-9])$/i.test(profile.id)) throw new Error('请换一个配置 ID');
    if (profile.adapter !== 'bridge') {
        profile.actions = adapters[profile.adapter].actions(profile.config);
    } else {
        const rules = profile.config.actions;
        const unique = new Set(profile.actions.map(item => item.id));
        if (unique.size !== profile.actions.length || unique.size !== Object.keys(rules).length) {
            throw new Error('动作列表须与适配器的动作映射一一对应');
        }
        for (const { id, params } of profile.actions) {
            if (!Object.hasOwn(rules, id) ||
                Object.keys(params).sort().join() !== Object.keys(rules[id].params || {}).sort().join()) {
                throw new Error(`动作 ${id} 的名称或参数与映射不一致`);
            }
        }
    }
    return profile;
}

function parseConfig(text) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 128 * 1024) throw new Error('配置文件须小于 128 KiB');
    let raw;
    try {
        raw = JSON.parse(text.replace(/^\uFEFF/, ''), (name, value) => {
            if (['__proto__', 'constructor', 'prototype'].includes(name)) throw new Error('Reserved property');
            return value;
        });
    } catch {
        throw new Error('无法读取游戏配置, 请检查 JSON 格式和字段名');
    }
    return { raw, profile: parseProfile(raw) };
}

async function readSource(file) {
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.size > 128 * 1024) throw new Error('配置文件须小于 128 KiB');
    const text = await fs.readFile(file, 'utf8');
    return { text, profile: parseConfig(text).profile };
}

async function readProfile(file) {
    return (await readSource(file)).profile;
}

async function loadProfiles(home) {
    const profiles = new Map();
    const sources = new Map();
    const issues = [];
    const directories = [path.join(__dirname, '..', 'profiles'), path.join(home, 'profiles')];
    await fs.mkdir(directories[1], { recursive: true, mode: 0o700 });
    for (const directory of directories) {
        const files = await fs.readdir(directory, { withFileTypes: true });
        for (const file of files.filter(item => item.isFile() && item.name.endsWith('.json')).sort((a, b) => a.name.localeCompare(b.name))) {
            try {
                const resolved = path.join(directory, file.name);
                const { profile, text } = await readSource(resolved);
                if (profiles.has(profile.id)) throw new Error(`已存在同名配置 ${profile.id}`);
                profiles.set(profile.id, profile);
                sources.set(profile.id, { text, file: resolved, builtin: directory === directories[0] });
            } catch (error) {
                issues.push(`${file.name} · ${error.message}`);
            }
        }
    }
    return { profiles, sources, issues };
}

function createAdapter(profile, options) {
    return adapters[profile.adapter].create(profile.config, options);
}

module.exports = { parseConfig, parseProfile, readProfile, loadProfiles, createAdapter, validateParams, sourceHint };

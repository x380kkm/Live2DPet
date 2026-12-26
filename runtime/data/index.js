'use strict';

const { randomUUID, createHash } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { z } = require('zod');
const { key: profileKey } = require('../actions');
const {
    MAX_ROWS, formatSchema, selection, DataError, invalid, inspectFile, readFile, parseRecords, valueAt
} = require('./readers');

const sourceId = z.string().uuid();
const label = z.string().trim().min(1).max(80).regex(/^[^\\/\x00-\x1f\x7f]+$/u);
const descriptor = z.strictObject({ id: sourceId, label, format: formatSchema, fields: selection });
const localSource = descriptor.extend({ file: z.string().min(1).max(4096), profileId: profileKey });
const registry = z.array(localSource).max(256);
const localInput = z.strictObject({
    file: localSource.shape.file, format: z.union([formatSchema, z.literal('auto')]).default('auto')
});
const options = z.strictObject({
    fields: selection.optional(), limit: z.number().int().min(1).max(MAX_ROWS).default(10),
    after: z.string().regex(/^[a-f0-9]{32}$/u).optional(), signal: z.instanceof(AbortSignal).optional()
});

function validate(schema, value) {
    const parsed = schema.safeParse(value);
    if (!parsed.success) invalid('数据源参数无效, 请检查编号、格式和要分享的字段');
    return parsed.data;
}

function describe({ id, label, format, fields }) {
    return { id, label, format, fields: [...fields] };
}

async function protect(perform) {
    try { return await perform(); }
    catch (error) {
        if (error instanceof DataError) throw error;
        if (error.name === 'AbortError') throw new DataError('INTERRUPTED', '读取已取消');
        throw new DataError('DATA_UNAVAILABLE', '无法读取本机数据源, 请检查文件位置、占用和权限');
    }
}

function selectData(records, fields, limit) {
    let truncated = records.truncated || records.rows.length > limit;
    const projected = [];
    let remaining = 24 * 1024 - 2 - 3 * limit;
    for (const row of records.rows.slice(-limit).reverse()) {
        const out = {};
        for (const name of fields) {
            let value = valueAt(row, name);
            if (value === undefined) continue;
            if (typeof value === 'string' && value.length > 256) {
                value = value.slice(0, 255).replace(/[\uD800-\uDBFF]$/u, '') + '…';
                truncated = true;
            }
            const cost = Buffer.byteLength(JSON.stringify([name, value]));
            if (remaining < cost) {
                truncated = true;
                continue;
            }
            remaining -= cost;
            out[name] = value;
        }
        projected.push(out);
        if (remaining < 8 && projected.length < Math.min(records.rows.length, limit)) {
            truncated = true;
            break;
        }
    }
    // An empty latest row is meaningful, for example when a quest vanishes. Never
    // present the last nonempty row as the current state.
    const missing = fields.filter(name => !Object.hasOwn(projected[0] || {}, name));
    return { data: records.many ? projected.reverse() : projected[0], missing, truncated };
}

function numeric(value) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
        const number = Number(value);
        if (Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number))) return number;
    }
    return undefined;
}

function differences(before, after, fields) {
    const changes = [];
    for (const field of fields) {
        const oldValue = before[field];
        const newValue = after[field];
        if (oldValue === newValue) continue;
        const change = { field };
        if (oldValue !== undefined) change.before = oldValue;
        if (newValue !== undefined) change.after = newValue;
        const delta = numeric(newValue) - numeric(oldValue);
        if (Number.isFinite(delta) && Math.abs(delta) <= Number.MAX_SAFE_INTEGER) {
            change.delta = Number.isInteger(delta) ? delta : Number(delta.toPrecision(14));
        }
        changes.push(change);
    }
    return changes;
}

function createDataStore(home) {
    const directory = path.resolve(home);
    const stateFile = path.join(directory, 'data-sources.json');
    const protectedNames = new Set(['runtime.json', 'control.json', 'preferences.json', 'connectors.json', 'data-sources.json']);
    const recent = new Map();
    let operations = Promise.resolve();

    // A single desktop service owns this home. Serializing updates avoids lost binds and
    // ensures an unbound ID cannot acquire a fresh read after revocation.
    function queue(op) {
        const pending = operations.then(() => protect(op));
        operations = pending.catch(() => {});
        return pending;
    }

    async function sources() {
        let stat;
        try { stat = await fs.lstat(stateFile); }
        catch (error) {
            if (error.code === 'ENOENT') return [];
            throw error;
        }
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) invalid('本机数据源列表无效');
        return validate(registry, JSON.parse(await fs.readFile(stateFile, 'utf8')));
    }

    async function store(items) {
        const updated = JSON.stringify(validate(registry, items), null, 2) + '\n';
        if (Buffer.byteLength(updated) > 4 * 1024 * 1024) invalid('本机数据源列表过大');
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        const temp = path.join(directory, `.sources-${randomUUID()}.tmp`);
        await fs.writeFile(temp, updated, { flag: 'wx', mode: 0o600 });
        try { await fs.rename(temp, stateFile); }
        finally { await fs.rm(temp, { force: true }); }
    }

    async function checkSource(file) {
        if (!protectedNames.has(path.basename(file).toLowerCase())) return;
        const canonicalHome = await fs.realpath(directory).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return directory;
        });
        if (!path.relative(path.dirname(file), canonicalHome)) {
            throw new DataError('PRIVATE_SOURCE', '不能将服务配置或访问凭据作为游玩数据');
        }
    }

    async function previewLocal({ file, format }) {
        const { resolved } = await inspectFile(file);
        await checkSource(resolved);
        const snapshot = await readFile(resolved, format);
        return { resolved, details: parseRecords(snapshot, true) };
    }

    async function preview(input) {
        return protect(async () => (await previewLocal(validate(localInput, input))).details);
    }

    async function list(profileId) {
        return queue(async () => {
            validate(profileKey, profileId);
            return (await sources()).filter(item => item.profileId === profileId).map(describe);
        });
    }

    function forget(id) {
        for (const [revision, entry] of recent) if (entry.id === id) recent.delete(revision);
    }

    async function bind(profileId, input) {
        return queue(async () => {
            validate(profileKey, profileId);
            const data = validate(localInput.extend({ label, fields: selection.default([]) }), input);
            const { resolved, details } = await previewLocal(data);
            if (data.fields.some(name => !details.fields.includes(name))) {
                throw new DataError('UNKNOWN_FIELD', '选择的字段不存在或当前不是单值, 请刷新预览');
            }
            const all = await sources();
            const previous = all.find(item => item.profileId === profileId && !path.relative(item.file, resolved));
            const newSource = { id: randomUUID(), profileId, file: resolved, format: details.format,
                fields: data.fields, label: data.label };
            await store([...all.filter(item => item !== previous), newSource]);
            if (previous) forget(previous.id);
            return describe(newSource);
        });
    }

    async function unbind(profileId, id) {
        return queue(async () => {
            validate(profileKey, profileId);
            validate(sourceId, id);
            const all = await sources();
            const remaining = all.filter(item => item.profileId !== profileId || item.id !== id);
            if (remaining.length === all.length) return false;
            await store(remaining);
            forget(id);
            return true;
        });
    }

    async function read(profileId, id, input = {}) {
        return queue(async () => {
            validate(profileKey, profileId);
            validate(sourceId, id);
            const { fields, limit, after, signal } = validate(options, input);
            signal?.throwIfAborted();
            const source = (await sources()).find(item => item.profileId === profileId && item.id === id);
            if (!source) throw new DataError('SOURCE_NOT_FOUND', '当前游戏中没有此数据源, 请检查授权');
            const selected = fields ?? source.fields;
            if (selected.some(field => !source.fields.includes(field))) {
                throw new DataError('FIELD_DENIED', '请求中包含未经授权的字段');
            }
            await checkSource(source.file);
            const snapshot = await readFile(source.file, source.format, signal);
            const projected = selected.length ? selectData(parseRecords(snapshot), selected, limit) :
                { data: null, missing: [], truncated: false };
            signal?.throwIfAborted();
            // Hash the selected view, not hidden save fields. Changing the projection starts a new baseline.
            const view = JSON.stringify([id, selected, limit]);
            const revision = createHash('sha256').update(view).update(JSON.stringify(projected))
                .digest('hex').slice(0, 32);
            const metadata = { ...describe(source), fields: [...selected], updatedAt: snapshot.updatedAt, revision };
            if (after === revision) return { ...metadata, unchanged: true };
            const latest = Array.isArray(projected.data) ? projected.data.at(-1) || {} : projected.data || {};
            const result = { ...metadata, ...projected };
            if (after) {
                const baseline = recent.get(after);
                result.baselineAvailable = baseline?.view === view;
                if (result.baselineAvailable) result.changes = differences(baseline.latest, latest, selected);
            }
            recent.set(revision, { id, view, latest: { ...latest } });
            if (recent.size > 128) recent.delete(recent.keys().next().value);
            return result;
        });
    }

    return { preview, list, bind, unbind, read };
}

module.exports = { createDataStore, DataError, numeric };

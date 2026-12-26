'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { key } = require('../actions');
const { fileSchema, supportedEvidence } = require('./schema');

const MAX_BYTES = 1024 * 1024;
// The service holds an OS lease on its home. Within that service, share the queue across SDK clients.
const queues = new Map();

class NotebookError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'NotebookError';
        this.code = code;
    }
}

function invalidFile() {
    throw new NotebookError('NOTEBOOK_INVALID', '游玩记录损坏或版本不兼容, 已保留原文件');
}

async function statIfPresent(file) {
    try { return await fs.lstat(file); }
    catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

function validDocument(raw, profileId) {
    const parsed = fileSchema.safeParse(raw);
    if (!parsed.success || parsed.data.profileId !== profileId) invalidFile();
    const { entries, notes } = parsed.data;
    const records = new Map(entries.map(record => [record.id, record]));
    if (records.size !== entries.length || new Set(notes.map(note => note.id)).size !== notes.length ||
        notes.some(note => !supportedEvidence(records, note))) invalidFile();
    return parsed.data;
}

async function readDocument(file, profileId, stat) {
    if (!stat) return { version: 1, profileId, notes: [], plan: null, entries: [] };
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) invalidFile();
    const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
        const opened = await handle.stat();
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) invalidFile();
        const buffer = Buffer.alloc(stat.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== stat.size) invalidFile();
        try {
            const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
            return validDocument(JSON.parse(content), profileId);
        } catch { invalidFile(); }
    } finally { await handle.close(); }
}

async function assertUnchanged(file, previous) {
    const current = await statIfPresent(file);
    if (['dev', 'ino', 'mtimeMs', 'ctimeMs', 'size', 'nlink'].some(field => previous?.[field] !== current?.[field])) {
        throw new NotebookError('NOTEBOOK_CONFLICT', '游玩记录已被其他程序更改, 请重新读取');
    }
}

function serialize(document) {
    let content = JSON.stringify(document) + '\n';
    let excess = Buffer.byteLength(content) - MAX_BYTES;
    if (excess <= 0) return content;
    // Large multilingual summaries can reach the byte limit before the entry count limit.
    const keep = new Set(document.notes.flatMap(note => note.evidence));
    for (const entry of document.entries.slice(-8)) keep.add(entry.id);
    document.entries = document.entries.filter(entry => {
        if (excess <= 0 || keep.has(entry.id)) return true;
        excess -= Buffer.byteLength(JSON.stringify(entry)) + 1;
        return false;
    });
    content = JSON.stringify(document) + '\n';
    if (Buffer.byteLength(content) > MAX_BYTES) throw new NotebookError('NOTEBOOK_FULL', '游玩记录超过本地大小限制');
    return content;
}

async function replace(file, stat, document, checkActive) {
    const content = serialize(document);
    const temp = `${file}.${randomUUID()}.tmp`;
    const handle = await fs.open(temp, 'wx', 0o600);
    try {
        try {
            await handle.writeFile(content, 'utf8');
            await handle.sync();
        } finally { await handle.close(); }
        await assertUnchanged(file, stat);
        checkActive();
        await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
}

function createStore(home) {
    const directory = path.resolve(home, 'notebooks');
    const pending = new Set();

    async function run(profileId, mode, operation, checkActive) {
        if (!key.safeParse(profileId).success) throw new NotebookError('INVALID_PROFILE', '游戏配置 ID 无效');
        if (pending.size >= 512) throw new NotebookError('NOTEBOOK_BUSY', '游玩记录写入繁忙, 请稍后再试');
        // Hex file names keep case-sensitive IDs distinct on Windows and avoid reserved device names.
        const name = Buffer.from(profileId).toString('hex') + '.json';
        const file = path.join(directory, name);
        const queueKey = process.platform === 'win32' ? file.toLowerCase() : file;
        const prior = queues.get(queueKey);
        const task = (async () => {
            if (prior) await prior.catch(() => {});
            checkActive();
            const dir = await statIfPresent(directory);
            if (dir && !dir.isDirectory()) invalidFile();
            const stat = dir && await statIfPresent(file);
            const document = await readDocument(file, profileId, stat);
            checkActive();
            const result = operation(document);
            if (mode === 'write') {
                if (!dir) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
                if (!(await fs.lstat(directory)).isDirectory()) invalidFile();
                await replace(file, stat, document, checkActive);
            } else if (mode === 'clear' && stat) {
                await assertUnchanged(file, stat);
                await fs.unlink(file);
            }
            return result;
        })();
        queues.set(queueKey, task);
        pending.add(task);
        try { return await task; }
        catch (error) {
            if (error instanceof NotebookError) throw error;
            throw new NotebookError('NOTEBOOK_STORAGE', '本机无法读写游玩记录, 请检查用户目录权限和磁盘空间');
        } finally {
            pending.delete(task);
            if (queues.get(queueKey) === task) queues.delete(queueKey);
        }
    }

    return { run, async flush() { await Promise.allSettled([...pending]); } };
}

module.exports = { createStore, NotebookError };

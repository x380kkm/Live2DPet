'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { z } = require('zod');

const MAX_FILE = 4 * 1024 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_ROWS = 30;
const MAX_KEYS = 512;
const formatSchema = z.enum(['json', 'ini', 'csv', 'tsv', 'jsonl', 'text']);
const fieldSchema = z.string().min(1).max(160).refine(name =>
    !/[\x00-\x1f\x7f]/.test(name) && name.split('.').every(key =>
        key && !['__proto__', 'prototype', 'constructor'].includes(key)));
const selection = z.array(fieldSchema).max(32).refine(names => names.length === new Set(names).size);

class DataError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'DataError';
        this.code = code;
    }
}

function invalid(message) {
    throw new DataError('INVALID_DATA', message);
}

function checkPath(name) {
    if (!path.isAbsolute(name) || /[\0\r\n]/.test(name) ||
        (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(name))) {
        invalid('请选择本机的普通数据文件');
    }
}

async function inspectFile(file) {
    checkPath(file);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) invalid('请选择本机普通文件, 不支持目录或符号链接');
    const resolved = await fs.realpath(file);
    checkPath(resolved);
    return { resolved, stat };
}

function unchanged(a, b) {
    return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
        a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function guessFormat(file) {
    const suffix = path.extname(file).toLowerCase();
    const types = new Map([
        ['.json', 'json'], ['.ini', 'ini'], ['.cfg', 'ini'], ['.csv', 'csv'], ['.tsv', 'tsv'],
        ['.jsonl', 'jsonl'], ['.ndjson', 'jsonl'], ['.txt', 'text'], ['.log', 'text']
    ]);
    return types.get(suffix);
}

// Reopening the same path supports games that atomically replace saves. Never follow a
// replacement link, read from a device, or combine bytes from different revisions.
async function readFile(file, format, signal) {
    signal?.throwIfAborted();
    const { resolved, stat } = await inspectFile(file);
    if (resolved !== file) invalid('文件目标已变更, 请重新选择');
    const type = format === 'auto' ? guessFormat(file) : format;
    const tail = type === 'jsonl' || type === 'text';
    if (!tail && stat.size > MAX_FILE) throw new DataError('DATA_TOO_LARGE', '数据文件不能超过 4 MiB');
    const offset = Math.max(0, stat.size - (tail ? TAIL_BYTES : MAX_FILE));
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    let bytes;
    try {
        if (!unchanged(stat, await handle.stat())) invalid('文件已更新, 请重新读取');
        bytes = Buffer.alloc(stat.size - offset);
        let read = 0;
        while (read < bytes.length) {
            signal?.throwIfAborted();
            const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read + offset);
            if (!bytesRead) invalid('文件正在写入, 请稍后读取');
            read += bytesRead;
        }
        if (!unchanged(stat, await handle.stat()) || !unchanged(stat, await fs.lstat(file))) {
            throw new DataError('DATA_CHANGED', '文件正在更新, 请稍后重试');
        }
    } finally {
        await handle.close();
    }
    if (offset) {
        const firstBreak = bytes.indexOf(0x0a);
        if (firstBreak === -1) invalid('日志尾部没有完整行, 请缩短每条记录');
        bytes = bytes.subarray(firstBreak + 1);
    }
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        invalid('需要 UTF-8 明文数据, 无法解析此文件');
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text)) invalid('检测到非文本数据, 请使用游戏导出的明文数据');
    const detected = type || (/^\s*[\[{]/u.test(text) ? 'json' : null);
    if (!detected) invalid('无法确定格式, 请手动选择数据类型');
    return { text, format: detected, truncated: offset > 0, updatedAt: Math.floor(stat.mtimeMs) };
}

function escapeName(key) {
    return key.replaceAll('~', '~0').replaceAll('.', '~1');
}

function isScalar(value) {
    return value === null || ['boolean', 'string', 'number'].includes(typeof value);
}

function discover(root, found) {
    let visited = 0;
    const visit = (node, prefix, depth) => {
        if (depth > 12 || ++visited > 8192 || found.size >= MAX_KEYS) return false;
        if (isScalar(node)) {
            if (fieldSchema.safeParse(prefix).success) found.add(prefix);
            return true;
        }
        const keys = Array.isArray(node) ? node.keys() : Object.keys(node);
        for (const raw of keys) {
            const key = String(raw);
            if (!key || ['constructor', 'prototype', '__proto__'].includes(key)) continue;
            const name = (prefix ? `${prefix}.` : '') + escapeName(key);
            if (name.length > 160 || depth === 12) { found.cut = true; continue; }
            if (!visit(node[key], name, depth + 1)) return false;
        }
        return true;
    };
    if (!visit(root, '', 0)) found.cut = true;
}

function valueAt(row, field) {
    let value = row;
    for (const part of field.split('.')) {
        const key = part.replaceAll('~1', '.').replaceAll('~0', '~');
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
        value = value[key];
    }
    if (!isScalar(value)) return undefined;
    if (typeof value === 'number' && (!Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)))) return undefined;
    return value;
}

function parseJson(text) {
    try {
        const preserveId = (_key, value, context) => {
            if (typeof value === 'number' && (!Number.isFinite(value) ||
                (Number.isInteger(value) && !Number.isSafeInteger(value)))) return context?.source;
            return value;
        };
        const result = /\d{16}|[eE]\+?\d+/u.test(text) ? JSON.parse(text, preserveId) : JSON.parse(text);
        if (result && typeof result === 'object') return result;
    } catch { /* A native JSON error can quote save contents. */ }
    invalid('请检查 JSON 结构, 根节点应为对象或数组');
}

function parseIni(text) {
    const result = Object.create(null);
    let section = result;
    let entries = 0;
    for (const input of text.split(/\r?\n/)) {
        const line = input.trim();
        if (!line || line.startsWith(';') || line.startsWith('#')) continue;
        const heading = /^\[([^\]]+)]$/.exec(line);
        if (heading) {
            const key = heading[1].trim();
            if (!key || typeof result[key] === 'string') invalid('INI 分组和键名冲突');
            section = result[key] ??= Object.create(null);
            continue;
        }
        const split = line.indexOf('=');
        const key = split > 0 ? line.slice(0, split).trim() : '';
        if (!key || Object.hasOwn(section, key)) invalid('INI 存在重复键或无效行');
        if (++entries > 32768) invalid('INI 键数量超过限制');
        section[key] = line.slice(split + 1).trim();
    }
    if (!entries) invalid('INI 中没有可读取的键');
    return result;
}

// CSV and TSV records may contain escaped quotes and quoted line breaks.
function* delimited(text, separator) {
    let row = [];
    let cell = '';
    let quoted = false;
    let closed = false;
    for (let i = 0; i <= text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === undefined) invalid('表格引号未闭合');
            if (char === '"') {
                if (text[i + 1] === '"') { cell += '"'; i++; }
                else { quoted = false; closed = true; }
            } else cell += char;
        } else if (char === separator || char === '\n' || char === '\r' || char === undefined) {
            if (row.length || cell.length || closed || char === separator) {
                row.push(cell);
                if (row.length > MAX_KEYS) invalid('表格最多支持 512 列');
                if (char !== separator) { yield row; row = []; }
            }
            if (char === '\r' && text[i + 1] === '\n') i++;
            cell = '';
            closed = false;
        } else if (char === '"' && !cell && !closed) quoted = true;
        else if (closed || char === '"') invalid('表格引号位置无效');
        else cell += char;
        if (cell.length > 65536) invalid('表格单元格过长');
    }
}

function table(text, separator) {
    const rows = [];
    let header;
    let count = 0;
    for (const values of delimited(text, separator)) {
        if (!header) {
            header = values.map(name => name.trim());
            if (header.some(name => !name) || new Set(header).size !== header.length) {
                invalid('表格首行需要非空且不重复的字段名');
            }
            continue;
        }
        if (values.length !== header.length) invalid('表格列数与首行不一致');
        if (++count > 100000) invalid('表格最多支持 100000 行');
        if (rows.length === MAX_ROWS) rows.shift();
        rows.push(values);
    }
    if (!header) invalid('表格没有字段名');
    return { header, rows: rows.map(values => Object.fromEntries(header.map((key, index) => [key, values[index]]))),
        truncated: count > rows.length };
}

function parseRecords(input, preview = false) {
    const { format, text } = input;
    let truncated = input.truncated;
    let rows;
    let header;
    const many = !['json', 'ini'].includes(format);
    if (format === 'json') rows = [parseJson(text)];
    else if (format === 'ini') rows = [parseIni(text)];
    else if (format === 'csv' || format === 'tsv') {
        const parsed = table(text, format === 'csv' ? ',' : '\t');
        ({ rows, header } = parsed);
        truncated ||= parsed.truncated;
    } else {
        const lines = text.split(/\r?\n/u).filter(line => line.trim());
        truncated ||= lines.length > MAX_ROWS;
        rows = [];
        if (format === 'text') header = ['line'];
        for (let index = Math.max(0, lines.length - MAX_ROWS); index < lines.length; index++) {
            const line = lines[index];
            if (format === 'text') rows.push({ line });
            else {
                try { rows.push(parseJson(line)); }
                catch (error) {
                    if (rows.length && index === lines.length - 1 && !text.endsWith('\n')) truncated = true;
                    else throw error;
                }
            }
        }
    }
    if (!preview) return { rows, truncated, many };
    const fields = new Set();
    if (header) {
        for (const name of header) {
            const escaped = escapeName(name);
            if (fieldSchema.safeParse(escaped).success) fields.add(escaped);
        }
    } else {
        for (const row of rows) discover(row, fields);
    }
    return { format, fields: [...fields], truncated: truncated || !!fields.cut };
}

module.exports = { MAX_ROWS, formatSchema, selection, DataError, invalid, inspectFile, readFile, parseRecords, valueAt };

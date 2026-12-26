#!/usr/bin/env node
'use strict';

// Keep this entry point independent of the checkout and the application's npm dependencies.
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { setTimeout: pause } = require('node:timers/promises');

const MAX_INPUT = 256 * 1024;
const options = {
    help: { type: 'boolean', short: 'h' },
    replace: { type: 'boolean' },
    wait: { type: 'boolean' },
    watch: { type: 'boolean' }, scripts: { type: 'boolean' }, live: { type: 'boolean' },
    field: { type: 'string', multiple: true }
};
for (const name of ['home', 'mode', 'out', 'image', 'language', 'intent', 'emotion', 'speech-text',
    'reply-to', 'format', 'label', 'fields', 'goal', 'minutes', 'title']) options[name] = { type: 'string' };

function fail(code, message) {
    throw Object.assign(new Error(message), { code });
}

function usage(message) {
    fail('USAGE', `${message}. 请运行 alice help 查看用法`);
}

function absolute(file) {
    if (typeof file !== 'string' || !file.trim() || file.includes('\0')) usage('需要有效的本机路径');
    return path.resolve(file);
}

function checkSize(bytes) {
    if (bytes > MAX_INPUT) fail('INPUT_TOO_LARGE', '单次输入不能超过 256 KiB');
}

async function readText(file, stdin) {
    let stream;
    if (file === '-') {
        if (stdin.isTTY) usage('请通过管道传入标准输入');
        stream = stdin;
    } else {
        const resolved = absolute(file);
        const stat = await fs.stat(resolved).catch(() => fail('INPUT_FILE', '无法读取指定的输入文件'));
        if (!stat.isFile()) fail('INPUT_FILE', '输入路径必须是普通文件');
        checkSize(stat.size);
        stream = createReadStream(resolved);
    }
    const chunks = [];
    let size = 0;
    try {
        for await (const chunk of stream) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            checkSize(size);
            chunks.push(bytes);
        }
    } catch (error) {
        if (error.code === 'INPUT_TOO_LARGE') throw error;
        fail('INPUT_READ', '读取输入失败');
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
    catch { fail('INVALID_UTF8', '输入必须为 UTF-8 文本'); }
}

async function json(value, stdin, array = false) {
    if (value === undefined) return {};
    const text = value === '-' ? await readText('-', stdin) :
        value.startsWith('@') ? await readText(value.slice(1), stdin) : value;
    checkSize(Buffer.byteLength(text));
    let parsed;
    try {
        parsed = JSON.parse(text.replace(/^\uFEFF/u, ''), (key, item) => {
            if (key === '__proto__' || (typeof item === 'number' && !Number.isFinite(item))) throw new Error();
            return item;
        });
    } catch { fail('INVALID_JSON', '无法解析 JSON, 可用 - 从标准输入读取或使用 @文件名'); }
    if (array ? !Array.isArray(parsed) : !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail('INVALID_JSON', array ? '需要 JSON 数组' : '需要 JSON 对象');
    }
    return parsed;
}

function selectedFields(values) {
    if (values.field && values.fields) usage('--field 与 --fields 只能选用一种');
    if (!values.fields) return values.field || [];
    const names = values.fields.split(',').map(item => item.trim());
    if (names.some(name => !name)) usage('--fields 不接受空字段');
    return names;
}

function panelRevision(value) {
    if (!/^[1-9][0-9]*$/u.test(value) || !Number.isSafeInteger(Number(value))) {
        usage('REVISION 必须是浮窗返回的正整数版本号');
    }
    return Number(value);
}

function positive(value, name, pattern) {
    if (!pattern.test(value) || !(Number(value) > 0)) usage(`${name} 必须是正数`);
    return Number(value);
}

function request(route, name, args = {}) {
    return { route, name, args: Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) };
}
const control = (name, args) => request('control', name, args);
const tool = (name, args) => request('tool', name, args);
const commands = new Map();

function define(name, syntax, count, build) {
    const flags = [...syntax.matchAll(/--([a-z-]+)/gu)].map(match => match[1]);
    const [min, max] = Array.isArray(count) ? count : [count, count];
    commands.set(name, { usage: `${name} ${syntax}`.trim(), min, max, flags, build });
}

for (const [name, operation] of Object.entries({
    status: 'status', config: 'mcp.config', quit: 'service.quit', 'profiles list': 'profiles.list', 'connectors list': 'connectors.list',
    'presets list': 'presets.list', disconnect: 'session.disconnect', pause: 'session.pause', resume: 'session.resume',
    'avatar get': 'avatar.get', 'avatar show': 'avatar.show', 'avatar hide': 'avatar.hide', 'avatar stop': 'avatar.stop',
    'data list': 'data.list', 'sources list': 'sources.list', 'skill pending': 'skill.pending'
})) define(name, '', 0, () => control(operation));

for (const name of ['profiles show', 'connectors remove', 'presets remove', 'data unbind',
    'skill approve', 'skill discard', 'notebook clear']) {
    define(name, 'ID', 1, ([id]) => control(name.replace(' ', '.'), { id }));
}

define('control', 'OP [JSON]', [1, 2], async ([op, input], _, stdin) => control(op, await json(input, stdin)));
define('tools', '', 0, () => request('list', 'tools/list'));
define('call', 'TOOL [JSON] [--out FILE]', [1, 2], async ([name, input], _, stdin) => tool(name, await json(input, stdin)));
define('profiles import', 'JSON [--replace]', 1, async ([input], v, stdin) =>
    control('profiles.import', { profile: await json(input, stdin), replace: !!v.replace }));
define('connectors set', 'ID JSON [--replace]', 2, async ([id, input], v, stdin) =>
    control('connectors.set', { id, target: await json(input, stdin), replace: !!v.replace }));
define('presets set', '[ID] JSON', [1, 2], async (args, _, stdin) =>
    control('presets.set', { id: args.length === 2 ? args[0] : undefined, preset: await json(args.at(-1), stdin) }));
define('use', 'ID [--mode MODE]', 1, ([id], v) => control('session.select', { id, preset: v.mode }));
define('mode', 'MODE', 1, ([preset]) => control('session.select', { preset }));
define('connect', '[ID] [--mode MODE]', [0, 1], ([id], v) => control('session.connect', { id, preset: v.mode }));
define('ask', 'TEXT', 1, ([text]) => control('input.ask', { text }));
define('mic', 'status|once|start|stop|allow|deny [--language LANG]', 1, ([action], v) => {
    if (!['status', 'once', 'start', 'stop', 'allow', 'deny'].includes(action)) usage('未知的麦克风操作');
    return control('input.mic', { action, language: v.language });
});
define('share', '[TEXT] [--image FILE]', [0, 1], ([text = ''], v) => {
    if (!text && !v.image) usage('请提供游戏描述或 --image');
    return control('input.share', { text, image: v.image && absolute(v.image) });
});
define('avatar set', 'JSON', 1, async ([input], _, stdin) => {
    const patch = await json(input, stdin);
    if (patch.modelFile != null) patch.modelFile = absolute(patch.modelFile);
    return control('avatar.set', patch);
});
define('voices', '[PROVIDER]', [0, 1], ([provider]) => control('avatar.voices', { provider }));
define('say', 'TEXT [--emotion EMOTION] [--intent TEXT] [--speech-text TEXT] [--reply-to ID]', 1, ([text], v) => ({
    ...tool('vtb_say', { text, emotion: v.emotion, intent: v.intent, speechText: v['speech-text'], replyTo: v['reply-to'] }),
    // The five tools for playing have a `say` of their own.
    instead: tool('say', { text, emotion: v.emotion, speech: v['speech-text'], reply: v['reply-to'] })
}));
define('answer', 'ID TEXT', 2, ([replyTo, text]) => tool('game_answer', { replyTo, text }));
define('choose', 'PANEL_ID BUTTON_ID REVISION', 3, ([id, buttonId, revision]) =>
    control('panel.choose', { id, buttonId, revision: panelRevision(revision) }));
define('dismiss', 'PANEL_ID REVISION', 2, ([id, revision]) =>
    control('panel.dismiss', { id, revision: panelRevision(revision) }));
define('data inspect', 'FILE [--format FORMAT]', 1, ([file], v) =>
    control('data.inspect', { file: absolute(file), format: v.format }));
define('data bind', 'FILE --label NAME [--field KEY ... | --fields A,B] [--format FORMAT]', 1, ([file], v) => {
    if (!v.label) usage('绑定数据需要 --label');
    return control('data.bind', { file: absolute(file), label: v.label, fields: selectedFields(v), format: v.format });
});
define('sources set', 'JSON_ARRAY', 1, async ([input], _, stdin) =>
    control('sources.set', { sources: await json(input, stdin, true) }));
define('skill import', 'FILE --goal TEXT', 1, async ([file], v, stdin) => {
    if (!v.goal) usage('导入 Skill 需要 --goal');
    return control('skill.import', { content: await readText(file, stdin), goal: v.goal });
});
define('rules', '[default|own|off]', [0, 1], ([use]) => {
    if (use && !['default', 'own', 'off'].includes(use)) usage('rules 只接受 default, own 或 off');
    return use ? control('rules.use', { use }) : control('rules.get');
});
define('live2d', '[accept]', [0, 1], ([word]) => {
    if (word && word !== 'accept') usage('live2d 只接受 accept');
    return word ? control('live2d.install', { accept: true }) : control('live2d.status');
});
define('windows', '', 0, () => control('play.windows'));
define('open', 'URL', 1, ([url]) => control('play.open', { url }));
define('play', 'PID [--minutes N] [--title TEXT] [--watch] [--scripts] [--live]', 1, ([pid], v) => control('play.grant', {
    pid: positive(pid, 'PID', /^\d{1,10}$/u), title: v.title, watch: v.watch, scripts: v.scripts, live: v.live,
    minutes: v.minutes === undefined ? undefined : positive(v.minutes, '--minutes', /^\d+(?:\.\d+)?$/u)
}));
// Words may be left unquoted, because interrupting the AI should not fail on a missing quote.
define('tell', 'TEXT ...', [1, 200], words => control('play.tell', { text: words.join(' ') }));
define('stop', '', 0, () => control('play.stop'));
define('release', '', 0, () => control('play.release'));
define('look', '--wait', 0, (_, v) => {
    if (!v.wait) usage('look 需要 --wait, 它一直等到用户说话');
    return request('listen', 'play.listen');
});
for (const [name, method] of Object.entries({
    context: 'game_context', observe: 'game_observe', frame: 'game_frame', panel: 'vtb_panel',
    events: 'game_events', history: 'game_history', note: 'game_note', plan: 'game_plan'
})) {
    const required = name === 'note' || name === 'plan';
    const syntax = required ? 'JSON' : name === 'frame' ? '[JSON] [--out FILE]' : '[JSON]';
    define(name, syntax, [required ? 1 : 0, 1], async ([input], _, stdin) => {
        if (name === 'panel' && input === undefined) return tool(method, { op: 'list' });
        return tool(method, await json(input, stdin));
    });
}

function help(topic = '') {
    const matches = [...commands.entries()].filter(([name]) => !topic || name === topic || name.startsWith(topic + ' '));
    if (!matches.length) usage('未知的命令');
    return {
        usage: 'node alice.cjs [--home PATH] COMMAND ...',
        service: '命令只连接当前已运行的 AliceVTB, 不自动启动游戏或模型.',
        json: 'JSON 参数可直接传入, 用 - 读取标准输入, 或用 @FILE 读取 UTF-8 文件. 裸路径以当前目录为准.',
        modes: ['assistant', 'coach', 'player', 'commentator'],
        output: '成功时 stdout 为一条 JSON. 失败时 stderr 为 {code,message}, 退出码非零.',
        commands: matches.map(([, item]) => item.usage)
    };
}

async function parseCommand(args, { stdin = process.stdin, env = process.env } = {}) {
    let parsed;
    try { parsed = parseArgs({ args, options, allowPositionals: true, tokens: true }); }
    catch { usage('未知选项、缺少参数或选项值类型不符'); }
    const { values, positionals, tokens } = parsed;
    const seen = new Set();
    for (const option of tokens.filter(token => token.kind === 'option')) {
        const { name, value } = option;
        if (name !== 'field' && seen.has(name)) usage(`不能重复指定 --${name}`);
        if (typeof value === 'string' && !value.trim()) usage(`--${name} 需要非空值`);
        seen.add(name);
    }
    if (positionals[0] === 'help') return { route: 'help', result: help(positionals.slice(1).join(' ')) };
    if (!positionals.length || values.help) {
        if (!values.help && [...seen].some(name => name !== 'home')) usage('缺少命令');
        const topic = commands.has(positionals[0]) ? positionals[0] : positionals.slice(0, 2).join(' ');
        return { route: 'help', result: help(topic) };
    }
    const first = positionals.shift();
    const name = commands.has(first) ? first : `${first} ${positionals.shift() || ''}`;
    const spec = commands.get(name);
    if (!spec) usage('未知命令或缺少子命令');
    if (positionals.length < spec.min || positionals.length > spec.max || positionals.some(item => !item.trim())) {
        usage(`用法为 alice ${spec.usage}`);
    }
    for (const flag of seen) {
        if (flag !== 'home' && !spec.flags.includes(flag)) usage(`${name} 不接受 --${flag}`);
    }
    const home = absolute(values.home || env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb'));
    const result = await spec.build(positionals, values, stdin);
    if (values.out && (result.route !== 'tool' || !['game_frame', 'look'].includes(result.name))) usage('--out 仅用于 game_frame 和 look');
    return { ...result, home, out: values.out && absolute(values.out) };
}

function toolError(result) {
    const text = Array.isArray(result.content) && result.content.find(item => item?.type === 'text')?.text;
    let detail = result.structuredContent;
    if (!detail && text) {
        try { detail = JSON.parse(text); } catch { /* A tool may report a plain text error. */ }
    }
    const message = detail?.message || text;
    fail(detail?.code || 'TOOL_ERROR', typeof message === 'string' ? message.slice(0, 2048) : 'MCP 工具调用失败');
}

async function saveFrame(result, file) {
    const image = Array.isArray(result.content) && result.content.find(item => item?.type === 'image');
    if (typeof image?.data !== 'string' || !image.data || !['image/png', 'image/jpeg'].includes(image.mimeType)) {
        fail('INVALID_FRAME', '服务未返回 PNG 或 JPEG 游戏画面');
    }
    const bytes = Buffer.from(image.data, 'base64');
    const prefix = image.mimeType === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff';
    if (!bytes.subarray(0, 8).toString('hex').startsWith(prefix) || bytes.toString('base64') !== image.data) {
        fail('INVALID_FRAME', '图像编码或格式无效');
    }
    try { await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
        if (error.code === 'EEXIST') fail('OUTPUT_EXISTS', '输出文件已存在, 请指定新文件名');
        fail('OUTPUT_WRITE', '无法写入游戏画面, 请检查输出目录与权限');
    }
    return { ...result.structuredContent, file, bytes: bytes.length, mimeType: image.mimeType };
}

// Waits for the user without a time limit and without output. Each request is bounded, and a restarted
// service is found again through its new connection record.
async function listen(control, home, name, args) {
    const fatal = ['NO_PLAY', 'UNKNOWN_OPERATION', 'INVALID_HOME', 'INVALID_INPUT', 'INVALID_REQUEST'];
    for (let delay = 250;;) {
        const started = Date.now();
        try {
            const reply = await control(home, name, args);
            if (reply?.heard?.length) return reply;
        } catch (error) {
            if (typeof error.code !== 'string' || fatal.includes(error.code)) throw error;
        }
        // A long wait that merely ran out continues at once, everything else backs off.
        if (Date.now() - started > 5000) delay = 250;
        else {
            await pause(delay);
            delay = Math.min(delay * 2, 2000);
        }
    }
}

async function offers(mcp, home, name) {
    const { tools } = await mcp(home, 'tools/list', {});
    return tools.some(item => item.name === name);
}

function loadClient() {
    try { return require('./alice-client.cjs'); }
    catch (error) {
        if (error.code === 'MODULE_NOT_FOUND') fail('MISSING_CLIENT', '请将 alice-client.cjs 和 alice.cjs 放在同一目录');
        throw error;
    }
}

async function run(argv, io = {}) {
    const command = await parseCommand(argv, io);
    if (command.route === 'help') return command.result;
    const { control, mcp } = io.client || loadClient();
    const { home, out } = command;
    const { name, args } = command.instead && await offers(mcp, home, command.instead.name) ? command.instead : command;
    if (command.route === 'control') return control(home, name, args);
    if (command.route === 'listen') return listen(control, home, name, args);
    if (command.route === 'list') return mcp(home, 'tools/list', {});
    if (out) {
        // Avoid requesting a frame when the destination already exists. `wx` still guards the write.
        const existing = await fs.lstat(out).catch(error => {
            if (error.code !== 'ENOENT') fail('OUTPUT_WRITE', '无法检查游戏画面的输出位置');
        });
        if (existing) fail('OUTPUT_EXISTS', '输出文件已存在, 请指定新文件名');
    }
    const result = await mcp(home, 'tools/call', { name, arguments: args });
    if (!result || typeof result !== 'object') fail('INVALID_RESPONSE', 'MCP 返回值无效');
    if (result.isError) toolError(result);
    if (name === 'game_frame') return out ? saveFrame(result, out) : result;
    if (name === 'look' && result.content?.length > 1) {
        // Only the picture goes to the file. Its text carries the user's words and must always be printed.
        const seen = JSON.parse(result.content[0].text);
        return out ? { ...seen, ...await saveFrame(result, out) } : { ...seen, note: [seen.note, '图片需要用 --out 保存到文件'].filter(Boolean).join('. ') };
    }
    return result.structuredContent ?? result;
}

if (require.main === module) {
    run(process.argv.slice(2)).then(result => {
        process.stdout.write(JSON.stringify(result ?? null) + '\n');
    }).catch(error => {
        const { code = 'CLI_ERROR', message = '命令执行失败' } = error;
        process.stderr.write(JSON.stringify({ code, message }) + '\n');
        process.exitCode = ['USAGE', 'INPUT_FILE', 'INPUT_READ', 'INPUT_TOO_LARGE', 'INVALID_UTF8', 'INVALID_JSON'].includes(code) ? 2 : 1;
    });
}

module.exports = { parseCommand, run };

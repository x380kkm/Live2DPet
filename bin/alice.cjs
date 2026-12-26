#!/usr/bin/env node
'use strict';

// Keep this entry point independent of the checkout and the application's npm dependencies.
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { setTimeout: pause } = require('node:timers/promises');
const { t, speakFor, languages } = require('./alice-texts.cjs');

const MAX_INPUT = 256 * 1024;
const options = {
    help: { type: 'boolean', short: 'h' },
    replace: { type: 'boolean' },
    wait: { type: 'boolean' },
    watch: { type: 'boolean' }, scripts: { type: 'boolean' }, live: { type: 'boolean' }, awake: { type: 'boolean' },
    field: { type: 'string', multiple: true }
};
for (const name of ['home', 'mode', 'out', 'image', 'language', 'intent', 'emotion', 'speech-text',
    'reply-to', 'format', 'label', 'fields', 'goal', 'minutes', 'title']) options[name] = { type: 'string' };

function fail(code, message) {
    throw Object.assign(new Error(message), { code });
}

function usage(message) {
    fail('USAGE', t('usage', message));
}

function absolute(file) {
    if (typeof file !== 'string' || !file.trim() || file.includes('\0')) usage(t('badPath'));
    return path.resolve(file);
}

function checkSize(bytes) {
    if (bytes > MAX_INPUT) fail('INPUT_TOO_LARGE', t('inputLong'));
}

async function readText(file, stdin) {
    let stream;
    if (file === '-') {
        if (stdin.isTTY) usage(t('needsPipe'));
        stream = stdin;
    } else {
        const resolved = absolute(file);
        const stat = await fs.stat(resolved).catch(() => fail('INPUT_FILE', t('noFile')));
        if (!stat.isFile()) fail('INPUT_FILE', t('notFile'));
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
        fail('INPUT_READ', t('notRead'));
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
    catch { fail('INVALID_UTF8', t('notUtf8')); }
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
    } catch { fail('INVALID_JSON', t('notJson')); }
    if (array ? !Array.isArray(parsed) : !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail('INVALID_JSON', array ? t('needsArray') : t('needsObject'));
    }
    return parsed;
}

function selectedFields(values) {
    if (values.field && values.fields) usage(t('fieldTwice'));
    if (!values.fields) return values.field || [];
    const names = values.fields.split(',').map(item => item.trim());
    if (names.some(name => !name)) usage(t('fieldEmpty'));
    return names;
}

function panelRevision(value) {
    if (!/^[1-9][0-9]*$/u.test(value) || !Number.isSafeInteger(Number(value))) {
        usage(t('revision'));
    }
    return Number(value);
}

function positive(value, name, pattern) {
    if (!pattern.test(value) || !(Number(value) > 0)) usage(t('notPositive', name));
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
    if (!['status', 'once', 'start', 'stop', 'allow', 'deny'].includes(action)) usage(t('mic'));
    return control('input.mic', { action, language: v.language });
});
define('share', '[TEXT] [--image FILE]', [0, 1], ([text = ''], v) => {
    if (!text && !v.image) usage(t('share'));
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
    if (!v.label) usage(t('label'));
    return control('data.bind', { file: absolute(file), label: v.label, fields: selectedFields(v), format: v.format });
});
define('sources set', 'JSON_ARRAY', 1, async ([input], _, stdin) =>
    control('sources.set', { sources: await json(input, stdin, true) }));
define('skill import', 'FILE --goal TEXT', 1, async ([file], v, stdin) => {
    if (!v.goal) usage(t('goal'));
    return control('skill.import', { content: await readText(file, stdin), goal: v.goal });
});
define('rules', '[default|own|off]', [0, 1], ([use]) => {
    if (use && !['default', 'own', 'off'].includes(use)) usage(t('rules'));
    return use ? control('rules.use', { use }) : control('rules.get');
});
define('live2d', '[accept]', [0, 1], ([word]) => {
    if (word && word !== 'accept') usage(t('live2d'));
    return word ? control('live2d.install', { accept: true }) : control('live2d.status');
});
define('language', languages.join('|'), 1, ([uiLanguage]) => {
    if (!languages.includes(uiLanguage)) usage(t('language', languages.join(', ')));
    return control('avatar.set', { uiLanguage });
});
define('windows', '', 0, () => control('play.windows'));
define('open', 'URL', 1, ([url]) => control('play.open', { url }));
define('play', 'PID [--minutes N] [--title TEXT] [--watch] [--scripts] [--live] [--awake]', 1, ([pid], v) => control('play.grant', {
    pid: positive(pid, 'PID', /^\d{1,10}$/u), title: v.title, watch: v.watch, scripts: v.scripts, live: v.live, awake: v.awake,
    minutes: v.minutes === undefined ? undefined : positive(v.minutes, '--minutes', /^\d+(?:\.\d+)?$/u)
}));
// Words may be left unquoted, because interrupting the AI should not fail on a missing quote.
define('tell', 'TEXT ...', [1, 200], words => control('play.tell', { text: words.join(' ') }));
define('stop', '', 0, () => control('play.stop'));
define('release', '', 0, () => control('play.release'));
define('look', '--wait', 0, (_, v) => {
    if (!v.wait) usage(t('look'));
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
    if (!matches.length) usage(t('unknown'));
    return {
        usage: 'node alice.cjs [--home PATH] COMMAND ...',
        service: t('help.service'),
        json: t('help.json'),
        modes: ['assistant', 'coach', 'player', 'commentator'],
        output: t('help.output'),
        commands: matches.map(([, item]) => item.usage)
    };
}

async function parseCommand(args, { stdin = process.stdin, env = process.env } = {}) {
    const usual = env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb');
    speakFor(usual);
    let parsed;
    try { parsed = parseArgs({ args, options, allowPositionals: true, tokens: true }); }
    catch { usage(t('badOption')); }
    const { values, positionals, tokens } = parsed;
    if (values.home) speakFor(values.home);
    const seen = new Set();
    for (const option of tokens.filter(token => token.kind === 'option')) {
        const { name, value } = option;
        if (name !== 'field' && seen.has(name)) usage(t('optionTwice', name));
        if (typeof value === 'string' && !value.trim()) usage(t('optionEmpty', name));
        seen.add(name);
    }
    if (positionals[0] === 'help') return { route: 'help', result: help(positionals.slice(1).join(' ')) };
    if (!positionals.length || values.help) {
        if (!values.help && [...seen].some(name => name !== 'home')) usage(t('noCommand'));
        const topic = commands.has(positionals[0]) ? positionals[0] : positionals.slice(0, 2).join(' ');
        return { route: 'help', result: help(topic) };
    }
    const first = positionals.shift();
    const name = commands.has(first) ? first : `${first} ${positionals.shift() || ''}`;
    const spec = commands.get(name);
    if (!spec) usage(t('unknownPart'));
    if (positionals.length < spec.min || positionals.length > spec.max || positionals.some(item => !item.trim())) {
        usage(t('form', spec.usage));
    }
    for (const flag of seen) {
        if (flag !== 'home' && !spec.flags.includes(flag)) usage(t('notTaken', name, flag));
    }
    const home = absolute(values.home || usual);
    const result = await spec.build(positionals, values, stdin);
    if (values.out && (result.route !== 'tool' || !['game_frame', 'look'].includes(result.name))) usage(t('outOnly'));
    return { ...result, home, out: values.out && absolute(values.out) };
}

function toolError(result) {
    const text = Array.isArray(result.content) && result.content.find(item => item?.type === 'text')?.text;
    let detail = result.structuredContent;
    if (!detail && text) {
        try { detail = JSON.parse(text); } catch { /* A tool may report a plain text error. */ }
    }
    const message = detail?.message || text;
    fail(detail?.code || 'TOOL_ERROR', typeof message === 'string' ? message.slice(0, 2048) : t('toolFailed'));
}

async function saveFrame(result, file) {
    const image = Array.isArray(result.content) && result.content.find(item => item?.type === 'image');
    if (typeof image?.data !== 'string' || !image.data || !['image/png', 'image/jpeg'].includes(image.mimeType)) {
        fail('INVALID_FRAME', t('noPicture'));
    }
    const bytes = Buffer.from(image.data, 'base64');
    const prefix = image.mimeType === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff';
    if (!bytes.subarray(0, 8).toString('hex').startsWith(prefix) || bytes.toString('base64') !== image.data) {
        fail('INVALID_FRAME', t('badPicture'));
    }
    try { await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
        if (error.code === 'EEXIST') fail('OUTPUT_EXISTS', t('outExists'));
        fail('OUTPUT_WRITE', t('outFailed'));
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
        if (error.code === 'MODULE_NOT_FOUND') fail('MISSING_CLIENT', t('missingClient'));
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
            if (error.code !== 'ENOENT') fail('OUTPUT_WRITE', t('outHidden'));
        });
        if (existing) fail('OUTPUT_EXISTS', t('outExists'));
    }
    const result = await mcp(home, 'tools/call', { name, arguments: args });
    if (!result || typeof result !== 'object') fail('INVALID_RESPONSE', t('badResult'));
    if (result.isError) toolError(result);
    if (name === 'game_frame') return out ? saveFrame(result, out) : result;
    if (name === 'look' && result.content?.length > 1) {
        // Only the picture goes to the file. Its text carries the user's words and must always be printed.
        const seen = JSON.parse(result.content[0].text);
        return out ? { ...seen, ...await saveFrame(result, out) } : { ...seen, note: [seen.note, t('pictureOut')].filter(Boolean).join('. ') };
    }
    return result.structuredContent ?? result;
}

if (require.main === module) {
    run(process.argv.slice(2)).then(result => {
        process.stdout.write(JSON.stringify(result ?? null) + '\n');
    }).catch(error => {
        const { code = 'CLI_ERROR', message = t('failed') } = error;
        process.stderr.write(JSON.stringify({ code, message }) + '\n');
        process.exitCode = ['USAGE', 'INPUT_FILE', 'INPUT_READ', 'INPUT_TOO_LARGE', 'INVALID_UTF8', 'INVALID_JSON'].includes(code) ? 2 : 1;
    });
}

module.exports = { parseCommand, run };

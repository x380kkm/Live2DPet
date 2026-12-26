'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

// The program lives in a bare context. It never receives an object of this thread, only text, so it has no
// way to files, network, timers or modules. This keeps an honest program within its limits.
const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } });

const { words } = workerData;
const fill = (text, ...values) => text.replace(/\{(\d)\}/gu, (_hole, index) => values[index]);

const bridge = vm.runInContext(`(() => {
    'use strict';
    const { parse, stringify } = JSON;
    const words = ${JSON.stringify(words)}, fill = ${fill};
    const waiting = new Map();
    let outbox = [];
    let count = 0;
    let over = false;
    const post = (name, args, id) => { outbox.push(stringify({ name, args, id })); };
    const call = (name, args) => new Promise((resolve, reject) => {
        waiting.set(++count, { resolve, reject });
        post(name, args, count);
    });
    const show = value => typeof value === 'string' ? value : stringify(value) ?? String(value);
    const scales = { k: 1e3, m: 1e6, g: 1e9, b: 1e9, t: 1e12, '万': 1e4, '亿': 1e8, '億': 1e8, '兆': 1e12 };
    // Colours arrive as one long text. A program asks for them by place, or for everything that has one colour.
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const worth = new Uint8Array(128);
    for (let i = 0; i < 64; i++) worth[letters.charCodeAt(i)] = i;
    function bytes(text) {
        const out = new Uint8Array(Math.floor(text.length * 3 / 4));
        for (let i = 0, j = 0; i < text.length; i += 4) {
            const four = worth[text.charCodeAt(i)] << 18 | worth[text.charCodeAt(i + 1)] << 12 | worth[text.charCodeAt(i + 2)] << 6 | worth[text.charCodeAt(i + 3)];
            out[j++] = four >> 16; out[j++] = four >> 8 & 255; out[j++] = four & 255;
        }
        return out;
    }
    function picture({ width, height, data, area }) {
        const colors = bytes(data);
        const inside = (value, most) => Math.max(0, Math.min(most - 1, Math.floor(value)));
        return Object.defineProperty({
            width, height,
            at(x, y) {
                const i = (inside((y - area.y) / area.h * height, height) * width + inside((x - area.x) / area.w * width, width)) * 3;
                return [colors[i], colors[i + 1], colors[i + 2]];
            },
            // What had the color in an earlier picture of the same place belongs to the background.
            blobs([r, g, b], tolerance = 40, still) {
                const like = (list, i) => Math.abs(list[i * 3] - r) <= tolerance && Math.abs(list[i * 3 + 1] - g) <= tolerance && Math.abs(list[i * 3 + 2] - b) <= tolerance;
                const near = i => like(colors, i) && !(still && like(still.colors, i));
                const seen = new Uint8Array(width * height), list = [];
                for (let start = 0; start < seen.length; start++) {
                    if (seen[start] || !near(start)) continue;
                    let left = width, right = 0, top = height, bottom = 0, n = 0, sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
                    const stack = [start];
                    seen[start] = 1;
                    while (stack.length) {
                        const at = stack.pop(), x = at % width, y = (at - x) / width;
                        n++; sx += x; sy += y; xx += x * x; yy += y * y; xy += x * y;
                        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
                        for (const next of [x > 0 && at - 1, x < width - 1 && at + 1, y > 0 && at - width, y < height - 1 && at + width]) {
                            if (next !== false && !seen[next] && near(next)) { seen[next] = 1; stack.push(next); }
                        }
                    }
                    list.push({ x: area.x + (sx / n + 0.5) / width * area.w, y: area.y + (sy / n + 0.5) / height * area.h, w: (right - left + 1) / width * area.w, h: (bottom - top + 1) / height * area.h, n,
                        // The direction of its long side. Both ends look alike, so it lies between -90 and 90 degrees.
                        angle: Math.atan2(2 * (xy - sx * sy / n), xx - sx * sx / n - (yy - sy * sy / n)) * 90 / Math.PI });
                }
                return list.sort((one, other) => other.n - one.n).slice(0, 50);
            }
        }, 'colors', { value: colors });
    }
    const calls = {
        keys: (...names) => call('hold', { keys: names.flat() }),
        mouse: ({ x, y, ...rest } = {}) => call('hold', { ...(x === undefined ? {} : { at: { x, y } }), ...rest }),
        raw: (method, params) => call('raw', { method, params }),
        shapes: () => call('shapes', {}),
        pixels: (area = { x: 0, y: 0, w: 1, h: 1 }, columns = 100) => call('pixels', { area, columns }).then(picture),
        now: () => Date.now(),
        shot: (name, area) => call('shot', { name: String(name ?? '').slice(0, 40), ...(area ? { area } : {}) }),
        look: () => call('look', {}),
        act: async steps => {
            const results = await call('act', { steps: [steps].flat() });
            return Array.isArray(steps) ? results : results[0];
        },
        say: line => call('say', typeof line === 'string' ? { text: line } : line),
        sleep: ms => call('sleep', { ms: Number(ms) }),
        table: input => call('table', typeof input === 'string' ? { name: input } : input),
        calc: formula => call('calc', { formula: String(formula) }),
        until: (formula, seconds = 60) => call('until', { formula: String(formula), seconds: Number(seconds) }),
        log: (...parts) => post('log', { text: parts.map(show).join(' ').slice(0, 200) }),
        number: text => {
            const [, digits, scale] = /(-?(?:\\d[\\d,]*(?:\\.\\d+)?|(?<![\\p{L}\\d])\\.\\d+))\\s*([kmgt万亿億兆](?![a-z])|(?<=\\d)b(?![\\p{L}\\d]))?/iu.exec(String(text).normalize('NFKC')) ?? [];
            return digits === undefined ? NaN : Number(digits.replaceAll(',', '')) * (scales[scale?.toLowerCase()] ?? 1);
        }
    };
    // Programs with a name are the tools of the others. They get their own data and may give back anything.
    const library = new Map();
    calls.run = async (name, input = {}) => {
        const tool = library.get(String(name));
        if (!tool) throw new Error(fill(words.unknown, name, [...library.keys()].join(', ') || words.none));
        try { return await tool(parse(stringify(input))); }
        catch (error) {
            if (error?.inside === name) throw error;
            const line = /tool\\.js:(\\d+)/.exec(error?.stack)?.[1], reason = String(error?.message ?? error).slice(0, 240);
            throw Object.assign(new Error(line ? fill(words.insideLine, name, line, reason) : fill(words.inside, name, reason)), { inside: name });
        }
    };
    for (const [name, value] of Object.entries(calls)) Object.defineProperty(globalThis, name, { value, enumerable: true });
    Object.defineProperty(globalThis, 'console', { value: { log: calls.log, warn: calls.log, error: calls.log } });
    const where = error => Number(/script\\.js:(\\d+)/.exec(error?.stack)?.[1]) || undefined;
    return {
        learn(name, tool) { library.set(name, tool); },
        run(program, input) {
            program(parse(input)).then(value => { over = true; post('done', value === undefined ? {} : { value: show(value).slice(0, 1000) }); }, this.fail);
        },
        fail(error) {
            over = true;
            post('failed', { line: where(error), error: String(error?.message ?? error).slice(0, 300) });
        },
        take() {
            // Nothing is under way that could ever continue the program.
            if (!over && !outbox.length && !waiting.size) { over = true; post('failed', { error: words.endless }); }
            const lines = outbox.join('\\n');
            outbox = [];
            return lines;
        },
        deliver(text) {
            const { id, value, error } = parse(text);
            const { resolve, reject } = waiting.get(id);
            waiting.delete(id);
            if (error === undefined) resolve(value);
            else reject(new Error(error));
        }
    };
})()`, context);

// Runs after everything that the last message set in motion.
const pump = () => setImmediate(() => {
    const lines = bridge.take();
    if (lines) parentPort.postMessage(lines);
});

// A call that the program did not wait for can fail as well, and its reason is worth knowing.
process.on('unhandledRejection', error => {
    bridge.fail(error);
    pump();
});

parentPort.on('message', text => {
    if (text === 'ping') return parentPort.postMessage('pong');
    bridge.deliver(text);
    pump();
});

// `args` is a name of its own for every program. The inner block lets a program use the same name for something else.
const compile = (code, filename) => new vm.Script(`(async args => { 'use strict'; {\n${code}\n} })`, { filename, lineOffset: -1 }).runInContext(context);

for (const [name, code] of Object.entries(workerData.tools)) {
    let tool;
    try { tool = compile(code, 'tool.js'); }
    catch { tool = vm.runInContext(`async () => { throw new Error(${JSON.stringify(words.repair)}); }`, context); }
    bridge.learn(name, tool);
}

try {
    const program = compile(workerData.code, 'script.js');
    bridge.run(program, workerData.args);
    pump();
} catch (error) {
    const line = Number(/script\.js:(\d+)/.exec(error.stack)?.[1]) || undefined;
    parentPort.postMessage(JSON.stringify({ name: 'failed', args: { line, error: fill(words.syntax, String(error.message).slice(0, 200)) } }));
}

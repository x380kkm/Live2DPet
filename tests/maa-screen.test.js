'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');
const { createHands } = require('../adapters/maa');
const { fail } = require('../adapters/maa/engine');

// 供其他 maa 测试使用的假屏幕. 单独运行这个文件时只检查假屏幕本身.
const WIDE = 640, HIGH = 360;
const window = { pid: 7, title: '测试' };

/**
 * 一块假屏幕, 不开窗口, 也不用 MaaFramework. 每个字画成由字码决定的点阵, 所以不同的字看起来不同.
 * 元素为 { text, x, y, w, h, fill, clear, move }. clear 是背景透出的比例, move 按毫秒给出位移.
 */
function fakeScreen(elements, { animated = false } = {}) {
    const screen = { elements, animated, alive: true, sent: [], refuse: new Set(), reads: 0, delay: 0 };
    const shown = new Map();
    const begin = performance.now();

    function paint() {
        const t = performance.now() - begin;
        const data = Buffer.alloc(WIDE * HIGH * 3);
        for (let y = 0; y < HIGH; y++) for (let x = 0; x < WIDE; x++) {
            // 上半部分是移动的条纹, 其余是纯色.
            const band = screen.animated && y < HIGH / 2 ? Math.floor((x + y + t * 0.2) / 20) % 3 * 40 : 0;
            data.set([30 + band, 36 + band / 2, 48], (y * WIDE + x) * 3);
        }
        const texts = [];
        for (const { text = '', x, y, w, h, fill = [60, 100, 150], clear = 0, move, mark } of screen.elements) {
            const shift = move?.(t) ?? { x: 0, y: 0 };
            const left = Math.round(x + shift.x), top = Math.round(y + shift.y);
            const put = (px, py, color) => {
                const at = (py * WIDE + px) * 3;
                for (let c = 0; c < 3; c++) data[at + c] = data[at + c] * clear + color[c] * (1 - clear);
            };
            for (let py = top; py < top + h; py++) for (let px = left; px < left + w; px++) put(px, py, fill);
            const start = left + Math.floor((w - text.length * 12) / 2), line = top + Math.floor((h - 14) / 2);
            [...text].forEach((char, index) => {
                let bits = Math.imul(char.codePointAt(0), 2654435761) >>> 0;
                for (let i = 0; i < 30; i++, bits = bits >>> 1 | (bits & 1) << 31) if (bits & 1) {
                    const px = start + index * 12 + i % 5 * 2, py = line + Math.floor(i / 5) * 2;
                    for (let q = 0; q < 4; q++) put(px + (q & 1), py + (q >> 1), [250, 250, 250]);
                }
            });
            for (let i = 0; mark && i < 100; i++) {
                if (Math.imul(i + 1, mark) >>> 3 & 1) put(left + 4 + i % 10 * 2, top + 4 + Math.floor(i / 10) * 2, [250, 220, 90]);
            }
            if (text) texts.push({ text, x: start, y: line, w: text.length * 12, h: 14, score: 0.99 });
        }
        return { data, texts };
    }
    const load = png => sharp(png).raw().toBuffer({ resolveWithObject: true });
    const draw = data => sharp(data, { raw: { width: WIDE, height: HIGH, channels: 3 } });

    // 与 MaaFramework 相同的归一化相关系数. 先取少量点粗筛, 再对靠前的位置细算.
    async function match(image, patch) {
        const [a, b] = await Promise.all([load(image), load(patch)]);
        const { width, height } = b.info;
        function scorer(step) {
            const spots = [], mean = [0, 0, 0];
            for (let y = 0; y < height; y += step) for (let x = y % 2; x < width; x += step) spots.push([y, x, 0], [y, x, 1], [y, x, 2]);
            const count = spots.length / 3;
            for (const [y, x, c] of spots) mean[c] += b.data[(y * width + x) * 3 + c] / count;
            const wanted = Float64Array.from(spots, ([y, x, c]) => b.data[(y * width + x) * 3 + c] - mean[c]);
            const offsets = Int32Array.from(spots, ([y, x, c]) => (y * a.info.width + x) * 3 + c);
            const energy = wanted.reduce((sum, v) => sum + v * v, 0);
            return (left, top) => {
                const base = (top * a.info.width + left) * 3;
                let red = 0, green = 0, blue = 0, squares = 0, cross = 0;
                for (let i = 0; i < offsets.length; i += 3) {
                    const r = a.data[base + offsets[i]], g = a.data[base + offsets[i + 1]], b = a.data[base + offsets[i + 2]];
                    red += r; green += g; blue += b;
                    squares += r * r + g * g + b * b;
                    cross += r * wanted[i] + g * wanted[i + 1] + b * wanted[i + 2];
                }
                const spread = squares - (red * red + green * green + blue * blue) / count;
                return spread < 1 ? 0 : cross / Math.sqrt(energy * spread);
            };
        }
        const rough = scorer(Math.max(2, Math.floor(Math.sqrt(width * height / 90)))), exact = scorer(2);
        const all = [];
        for (let y = 0; y + height <= a.info.height; y++) for (let x = 0; x + width <= a.info.width; x++) {
            const score = rough(x, y);
            if (score >= 0.5) all.push({ x, y, w: width, h: height, score });
        }
        const kept = [];
        for (const item of all.sort((p, q) => q.score - p.score).slice(0, 300).map(item => ({ ...item, score: exact(item.x, item.y) }))
            .sort((p, q) => q.score - p.score)) {
            const apart = other => Math.abs(other.x - item.x) > item.w * 0.8 || Math.abs(other.y - item.y) > item.h * 0.8;
            if (item.score >= 0.5 && kept.every(apart)) kept.push(item);
        }
        return kept;
    }
    async function shoot() {
        if (!screen.alive) throw fail('WINDOW_GONE', '目标窗口已经关闭');
        const { data, texts } = paint();
        const at = performance.now();
        const png = await draw(data).png({ compressionLevel: 1 }).toBuffer();
        shown.set(png, texts);
        return { png, at, data };
    }
    const put = name => async (...args) => {
        screen.sent.push([name, ...args]);
        await wait(screen.delay);
        return !screen.refuse.has(name) && screen.alive;
    };
    screen.engine = {
        alive: () => screen.alive,
        pressMs: 25,
        capture: async () => ({ ...await shoot(), client: { width: 1920, height: 1080 } }),
        // 裁出来的小图不是整张画面, 按没有认出文字处理.
        read: async png => { screen.reads++; return structuredClone(shown.get(png) ?? []); },
        match,
        async track(patch, { x, y, w, h }) {
            const { data, at } = await shoot();
            const area = await draw(data).extract({ left: x, top: y, width: w, height: h }).png().toBuffer();
            return { at, found: (await match(area, patch)).map(item => ({ ...item, x: item.x + x, y: item.y + y })) };
        },
        down: put('down'), move: put('move'), up: put('up'), scroll: put('scroll'), keyDown: put('keyDown'), keyUp: put('keyUp'), type: put('type'),
        close: async () => { screen.closed = true; }
    };
    return screen;
}

async function connect(t, elements, options) {
    const screen = fakeScreen(elements, options);
    const hands = await createHands({ window }, { find: async wanted => ({ ...wanted, handle: '1' }), open: async () => screen.engine });
    t.after(() => hands.close());
    return { screen, hands };
}

const button = (text, x, y, extra = {}) => ({ text, x, y, w: 100, h: 32, ...extra });
const numbered = (seen, text) => seen.items.find(item => item.text === text)?.n;
const middle = box => ({ x: (box.x + box.w / 2) * WIDE, y: (box.y + box.h / 2) * HIGH });
function near(result, x, y, limit = 3) {
    assert.equal(result.status, 'found');
    const at = middle(result.box);
    assert.ok(Math.hypot(at.x - x, at.y - y) <= limit, `found at ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, expected ${x}, ${y}`);
}

module.exports = { WIDE, HIGH, window, fakeScreen, connect, button, numbered, middle, near };

if (require.main === module) {
    test('the simulated screen reads its texts and finds a patch where it was drawn', async () => {
        const { engine } = fakeScreen([button('开始', 380, 60), button('背包', 60, 240)]);
        const { png } = await engine.capture();
        assert.deepEqual((await engine.read(png)).map(item => item.text), ['开始', '背包']);
        const patch = await sharp(png).extract({ left: 70, top: 245, width: 80, height: 22 }).png().toBuffer();
        const [best, ...rest] = await engine.match(png, patch);
        assert.deepEqual([best.x, best.y, Math.round(best.score * 100)], [70, 245, 100]);
        assert.ok(rest.every(item => item.score < 0.9));
    });
}

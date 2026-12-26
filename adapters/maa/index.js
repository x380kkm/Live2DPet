'use strict';

const sharp = require('sharp');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { openEngine, fail } = require('./engine');
const { listWindows, findWindow } = require('./windows');
const { createInput } = require('./input');
const { locate: search, plain } = require('./locate');
const { decode, clip, toPixels, toUnits, hasShape, countChanged } = require('./picture');
const { t } = require('../../i18n');

const KEPT_FRAMES = 16;
const MIN_TEXT_SCORE = 0.6;
// 刚认过字的画面在这段时间内可以直接用来找目标, 找到后仍会在新画面里核对.
const RECENT_MS = 500;
// 找这么久还没有结果就算找不到.
const PATIENCE_MS = 4000;
const MAX_PATIENCE_MS = 12_000;

const isBox = box => box && [box.x, box.y, box.w, box.h].every(Number.isFinite) && box.w > 0 && box.h > 0 &&
    box.x >= 0 && box.y >= 0 && box.x + box.w <= 1.001 && box.y + box.h <= 1.001;

const isBlank = picture => !hasShape(picture, { x: 0, y: 0, w: picture.width, h: picture.height });
const holds = (box, point) => point?.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;

// 叫停后立即返回, 不等已经交给框架的那一步.
function orStop(signal, start) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        start().then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
}

// 按从上到下, 从左到右的阅读顺序排列. 同一行的文字高低会差几个像素.
function inReadingOrder(items) {
    const rows = [];
    for (const item of items.toSorted((a, b) => a.y + a.h / 2 - b.y - b.h / 2)) {
        const row = rows.at(-1);
        if (row && item.y + item.h / 2 < row[0].y + row[0].h) row.push(item);
        else rows.push([item]);
    }
    return rows.flatMap(row => row.sort((a, b) => a.x - b.x));
}

function readable(found) {
    return inReadingOrder(found.filter(item => item.score >= MIN_TEXT_SCORE && item.text.trim())
        .map(item => ({ ...item, text: item.text.trim() })));
}

async function createHands({ window, signal, awake } = {}, { find = findWindow, open = openEngine } = {}) {
    signal?.throwIfAborted();
    const { handle } = await find(window, signal);
    signal?.throwIfAborted();
    const engine = await open({ handle, awake });
    const input = createInput(engine);
    const lifetime = new AbortController();
    const frames = new Map();
    const session = randomBytes(3).toString('hex');
    let count = 0;
    let latest;
    // 最近一次找到的目标. 它在移动时, 位置只在很短的时间内有效.
    let aim;

    // 电脑忙时认一次字可能要几秒. 找目标的耐心随之放宽, 否则只看过一眼就会当成找不到.
    let readMs = 0;
    async function timed(work) {
        const start = performance.now();
        const result = await work;
        readMs = performance.now() - start;
        return result;
    }

    const active = given => given ? AbortSignal.any([lifetime.signal, given]) : lifetime.signal;

    async function capture(current, willRead = false) {
        const { png, at, client } = await orStop(current, engine.capture);
        let reading;
        const read = () => reading ??= timed(engine.read(png, willRead ? current : undefined)).then(found => {
            picture.wasRead = true;
            return readable(found);
        }).catch(error => {
            reading = undefined;
            throw error;
        });
        const picture = { png, at, client, read, wasRead: false };
        // 认字和解码互不依赖, 可以同时进行.
        if (willRead) read().catch(() => {});
        Object.assign(picture, await decode(png));
        current.throwIfAborted();
        return latest = picture;
    }

    // 只看一处时放大, 看清小的东西.
    async function closeUp({ png, width, height }, { x, y, w, h }) {
        const place = { left: Math.floor(x * width), top: Math.floor(y * height), width: Math.max(1, Math.floor(w * width)), height: Math.max(1, Math.floor(h * height)) };
        return sharp(png).extract(place).resize({ width: Math.min(1200, place.width * 24) }).png().toBuffer();
    }

    async function view({ signal: given, area } = {}) {
        const current = active(given);
        const picture = await capture(current, true);
        const items = await orStop(current, picture.read);
        const frame = `${session}-${++count}`;
        frames.set(frame, picture);
        if (frames.size > KEPT_FRAMES) frames.delete(frames.keys().next().value);
        return {
            frame, width: picture.width, height: picture.height, image: area ? await closeUp(picture, area) : picture.png,
            items: items.map((item, index) => ({ n: index + 1, text: item.text, box: toUnits(item, picture) }))
        };
    }

    async function goal({ frame, n, box, text }) {
        if (typeof text === 'string') return { text };
        if (n === undefined && !isBox(box)) throw new Error(t('hands.badTarget'));
        const past = frames.get(frame);
        if (!past) return null;
        if (n === undefined) return { past, box: clip(toPixels(box, past), past), text: '' };
        const item = (await past.read())[n - 1];
        return item ? { past, box: item, text: plain(item.text) } : null;
    }

    async function locate(target, { signal: given } = {}) {
        const current = active(given);
        current.throwIfAborted();
        const wanted = await goal(target ?? {});
        if (!wanted) return { status: 'missing' };
        const recent = latest.wasRead && performance.now() - latest.at < RECENT_MS ? latest : undefined;
        const step = name => (...args) => orStop(current, () => engine[name](...args));
        const tools = {
            read: step('read'), match: step('match'), track: step('track'), capture: () => capture(current),
            pressMs: engine.pressMs, deadline: performance.now() + Math.min(MAX_PATIENCE_MS, Math.max(PATIENCE_MS, readMs * 4))
        };
        const { status, box, boxes, size, until } = await orStop(current, () => search(tools, wanted, recent));
        if (status === 'found') {
            aim = { box: toUnits(box, size), until };
            return { status, box: { ...aim.box } };
        }
        return status === 'ambiguous' ? { status, boxes: boxes.map(item => toUnits(item, size)) } : { status };
    }

    // 区域内的动画也算变化, 所以区域应尽量贴近目标.
    async function changed(region, since, { signal: given } = {}) {
        const past = frames.get(since);
        if (!past) throw fail('FRAME_GONE', t('hands.oldFrame'));
        const now = await capture(active(given));
        if (past.width !== now.width || past.height !== now.height) return true;
        const area = clip(toPixels(region, now), now);
        // 小区域按比例算, 大区域里冒出一个小提示也要算.
        return countChanged(past, now, area) >= Math.min(area.w * area.h * 0.02, 400);
    }

    async function perform(action, { signal: given } = {}) {
        const late = aim && holds(aim.box, action?.at) && performance.now() + engine.pressMs > aim.until;
        if (late) throw fail('NOT_SENT', t('hands.moving'));
        return input.perform(action, { signal: active(given), client: latest.client });
    }

    // 一小块画面的颜色, 宽度不超过 columns.
    async function pixels(area, columns) {
        const now = await capture(active()), box = clip(toPixels(area, now), now);
        const place = { left: Math.floor(box.x), top: Math.floor(box.y), width: Math.max(1, Math.floor(box.w)), height: Math.max(1, Math.floor(box.h)) };
        const { data, info } = await sharp(now.png).extract(place).resize({ width: Math.min(place.width, columns) }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        return { width: info.width, height: info.height, data };
    }

    async function close() {
        if (lifetime.signal.aborted) return;
        lifetime.abort(new Error(t('hands.closed')));
        await input.release();
        await engine.close();
        frames.clear();
    }

    try {
        for (let left = 3; isBlank(await capture(active(signal))); left--) {
            if (!left) throw fail('NO_PICTURE', t('hands.empty'));
            await wait(300, undefined, { signal });
        }
    } catch (error) {
        await close();
        throw error;
    }
    const hold = (state, { signal: given } = {}) => input.hold(state, { signal: active(given), client: latest.client });
    return { view, locate, perform, hold, pixels, changed, release: input.release, close };
}

module.exports = { createHands, listWindows };

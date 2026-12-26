'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { fail } = require('../maa/engine');
const { keyCode, keyName } = require('../maa/keys');
const { along, routeOf, isPoint } = require('../route');
const { connectPage } = require('./page');
const { t } = require('../../i18n');

const BUTTONS = { left: 1, right: 2, middle: 4 };
// 别的方法拼不出来的动作可以自己发, 但只限输入.
const RAW = /^Input\.(?:dispatch(?:Mouse|Key|Touch|Drag)Event|insertText|imeSetComposition|synthesize(?:Pinch|Scroll|Tap)Gesture|emulateTouchFromMouseEvent)$/;
const MOVE_EVERY_MS = 30;
// 真的键盘按住不放时, 最后按下的那个键会一直重复.
const REPEAT_AFTER_MS = 400;
const REPEAT_EVERY_MS = 40;
const LONGEST_BURST = 4;
const NAMES = { 8: 'Backspace', 9: 'Tab', 13: 'Enter', 27: 'Escape', 32: ' ', 33: 'PageUp', 34: 'PageDown', 35: 'End', 36: 'Home',
    37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 45: 'Insert', 46: 'Delete' };
const SIGNS = { 186: [';', 'Semicolon'], 187: ['=', 'Equal'], 188: [',', 'Comma'], 189: ['-', 'Minus'], 190: ['.', 'Period'], 191: ['/', 'Slash'], 192: ['`', 'Backquote'],
    219: ['[', 'BracketLeft'], 220: ['\\', 'Backslash'], 221: [']', 'BracketRight'], 222: ["'", 'Quote'] };
// 网页收得到修饰键, 发给后台窗口的消息做不到.
const MODIFIERS = { shift: { code: 16, key: 'Shift', bit: 8 }, ctrl: { code: 17, key: 'Control', bit: 2 }, alt: { code: 18, key: 'Alt', bit: 1 } };
const modifierOf = code => Object.values(MODIFIERS).find(item => item.code === code);
// 网页大多看按键的名字, 只给键码它们认不出来.
function naming(code) {
    if (modifierOf(code)) return { key: modifierOf(code).key, code: `${modifierOf(code).key}Left` };
    if (SIGNS[code]) return { key: SIGNS[code][0], code: SIGNS[code][1], text: SIGNS[code][0] };
    if (code >= 112) return { key: `F${code - 111}`, code: `F${code - 111}` };
    const key = NAMES[code] ?? String.fromCharCode(code).toLowerCase();
    if (NAMES[code] && key !== ' ' && key !== 'Enter') return { key, code: key };
    return { key, code: { ' ': 'Space', Enter: 'Enter' }[key] ?? (/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`), text: key === 'Enter' ? '\r' : key };
}
const notSent = (message, reason) => fail('NOT_SENT', message, reason ? { reason } : {});

/**
 * 操作浏览器里的一个网页. 文字直接取自页面, 不需要认字. 用画布绘制的游戏没有这些文字, 不适用.
 * 浏览器可以在另一台机器上, 也可以没有窗口. 网络来回一次可能要几百毫秒, 所以一次操作的消息连续发出, 只等最后的回执.
 */
function pageHands(page) {
    // 正按着的鼠标键.
    let held;
    const loose = new Map();
    let pointer = { x: 0.5, y: 0.5 };
    const keys = new Set();
    let repeating;
    let round = 0;
    // 连点时已经发出, 还没有回执的点击.
    let flying = [];
    let over = false;
    const modifiers = () => [...keys].reduce((bits, code) => bits | (modifierOf(code)?.bit ?? 0), 0);
    function mouse(type, { x, y }, extra = {}) {
        const send = () => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra, ...(modifiers() ? { modifiers: modifiers() } : {}) });
        const data = page.dragging?.();
        if (!data || type === 'mousePressed') return send();
        const drag = kind => page.send('Input.dispatchDragEvent', { type: kind, x, y, data });
        if (type === 'mouseMoved') {
            const kind = over ? 'dragOver' : 'dragEnter';
            over = true;
            return drag(kind);
        }
        over = false;
        page.dropped();
        return Promise.all([drag('dragOver'), drag('drop'), send()]);
    }
    const spot = ({ x, y }) => ({ x: Math.min(page.size.width - 1, Math.round(x * page.size.width)), y: Math.min(page.size.height - 1, Math.round(y * page.size.height)) });
    function codesOf(names) {
        return names.map(name => {
            const code = MODIFIERS[keyName(name)]?.code ?? keyCode(name);
            if (code === undefined) throw notSent(t('hands.badKey', name));
            return code;
        });
    }
    // 让按着的键正好是这些.
    function press(codes) {
        const wanted = new Set(codes), jobs = [];
        for (const code of [...keys]) if (!wanted.has(code)) { keys.delete(code); jobs.push(key('keyUp', code)); }
        for (const code of wanted) if (!keys.has(code)) {
            keys.add(code);
            jobs.push(key('keyDown', code));
            clearTimeout(repeating);
            const again = () => {
                if (!keys.has(code)) return;
                key('keyDown', code, { autoRepeat: true }).catch(() => {});
                repeating = setTimeout(again, REPEAT_EVERY_MS);
            };
            repeating = setTimeout(again, REPEAT_AFTER_MS);
        }
        if (!keys.size) clearTimeout(repeating);
        return jobs;
    }
    function key(type, code, extra = {}) {
        const { text: plain, ...names } = naming(code), bits = modifiers(), shifted = bits & MODIFIERS.shift.bit && /^[a-z]$/.test(plain ?? '');
        // 和 ctrl 或 alt 一起按时是快捷键, 不打出字来.
        const text = bits & (MODIFIERS.ctrl.bit | MODIFIERS.alt.bit) ? undefined : shifted ? plain.toUpperCase() : plain;
        return page.send('Input.dispatchKeyEvent', { type: type === 'keyDown' && !text ? 'rawKeyDown' : type, windowsVirtualKeyCode: code, ...names, ...(shifted ? { key: plain.toUpperCase() } : {}),
            ...(type === 'keyDown' && text ? { text } : {}), ...(bits ? { modifiers: bits } : {}), ...extra });
    }

    async function landed(jobs) {
        try { await Promise.all(jobs); }
        catch (error) {
            // 浏览器自己的报错没有 code, 不往外传.
            const said = error.code ? error.message : '';
            if (error.delivered) throw fail('UNKNOWN', said);
            throw page.alive() ? notSent(said) : notSent(t('web.closed'), 'window_gone');
        }
    }
    async function perform({ do: kind, at, to, path, by, ms, key: name, text, burst, button = 'left', replace, answer } = {}, { signal } = {}) {
        if (signal?.aborted) throw notSent(t('hands.stopped'));
        if (!page.alive()) throw notSent(t('web.closed'), 'window_gone');
        if (answer !== undefined) page.answering?.(answer);
        const { height } = page.size;
        const point = spot;
        const mine = round;
        const pressed = (count = 1) => mouse('mousePressed', point(at), { button, buttons: BUTTONS[button], clickCount: count });
        const lift = (place = at, count = 1) => mouse('mouseReleased', point(place), { button, clickCount: count });
        const click = () => [mouse('mouseMoved', point(at)), pressed(), lift()];

        if ((['click', 'double', 'hover', 'scroll', 'swipe'].includes(kind) && !isPoint(at)) || !BUTTONS[button]) throw notSent(t('hands.badAction'));
        if (kind === 'click' && ms) {
            held = button;
            const jobs = [mouse('mouseMoved', point(at)), pressed()];
            await wait(ms, undefined, { signal }).catch(() => {});
            if (held) { held = undefined; jobs.push(lift()); }
            await landed(jobs);
            if (signal?.aborted || round !== mine) throw fail('UNKNOWN', t('hands.halfway'));
        } else if (kind === 'click') {
            // 先问这里是什么, 点击之后页面可能就变了.
            const place = burst ? undefined : page.read?.('at', at).catch(() => undefined);
            const job = Promise.all(click());
            job.catch(() => {});
            flying.push(job);
            if (burst && flying.length < LONGEST_BURST) return { sent: true };
            // 后面还有连点时只等最早的一次, 否则等全部.
            const due = burst ? [flying.shift()] : flying.splice(0);
            try { await landed(due); }
            catch (error) {
                // 这一串已经作废, 不能连累之后的点击.
                flying = [];
                throw error;
            }
            const text = await place, writing = burst ? false : await page.read?.('writing', at).catch(() => false);
            if (writing) return { sent: true, on: t('web.field'), writing };
            return { sent: true, ...(text === undefined ? {} : { on: text === null ? t('web.empty') : text || t('web.wordless') }) };
        } else if (kind === 'double') await landed([...click(), pressed(2), lift(at, 2)]);
        else if (kind === 'hover') await landed([mouse('mouseMoved', point(at))]);
        else if (kind === 'scroll' && Number.isFinite(by)) await landed([mouse('mouseWheel', point(at), { deltaX: 0, deltaY: Math.round(by * height * 0.8) })]);
        else if (kind === 'swipe' && routeOf({ at, to, path })) {
            const route = routeOf({ at, to, path }), started = performance.now();
            held = button;
            const jobs = [mouse('mouseMoved', point(at)), pressed()];
            for (let share = 0; share < 1 && round === mine && !signal?.aborted;) {
                await wait(MOVE_EVERY_MS);
                share = Math.min(1, (performance.now() - started) / (ms ?? 300));
                if (round === mine) jobs.push(mouse('mouseMoved', point(along(route, share)), { button, buttons: BUTTONS[button] }));
            }
            const stopped = round !== mine || signal?.aborted;
            if (held) { held = undefined; jobs.push(lift(stopped ? at : route.at(-1))); }
            await landed(jobs);
            if (stopped) throw fail('UNKNOWN', t('hands.halfway'));
        } else if (kind === 'key' && keyName(name) === 'f5') {
            // 浏览器自己的快捷键不经过网页, 要另外告诉它.
            await landed([page.send('Page.reload')]);
        } else if (kind === 'key') {
            const jobs = press(codesOf(String(name).length > 1 ? String(name).split('+') : [name]));
            if (ms) await wait(ms, undefined, { signal }).catch(() => {});
            // 已经被 release 松开的不再松一次.
            jobs.push(...press([]));
            await landed(jobs);
            if (signal?.aborted || round !== mine) throw fail('UNKNOWN', t('hands.halfway'));
        } else if (kind === 'type' && typeof text === 'string' && text) {
            // 选中已有的文字, 打出的第一个字会替换它.
            if (replace) await landed([page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', commands: ['selectAll'] }), page.send('Input.dispatchKeyEvent', { type: 'keyUp' })]);
            // 能从键盘上敲出来的逐个敲, 有的网页只认按键.
            const typed = [...text].flatMap(char => /[ -~]/.test(char) ? ['keyDown', 'keyUp'].map(type => page.send('Input.dispatchKeyEvent', { type, key: char, windowsVirtualKeyCode: keyCode(char) ?? 0, ...(type === 'keyDown' ? { text: char } : {}) })) : [page.send('Input.insertText', { text: char })]);
            await landed(typed);
        }
        else throw notSent(t('hands.badAction'));
        return { sent: true };
    }

    return {
        perform,
        // 从现在起按着这些键, 指针在这里, 按下或松开. 没有写到的保持原样. 不核对结果, 给一秒要改很多次的操作用.
        async hold({ keys: names, at, by, down, button = 'left' }, { signal } = {}) {
            if (signal?.aborted) throw notSent(t('hands.stopped'));
            if (!page.alive()) throw notSent(t('web.closed'), 'window_gone');
            if (at && !isPoint(at)) throw notSent(t('hands.badAction'));
            if (by) throw notSent(t('web.noTurn'));
            const jobs = names ? press(codesOf(names)) : [];
            if (at) {
                pointer = at;
                jobs.push(mouse('mouseMoved', spot(at), held ? { button: held, buttons: BUTTONS[held] } : {}));
            }
            if (down === true && !held) {
                held = button;
                jobs.push(mouse('mousePressed', spot(pointer), { button, buttons: BUTTONS[button], clickCount: 1 }));
            } else if (down === false && held) {
                jobs.push(mouse('mouseReleased', spot(pointer), { button: held, clickCount: 1 }));
                held = undefined;
            }
            await landed(jobs);
        },
        // 直接发浏览器的输入消息, 坐标是网页像素. 按下的记着怎么松开, 免得脚本结束后还按着.
        async raw(method, params, { signal } = {}) {
            if (signal?.aborted) throw notSent(t('hands.stopped'));
            if (!RAW.test(method)) throw notSent(t('web.onlyInput'));
            const { type, button: used, code, key: letter } = params, name = `${method} ${used ?? code ?? letter ?? ''}`;
            const undo = { mousePressed: 'mouseReleased', keyDown: 'keyUp', rawKeyDown: 'keyUp', touchStart: 'touchCancel' }[type];
            if (undo) loose.set(name, { ...params, type: undo, ...(undo === 'touchCancel' ? { touchPoints: [] } : {}), text: undefined });
            if (['mouseReleased', 'keyUp', 'touchEnd', 'touchCancel'].includes(type)) loose.delete(name);
            await landed([page.send(method, params)]);
        },
        shapes: () => page.read('shapes'),
        pixels: page.pixels,
        // 截图比文字大得多, 只在需要时才取.
        async view({ picture, area, wide } = {}) {
            const [seen, image] = await Promise.all([page.read('view'), picture ? page.photo({ area, wide }) : undefined]);
            return { ...seen, image };
        },
        notices: page.notices,
        locate: target => page.read('locate', target ?? {}),
        async changed(region, since) {
            const result = await page.read('changed', region, since);
            if (result === null) throw fail('FRAME_GONE', t('hands.oldFrame'));
            return result;
        },
        async release() {
            round++;
            const jobs = press([]);
            if (held) jobs.push(mouse('mouseReleased', { x: 0, y: 0 }, { button: held, clickCount: 1 }));
            held = undefined;
            for (const [name, params] of loose) jobs.push(page.send(name.split(' ')[0], params));
            loose.clear();
            await Promise.allSettled(jobs);
        },
        async close() { page.close(); }
    };
}

// 供主循环使用的一组方法, 只用浏览器里的第一个网页. 页面没有进程号, 由调用方给一个编号.
function webHands({ endpoint, pid = 1 }) {
    return {
        async listWindows() {
            const page = await connectPage(endpoint);
            // 网页的标题常常会变, 例如写着游戏里的日期. 地址才说明是哪个游戏.
            try { return [{ pid, title: await page.title(), site: await page.address(), ...page.size }]; }
            finally { page.close(); }
        },
        createHands: async () => pageHands(await connectPage(endpoint))
    };
}

module.exports = { webHands, pageHands };

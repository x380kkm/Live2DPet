'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { fail } = require('./engine');
const { keyCode } = require('./keys');
const { along, routeOf, isPoint } = require('../route');
const { t } = require('../../i18n');

const HOLD_MS = 50;
const DOUBLE_GAP_MS = 70;
// 滚轮只能一格一格地滚, 五格算一屏. 有的游戏一帧只认一格.
const NOTCHES = 5;
const NOTCH_EVERY_MS = 30;
// 消息里的坐标只有 16 位.
const FARTHEST = 32_767;
const MOVE_EVERY_MS = 15;
const CONTACTS = { left: 0, right: 1, middle: 2 };

const pixel = ({ x, y }, { width, height }) => [Math.min(width - 1, Math.floor(x * width)), Math.min(height - 1, Math.floor(y * height))];
const notSent = (message, reason) => fail('NOT_SENT', message, reason ? { reason } : {});

function codesOf(names) {
    return names.map(name => {
        const code = keyCode(name);
        if (code === undefined) throw notSent(t('hands.badKey', name));
        return code;
    });
}

// 动手前检查参数, 不合格的动作一步也不发.
function parse(action) {
    const { do: kind, at, by, ms, key, text, button = 'left', replace } = action ?? {};
    if (!Object.hasOwn(CONTACTS, button)) throw notSent(t('hands.badAction'));
    if (replace) throw notSent(t('hands.noReplace'));
    const timed = ms === undefined || (ms >= 0 && ms <= 15_000);
    if (['click', 'double', 'hover'].includes(kind) && timed && isPoint(at)) return { kind, at, ms, button };
    if (kind === 'scroll' && by && Number.isFinite(by) && isPoint(at)) return { kind, at, notches: Math.sign(by) * Math.max(1, Math.round(Math.abs(by) * NOTCHES)) };
    if (kind === 'swipe' && timed && routeOf(action)) return { kind, at, route: routeOf(action), ms: ms ?? 300, button };
    if (kind === 'key' && timed && typeof key === 'string') return { kind, codes: codesOf(key.length > 1 ? key.split('+') : [key]), ms: ms ?? HOLD_MS };
    if (kind === 'key') {
        throw notSent(t('hands.badAction'));
    }
    if (kind === 'type' && typeof text === 'string' && text && text.length <= 500) {
        if (/[\0-\x1f\x7f]/u.test(text)) throw notSent(t('hands.noBreaks'));
        return { kind, text };
    }
    throw notSent(t('hands.badAction'));
}

function createInput(target) {
    const held = { mouse: false, keys: new Set() };
    let round = 0;
    // 指针最后在哪, 客户区像素.
    let pointer;
    const pointTo = place => pointer = place;

    // 同一时刻的后续输入都会作废. 控制器按顺序处理, 正在按下的也会紧接着松开.
    async function release() {
        round++;
        const jobs = [...held.keys].map(code => target.keyUp(code));
        if (held.mouse) jobs.push(target.up(CONTACTS[held.mouse]));
        held.mouse = false;
        held.keys.clear();
        await Promise.allSettled(jobs);
    }

    async function perform(action, { signal, client }) {
        const { kind, at: spot, route, ms, codes, text, button, notches } = parse(action);
        const mine = round;
        const stopped = () => round !== mine || signal?.aborted;
        const go = place => pointTo(pixel(place, client));
        let sent = false;
        async function send(job) {
            if (!await job) throw fail('REFUSED', t('hands.refused'));
            sent = true;
        }
        async function press() {
            held.mouse = button;
            await send(target.down(...go(spot), CONTACTS[button]));
        }
        async function lift() {
            // release 可能已经松开.
            if (!held.mouse) return;
            held.mouse = false;
            await send(target.up(CONTACTS[button]));
        }
        async function click() {
            await press();
            await wait(ms ?? HOLD_MS);
            await lift();
        }
        const goOn = () => { if (stopped()) throw fail('HALFWAY', t('hands.halfway')); };

        if (stopped()) throw notSent(t('hands.stopped'));
        if (!target.alive()) throw notSent(t('hands.gone'), 'window_gone');
        try {
            if (kind === 'click') await click();
            if (kind === 'hover') await send(target.move(...go(spot)));
            if (kind === 'double') {
                await click();
                await wait(DOUBLE_GAP_MS);
                goOn();
                await click();
            }
            for (let i = 0; i < Math.abs(notches ?? 0); i++) {
                if (i) await wait(NOTCH_EVERY_MS);
                if (i) goOn();
                await send(target.scroll(...go(spot), Math.sign(notches)));
            }
            if (kind === 'swipe') {
                await press();
                const start = performance.now();
                for (let done = 0; done < 1;) {
                    await wait(MOVE_EVERY_MS);
                    goOn();
                    done = ms ? Math.min(1, (performance.now() - start) / ms) : 1;
                    await send(target.move(...go(along(route, done))));
                }
                // 停一下再松手, 避免目标按惯性继续滑.
                await wait(HOLD_MS);
                await lift();
            }
            if (kind === 'key') {
                for (const code of codes) {
                    held.keys.add(code);
                    await send(target.keyDown(code));
                }
                await wait(ms);
                for (const code of codes.toReversed()) if (held.keys.delete(code)) await send(target.keyUp(code));
            }
            if (kind === 'type') {
                for (const char of text) {
                    goOn();
                    await send(target.type(char));
                }
            }
            return { sent: true };
        } catch (error) {
            await release();
            // 网页的输入可能已经送到, 只是没有等到回执. 这种情况不能当作没有发出, 否则会重复点击.
            // 框架自己的报错没有 code, 不往外传.
            const said = error.code ? error.message : '';
            if (!sent && !error.delivered) throw notSent(said, target.alive() ? undefined : 'window_gone');
            throw fail('UNKNOWN', said);
        }
    }
    // 从现在起按着这些键, 指针在这里, 按下或松开. 没有写到的保持原样. 不核对结果, 给一秒要改很多次的操作用.
    // by 是从现在的位置再移动多少, 可以走出窗口. 用鼠标转视角的游戏只看移动了多少.
    async function hold({ keys, at: spot, by, down, button = 'left' }, { signal, client }) {
        if (signal?.aborted) throw notSent(t('hands.stopped'));
        if (!target.alive()) throw notSent(t('hands.gone'), 'window_gone');
        if (spot && !isPoint(spot)) throw notSent(t('hands.badAction'));
        const wanted = keys && new Set(codesOf(keys)), jobs = [];
        if (wanted) {
            for (const code of [...held.keys]) if (!wanted.has(code)) { held.keys.delete(code); jobs.push(target.keyUp(code)); }
            for (const code of wanted) if (!held.keys.has(code)) { held.keys.add(code); jobs.push(target.keyDown(code)); }
        }
        if (spot || !pointer) pointTo(pixel(spot ?? { x: 0.5, y: 0.5 }, client));
        if (by) pointTo([pointer[0] + by.x * client.width, pointer[1] + by.y * client.height].map(value => Math.max(-FARTHEST, Math.min(FARTHEST, Math.round(value)))));
        if (down === true && !held.mouse) { held.mouse = button; jobs.push(target.down(...pointer, CONTACTS[button])); }
        else if (spot || by) jobs.push(target.move(...pointer));
        if (down === false && held.mouse) { jobs.push(target.up(CONTACTS[held.mouse])); held.mouse = false; }
        await Promise.all(jobs);
    }
    return { perform, hold, release };
}

module.exports = { createInput };

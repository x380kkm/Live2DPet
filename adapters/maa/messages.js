'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');
const { shellPath } = require('./windows');

const ACTIVATE = 0x006, KEY_DOWN = 0x100, KEY_UP = 0x101, CHAR = 0x102, MOVE = 0x200, WHEEL = 0x20a;
// 左, 右, 中键各自的按下和松开, 以及按着时其他鼠标消息里的标记.
const BUTTONS = [[0x201, 0x202, 0x01], [0x204, 0x205, 0x02], [0x207, 0x208, 0x10]];
const NOTCH = 120;
// 方向键, Home, Delete 这些键和小键盘的扫描码相同, 只靠这一位区分.
const GRAY = new Set([33, 34, 35, 36, 37, 38, 39, 40, 45, 46]);
const GRAY_BIT = 1 << 24;
const RELEASED = 1 << 30 | 1 << 31;
// 指针先到, 游戏下一帧才知道它在哪个按钮上.
const SETTLE_MS = 10;
// 有的游戏一帧只收一个字.
const TYPE_MS = 20;
const READY_MS = 15_000;

const pack = (x, y) => (y & 0xffff) * 0x10000 + (x & 0xffff);

/**
 * 把输入直接放进一个窗口的消息队列, 不移动鼠标, 不抢焦点. 坐标是客户区像素. 每个方法返回系统收下了没有.
 * awake 为真时, 动手前先告诉窗口它被激活了, 给离开前台就停下的游戏用. 会锁住鼠标的游戏听到后会把用户的鼠标拉过来, 所以平时不说.
 */
async function openMessages(handle, { awake = false } = {}) {
    const script = fs.readFileSync(path.join(__dirname, 'messages.ps1'), 'utf8');
    const child = spawn(shellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    const waiting = [];
    let over = false;
    function end() {
        over = true;
        for (const answer of waiting.splice(0)) answer();
    }
    child.once('error', end).once('close', end);
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => waiting.shift()?.(line));
    const ask = line => new Promise(resolve => {
        if (over) return resolve();
        waiting.push(resolve);
        child.stdin.write(`${line}\n`);
    });
    const post = async (...parts) => await ask(parts.join(' ')) === '1';

    const slow = setTimeout(() => child.kill(), READY_MS);
    const scans = (await ask(handle))?.split(' ').map(Number);
    clearTimeout(slow);
    if (!scans) return null;

    // 一件做完才做下一件, 所以松开总在按下之后.
    let last = Promise.resolve();
    const inOrder = work => (...args) => last = last.then(() => work(...args));
    const rouse = () => awake ? post(ACTIVATE, 1, 0) : true;
    const key = code => 1 | scans[code] << 16 | (GRAY.has(code) ? GRAY_BIT : 0);
    let pressed = 0;
    let at = [0, 0];
    function move(x, y) {
        at = [x, y];
        return post(MOVE, pressed, pack(x, y));
    }
    await rouse();
    return {
        move: inOrder(move),
        down: inOrder(async (button, x, y) => {
            const [message, , flag] = BUTTONS[button];
            await rouse();
            if (!await move(x, y)) return false;
            await wait(SETTLE_MS);
            pressed |= flag;
            return post(message, pressed, pack(x, y));
        }),
        up: inOrder(button => {
            const [, message, flag] = BUTTONS[button];
            pressed &= ~flag;
            return post(message, pressed, pack(...at));
        }),
        // 正数向下, 单位是滚轮的格.
        scroll: inOrder(async (x, y, notches) => {
            await rouse();
            return await move(x, y) && post(WHEEL, (-notches * NOTCH & 0xffff) * 0x10000 + pressed, x, y);
        }),
        keyDown: inOrder(async code => {
            await rouse();
            return post(KEY_DOWN, code, key(code));
        }),
        keyUp: inOrder(code => post(KEY_UP, code, key(code) | RELEASED)),
        type: inOrder(async char => {
            await rouse();
            for (let i = 0; i < char.length; i++) if (!await post(CHAR, char.charCodeAt(i), 1)) return false;
            await wait(TYPE_MS);
            return true;
        }),
        close() { child.stdin.end(); }
    };
}

module.exports = { openMessages };

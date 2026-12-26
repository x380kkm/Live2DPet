'use strict';

// Windows 虚拟键码.
const named = {
    backspace: 8, tab: 9, enter: 13, shift: 16, ctrl: 17, alt: 18, escape: 27, space: 32, pageup: 33, pagedown: 34, end: 35, home: 36,
    left: 37, up: 38, right: 39, down: 40, insert: 45, delete: 46,
    ';': 186, '=': 187, ',': 188, '-': 189, '.': 190, '/': 191, '`': 192, '[': 219, '\\': 220, ']': 221, "'": 222
};
const aliases = {
    esc: 'escape', return: 'enter', ' ': 'space', del: 'delete', control: 'ctrl',
    arrowleft: 'left', arrowup: 'up', arrowright: 'right', arrowdown: 'down'
};

// 同一个键的不同写法统一成一个名字.
function keyName(name) {
    const key = name === ' ' ? 'space' : String(name).trim().toLowerCase();
    return Object.hasOwn(aliases, key) ? aliases[key] : key;
}

// 后台消息改不了系统记录的按键状态. shift, ctrl 和 alt 当成单独的键有用, 和别的键组成快捷键时目标多半认不出来.
function keyCode(name) {
    if (typeof name !== 'string') return undefined;
    const key = keyName(name);
    if (/^[a-z0-9]$/.test(key)) return key.toUpperCase().charCodeAt(0);
    const [, number] = /^f([1-9]|1[0-2])$/.exec(key) ?? [];
    if (number) return 111 + Number(number);
    return Object.hasOwn(named, key) ? named[key] : undefined;
}

module.exports = { keyCode, keyName };

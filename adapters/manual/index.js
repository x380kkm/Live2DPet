'use strict';

const { randomUUID } = require('node:crypto');
const { encodeFrame } = require('../../runtime/frames');

// A player can share a single frame or describe a situation without granting desktop access.
function createManual() {
    let image;
    let sample;
    function update(text) {
        sample = {
            scene: '玩家分享', state: { hasFrame: !!image, description: text }, actions: [],
            revision: randomUUID(), summary: text || (image ? '玩家分享了一张截图' : '等待玩家描述局面或选择截图')
        };
    }
    update('');
    return {
        async connect() {},
        async observe() { return sample; },
        async share({ text, bytes }) {
            const frame = bytes ? await encodeFrame(bytes, { width: 1600 }) : null;
            image = frame?.data;
            update(text);
        },
        async capture() {
            if (!image) throw new Error('请先在设置中分享一张游戏截图');
            return image;
        },
        async close() { image = undefined; update(''); }
    };
}

module.exports = { createManual };

'use strict';

const path = require('node:path');
const { createBrowser } = require('../../adapters/web/browser');
const { PlayLoop } = require('./loop');
const { createPlayServer } = require('./tools');

// Web pages in a browser of their own, and on Windows every other window as well.
function installed(home) {
    // The native bridge is loaded when a window is first listed, so the service can start without it.
    const native = () => require('../../adapters/maa');
    const browser = createBrowser({ home });
    return {
        async listWindows() {
            const pages = await browser.listWindows();
            return process.platform === 'win32' ? [...pages, ...await native().listWindows()] : pages;
        },
        createHands: options => (browser.has(options.window.pid) ? browser : native()).createHands(options),
        open: browser.open
    };
}

// Every game keeps its tables in a folder of its own, as ordinary files. A web page is known by its address.
function folderOf(home, game) {
    const name = game.normalize('NFKC').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60);
    return path.join(home, 'games', !name || /^(aux|con|nul|prn|com\d|lpt\d)$/iu.test(name) ? `game ${name}`.trim() : name);
}

function createPlay({ home, hands = installed(home), ...options } = {}) {
    return new PlayLoop({ hands, folder: home && (game => folderOf(home, game)), ...options });
}

module.exports = { createPlay, createPlayServer };

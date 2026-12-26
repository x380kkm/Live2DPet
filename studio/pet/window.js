'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow, screen } = require('electron');
const { overlaps, sidestep } = require('./layout');

// A transparent window above the game. The mouse passes through it until the pet asks for input.
function floatingWindow(page, title, options) {
    const win = new BrowserWindow({
        show: false, transparent: true, frame: false, hasShadow: false, thickFrame: false,
        backgroundColor: '#00000000', title, alwaysOnTop: true, skipTaskbar: true, resizable: false,
        fullscreenable: false, maximizable: false, minimizable: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false, sandbox: true, contextIsolation: true, backgroundThrottling: false
        },
        ...options
    });
    win.on('page-title-updated', event => event.preventDefault());
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setIgnoreMouseEvents(true);
    const web = win.webContents;
    web.setWindowOpenHandler(() => ({ action: 'deny' }));
    web.on('will-attach-webview', event => event.preventDefault());
    web.on('will-navigate', event => event.preventDefault());
    const file = path.join(__dirname, page);
    const url = pathToFileURL(file).href;
    const receive = (name, callback) => web.ipc.on(`pet:${name}`, (event, ...args) => {
        if (!win.isDestroyed() && event.sender === web && event.senderFrame === web.mainFrame &&
            event.senderFrame?.url === url) callback(...args);
    });
    return {
        win, receive, ready: win.loadFile(file),
        send(type, data) {
            if (!web.isDestroyed()) web.send('pet:event', type, data);
        }
    };
}

// Moves a window beside the rectangle on the same display. Returns whether it moved.
function moveAside(win, rect) {
    const bounds = win.getBounds();
    const place = overlaps(bounds, rect) && sidestep(screen.getDisplayMatching(bounds).workArea, bounds, rect);
    if (place) win.setBounds(place);
    return !!place;
}

module.exports = { floatingWindow, moveAside };

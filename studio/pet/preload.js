'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function listen(callback) {
    const listener = (_event, type, data) => callback(type, data);
    ipcRenderer.on('pet:event', listener);
    return () => ipcRenderer.off('pet:event', listener);
}

if (location.pathname.endsWith('/bubble.html')) {
    contextBridge.exposeInMainWorld('aliceBubble', {
        listen,
        measured: (id, width, height) => ipcRenderer.send('pet:measured', id, width, height)
    });
} else {
    contextBridge.exposeInMainWorld('alicePet', {
        listen,
        pointer: (type, x, y, area) => ipcRenderer.send('pet:pointer', type, x, y, area),
        touch: solid => ipcRenderer.send('pet:touch', solid),
        resize: direction => ipcRenderer.send('pet:resize', direction),
        settings: () => ipcRenderer.send('pet:settings'),
        hide: () => ipcRenderer.send('pet:hide')
    });
}

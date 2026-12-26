'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('alice', {
    async invoke(name, data) {
        const response = await ipcRenderer.invoke('studio:invoke', name, data);
        if (response.error) throw new Error(response.error);
        return response.value;
    },
    listen(callback) {
        const listener = (_event, type, data) => callback(type, data);
        ipcRenderer.on('studio:event', listener);
        return () => ipcRenderer.off('studio:event', listener);
    },
    playback: (sequence, level) => ipcRenderer.send('studio:playback', sequence, level)
});

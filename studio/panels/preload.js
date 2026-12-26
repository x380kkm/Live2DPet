'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('panelHost', {
    listen: callback => ipcRenderer.on('panel:update', (_event, ...update) => callback(...update)),
    click: (revision, button) => ipcRenderer.send('panel:message', 'click', revision, button),
    dismiss: revision => ipcRenderer.send('panel:message', 'dismiss', revision),
    measure: (revision, height) => ipcRenderer.send('panel:message', 'measure', revision, height)
});

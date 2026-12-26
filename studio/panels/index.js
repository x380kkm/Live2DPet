'use strict';

const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { moveAside } = require('../pet/window');
const { language, t } = require('../../i18n');

const page = path.join(__dirname, 'panel.html');
const origin = pathToFileURL(page).href;
const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));

function positionPanel(area, width, height, anchor, placed) {
    const inset = 14;
    const right = area.x + area.width - width - inset;
    const bottom = area.y + area.height - height - inset;
    let x = anchor.includes('left') ? area.x + inset : right;
    let y = anchor.includes('bottom') ? bottom : area.y + inset;
    if (anchor === 'center') {
        x = area.x + Math.round((area.width - width) / 2);
        y = area.y + Math.round((area.height - height) / 2);
    }
    const overlaps = other => x < other.x + other.width && x + width > other.x &&
        y < other.y + other.height && y + height > other.y;
    for (let attempt = 0; attempt < placed.length + 1; attempt++) {
        const hit = placed.find(overlaps);
        if (!hit) break;
        y = anchor.includes('bottom') ? hit.y - height - 6 : hit.y + hit.height + 6;
        if (y < area.y || y + height > area.y + area.height) {
            x = anchor.includes('left') ? hit.x + hit.width + 6 : hit.x - width - 6;
            y = anchor.includes('bottom') ? bottom : area.y + inset;
        }
    }
    return { x: clamp(x, area.x, area.x + area.width - width), y: clamp(y, area.y, area.y + area.height - height),
        width, height };
}

function createPanelWindows({ show, onClick, onDismiss, getArea }) {
    const windows = new Map();
    let disposed = false;
    function layout() {
        const placed = [];
        for (const view of windows.values()) {
            if (view.win.isDestroyed() || !view.height) continue;
            const current = view.win.getBounds();
            const area = view.moved ? screen.getDisplayMatching(current).workArea : getArea();
            const width = Math.min(area.width, (view.panel.theme.width || 328) + 20);
            const height = clamp(view.height, 56, Math.min(760, area.height - 12));
            const next = view.moved ? {
                x: clamp(current.x, area.x, area.x + area.width - width),
                y: clamp(current.y, area.y, area.y + area.height - height), width, height
            } : positionPanel(area, width, height, view.panel.theme.position || 'auto', placed);
            placed.push(next);
            if (Object.keys(next).some(key => next[key] !== current[key])) view.win.setBounds(next);
            // Windows can impose a taller native minimum on a folded, frameless window.
            // Exclude the surplus transparent strip from hit testing so clicks reach the app below it.
            if (process.platform === 'win32') {
                const clipped = view.win.getBounds().height > height + 1;
                if (clipped || view.clipped) view.win.setShape(clipped ? [{ x: 0, y: 0, width, height }] : []);
                view.clipped = clipped;
            }
            if (show && !view.win.isVisible()) view.win.showInactive();
        }
    }
    function send(view) {
        if (!view.ready || view.win.isDestroyed()) return;
        const panel = view.panel;
        const area = getArea();
        view.win.webContents.send('panel:update', panel, Math.min(760, area.height - 12), language());
    }
    function create(panel) {
        const win = new BrowserWindow({
            width: Math.min(getArea().width, (panel.theme.width || 328) + 20), height: 160,
            show: false, frame: false, transparent: true, hasShadow: false, thickFrame: false,
            title: `AliceVTB · ${t('panel.title')}`, backgroundColor: '#00000000', alwaysOnTop: true,
            skipTaskbar: true, resizable: false, fullscreenable: false, maximizable: false, minimizable: false,
            focusable: false, webPreferences: {
                sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
                preload: path.join(__dirname, 'preload.js')
            }
        });
        const view = { win, panel, ready: false, moved: false };
        const web = win.webContents;
        win.on('page-title-updated', event => event.preventDefault());
        win.setAlwaysOnTop(true, 'screen-saver');
        win.on('will-move', () => { view.moved = true; });
        web.setWindowOpenHandler(() => ({ action: 'deny' }));
        for (const type of ['will-navigate', 'will-attach-webview']) web.on(type, event => event.preventDefault());
        web.ipc.on('panel:message', (event, type, revision, value) => {
            if (win.isDestroyed() || event.sender !== web || event.senderFrame !== web.mainFrame ||
                event.senderFrame?.url !== origin || windows.get(panel.id) !== view || view.panel.revision !== revision) return;
            if (type === 'click' && typeof value === 'string') onClick(panel.id, revision, value);
            if (type === 'dismiss') onDismiss(panel.id, revision);
            if (type === 'measure' && Number.isFinite(value) && value > 0) {
                view.height = value;
                layout();
            }
        });
        const lost = () => {
            if (windows.get(panel.id) === view) onDismiss(panel.id, view.panel.revision, 'window_closed');
        };
        win.on('closed', lost);
        web.on('render-process-gone', lost);
        win.loadFile(page).then(() => { view.ready = true; send(view); }).catch(lost);
        return view;
    }
    function sync(panels) {
        if (disposed) return;
        for (const [id, view] of windows) {
            if (panels.some(panel => panel.id === id)) continue;
            windows.delete(id);
            if (!view.win.isDestroyed()) view.win.destroy();
        }
        for (const panel of panels) {
            const current = windows.get(panel.id);
            if (!current) windows.set(panel.id, create(panel));
            else if (current.panel.revision !== panel.revision) {
                if (current.panel.theme.position !== panel.theme.position) current.moved = false;
                current.panel = panel;
                send(current);
            }
        }
        layout();
    }
    function reflow() { for (const view of windows.values()) send(view); layout(); }
    const changes = ['display-added', 'display-removed', 'display-metrics-changed'];
    for (const event of changes) screen.on(event, reflow);
    // Same contract as the pet: uncover the rectangle and tell whether anything moved.
    function avoid(rect) {
        let moved = false;
        for (const view of windows.values()) {
            if (view.win.isDestroyed() || !moveAside(view.win, rect)) continue;
            view.moved = moved = true;
        }
        return moved;
    }
    return {
        sync, avoid, refresh: reflow, window: id => windows.get(id)?.win ?? null,
        destroy() {
            sync([]);
            disposed = true;
            for (const event of changes) screen.off(event, reflow);
        }
    };
}

module.exports = { createPanelWindows };

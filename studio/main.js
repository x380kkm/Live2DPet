'use strict';

const { app, BrowserWindow, Menu, Tray, ipcMain, protocol, screen, dialog, session: electronSession } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { defaultHome, startService } = require('../runtime/service');
const { Library, publicSettings } = require('../runtime/library');
const { live2dResponse } = require('../runtime/live2d');
const { modelResponse } = require('../runtime/model-files');
const { spokenLanguage } = require('../runtime/speech/language');
const { cue } = require('../runtime/tools');
const { language, t } = require('../i18n');
const { motionNames } = require('./avatar/acting');
const { StageDirector } = require('./director');
const { createPet } = require('./pet');
const { moveAside } = require('./pet/window');
const { createPanelWindows } = require('./panels');

protocol.registerSchemesAsPrivileged([{
    scheme: 'alice-model',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}]);

const icon = path.join(__dirname, '..', 'assets', 'app-icon.png');
const page = path.join(__dirname, 'index.html');

function settingsWindow() {
    const win = new BrowserWindow({
        width: 458, height: 714, minWidth: 380, minHeight: 490, title: `AliceVTB · ${t('app.settings')}`, icon, show: false,
        frame: false, backgroundColor: '#f4f5fb', autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true,
            nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required'
        }
    });
    // The title follows the language, see below.
    win.on('page-title-updated', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    return win;
}

// The play loop must keep running when the stage fails.
function safely(run) {
    return (...args) => {
        try { return run(...args); }
        catch (error) { console.warn('[Stage]', error.message); }
    };
}

async function boot({ home = defaultHome(), show = true, withTray = true, openSettings = false,
    chooseFile, listenFactory, allowMic = false, tools, hands, systemLanguage } = {}) {
    await app.whenReady();
    Menu.setApplicationMenu(null);
    electronSession.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const library = new Library(home, systemLanguage);
    await library.initialize();
    const main = settingsWindow();
    let tray, service, closed, isPlaying = false, previewSequence = 0, spoken = language();
    const settings = () => service?.character.get() ?? publicSettings(library.settings);
    function send(type, detail) {
        if (!main.isDestroyed() && !main.webContents.isDestroyed()) main.webContents.send('studio:event', type, detail);
    }
    function showSettings() {
        if (main.isDestroyed()) return;
        if (main.isMinimized()) main.restore();
        if (show) { main.show(); main.focus(); }
    }
    const pet = createPet({
        getSettings: settings, showSettings, show,
        onVisibility(value) { send('pet', value); updateTray(); },
        onSize(petSize) { service.character.set({ petSize }).catch(error => send('warning', error.message)); },
        onInteract({ type }) { if (type === 'click') showSettings(); }
    });
    const panels = createPanelWindows({
        show, getArea: () => pet.visible() ? screen.getDisplayMatching(pet.window().getBounds()).workArea : screen.getPrimaryDisplay().workArea,
        onClick: (...args) => service.panels.click(...args), onDismiss: (...args) => service.panels.dismiss(...args)
    });
    const director = new StageDirector({
        settings,
        broadcast(type, data) {
            if (type === 'quiet' || type === 'ended') {
                isPlaying = false;
                service?.controller.listener.setMuted(false);
            }
            pet.send(type, data);
            send(type, data);
        },
        play(payload) {
            isPlaying = true;
            service.controller.listener.setMuted(true);
            send('audio', payload);
        }
    });
    // Moves the windows of the app off a part of the screen and tells whether one was in the way.
    // Other programs report their position in physical pixels, so the rectangle uses them as well.
    function avoid({ x, y, w, h }) {
        const pixels = { x: Math.round(x), y: Math.round(y), width: Math.ceil(w) || 1, height: Math.ceil(h) || 1 };
        const rect = process.platform === 'win32' ? screen.screenToDipRect(null, pixels) : pixels;
        const settingsMoved = main.isVisible() && moveAside(main, rect);
        const panelsMoved = panels.avoid(rect);
        return pet.avoid(rect) || panelsMoved || settingsMoved;
    }
    const presentation = {
        status: () => ({ mode: 'desktop', visible: pet.visible(), speaking: isPlaying,
            character: library.settings.character, persona: library.settings.persona,
            captions: library.settings.captions, audio: library.settings.provider, language: spokenLanguage(library.settings.provider),
            queued: director.waiting.length, speakingMs: director.remaining(),
            ...(tools === 'play' && { motions: motionNames(service?.character.manifest()?.json) }) }),
        say: safely(event => director.enqueue(event)), prepare: safely(cues => director.prepare(cues)),
        perform: safely(line => director.perform(line)), discard: safely(ids => director.discard(ids)),
        heard: safely(() => director.heard()), ai: safely(state => director.ai(state)),
        stop: safely(() => director.stop()), avoid: safely(avoid), input: safely(state => pet.send('input', state)),
        show: () => pet.open(), hide: () => pet.hide(),
        settings(next) {
            send('settings', next);
            pet.send('settings', next);
            if (spoken === language()) return;
            spoken = language();
            main.setTitle(`AliceVTB · ${t('app.settings')}`);
            updateTray();
            panels.refresh();
        },
        panels: panels.sync, inputState: () => updateTray()
    };
    try {
        service = await startService({ home, library, presentation, listenFactory, allowMic, tools, hands, onQuit: () => app.quit() });
    } catch (error) { panels.destroy(); main.destroy(); throw error; }
    const { character, controller: { listener }, session: game } = service;
    const setAvatar = file => character.set({ modelFile: file }, true);
    protocol.handle('alice-model', request => new URL(request.url).host === 'live2d' ? live2dResponse(home, request) : modelResponse(character.manifest(), request));

    function updateTray() {
        if (!tray || tray.isDestroyed()) return;
        const listening = ['listening', 'starting'].includes(listener.state().state);
        tray.setToolTip(`AliceVTB${listening ? ` · ${t('app.listening')}` : ''}`);
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: t('app.settings'), click: showSettings },
            { label: t(pet.visible() ? 'pet.hide' : 'pet.show'), click: () => pet.visible() ? pet.hide() : void pet.open() },
            { type: 'separator' }, { label: t('app.quit'), click: () => app.quit() }
        ]));
    }

    // The settings renderer has no handle to session management, local files or the CLI credentials.
    const commands = {
        state: () => ({ settings: settings(), pet: pet.visible(), modelWarning: character.warning(), version: app.getVersion() }),
        hide: () => main.hide(), minimize: () => main.minimize(),
        preferences: patch => character.set(patch),
        voices: provider => character.perform('voices', { provider }),
        async showPet(visible) {
            if (visible) await pet.open();
            else pet.hide();
            return pet.visible();
        },
        async pickModel() {
            const file = chooseFile ? await chooseFile() : (await dialog.showOpenDialog(main, {
                title: t('avatar.pickTitle'), properties: ['openFile'], filters: [{ name: 'Live2D, PNGTuber', extensions: ['json'] }]
            })).filePaths[0];
            return file ? setAvatar(file) : null;
        },
        resetModel: () => setAvatar(null),
        say(input) {
            const trial = cue.omit({ replyTo: true }).parse(input);
            director.enqueue({ sequence: --previewSequence, cue: trial });
            return { accepted: true };
        },
        stop: () => director.stop()
    };
    const origin = pathToFileURL(page).href;
    const trusted = event => !main.isDestroyed() && event.sender === main.webContents &&
        event.senderFrame === main.webContents.mainFrame && event.senderFrame?.url === origin;
    ipcMain.handle('studio:invoke', async (event, name, data) => {
        try {
            if (!trusted(event) || !Object.hasOwn(commands, name)) throw new Error(t('app.denied'));
            return { value: await commands[name](data) };
        } catch (error) {
            return { error: error.name === 'ZodError' ? t('app.invalid') : error.message.slice(0, 320) };
        }
    });
    ipcMain.on('studio:playback', (event, sequence, level) => {
        if (!trusted(event) || sequence !== director.current?.sequence) return;
        if (level === null) director.finish(sequence);
        else if (Number.isFinite(level)) pet.send('mouth', { sequence, level: Math.min(1, Math.max(level, 0)) });
    });
    main.webContents.on('render-process-gone', () => {
        listener.stop();
        if (game.status().phase === 'ready') game.pause();
        director.stop();
    });
    main.on('close', event => {
        if (!closed && withTray) { event.preventDefault(); main.hide(); }
    });
    if (withTray) {
        tray = new Tray(icon);
        tray.on('click', showSettings);
        updateTray();
    }
    async function shutdown() {
        listener.stop();
        director.stop();
        panels.destroy();
        pet.destroy();
        tray?.destroy();
        ipcMain.removeHandler('studio:invoke');
        ipcMain.removeAllListeners('studio:playback');
        protocol.unhandle('alice-model');
        await service.close();
    }
    function close() { return closed ??= shutdown(); }
    app.on('before-quit', event => {
        if (closed) return;
        event.preventDefault();
        close().finally(() => app.quit());
    });
    app.on('second-instance', showSettings);
    try { await Promise.all([main.loadFile(page), pet.open()]); }
    catch (error) { await close(); throw error; }
    if (openSettings) showSettings();
    return { main, pet, panels, service, library, director, presentation, listener, setAvatar, close, showSettings };
}

module.exports = { boot };

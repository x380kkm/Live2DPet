'use strict';

const { app, dialog } = require('electron');
const { closest, t } = require('../i18n');

// Only known once the app is ready.
const systemLanguage = () => closest(app.getLocale());
const allowMic = app.commandLine.hasSwitch('allow-mic');
const tools = app.commandLine.hasSwitch('classic') ? undefined : 'play';

async function runService() {
    const { defaultHome, startService } = require('../runtime/service');
    const home = defaultHome();
    const directory = require('node:path').join(home, 'service-data');
    require('node:fs').mkdirSync(directory, { recursive: true });
    app.setPath('userData', directory);
    app.disableHardwareAcceleration();
    await app.whenReady();
    const service = await startService({ home, allowMic, tools, systemLanguage, onQuit: () => app.quit() });
    let closing;
    app.on('before-quit', event => {
        if (closing) return;
        event.preventDefault();
        closing = service.close().finally(() => app.quit());
    });
}

// The lock belongs to the folder of Electron's own data. Another home gets a folder of its own, so that a developer's
// copy can run next to the one that is in use.
function onlyOne() {
    if (process.env.ALICEVTB_HOME) {
        const directory = require('node:path').join(require('../runtime/service').defaultHome(), 'desktop-data');
        require('node:fs').mkdirSync(directory, { recursive: true });
        app.setPath('userData', directory);
    }
    return app.requestSingleInstanceLock();
}

app.setName('AliceVTB');
if (app.commandLine.hasSwitch('self-test')) {
    // Nobody watches a check, and Electron would show an error in a box and wait for a click.
    process.on('uncaughtException', error => { console.error(error.stack); app.exit(1); });
    require('./self-test').run(require('./main').boot);
} else if (app.commandLine.hasSwitch('service')) {
    runService().catch(error => { console.error(error.message); app.exit(1); });
} else if (!onlyOne()) {
    app.quit();
} else {
    const { boot } = require('./main');
    boot({ openSettings: app.commandLine.hasSwitch('settings'), allowMic, tools, systemLanguage }).catch(error => {
        dialog.showErrorBox(t('app.failed'), error.message);
        app.quit();
    });
}

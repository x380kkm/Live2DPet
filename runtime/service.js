'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createWorkspace } = require('./workspace');
const { writeAtomic } = require('./storage');
const { Library, presets } = require('./library');
const { createCharacter } = require('./character');
const { createController } = require('./controller');
const { createPanels } = require('./panels');
const { listenMcp } = require('./transport');
const { createToolServer } = require('./tools');
const { createPlay, createPlayServer } = require('./play');
const { createBoard } = require('./play/board');
const { createEditor } = require('./play/editor');
const { createRules } = require('./play/rules');
const { GameSession } = require('./session');
const { t } = require('../i18n');

function defaultHome() {
    return path.resolve(process.env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb'));
}

function clientConfiguration(home) {
    return { mcpServers: { alicevtb: { command: 'node', args: [path.join(home, 'bin', 'alice-mcp.cjs'), '--home', home] } } };
}

async function installClients(home) {
    const directory = path.join(home, 'bin');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error(t('app.symlink'));
    for (const name of ['alice-texts.cjs', 'alice-mcp.cjs', 'alice-client.cjs', 'alice.cjs']) {
        const file = path.join(directory, name);
        const source = await fs.readFile(path.join(__dirname, '..', 'bin', name));
        const existing = await fs.readFile(file).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (!existing?.equals(source)) await writeAtomic(file, source);
    }
}

// `tools: 'play'` replaces the 21 game tools with look, act and say. `hands` can supply another way to operate windows.
async function startService({ home = defaultHome(), session, library, stageStatus, presentation = {},
    listenFactory, allowMic = false, onActivity, onQuit, port, tools, hands, systemLanguage } = {}) {
    if (tools !== undefined && tools !== 'play') throw new TypeError('Unknown tool set');
    if (!library) {
        library = new Library(home, systemLanguage);
        await library.initialize();
    }
    const selected = library.profiles.get(library.settings.profileId);
    session ??= new GameSession({ home, profile: selected, preset: presets(library.settings)[library.settings.selectedPreset] });
    session.home ??= home;
    if (!session.profile) session.configure(selected);
    const workspace = createWorkspace(home, session);
    const character = await createCharacter(library, presentation);
    const clientConfig = clientConfiguration(home);
    presentation.status ??= stageStatus || (() => ({ mode: 'events', character: library.settings.character,
        persona: library.settings.persona, visible: false, speaking: false }));
    const panels = createPanels(session, presentation.panels);
    if (tools === 'play') {
        presentation.board ??= createBoard(panels);
        presentation.program ??= createEditor(panels);
    }
    const rules = createRules(library);
    const play = tools === 'play' ? createPlay({ home, hands, presentation, rules: rules.text }) : undefined;
    const controller = createController({ library, session, workspace, character, presentation, clientConfig,
        listenFactory, allowMic, panels, play, rules, onQuit: onQuit || close });
    const status = () => ({ ...presentation.status(), panels: panels.summaries() });
    let server, closing;
    function close() { return closing ??= shutdown(); }
    async function shutdown() {
        // Let go of the game before anything that can take time.
        const released = play?.close();
        session.scope.abort();
        controller.close();
        panels.close();
        await Promise.allSettled([released, session.disconnect(), server?.close(), workspace.close()]);
    }
    try {
        server = await listenMcp({ home, port, onActivity, onControl: controller.control, urgent: ['play.stop', 'play.release'],
            createServer: () => play ? createPlayServer(play) : createToolServer(session, status, workspace, controller, panels) });
        await installClients(home);
    } catch (error) {
        await shutdown();
        throw error;
    }
    return {
        session, workspace, clientConfig, url: server.url, home, library, character, controller, panels, play,
        close
    };
}

module.exports = { defaultHome, startService, clientConfiguration };

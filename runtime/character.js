'use strict';

const { z } = require('zod');
const { appearancePatch, publicSettings } = require('./library');
const { modelManifest } = require('./model-files');
const { listVoices } = require('./speech');
const { SessionError } = require('./session');

const localPatch = appearancePatch.extend({ modelFile: z.string().min(1).max(2000).nullable().optional() });

async function createCharacter(library, presentation) {
    let manifest, warning;
    let revision = 0;
    try { manifest = await modelManifest(library.settings.modelFile); }
    catch { warning = '上次选择的模型无法读取, 当前使用内置角色'; }

    function get() {
        return { ...publicSettings({ ...library.settings, modelFile: manifest?.file }), modelRevision: revision };
    }

    async function set(input, local = false) {
        const patch = (local ? localPatch : appearancePatch).parse(input);
        const replace = Object.hasOwn(patch, 'modelFile');
        const next = replace ? await modelManifest(patch.modelFile) : null;
        if (replace) patch.modelFile = next?.file ?? null;
        if (patch.provider && patch.provider !== library.settings.provider && !Object.hasOwn(patch, 'voice')) {
            patch.voice = '';
        }
        await library.update(patch);
        if (replace) {
            manifest = next;
            revision++;
            warning = null;
        }
        if (patch.provider === 'mute' || patch.volume === 0) presentation.stop?.();
        const settings = get();
        presentation.settings?.(settings);
        return settings;
    }

    async function perform(action, input = {}, local = false, signal) {
        if (action === 'get') return get();
        if (action === 'set') return set(input, local);
        if (action === 'voices') {
            const provider = input.provider ?? library.settings.provider;
            return provider === 'mute' ? [] : listVoices({ provider, signal });
        }
        if (!['show', 'hide', 'stop'].includes(action) || !presentation[action]) {
            throw new SessionError('NO_DESKTOP', '当前服务没有桌面角色窗口');
        }
        await presentation[action]();
        return presentation.status();
    }

    return { get, set, perform, manifest: () => manifest, warning: () => warning };
}

module.exports = { createCharacter };

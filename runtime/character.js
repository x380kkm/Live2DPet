'use strict';

const { z } = require('zod');
const { appearancePatch, cardSchema, publicSettings } = require('./library');
const { modelManifest } = require('./model-files');
const { listVoices } = require('./speech');
const { SessionError } = require('./session');
const { t } = require('../i18n');

// A character is written in one language, for those in characters/ this is Chinese, and carries others in `i18n`.
const localPatch = appearancePatch.extend({ modelFile: z.string().min(1).max(2000).nullable().optional(), i18n: cardSchema.optional() })
    .refine(({ i18n, character, persona }) => !i18n || (character && persona !== undefined), { path: ['i18n'] });

async function createCharacter(library, presentation) {
    let manifest, warning;
    let revision = 0;
    try { manifest = await modelManifest(library.settings.modelFile); }
    catch { warning = 'avatar.unreadable'; }

    function get() {
        return { ...publicSettings({ ...library.settings, modelFile: manifest?.file }), modelRevision: revision };
    }

    async function set(input, local = false) {
        const { i18n, ...patch } = (local ? localPatch : appearancePatch).parse(input);
        if (i18n) {
            patch.card = { zh: { character: patch.character, persona: patch.persona }, ...i18n };
            Object.assign(patch, patch.card[patch.uiLanguage ?? library.settings.uiLanguage]);
        }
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
            throw new SessionError('NO_DESKTOP', t('avatar.noDesktop'));
        }
        await presentation[action]();
        return presentation.status();
    }

    return { get, set, perform, manifest: () => manifest, warning: () => warning && t(warning) };
}

module.exports = { createCharacter };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { z } = require('zod');
const { writeAtomic } = require('./storage');
const { loadProfiles, parseConfig } = require('./profiles');
const { presetSchema, presetFor, roles } = require('./modes');
const { LANGUAGES, setLanguage, t, translate } = require('../i18n');

// How the built-in character begins, and the language that the microphone listens for.
const beginnings = language => ({ persona: translate(language, 'avatar.personaDefault'), inputLanguage: translate(language, 'lang.tag') });
const characterName = z.string().trim().min(1).max(40);
const personaText = z.string().trim().max(1200);
// A character that comes with texts for several languages, see characters/tsumugi.json.
const cardSchema = z.partialRecord(z.enum(LANGUAGES), z.strictObject({ character: characterName, persona: personaText }));

const preferenceSchema = z.strictObject({
    // Settings from before there was a choice belong to somebody who saw everything in Chinese.
    uiLanguage: z.enum(LANGUAGES).default('zh'),
    modelFile: z.string().max(2000).nullable().default(null),
    onboarded: z.boolean().optional(),
    profileId: z.string().max(64).default('general'),
    selectedPreset: z.string().max(64).default('assistant'),
    customPresets: z.record(z.string().uuid(), presetSchema).default({}),
    petSize: z.union([200, 300, 400, 500].map(n => z.literal(n))).default(300),
    followCursor: z.boolean().default(true),
    character: characterName.default('Alice'),
    persona: personaText.default(beginnings('zh').persona),
    card: cardSchema.optional(),
    inputLanguage: z.string().regex(/^[a-z]{2,3}(-[a-z0-9]{2,8}){1,2}$/i).default(beginnings('zh').inputLanguage),
    provider: z.enum(['system', 'voicevox', 'mute']).default('system'),
    voice: z.string().max(200).default(''),
    rate: z.number().min(0.5).max(2).default(1),
    volume: z.number().int().min(0).max(100).default(80),
    background: z.enum(['transparent', 'green', 'night']).default('transparent'),
    captions: z.boolean().default(true),
    inputs: z.boolean().default(false),
    rules: z.enum(['default', 'own', 'off']).default('default')
});

const appearanceSchema = preferenceSchema.pick({
    provider: true, voice: true, rate: true, volume: true, captions: true, inputs: true, background: true,
    followCursor: true, petSize: true, character: true, persona: true, inputLanguage: true, uiLanguage: true
});
const appearancePatch = z.strictObject(Object.fromEntries(Object.entries(appearanceSchema.shape)
    .map(([name, schema]) => [name, schema.removeDefault().optional()])));

function presets(settings) {
    return { ...Object.fromEntries(Object.keys(roles).map(role => [role, presetFor(role)])), ...settings.customPresets };
}

// Returns nothing for somebody who starts the program for the first time.
async function readSettings(home, system) {
    try {
        const saved = JSON.parse(await fs.readFile(path.join(home, 'preferences.json'), 'utf8'));
        return preferenceSchema.parse({ ...beginnings(saved.uiLanguage ?? 'zh'), ...saved });
    } catch (error) {
        if (error.code === 'ENOENT') return;
        setLanguage(await system());
        throw new Error(t('app.brokenSettings'));
    }
}

// Texts that the user has not changed follow the language. A card that lacks the language uses the one it was written in.
function follow(settings, language = settings.uiLanguage) {
    const texts = name => {
        const { persona, inputLanguage } = beginnings(name);
        return { inputLanguage, ...(settings.card ? settings.card[name] ?? settings.card.zh : { persona }) };
    };
    const before = texts(settings.uiLanguage);
    return Object.fromEntries(Object.entries(texts(language)).filter(([key]) => settings[key] === before[key]));
}

function publicSettings(settings) {
    const { modelFile } = settings;
    const rest = appearanceSchema.parse(Object.fromEntries(
        Object.keys(appearanceSchema.shape).map(name => [name, settings[name]])));
    const basename = modelFile ? path.basename(modelFile) : null;
    const modelUrl = basename ? 'alice-model://current/' + encodeURIComponent(basename) : null;
    return { ...rest, modelUrl, modelName: basename?.replace(/\.(model3|pngtuber)\.json$/iu, '') || 'Alice' };
}

function targetLabel(profile) {
    const config = profile.config;
    switch (profile.adapter) {
    case 'mcp': return config.connector;
    case 'ugm': return config.target.title || '仅使用静态测试图';
    case 'manual': return '玩家手动分享';
    default: return config.baseUrl;
    }
}

class Library {
    // `system` tells the language of the system. It is only asked when there are no settings yet.
    constructor(home, system = () => 'zh') {
        this.home = home;
        this.system = system;
        this.directory = path.join(home, 'profiles');
        this.sources = new Map();
        this.writes = Promise.resolve();
    }

    async initialize() {
        const known = await readSettings(this.home, this.system);
        const uiLanguage = known?.uiLanguage ?? await this.system();
        this.settings = known ?? preferenceSchema.parse({ uiLanguage, ...beginnings(uiLanguage) });
        setLanguage(uiLanguage);
        await this.reload();
        // The command line speaks the language that it finds in the settings.
        if (!known) await this.update({});
        const preset = presets(this.settings)[this.settings.selectedPreset];
        if (!preset?.capabilities || preset.role === 'player') this.settings.selectedPreset = 'assistant';
        if (!this.profiles.has(this.settings.profileId)) this.settings.profileId = 'general';
    }

    async reload() {
        const { profiles, issues, sources } = await loadProfiles(this.home);
        this.profiles = profiles;
        this.issues = issues;
        this.sources = sources;
    }

    list() {
        return [...this.profiles.values()].map(profile => ({
            id: profile.id, name: profile.name, description: profile.description, adapter: profile.adapter,
            builtin: !!this.sources.get(profile.id)?.builtin,
            target: targetLabel(profile),
            actions: profile.actions.map(item => item.label)
        }));
    }

    async saveProfile({ text, originalId }) {
        const { profile, raw } = parseConfig(text);
        const existing = this.sources.get(profile.id);
        if (existing && (existing.builtin || originalId !== profile.id)) throw new Error('该 ID 已存在, 请为新配置指定不同的 id');
        if (existing && (await fs.readFile(existing.file, 'utf8')) !== existing.text) {
            throw new Error('文件已在其他程序中更新, 请重新读取后再保存');
        }
        const content = JSON.stringify(raw, null, 2) + '\n';
        if (existing) await writeAtomic(existing.file, content);
        else await fs.writeFile(path.join(this.directory, `${profile.id}.json`), content, { flag: 'wx', mode: 0o600 });
        await this.reload();
        return profile.id;
    }

    update(changes) {
        const write = async () => {
            const next = preferenceSchema.parse({ ...this.settings, ...follow(this.settings, changes.uiLanguage), ...changes });
            // Chinese is what a missing language means, and version 0.1.0 can still read such a file.
            const { uiLanguage, ...rest } = next;
            await writeAtomic(path.join(this.home, 'preferences.json'), JSON.stringify(uiLanguage === 'zh' ? rest : next, null, 2) + '\n');
            this.settings = next;
            setLanguage(next.uiLanguage);
            return publicSettings(next);
        };
        const result = this.writes.then(write);
        this.writes = result.catch(() => {});
        return result;
    }
}

module.exports = { Library, publicSettings, parseConfig, preferenceSchema, appearancePatch, cardSchema, presets };

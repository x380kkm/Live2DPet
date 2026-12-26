'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { I18N, translate } = require('../i18n/locales');
const { LANGUAGES, closest, setLanguage, t: text } = require('../i18n');
const { texts: cliTexts, displayLanguage } = require('../bin/alice-texts.cjs');
const { Library } = require('../runtime/library');
const { createCharacter } = require('../runtime/character');
const { createRules } = require('../runtime/play/rules');
const { schemaIn } = require('../runtime/play/schema');
const { spokenLanguage, unreadable } = require('../runtime/speech/language');
const card = require('../characters/tsumugi.json');

const root = path.join(__dirname, '..');
const read = file => fs.readFile(path.join(root, file), 'utf8');
const han = /\p{Script=Han}/u, kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

async function tempDir(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-i18n-'));
    t.after(async () => {
        setLanguage('zh');
        await fs.rm(dir, { recursive: true, force: true });
    });
    return dir;
}

async function sources(folder) {
    const entries = await fs.readdir(path.join(root, folder), { withFileTypes: true, recursive: true });
    return entries.filter(entry => entry.isFile() && /\.(?:c?js|html)$/u.test(entry.name))
        .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)));
}

test('every language has the same texts with the same gaps, in the program and on the command line', () => {
    const gaps = text => [...new Set(text.match(/\{\d\}/gu) ?? [])].sort();
    for (const texts of [I18N, cliTexts]) {
        assert.deepEqual(Object.keys(texts), ['zh', 'en', 'ja']);
        for (const language of ['en', 'ja']) {
            assert.deepEqual(Object.keys(texts[language]), Object.keys(texts.zh), language);
            for (const [key, text] of Object.entries(texts.zh)) assert.deepEqual(gaps(texts[language][key]), gaps(text), `${language} ${key}`);
        }
        const chinese = Object.entries(texts.en).filter(([, text]) => han.test(text) || kana.test(text)).map(([key]) => key);
        assert.deepEqual(chinese, []);
    }
});

test('a missing text is shown in English, a missing key as itself, and values are never filled in twice', () => {
    assert.equal(translate('fr', 'app.save'), I18N.en['app.save']);
    assert.equal(translate('ja', 'no.such.key'), 'no.such.key');
    assert.equal(translate('en', 'script.inside', '{1}', 'x'), 'in {1}: x');
    assert.deepEqual(['zh-TW', 'ja-JP', 'en-GB', 'JA_jp', 'fr-FR', undefined].map(closest), ['zh', 'ja', 'en', 'ja', 'en', 'en']);
});

test('the language of Windows is the one the user chose for its windows, or else the one it came with', () => {
    const installed = '\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\\MuiCached\r\n    MachinePreferredUILanguages    REG_MULTI_SZ    zh-CN\r\n';
    const chosen = '\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\r\n    PreferredUILanguages    REG_MULTI_SZ    ja-JP\\0en-US\r\n';
    assert.deepEqual([installed, chosen + installed, installed + chosen, 'End of search: 0 match(es) found.'].map(displayLanguage), ['zh-CN', 'ja-JP', 'ja-JP', undefined]);
});

test('the program uses every text and knows every text that it uses, and the pages show the Chinese one before a script runs', async () => {
    const files = (await Promise.all(['runtime', 'studio', 'adapters', 'bin'].map(sources))).flat().filter(file => !file.endsWith('alice-texts.cjs'));
    const prefixes = new Set(Object.keys(I18N.zh).map(key => key.split('.')[0])), used = new Set();
    for (const file of files) {
        const source = await read(file);
        for (const [, key] of source.matchAll(/['"]([a-z][A-Za-z0-9]*\.[A-Za-z0-9]+)['"]/gu)) {
            if (key in I18N.zh) used.add(key);
            else if (prefixes.has(key.split('.')[0]) && /\bt\($/u.test(source.slice(0, source.indexOf(key) - 1))) assert.fail(`${file} asks for ${key}`);
        }
        // Keys that are put together, such as `hint.${flag}`.
        for (const [, prefix] of source.matchAll(/`([a-z][A-Za-z0-9]*\.)\$\{/gu)) for (const key of Object.keys(I18N.zh)) if (key.startsWith(prefix)) used.add(key);
        for (const [, attribute, key, rest] of source.matchAll(/data-i18n(-title|-label|-ph)?="([^"]+)"([^<]*)/gu)) {
            const shown = attribute ? new RegExp(`^ ${{ '-title': 'title', '-label': 'aria-label', '-ph': 'placeholder' }[attribute]}="([^"]*)"`, 'u').exec(rest)?.[1]
                : /^[^>]*>(.*)$/su.exec(rest)?.[1];
            assert.equal(shown, I18N.zh[key], `${file} ${key}`);
        }
    }
    assert.deepEqual(Object.keys(I18N.zh).filter(key => !used.has(key)), []);
});

test('what the AI reads stays within the limits of its clients in every language', () => {
    for (const language of LANGUAGES) {
        assert(I18N[language]['ai.instructions'].length <= 512, `${language} instructions`);
        for (const word of ['look', 'act', 'rules', 'heard', 'hit', 'outdated', 'play']) assert(I18N[language]['ai.instructions'].includes(word), `${language} ${word}`);
        for (const name of ['look', 'act', 'script', 'table']) assert(I18N[language][`ai.${name}`].length <= 2048, `${language} ${name}`);
        // The persona of the user can add 1200 letters.
        assert(I18N[language]['ai.say'].length + I18N[language]['ai.dubbed'].length <= 800, `${language} say`);
        const { inputs, steps } = schemaIn(language);
        assert.equal(inputs.table.safeParse({ name: 'x', every: 3 }).error.issues[0].message, I18N[language]['bad.every']);
        assert.equal(steps.safeParse([{ do: 'click' }]).error.issues[0].message, translate(language, 'bad.needs', 'click', 'target'));
    }
});

test('the rules exist in every language, name the same tools and end with the part for a show', async t => {
    const home = await tempDir(t), library = new Library(home), rules = createRules(library);
    await library.initialize();
    const tools = text => new Set([...text.matchAll(/`([^`]+)`/gu)].map(([, name]) => name.replace(/\(.*\)/u, '()')).filter(name => /^[\w\-. ()]+$/u.test(name) && !['plan', 'lessons'].includes(name)));
    const all = {}, points = {};
    for (const uiLanguage of LANGUAGES) {
        await library.update({ uiLanguage });
        const [always, show] = [await rules.text(false), await rules.text(true)];
        assert(show.length <= 8000 && show.startsWith(always) && show.slice(always.length).trim().startsWith('# '), uiLanguage);
        all[uiLanguage] = tools(show);
        points[uiLanguage] = show.match(/^(?:-|\d\.) /gmu).length;
    }
    assert.deepEqual([points.en, points.ja], [points.zh, points.zh]);
    assert.deepEqual([...all.en].sort(), [...all.zh].sort());
    assert.deepEqual([...all.ja].sort(), [...all.zh].sort());
});

test('a new user starts in the language of the system, and settings from before there was a choice stay Chinese', async t => {
    const home = await tempDir(t), file = path.join(home, 'preferences.json');
    const library = new Library(home, async () => 'ja');
    await library.initialize();
    assert.deepEqual([library.settings.uiLanguage, library.settings.inputLanguage, library.settings.persona, text('app.save')], ['ja', 'ja-JP', I18N.ja['avatar.personaDefault'], I18N.ja['app.save']]);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).uiLanguage, 'ja', 'the command line reads it there');

    await fs.writeFile(file, JSON.stringify({ character: 'Alice', volume: 30 }));
    const old = new Library(home, () => assert.fail('the settings know better'));
    await old.initialize();
    assert.deepEqual([old.settings.uiLanguage, old.settings.volume, text('app.save')], ['zh', 30, I18N.zh['app.save']]);
    await old.update({ volume: 40 });
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).uiLanguage, undefined, 'version 0.1.0 can still read it');
    await fs.writeFile(file, '{"uiLanguage":"en"}');
    const byHand = new Library(home);
    await byHand.initialize();
    assert.deepEqual([byHand.settings.persona, byHand.settings.inputLanguage], [I18N.en['avatar.personaDefault'], 'en-US']);
});

test('texts that the user did not change follow the language, and what the user wrote stays', async t => {
    const home = await tempDir(t), library = new Library(home);
    await library.initialize();
    await library.update({ uiLanguage: 'en' });
    assert.deepEqual([library.settings.persona, library.settings.inputLanguage], [I18N.en['avatar.personaDefault'], 'en-US']);
    await library.update({ persona: '毒舌, 但是心软.', inputLanguage: 'zh-CN' });
    await library.update({ uiLanguage: 'ja' });
    assert.deepEqual([library.settings.persona, library.settings.inputLanguage], ['毒舌, 但是心软.', 'zh-CN']);
    await assert.rejects(library.update({ uiLanguage: 'fr' }), { name: 'ZodError' });
});

test('a character card is applied in the language of the user and changes along with it', async t => {
    const home = await tempDir(t), library = new Library(home, () => 'en');
    await library.initialize();
    const told = [], character = await createCharacter(library, { settings: next => told.push(next.persona) });
    assert.deepEqual(Object.keys(card.i18n), ['en', 'ja']);
    const set = await character.set(card, true);
    assert.deepEqual([set.character, set.persona, set.provider], [card.i18n.en.character, card.i18n.en.persona, 'voicevox']);
    assert.equal((await character.set({ uiLanguage: 'ja' }, true)).persona, card.i18n.ja.persona);
    assert.equal((await character.set({ uiLanguage: 'zh' }, true)).persona, card.persona);
    assert.deepEqual(told, [card.i18n.en.persona, card.i18n.ja.persona, card.persona]);
    await character.set({ persona: '自己写的' }, true);
    assert.deepEqual(Object.values(await character.set({ uiLanguage: 'en' }, true)).filter(value => ['自己写的', card.i18n.en.character].includes(value)), [card.i18n.en.character, '自己写的']);
    // A card in one language keeps its texts wherever the user goes.
    await character.set({ character: '小满', persona: '话少.', i18n: {} }, true);
    assert.equal((await character.set({ uiLanguage: 'ja' }, true)).persona, '话少.');
    // It is used wherever a card knows nothing better, in whatever language it was written.
    await character.set({ uiLanguage: 'en', character: 'Mia', persona: 'Dry humour.', i18n: { ja: { character: 'ミア', persona: '無口。' } } }, true);
    const seen = [];
    for (const uiLanguage of ['zh', 'ja', 'en']) seen.push((await character.set({ uiLanguage }, true)).character);
    assert.deepEqual(seen, ['Mia', 'ミア', 'Mia']);
    await assert.rejects(character.set({ i18n: card.i18n }, true), { name: 'ZodError' });
    await assert.rejects(character.set({ i18n: card.i18n, character: 'x', persona: 'y' }), { name: 'ZodError' }, 'only the user can bring a card');
});

test('a Japanese voice needs words of its own, unless the captions are Japanese as well', t => {
    t.after(() => setLanguage('zh'));
    const silent = () => [unreadable('voicevox', { text: '东京' }), unreadable('voicevox', { text: 'Tokyo' }), unreadable('voicevox', { text: '东京', speech: 'とうきょう' }), unreadable('system', { text: 'Tokyo' })];
    assert.deepEqual([spokenLanguage('voicevox'), spokenLanguage('system'), silent()], ['日语', undefined, [true, true, false, false]]);
    setLanguage('en');
    assert.deepEqual([spokenLanguage('voicevox'), silent()], ['Japanese', [true, true, false, false]]);
    setLanguage('ja');
    assert.deepEqual([spokenLanguage('voicevox'), silent()], [undefined, [false, false, false, false]]);
});

test('the command line speaks the language of the settings', async t => {
    const home = await tempDir(t);
    const message = () => {
        const { status, stderr } = spawnSync(process.execPath, [path.join(root, 'bin', 'alice.cjs'), '--home', home, 'status'], { encoding: 'utf8', windowsHide: true });
        assert.equal(status, 1);
        return JSON.parse(stderr).message;
    };
    for (const uiLanguage of LANGUAGES) {
        await fs.writeFile(path.join(home, 'preferences.json'), JSON.stringify({ uiLanguage }));
        assert.equal(message(), cliTexts[uiLanguage].offline);
    }
    await fs.writeFile(path.join(home, 'preferences.json'), '{"character":"Alice"}');
    assert.equal(message(), cliTexts.zh.offline, 'settings from before there was a choice');
});

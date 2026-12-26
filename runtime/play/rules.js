'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../storage');
const { language, t } = require('../../i18n');

const builtin = () => path.join(__dirname, language() === 'zh' ? 'rules.md' : `rules.${language()}.md`);
// What stands below this heading only counts while a show is recorded. The user can keep rules in any language.
const SHOW = /^# (?:录实况|Recording a show|実況を録る)[ \t]*$/mu;
// The AI carries the rules along from its first look on, and clients refuse replies that are too long.
const MAX_CHARS = 8000;

const readText = async file => (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n').trim();

// How an AI should play and talk. The user can turn the rules off, or change a copy in the data directory.
function createRules(library) {
    const file = path.join(library.home, 'rules.md');
    const own = () => readText(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const current = async () => library.settings.rules === 'off' ? '' : (library.settings.rules === 'own' && await own()) || readText(builtin());

    async function describe() {
        const use = library.settings.rules, text = await current();
        return { use, ...(use === 'own' ? { file } : {}), chars: text.length, ...(text.length > MAX_CHARS ? { note: t('rules.long', MAX_CHARS) } : {}), text };
    }
    return {
        describe,
        async use(choice) {
            if (choice === 'own' && await own() === undefined) await writeAtomic(file, `${await readText(builtin())}\n`);
            await library.update({ rules: choice });
            return describe();
        },
        async text(live) {
            const all = (await current()).slice(0, MAX_CHARS), show = all.search(SHOW);
            return (live || show < 0 ? all : all.slice(0, show)).trim();
        }
    };
}

module.exports = { createRules };

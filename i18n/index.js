'use strict';

const { I18N, translate } = require('./locales');

const LANGUAGES = Object.keys(I18N);

// A program serves one user, so everything in it speaks the same language. The settings decide which one.
let current = 'zh';
const language = () => current;
const setLanguage = next => { if (LANGUAGES.includes(next)) current = next; };
const t = (key, ...values) => translate(current, key, ...values);

// The closest language for a tag such as `ja-JP`. Whoever speaks none of them gets English.
const closest = tag => LANGUAGES.find(name => name === String(tag).split(/[-_]/u)[0].toLowerCase()) ?? 'en';

module.exports = { LANGUAGES, language, setLanguage, t, translate, closest };

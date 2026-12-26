'use strict';

const { language, t } = require('../../i18n');

// The voices of VOICEVOX only know Japanese and read Chinese characters in the Japanese way.
const dubbed = provider => provider === 'voicevox' && language() !== 'ja';
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

// The language of the voice, if it differs from the one of the captions.
const spokenLanguage = provider => dubbed(provider) ? t('voice.japanese') : undefined;

// Whether a line can only be shown, because nobody provided words that the voice can read.
const unreadable = (provider, { text, speech, speechText }) =>
    dubbed(provider) && !speech && !speechText && !kana.test(text);

// How many Chinese characters take as long to say or read as this text. A Latin letter needs about a third of the time.
const words = /\p{Script=Latin}[\p{Script=Latin}\s.,!?'’:;-]*/gu;
const lengthOf = text => text.length - [...text.matchAll(words)].reduce((sum, [run]) => sum + run.length, 0) * 2 / 3;

module.exports = { spokenLanguage, unreadable, lengthOf };

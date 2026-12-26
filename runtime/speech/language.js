'use strict';

// The voices of VOICEVOX only know Japanese and read Chinese characters in the Japanese way.
const spoken = { voicevox: '日语' };
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

// The language of the voice, if it may differ from the one of the captions.
const spokenLanguage = provider => spoken[provider];

// Whether a line can only be shown, because nobody provided words that the voice can read.
const unreadable = (provider, { text, speech, speechText }) =>
    provider in spoken && !speech && !speechText && !kana.test(text);

module.exports = { spokenLanguage, unreadable };

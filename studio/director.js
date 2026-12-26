'use strict';

const { waveDuration, warmUp } = require('../runtime/speech');
const { createVoices } = require('../runtime/speech/prepare');
const { lengthOf, unreadable } = require('../runtime/speech/language');

// Lines that wait are spoken in the order of their rank.
const ranks = { say: 1, before: 2, hit: 3, miss: 3, reply: 4 };
// A line that waited longer than this no longer matches what is on screen. A result has to outlast the sentence
// that is being spoken, and a talk the one before it.
const patience = { say: 45000, before: 1500, hit: 9000, miss: 12000 };
// Between two sentences of a talk the speaker takes a breath. A cue may ask for a longer pause.
const BREATH_MS = 280;
// Plans and results that nobody heard yet give way to newer ones. A thought that was worth a sentence does not.
const yields = (older, newer) => newer.kind === 'reply' || (['before', 'hit', 'miss'].includes(older.kind) && older.rank <= newer.rank);
const MOST_SAID_LATER = 2;
// How long the engine may take for a line. An explanation is still worth hearing when a busy computer makes it late.
const patienceWithEngine = { event: 34000, say: 15000, reply: 15000, miss: 12000 };
// About how long a voice needs for a line, in milliseconds per character.
const pace = text => lengthOf(text) * (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 150 : 215);
// How the character acts out a line when its cue names neither an emotion nor a motion.
const manners = {
    before: [{ emotion: 'focused' }],
    hit: [{ emotion: 'happy', motion: 'cheer' }, { emotion: 'happy', motion: 'nod' }],
    miss: [{ emotion: 'surprised', motion: 'tilt' }, { emotion: 'sad', motion: 'shake' }],
    reply: [{ motion: 'nod' }]
};

// The settings renderer owns the audio device even while the desktop character is hidden.
class StageDirector {
    constructor({ settings, broadcast, play, speak, warm = warmUp }) {
        this.settings = settings;
        this.broadcast = broadcast;
        this.play = play;
        this.warm = warm;
        this.voices = createVoices({ speak });
        this.waiting = [];
        this.current = null;
        this.thought = null;
        this.count = 0;
        this.turns = {};
    }

    request(cue) {
        const { provider, voice, rate } = this.settings();
        return { text: cue.speech || cue.speechText || cue.text, provider, voice, rate, emotion: cue.emotion };
    }

    silent(cue) {
        const { provider, volume } = this.settings();
        return provider === 'mute' || volume === 0 || (!!cue && unreadable(provider, cue));
    }

    // Commentary events and previews are spoken in order instead of replacing each other.
    enqueue({ sequence, cue }) {
        const events = this.waiting.filter(line => line.kind === 'event');
        if (events.length >= 3) this.drop(events[0]);
        this.waiting.push({ sequence, key: sequence, kind: 'event', rank: ranks.say, cue, words: cue, since: Date.now() });
        if (!this.current || this.current.done) this.next();
    }

    prepare(cues) {
        for (const { id, cue } of cues) if (!this.silent(cue)) this.voices.prepare(id, this.request(cue));
    }

    // Sentences with the same `talk` belong together. They keep their order, and results may slip in between them.
    perform({ id, kind, cue, talk, pause }) {
        if (!cue.text) return;
        if (kind === 'thought') return this.think(cue);
        const rank = ranks[kind] ?? ranks.say;
        const sequence = `line-${++this.count}`;
        const line = { sequence, key: id ?? sequence, kind, rank, talk: talk ?? sequence, pause: pause === undefined ? BREATH_MS : pause * 1000,
            cue: this.actOut(kind, cue), words: cue, since: Date.now() };
        // A result settles the plan before it, so that plan must not be announced afterwards.
        for (const item of [...this.waiting]) if (item.talk !== line.talk && yields(item, line)) this.drop(item);
        if (this.free(line)) return this.start(line);
        if (kind === 'say') this.makeRoom(line);
        this.waiting.push(line);
        this.prepare([{ id: line.key, cue }]);
    }

    // The talk that has begun is finished. Of the others only the newest ones are still worth waiting for.
    makeRoom({ talk }) {
        const later = this.waiting.filter(item => item.kind === 'say' && ![talk, this.current?.talk].includes(item.talk));
        const kept = [...new Set(later.map(item => item.talk))].slice(1 - MOST_SAID_LATER);
        for (const item of later) if (!kept.includes(item.talk)) this.drop(item);
    }

    // Only an answer to the user cuts off a line that can already be heard. Half a sentence helps nobody.
    free(line) {
        const { current, waiting } = this;
        if (!current) return true;
        // While a talk takes a breath, only something more important may come first.
        if (current.done) return !waiting.length || line.rank > ranks.say;
        if (current.talk === line.talk) return false;
        return current.voiced ? line.kind === 'reply' : yields(current, line);
    }

    // How long the character still has to speak, in milliseconds.
    remaining() {
        const { current, waiting } = this;
        const length = ({ cue }) => pace(cue.speech || cue.speechText || cue.text);
        let before = current?.talk;
        let sum = !current || current.done ? 0 : current.ends ? Math.max(0, current.ends - Date.now()) : length(current);
        for (const line of waiting) {
            sum += length(line) + (line.talk === before ? line.pause : 0);
            before = line.talk;
        }
        return sum;
    }

    actOut(kind, cue) {
        const options = manners[kind];
        if (!options || cue.emotion || cue.motion) return cue;
        const turn = this.turns[kind] ?? 0;
        this.turns[kind] = turn + 1;
        return { ...cue, ...options[turn % options.length] };
    }

    // A performed line keeps its voice, even when its turn has not come yet.
    discard(ids) {
        const performed = [this.current, ...this.waiting].map(line => line?.key);
        for (const id of ids) if (!performed.includes(id)) this.voices.discard(id);
    }

    think(cue) {
        clearTimeout(this.thought?.timer);
        const sequence = `thought-${++this.count}`;
        const timer = setTimeout(() => this.forget(), Math.max(3200, Math.min(12000, lengthOf(cue.text) * 210)));
        this.thought = { sequence, timer };
        this.broadcast('thought', { sequence, cue });
    }

    forget() {
        if (!this.thought) return;
        clearTimeout(this.thought.timer);
        const { sequence } = this.thought;
        this.thought = null;
        this.broadcast('forgotten', { sequence });
    }

    heard() {
        const offline = this.state === 'offline';
        this.broadcast('heard', { offline });
        if (!offline) this.warmVoice();
    }

    ai(state) {
        if (state === this.state) return;
        this.state = state;
        this.broadcast('ai', { state });
        if (state === 'thinking' || state === 'acting') this.warmVoice();
    }

    // The voice should be ready by the time the AI has something to say.
    warmVoice() {
        if (!this.silent()) this.warm(this.settings());
    }

    drop(line) {
        this.waiting = this.waiting.filter(item => item !== line);
        this.voices.discard(line.key);
    }

    upcoming() {
        const now = Date.now();
        for (const line of [...this.waiting]) {
            if (now - line.since > (patience[line.kind] ?? Infinity)) this.drop(line);
        }
        return this.waiting.reduce((best, item) => !best || item.rank > best.rank ? item : best, null);
    }

    next() {
        const line = this.upcoming();
        if (!line) return false;
        this.waiting = this.waiting.filter(item => item !== line);
        this.start(line);
        return true;
    }

    start(line) {
        if (this.current) {
            clearTimeout(this.current.timer);
            this.voices.discard(this.current.key);
        }
        this.current = line;
        line.started = Date.now();
        // The voice follows the mood that was written, because it may have been made before the line was acted out.
        const { sequence, kind, cue, key, words } = line;
        this.broadcast('cue', { sequence, kind, cue });
        const reading = Math.max(2400, Math.min(12500, lengthOf(cue.text) * 180));
        if (this.silent(cue)) return this.expire(line, reading);
        // A slow engine must not hold back the lines that follow.
        this.expire(line, Math.max(reading, patienceWithEngine[kind] ?? 8000));
        this.voices.take(key, this.request(words)).then(wav => {
            if (this.current !== line) return;
            const duration = waveDuration(wav);
            this.expire(line, duration ? duration + 2000 : 110000);
            line.voiced = true;
            line.ends = Date.now() + (duration ?? reading);
            this.play({ sequence, wav, volume: this.settings().volume });
            if (duration) this.broadcast('voice', { sequence, duration });
        }).catch(error => {
            if (this.current !== line) return;
            this.broadcast('speech-error', error.message);
            this.expire(line, reading);
        });
    }

    expire(line, ms) {
        clearTimeout(line.timer);
        line.timer = setTimeout(() => this.finish(line.sequence), ms);
    }

    // Called when playback ends, or when a silent line has been readable for long enough.
    finish(sequence) {
        const line = this.current;
        if (!line || line.sequence !== sequence) return;
        clearTimeout(line.timer);
        // Waiting for one's own earlier sentences does not make a sentence old.
        for (const item of this.waiting) if (item.talk === line.talk) item.since = Date.now();
        const following = !line.done && this.upcoming();
        if (following && following.talk === line.talk && following.pause) return this.hush(line, following.pause);
        if (this.next()) return;
        // A short result stays on screen a little longer than its voice. Any new line may replace it.
        if (line.voiced && !line.done) return this.hush(line, Math.max(700, line.started + 1800 - Date.now()));
        this.current = null;
        this.broadcast('ended', { sequence });
    }

    // The voice is over while the caption stays.
    hush(line, ms) {
        line.done = true;
        line.rank = 0;
        this.broadcast('quiet', { sequence: line.sequence });
        this.expire(line, ms);
    }

    stop() {
        this.waiting = [];
        this.voices.clear();
        this.forget();
        const line = this.current;
        if (!line) return;
        clearTimeout(line.timer);
        this.current = null;
        this.broadcast('ended', { sequence: line.sequence });
    }
}

module.exports = { StageDirector };

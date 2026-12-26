'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { z } = require('zod');
const { SessionError } = require('../session');
const { Presence } = require('./presence');
const { renderPicture, renderStrip } = require('./picture');
const { takeStep, read, explain } = require('./steps');
const { startScript } = require('./script');
const { watchInputs } = require('./inputs');
const { Toolbox } = require('./toolbox');
const { Readings } = require('./readings');
const { Tables } = require('./tables');
const { unreadable } = require('../speech/language');
const { Fault } = require('./formula');
const { schemaIn, direct } = require('./schema');
const { language, t } = require('../../i18n');

const MAX_INPUTS = 64;
const MAX_UNSEEN = 20;
// Waits share the management channel with `stop`, so they may only take part of its capacity.
const MAX_WAITS = 8;
const LINGER_MS = 3000;
// A busy computer can take many times longer than usual to read the texts of a window.
const SEE_LIMIT_MS = 20_000;
// Clients refuse replies that are too long, and the AI would then see nothing at all.
const MAX_ITEMS = 200;
// A program that logs in a loop must not fill the reply.
const TOLD_LOGS = 40;
const MOST_LOGS = 2000;
const MAX_SHOTS = 9;
// Wide enough for a picture that shares the reply with others.
const SMALL = 720;
const SHOW_EVERY_MS = 200;
// Earlier than this the AI would talk about things that change before they are said.
const MAX_LEAD_MS = 25_000;
// A condition may wait for something that is not there yet.
const PENDING = ['#N/A', '#DIV/0!'];

// The command as a user can type it in any folder. Paths of this computer stay out of what the AI gets.
const ALICE = 'node "$HOME/.alicevtb/bin/alice.cjs"';

// What these parts of a reply mean is said along with them.
const HINTS = ['stopped', 'outdated', 'busy', 'quiet', 'idle'];

const grantInput = z.strictObject({
    pid: z.number().int().positive(),
    title: z.string().trim().min(1).max(512).optional(),
    minutes: z.number().positive().max(480).default(30),
    watch: z.boolean().default(false),
    // Lets the AI run small programs of its own on this window.
    scripts: z.boolean().default(false),
    // A show for an audience. The AI is told in time when the character is about to fall silent.
    live: z.boolean().default(false),
    // Tells the game that it is in front, for the ones that stop as soon as they are not.
    awake: z.boolean().default(false)
});
const listenInput = z.strictObject({ seconds: z.number().min(0).max(110).default(110) });

function fail(code, message) { throw new SessionError(code, message); }

function unavailable(error, fallback) {
    if (error?.code === 'MODULE_NOT_FOUND') fail('NO_HANDS', t('play.noHands'));
    const message = explain(error);
    fail(message && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'WINDOW_UNAVAILABLE', message ?? t(fallback));
}

// The call goes out at once. Waiting for it is bounded, because a stuck window must not hold up the user.
async function bounded(call, limitMs) {
    try { await Promise.race([call(), pause(limitMs, undefined, { ref: false })]); }
    catch { /* The window may already be gone. */ }
}
const letGo = hands => bounded(() => hands.release(), 1000);
const disconnect = hands => bounded(() => hands.close(), 5000);

// Mistakes in what a program passes on are explained to the AI that wrote it.
function parsed(shape, input, label) {
    const { success, data, error } = shape.safeParse(input);
    if (success) return data;
    const [{ path, message }] = error.issues;
    throw new Error(`${t(label)}, ${path.join('.') || t('bad.input')}: ${message}`);
}

const join = (...signals) => AbortSignal.any(signals.filter(Boolean));

// Every reply carries all texts of the window, so each of them is kept short. The middle is enough to tell
// where a text is, and three decimals stay within a pixel of a full HD window.
const round = value => Math.round(value * 1000) / 1000;
const brief = ({ n, text, box, off }) => ({ n, text, at: [round(box.x + box.w / 2), round(box.y + box.h / 2)], ...(off ? { off } : {}) });

class PlayLoop {
    constructor({ hands, presentation = {}, clock, pace, folder, rules } = {}) {
        this.hands = hands;
        this.presentation = presentation;
        this.clock = { now: Date.now, setTimeout, clearTimeout, ...clock };
        // `leadMs` is the least time an AI gets to think of the next thing to say.
        this.pace = { pollMs: 150, settleMs: 250, graceMs: 500, launchMs: 1500, watchMs: 4000, leadMs: 10_000, ...pace };
        this.folder = folder;
        // Gives the way of playing that the user chose, or nothing.
        this.rules = rules;
        this.briefed = undefined;
        this.readings = new Readings(this.clock.now);
        this.tables = new Tables({ readings: this.readings, now: this.clock.now });
        this.toolbox = new Toolbox();
        this.v = 1;
        // The version in the last reply. A change the AI was not told about ends its next wait at once.
        this.shown = 1;
        // After a stop only the user can let the AI act again, by speaking or by granting a window.
        this.halted = false;
        // How often the character was given something to say.
        this.talks = 0;
        // How long the AI lately took from the reminder to its next words.
        this.pauses = [];
        this.inputs = [];
        this.unseen = [];
        this.waits = new Set();
        this.target = null;
        this.run = null;
        this.program = null;
        this.presence = new Presence({ clock: this.clock, onChange: state => this.onPresence(state) });
        this.stage('ai', this.presence.state);
    }

    // The character is optional. Neither a missing method nor a failure may affect the game.
    stage(method, ...args) {
        try {
            if (typeof this.presentation[method] !== 'function') return false;
            Promise.resolve(this.presentation[method](...args)).catch(() => {});
            return true;
        } catch { return false; }
    }

    onPresence(state) {
        this.stage('ai', state);
        // A window keeps waiting for an AI that has not arrived, or only looked so far and prepares what to do.
        if (state === 'offline' && this.target?.begun) void this.withdraw('offline');
    }

    // Every change made by the user invalidates plans formed before it. All of this happens in one tick:
    // the running step loses its permission and the keys are let go before anything else can happen.
    advance(reason, target = this.run?.target) {
        this.v++;
        if (this.run) this.interrupt(this.run, reason);
        this.program?.end({ state: 'stopped', reason });
        const released = target && letGo(target.hands);
        for (const wake of [...this.waits]) wake();
        return released;
    }

    interrupt(run, reason) {
        run.reason ??= reason;
        run.abort.abort();
    }

    expire() {
        if (this.target && this.clock.now() >= this.target.until) void this.withdraw('expired');
    }

    // Takes the window back in this tick. The promise settles once the hands are disconnected.
    withdraw(ended) {
        const { target } = this;
        if (!target) return this.leaving;
        this.target = null;
        this.ended = ended;
        this.clock.clearTimeout(target.timer);
        clearInterval(this.watching);
        target.gone.abort();
        const released = this.advance('no_grant', target);
        this.stage('input', null);
        this.leaving = released.then(() => disconnect(target.hands));
        return this.leaving;
    }

    // The user's side. MCP has no way to reach any of these.

    async windows() {
        let list;
        try { list = await this.hands.listWindows(); }
        catch (error) { unavailable(error, 'play.noList'); }
        // The character and its panels belong to this process and must never become the game.
        return list.filter(item => item.pid !== process.pid)
            .map(({ pid, title, site, width, height }) => ({ pid, title, ...(site ? { site } : {}), width, height }));
    }

    // The page still has to be granted like any other window, so the user can log in or start the game first.
    async open(address) {
        if (!this.hands.open) fail('NO_BROWSER', t('play.noOpen'));
        try { return await this.hands.open(address); }
        catch (error) { unavailable(error, 'play.notOpened'); }
    }

    async find(pid, title) {
        let found = (await this.windows()).filter(item => item.pid === pid);
        if (title) {
            const exact = found.filter(item => item.title === title);
            found = exact.length ? exact : found.filter(item => item.title.includes(title));
        }
        if (!found.length) fail('NO_WINDOW', t('play.noWindow'));
        if (found.length > 1) fail('AMBIGUOUS_WINDOW', t('play.manyWindows'));
        return found[0];
    }

    // A window that is still being opened must not appear after the user changed their mind.
    stopOpening() {
        this.opening?.abort();
        this.opening = null;
    }

    async grant(input, signal) {
        const { pid, title, minutes, watch, scripts, live, awake } = grantInput.parse(input);
        this.stopOpening();
        const opening = this.opening = new AbortController();
        const combined = join(opening.signal, signal);
        const proceed = () => { if (combined.aborted || this.closed) fail('INTERRUPTED', t('play.changedMind')); };
        try {
            const window = await this.find(pid, title);
            proceed();
            await this.withdraw('replaced');
            const folder = this.folder?.(window.site ?? window.title);
            await Promise.all([this.tables.open(folder), this.toolbox.open(folder)]);
            proceed();
            let hands;
            try { hands = await this.hands.createHands({ window: { pid, title: window.title }, signal: combined, awake }); }
            catch (error) {
                proceed();
                unavailable(error, 'play.unusable');
            }
            if (combined.aborted || this.closed) await disconnect(hands);
            proceed();
            const since = this.clock.now();
            const duration = minutes * 60_000;
            const target = { hands: this.observed(hands), window, mode: watch ? 'watch' : 'play', scripts: scripts && !watch, live, since, until: since + duration,
                frames: new Map(), gone: new AbortController() };
            target.timer = this.clock.setTimeout(() => {
                if (this.target === target) void this.withdraw('expired');
            }, duration);
            target.timer?.unref?.();
            this.readings.clear();
            this.viewMs = 0;
            this.target = target;
            clearInterval(this.watching);
            this.watching = setInterval(() => void this.refresh(), this.pace.watchMs);
            this.watching.unref();
            this.publish();
            this.ended = undefined;
            this.halted = false;
            this.arrive();
            this.advance('no_grant');
            return this.status();
        } finally {
            if (this.opening === opening) this.opening = null;
        }
    }

    // Everything that anybody sees of the window also feeds the tables, and viewers may see what the hands do.
    observed(hands) {
        const observer = watchInputs(hands, state => this.stage('input', state));
        observer.view = async options => {
            const started = performance.now();
            const seen = await hands.view(options);
            this.viewMs = performance.now() - started;
            this.readings.take(seen.items);
            return seen;
        };
        return observer;
    }

    // Looks at the window for the tables, unless a step is doing so already. This may only take a small part of
    // the time, because reading a window can be hard work for the computer.
    async glance(oldestMs = Math.max(this.pace.watchMs * 0.8, this.viewMs * 8)) {
        const { target } = this;
        if (!target || this.run || (!this.readings.stale && this.clock.now() - this.readings.at < oldestMs)) return;
        try { await read(signal => target.hands.view({ signal }), target.gone.signal, SEE_LIMIT_MS); }
        catch { /* The next glance may succeed. */ }
    }

    // Keeps plans and records current while nobody else looks.
    async refresh() {
        if (this.refreshing) return;
        this.refreshing = true;
        try {
            if (this.tables.live) await this.glance();
            this.tables.recordDue();
            this.publish();
        } finally { this.refreshing = false; }
    }

    publish() {
        const { board } = this.tables;
        const shown = board === undefined ? null : this.tables.read(board);
        const text = JSON.stringify(shown && [language(), shown]);
        if (text === (this.published ?? 'null')) return;
        this.published = text;
        this.stage('board', shown);
    }

    tell({ text, source = 'text' } = {}) {
        if (typeof text !== 'string' || !text.trim() || text.length > 1000) fail('BAD_INPUT', t('play.badWords'));
        if (this.inputs.length >= MAX_INPUTS) fail('INBOX_FULL', t('play.inboxFull'));
        const ai = this.presence.update();
        const item = { id: randomUUID().slice(0, 8), v: this.v + 1, text: text.trim(), source, at: this.clock.now() };
        this.inputs.push(item);
        this.halted = false;
        this.advance('outdated');
        this.stage('heard', { text: item.text });
        return { id: item.id, v: item.v, ai, ...(ai === 'offline' ? { note: t('play.away') } : {}) };
    }

    async stop() {
        const released = this.advance('outdated', this.target ?? undefined);
        this.halted = true;
        this.stage('stop');
        await released;
        return { v: this.v, stopped: true };
    }

    async release() {
        this.stopOpening();
        await this.withdraw('released');
        return this.status();
    }

    // Serves `alice look --wait`. Only words of the user end it early.
    async listen(input, signal) {
        const { seconds } = listenInput.parse(input ?? {});
        if (this.inputs.length) this.presence.touch();
        else if (!await this.wait(seconds * 1000, signal, () => this.inputs.length > 0, { lingerMs: LINGER_MS })) return { v: this.v, idle: true };
        return { v: this.v, heard: [...this.inputs], grant: this.granted(), ai: this.presence.state };
    }

    granted() {
        const { target, ended } = this;
        if (!target) return { mode: 'none', ...(ended ? { ended } : {}) };
        return { mode: target.mode, secondsLeft: Math.max(0, Math.round((target.until - this.clock.now()) / 1000)),
            ...(target.scripts ? { scripts: true } : {}), ...(target.live ? { live: true } : {}) };
    }

    status() {
        this.expire();
        const ai = this.presence.update();
        return { v: this.v, ai, grant: this.granted(), ...(this.target ? { window: this.target.window } : {}),
            busy: !!this.run, unanswered: this.inputs.length };
    }

    async close() {
        this.closed = true;
        this.stopOpening();
        for (const wake of [...this.waits]) wake();
        clearInterval(this.watching);
        await this.withdraw('closed');
        await this.tables.saving;
        this.presence.close();
    }

    // The AI's side.

    // Resolves to true when something happened and to false when the time is up.
    async wait(ms, signal, ready, { lingerMs, test, lull } = {}) {
        if (this.closed) fail('INTERRUPTED', t('play.closing'));
        if (this.waits.size >= MAX_WAITS) fail('BUSY', t('play.crowded'));
        const leave = this.presence.enter('listening');
        let idle = false;
        try {
            await new Promise((resolve, reject) => {
                const finish = (settle, value) => {
                    clearTimeout(timer);
                    clearInterval(poll);
                    clearInterval(listening);
                    signal?.removeEventListener('abort', cancel);
                    this.waits.delete(wake);
                    settle(value);
                };
                const wake = () => { if (this.closed || ready()) finish(resolve); };
                const cancel = () => finish(reject, new SessionError('INTERRUPTED', t('play.cancelled')));
                const timer = setTimeout(() => {
                    idle = true;
                    finish(resolve);
                }, ms);
                const poll = test && setInterval(() => { this.glance().then(() => { if (test()) finish(resolve); }); }, this.pace.watchMs);
                // A client may send its words and this request at the same time, so silence is not judged at once.
                const listening = lull && setInterval(() => { if (lull()) finish(resolve); }, 500);
                this.waits.add(wake);
                if (signal?.aborted) cancel();
                else if (test?.()) finish(resolve);
                else signal?.addEventListener('abort', cancel, { once: true });
            });
        } finally {
            leave(idle ? lingerMs : 0);
        }
        if (this.closed) fail('INTERRUPTED', t('play.closing'));
        return !idle;
    }

    // A version from the future was never shown to anyone and settles nothing.
    acknowledge(v) {
        if (v > this.v) return;
        this.inputs = this.inputs.filter(item => item.v > v);
    }

    // What the user said travels with every reply until the AI has answered or acted on it.
    reply({ note, ...fields } = {}) {
        this.shown = this.v;
        const stopped = this.halted ? { stopped: true } : {};
        const { language: voice, speakingMs = 0 } = this.cast();
        // The AI paces itself by this, because lines that wait too long are dropped.
        const speaking = Math.round(speakingMs / 1000);
        const body = { v: this.v, ...stopped, heard: [...this.inputs], ...fields, ...(speaking > 1 || this.target?.live ? { speaking } : {}), ...this.progress() };
        const unheard = this.unread && voice ? t('hint.unheard', voice) : undefined;
        this.unread = false;
        const notes = [note, unheard, ...HINTS.filter(flag => body[flag] && !(flag === 'outdated' && body.stopped)).map(flag => t(`hint.${flag}`))].filter(Boolean);
        return notes.length ? { ...body, note: notes.join(t('hint.joint')) } : body;
    }

    async see(signal, image = 'none', { area, frames = 1, every = 300 } = {}) {
        const { target } = this;
        if (!target) return { note: this.opening ? t('hint.opening') : t('hint.noWindow', ALICE) };
        let view, picture, note;
        // Several pictures share one, so each of them can be small.
        const options = image === 'none' ? {} : { picture: true, area, ...(frames > 1 ? { wide: SMALL } : {}) };
        try { view = await read(inner => target.hands.view({ ...options, signal: inner }), join(target.gone.signal, signal), SEE_LIMIT_MS); }
        catch (error) {
            return this.target === target
                ? { window: { title: target.window.title }, unseen: true, note: explain(error, t(error?.name === 'TimeoutError' ? 'hint.slow' : 'hint.unseen')) } : {};
        }
        const { frame, width, height, items: all = [] } = view;
        const items = all.slice(0, MAX_ITEMS).map(brief);
        const notices = target.hands.notices?.() ?? [];
        if (notices.length) note = notices.join(t('hint.joint'));
        if (all.length > MAX_ITEMS) note = t('hint.manyTexts', MAX_ITEMS);
        if (image !== 'none') {
            try {
                if (frames > 1) {
                    const images = [view.image];
                    while (images.length < frames) {
                        await pause(every, undefined, { signal });
                        images.push((await read(inner => target.hands.view({ ...options, signal: inner }), join(target.gone.signal, signal), SEE_LIMIT_MS)).image);
                    }
                    picture = await renderStrip(images);
                } else picture = await renderPicture(view.image, image === 'numbered' ? all.slice(0, MAX_ITEMS) : [], image === 'grid', area);
            }
            catch { note = t('hint.noPicture'); }
        }
        // The user may have taken the window back while it was being captured.
        if (this.target !== target) return {};
        target.frames.set(String(frame), frame);
        if (target.frames.size > 16) target.frames.delete(target.frames.keys().next().value);
        return { window: { title: target.window.title, width, height }, frame, items, ...(picture ? { picture } : {}), note };
    }

    // An AI that just connected, or got a window, has not heard the rules yet.
    arrive() {
        this.briefed = undefined;
        this.toldPlan = undefined;
    }

    // The rules count for the language they were told in. After a change the AI hears them again, and goes on in the new one.
    async briefing() {
        this.briefed = language();
        const { language: voice } = this.cast(), lines = voice ? t('ai.dubbed', voice) : t('ai.lines');
        try { return { rules: await this.rules(this.target.live) || t('rules.off'), language: lines }; }
        catch { return { rules: t('rules.unreadable'), language: lines }; }
    }

    async look({ image, area, frames, every, wait = 0, script = false, until, rules = false } = {}, signal) {
        const leave = this.presence.enter('calling');
        try {
            this.expire();
            const told = this.target && this.rules && (rules || this.briefed !== language()) ? await this.briefing() : undefined;
            // An AI that just arrived learns which programs earlier ones left for this game.
            const tools = told && this.toolbox.names.length ? { scripts: this.toolbox.names } : {};
            const news = told || this.inputs.length || this.unseen.length || this.v !== this.shown || (this.program && this.program.state !== 'running');
            const goal = wait > 0 && until && !news ? this.condition(until) : undefined;
            const lull = wait > 0 && !news && this.target?.live && !(script && this.program) ? this.lull() : undefined;
            const idle = wait > 0 && !news && !await this.wait(wait * 1000, signal, () => true, { test: goal?.test, lull: lull?.test });
            const { note, ...seen } = await this.see(signal, image && image !== 'none' ? image : area ? 'grid' : frames ? 'plain' : 'none', { area, frames, every });
            if (signal?.aborted) fail('INTERRUPTED', t('play.cancelled'));
            const results = this.unseen;
            this.unseen = [];
            // Without this hint a client that never acknowledges would call again and again without waiting.
            const pending = wait > 0 && this.inputs.length ? t('hint.pending') : undefined;
            // The user may have spoken while the window was being read.
            // The plan comes along when the AI has to decide what to do next.
            const slow = lull?.met ? Math.round(Math.max(0, ...this.pauses) / 1000) : 0;
            const longer = slow > 15 ? t('hint.longer', slow) : undefined;
            const { board } = this.tables;
            const plan = (idle || goal?.met || lull?.met) && board !== undefined ? this.planned(board) : {};
            const { note: missing, ...photos } = await this.photos();
            return this.reply({ ...(goal?.met ? { met: true } : {}), ...(lull?.met ? { quiet: true } : {}), ...(idle && !this.inputs.length ? { idle } : {}), results, grant: this.granted(), ai: this.presence.state, ...told, ...tools, ...seen, ...plan, ...photos,
                note: [note, pending, goal?.problem, longer, missing].filter(Boolean).join(t('hint.joint')) });
        } finally { leave(); }
    }

    // A plan that is the same as last time only costs room.
    planned(name) {
        const board = this.tables.read(name), text = JSON.stringify(board);
        if (text === this.toldPlan) return {};
        this.toldPlan = text;
        return { board };
    }

    condition(formula) {
        const goal = { met: false, problem: undefined, wrong: false };
        goal.test = () => {
            const value = this.tables.holds(formula), fault = value instanceof Fault;
            goal.wrong = fault && !PENDING.includes(value.code);
            goal.problem = goal.wrong ? t('hint.untilWrong', value.code) : fault ? t('hint.untilUnknown') : undefined;
            goal.met = value === true;
            return goal.met || goal.wrong;
        };
        return goal;
    }

    // On a show nobody should have to listen to silence. Tells once for every talk that its end is near, and again
    // when the AI let the time pass.
    lull() {
        const lull = { met: false };
        // An AI that is slow to go on is told earlier.
        const leadMs = Math.min(MAX_LEAD_MS, Math.max(this.pace.leadMs, ...this.pauses.map(ms => ms * 1.1)));
        lull.test = () => {
            const { talks, warned } = this;
            const now = this.clock.now();
            if ((this.cast().speakingMs ?? 0) > leadMs || (warned?.talks === talks && now - warned.at < leadMs)) return false;
            this.warned = { talks, at: now, first: warned?.talks === talks ? warned.first : now };
            return lull.met = true;
        };
        return lull;
    }

    // Accounts and plans. They need no window, but they can show what the window says.
    async table(input, _signal, { whole = false } = {}) {
        this.presence.touch();
        const { name, ...changes } = input;
        try {
            if (Object.keys(changes).length) this.tables.write(input);
            const read = () => input.drop ? {} : { table: whole || !Object.keys(changes).length ? this.tables.read(name) : this.tables.echo(input) };
            read();
            if (this.tables.live) await this.glance();
            this.publish();
            return this.reply({ ...read(), tables: this.tables.names });
        } catch (error) {
            if (/^[A-Z_]+$/.test(error.code)) fail(error.code, error.message);
            throw error;
        }
    }

    async act({ v, frame, steps }, signal) {
        const leave = this.presence.enter('calling');
        try {
            const outdated = v !== this.v;
            this.acknowledge(v);
            this.expire();
            if (outdated) return await this.report([], signal, { outdated });
            if (this.run && this.program?.state !== 'running') return this.reply({ busy: true, results: [] });
            if (this.target?.mode !== 'play') {
                return await this.report([{ step: 1, do: steps[0].do, result: 'not_sent', reason: 'no_grant' }], signal);
            }
            if (this.halted) return await this.report([{ step: 1, do: steps[0].do, result: 'not_sent', reason: 'stopped' }], signal);
            this.target.begun = true;
            // The AI takes the hands back from its own program.
            await this.endProgram('replaced');
            if (v !== this.v) return await this.report([], signal, { outdated: true });
            if (this.run) return this.reply({ busy: true, results: [] });
            const { results, reason } = await this.execute(steps, frame, signal);
            return await this.report(results, signal, reason === 'outdated' ? { outdated: true } : {});
        } finally { leave(); }
    }

    /**
     * Starts a program of the AI. It uses the same steps as `act` and is bound to the version, the grant and
     * the window it started with. Whatever would end a plan ends the program in the same tick.
     */
    async script({ v, name = t('script.name'), code, args, seconds, stop }, signal) {
        const leave = this.presence.enter('calling');
        try {
            const outdated = v !== this.v;
            this.acknowledge(v);
            this.expire();
            if (outdated) return await this.report([], signal, { outdated });
            const refuse = reason => this.reply({ grant: this.granted(), script: { name, state: 'refused', reason } });
            if (this.halted) return refuse('stopped');
            if (this.target?.mode !== 'play') return refuse('no_grant');
            if (!stop && !this.target.scripts) return refuse('scripts_off');
            // A program that is started again by its name runs as long as before.
            const known = code ? { code } : this.toolbox.get(name);
            if (!stop && !known) return refuse('unknown_name');
            if (this.run && this.program?.state !== 'running') return this.reply({ busy: true });
            await this.endProgram(stop ? 'stopped' : 'replaced');
            if (v !== this.v) return await this.report([], signal, { outdated: true });
            if (stop) return this.reply({ grant: this.granted() });
            if (this.run || this.program?.state === 'running') return this.reply({ busy: true });
            const tool = { code: known.code, args: args ?? known.args ?? {}, seconds: seconds ?? known.seconds ?? 120 };
            this.toolbox.keep(name, tool);
            this.target.begun = true;
            const program = this.launch({ name, ...tool });
            // Mistakes in the code mostly show at once and are worth waiting for.
            await Promise.race([program.over, pause(this.pace.launchMs, undefined, { ref: false })]);
            return this.reply({ grant: this.granted(), ...await this.photos() });
        } finally { leave(); }
    }

    launch({ name, code, args, seconds }) {
        const over = Promise.withResolvers();
        const program = this.program = { name, state: 'running', since: this.clock.now(), steps: {}, missed: [], log: [], told: 0, shots: [],
            frame: undefined, abort: new AbortController(), over: over.promise, leave: this.presence.enter('running', { counts: false }) };
        const calls = {
            look: () => this.programLook(program),
            act: ({ steps }) => this.programAct(program, steps),
            say: cue => this.programSay(cue),
            hold: state => this.programHold(program, state),
            raw: ({ method, params }) => this.programRaw(program, method, params),
            shapes: () => this.programSense(program, 'shapes'),
            pixels: async input => {
                const { area, columns } = parsed(direct.pixels, input, 'bad.pixels');
                const { width, height, data } = await this.programSense(program, 'pixels', area, columns);
                return { width, height, area, data: data.toString('base64') };
            },
            shot: async input => {
                const { name: title, area } = parsed(direct.shot, input, 'bad.shot');
                const { hands } = this.reach();
                const { image } = await read(inner => hands.view({ picture: true, area, wide: SMALL, signal: inner }), program.abort.signal, SEE_LIMIT_MS);
                program.shots = [...program.shots, { title, image }].slice(-MAX_SHOTS);
                return null;
            },
            table: async input => (await this.table(parsed(schemaIn(language()).inputs.table, input, 'bad.table'), undefined, { whole: true })).table ?? null,
            calc: async ({ formula }) => {
                // A program acts on what it reads, so an old number would make it overshoot.
                await this.glance(20);
                const value = this.tables.calculate(String(formula), undefined);
                return value instanceof Fault ? null : value;
            },
            until: async ({ formula, seconds: most }) => {
                const goal = this.condition(String(formula));
                const end = this.clock.now() + Math.min(Math.max(most || 0, 0), 600) * 1000;
                while (!goal.test() && this.clock.now() < end) {
                    await pause(this.pace.watchMs, undefined, { signal: program.abort.signal });
                    await this.glance();
                }
                if (goal.wrong) throw new Error(goal.problem);
                return goal.met;
            },
            sleep: ({ ms }) => pause(Math.min(Math.max(ms || 0, 0), 600_000), undefined, { signal: program.abort.signal }).then(() => null)
        };
        const id = randomUUID().slice(0, 8), { live } = this.target;
        const show = () => this.stage('program', { id, live, name, code, args, state: program.state, log: program.log.slice(-10), error: program.error, line: program.line, value: program.value });
        show();
        const guarded = Object.fromEntries(Object.entries(calls).map(([key, call]) => [key, async args => {
            if (program.state !== 'running') throw new Error(t('script.over'));
            return call(args);
        }]));
        program.end = startScript({
            code, args, tools: this.toolbox.codes(name), calls: guarded, limitMs: seconds * 1000,
            onLog: text => {
                if (program.log.length === MOST_LOGS) return;
                program.log.push(text);
                // Several lines often follow each other at once.
                program.showing ??= setTimeout(() => { program.showing = undefined; show(); }, SHOW_EVERY_MS);
            },
            onEnd: outcome => {
                Object.assign(program, outcome, { ended: this.clock.now() });
                clearTimeout(program.showing);
                show();
                program.abort.abort();
                if (this.run?.program === program) {
                    this.interrupt(this.run, 'cancelled');
                    void letGo(this.run.target.hands);
                }
                if (program.holding) void letGo(program.holding);
                program.leave();
                over.resolve();
                for (const wake of [...this.waits]) wake();
            }
        });
        return program;
    }

    // Keys and the pointer stay as they are until the program changes them or ends. Nothing is checked afterwards,
    // because a program that steers has to look and correct many times in a second.
    async programHold(program, input) {
        const { hands } = this.reach();
        const state = parsed(direct.hold, input, 'bad.hold');
        if (!hands.hold) throw new Error(t('script.noHold'));
        program.holding = hands;
        await hands.hold(state, { signal: program.abort.signal });
        this.readings.stale = true;
        return null;
    }

    // Whatever the other functions do not offer can be put together from single messages of the browser.
    async programRaw(program, method, params) {
        const { hands } = this.reach();
        if (!hands.raw) throw new Error(t('script.noRaw'));
        program.holding = hands;
        this.readings.stale = true;
        return await hands.raw(String(method), params ?? {}, { signal: program.abort.signal }) ?? null;
    }

    async programSense(program, name, ...args) {
        const { hands } = this.reach();
        if (!hands[name]) throw new Error(t(name === 'shapes' ? 'script.noShapes' : 'script.noPixels'));
        return read(() => hands[name](...args), program.abort.signal, SEE_LIMIT_MS);
    }

    // Direct input passes the same gate as every step.
    reach() {
        this.expire();
        if (this.halted || this.target?.mode !== 'play') throw new Error(t('script.noGrant'));
        return this.target;
    }

    // Resolves once the hands are free again.
    async endProgram(reason) {
        if (this.program?.state !== 'running') return;
        this.program.end({ state: 'stopped', reason });
        await this.run?.done;
    }

    async programLook(program) {
        for (let left = 2; ; left--) {
            const { frame, items, note } = await this.see(program.abort.signal);
            if (frame !== undefined) {
                program.frame = frame;
                return { frame, items };
            }
            if (!left) throw new Error(note ?? t('script.unseen'));
            await pause(1000, undefined, { signal: program.abort.signal });
        }
    }

    async programAct(program, input) {
        const steps = parsed(schemaIn(language()).steps, input, 'bad.steps');
        if (program.frame === undefined && steps.some(({ target }) => target && !target.text)) throw new Error(t('script.lookFirst'));
        const { results, failed } = await this.execute(steps, program.frame, undefined, program);
        // Whatever was read before belongs to the time before the input.
        this.readings.stale = true;
        for (const { result } of results) program.steps[result] = (program.steps[result] ?? 0) + 1;
        if (failed) program.missed = [...program.missed, failed].slice(-3);
        return results;
    }

    programSay(input) {
        const { complete, inputs } = schemaIn(language());
        const { v: _v, reply: _reply, thought, lines, ...cue } = parsed(complete.say(inputs.say), input, 'bad.say');
        this.speak(thought ? 'thought' : 'say', lines ?? [cue]);
        return true;
    }

    // Sentences that are said in one breath belong to one talk. Each of them has a caption and a face of its own.
    speak(kind, lines) {
        const id = randomUUID().slice(0, 8);
        const single = lines.length === 1;
        let accepted = false;
        for (const [index, { pause: rest, ...cue }] of lines.entries()) {
            this.listenTo(kind, cue);
            accepted = this.stage('perform', { id: single ? id : `${id}-${index + 1}`, kind, cue, ...(single ? {} : { talk: id, pause: rest }) });
        }
        if (kind !== 'thought') this.talks++;
        return accepted;
    }

    // Tells the AI how its program is doing. The end of a program is told once.
    progress() {
        const { program } = this;
        if (!program) return {};
        const { name, state, steps, missed, value, error, reason } = program;
        // Every line is told once. The last ones say how it ended.
        const fresh = program.log.slice(program.told), log = fresh.length > TOLD_LOGS ? [t('hint.moreLines', fresh.length - TOLD_LOGS), ...fresh.slice(-TOLD_LOGS)] : fresh;
        program.told = program.log.length;
        const seconds = Math.round(((program.ended ?? this.clock.now()) - program.since) / 1000);
        if (state !== 'running') this.program = null;
        return { script: { name, state, seconds, steps, ...Object.fromEntries(Object.entries({
            reason, error, value, log: log.length ? log : undefined, missed: missed.length ? missed : undefined
        }).filter(([, field]) => field !== undefined)) } };
    }

    // What a program photographed goes to the AI once the program is over.
    async photos() {
        const { program } = this;
        if (!program?.shots.length || program.state === 'running') return {};
        const shots = program.shots.splice(0);
        try { return { picture: await renderStrip(shots.map(({ image }) => image)), shots: shots.map(({ title }) => title) }; }
        catch { return { note: t('hint.noShots') }; }
    }

    // Results that never reached the AI are kept for its next look.
    async report(results, signal, fields = {}) {
        const { window, ...seen } = await this.see(signal);
        if (signal?.aborted) {
            this.unseen = [...this.unseen, ...results].slice(-MAX_UNSEEN);
            fail('INTERRUPTED', t('play.cancelled'));
        }
        const grant = this.target?.mode === 'play' ? {} : { grant: this.granted() };
        return this.reply({ ...fields, results, ...grant, ...seen });
    }

    async execute(steps, frame, signal, program) {
        const { target } = this;
        const { promise: done, resolve: finish } = Promise.withResolvers();
        const run = this.run = { target, program, done, v: this.v, abort: new AbortController(), reason: undefined };
        const cancel = () => {
            this.interrupt(run, 'cancelled');
            void letGo(target.hands);
        };
        if (signal?.aborted) cancel();
        else signal?.addEventListener('abort', cancel, { once: true });
        // The only judge of whether input may still be sent. It has to stay synchronous.
        const denied = () => {
            this.expire();
            if (run.reason) return run.reason;
            if (this.target !== target) return 'no_grant';
            return this.v === run.v ? undefined : 'outdated';
        };
        const lines = this.rehearse(steps);
        // A program does not prove that the AI is still there.
        const leave = program ? () => {} : this.presence.enter('acting');
        const results = [];
        let failed;
        try {
            for (const [index, step] of steps.entries()) {
                const outcome = await takeStep(step, {
                    hands: target.hands, frame: target.frames.get(String(frame)) ?? frame, signal: run.abort.signal,
                    denied, speak: kind => lines.speak(index, kind), pace: this.pace
                });
                results.push({ step: index + 1, do: step.do, ...outcome });
                const { result } = outcome;
                const missed = result === 'none' || (result === 'changed' && !!step.expect);
                if (!denied()) {
                    if (result === 'hit') lines.speak(index, 'hit');
                    if (missed) lines.speak(index, 'miss');
                }
                lines.drop(index);
                // Reading hints one after the other goes on when one of them has nothing to say.
                if (step.do === 'hover' && !step.expect && result === 'none') continue;
                if (missed || !['hit', 'changed'].includes(result)) { failed = results.at(-1); break; }
            }
        } finally {
            signal?.removeEventListener('abort', cancel);
            this.run = null;
            finish();
            leave();
            lines.drop();
        }
        return { results, failed, reason: run.reason };
    }

    // Lines are prepared before the first step, so that a result can be spoken the moment it is known.
    rehearse(steps) {
        const act = randomUUID().slice(0, 8);
        const lines = steps.flatMap(({ say, thought }, index) =>
            Object.entries({ thought, before: say?.before, hit: say?.hit, miss: say?.miss }).filter(([, line]) => line)
                .map(([kind, line]) => ({ id: `${act}-${index + 1}-${kind}`, index, kind,
                    cue: typeof line === 'string' ? { text: line } : line })));
        for (const { kind, cue } of lines) this.listenTo(kind, cue);
        let ready = lines.filter(line => line.kind !== 'thought');
        if (ready.length) this.stage('prepare', ready.map(({ id, cue }) => ({ id, cue })));
        return {
            speak: (index, kind) => {
                const line = lines.find(item => item.index === index && item.kind === kind);
                if (!line) return;
                ready = ready.filter(item => item !== line);
                if (kind !== 'thought') this.talks++;
                this.stage('perform', { id: line.id, kind, cue: line.cue });
            },
            // Without an index this drops everything that was never spoken.
            drop: index => {
                const unused = ready.filter(line => index === undefined || line.index === index);
                ready = ready.filter(line => !unused.includes(line));
                if (unused.length) this.stage('discard', unused.map(line => line.id));
            }
        };
    }

    // What the stage says about the character. It is optional like everything else about it.
    cast() {
        try {
            const status = this.presentation.status();
            Promise.resolve(status).catch(() => {});
            return status ?? {};
        } catch { return {}; }
    }

    // The names a cue may use depend on the chosen model.
    motions() {
        return (this.cast().motions ?? []).filter(name => name.length <= 40).slice(0, 40);
    }

    // Notices lines that the voice cannot read, so that the next reply can tell the AI.
    listenTo(kind, cue) {
        if (kind !== 'thought' && unreadable(this.cast().audio, cue)) this.unread = true;
    }

    say({ v, reply, thought, lines, ...cue }) {
        this.presence.touch();
        if (v !== undefined) this.acknowledge(v);
        // An answered sentence is settled, even when the AI leaves out the version.
        if (reply) this.inputs = this.inputs.filter(item => item.id !== reply);
        if (!thought && this.warned?.talks === this.talks) this.pauses = [...this.pauses, this.clock.now() - this.warned.first].slice(-5);
        if (this.target && !thought) this.target.begun = true;
        const accepted = this.speak(thought ? 'thought' : reply ? 'reply' : 'say', lines ?? [cue]);
        // A headless service only prints the line. The AI should know that nobody hears it.
        const audience = accepted && this.cast().mode !== 'events';
        return this.reply({ accepted, note: audience ? undefined : t('hint.nobody') });
    }
}

module.exports = { PlayLoop };

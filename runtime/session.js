'use strict';

const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { createAdapter, validateParams } = require('./profiles');
const { encodeFrame } = require('./frames');
const { presetFor, presetSchema, info } = require('./modes');

class SessionError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function fail(code, message) {
    throw new SessionError(code, message);
}

function ensureActive(target, signal) {
    if (signal?.aborted || target.abort.signal.aborted) fail('INTERRUPTED', '请求已取消或会话已变更');
}

function whileConnected(promise, signal) {
    if (!signal) return promise;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const cancel = () => reject(new SessionError('INTERRUPTED', '请求已取消'));
        signal.addEventListener('abort', cancel, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
}

function availableActions(profile, sample) {
    return profile.actions.filter(item => !sample.actions || sample.actions.includes(item.id));
}

function matchesEvent(event, questionsOnly, interactionsOnly) {
    if (questionsOnly) return event.type === 'question';
    return !interactionsOnly || ['question', 'panel_action', 'panel_closed'].includes(event.type);
}

// The adapter's revision may deliberately ignore animation or clock changes.
function sameState(previous, sample) {
    if (!previous) return false;
    if (sample.revision === undefined) return isDeepStrictEqual(previous, sample);
    return previous.revision === sample.revision && previous.scene === sample.scene &&
        isDeepStrictEqual(previous.actions, sample.actions);
}

function selectedFacts(data, fields = []) {
    const entries = [];
    for (const field of fields) {
        const value = field.split('.').reduce((cursor, name) =>
            cursor && typeof cursor === 'object' && Object.hasOwn(cursor, name) ? cursor[name] : undefined, data);
        if (typeof value === 'boolean' || Number.isFinite(value) ||
            (typeof value === 'string' && value.length > 0 && value.length <= 72)) entries.push([field, value]);
    }
    return entries.length ? Object.fromEntries(entries) : undefined;
}

class GameSession extends EventEmitter {
    constructor({ adapterFactory = createAdapter, now = Date.now, home, preset = presetFor(), profile } = {}) {
        super();
        this.adapterFactory = adapterFactory;
        this.now = now;
        this.target = null;
        this.journal = [];
        this.sequence = 0;
        this.requests = new Map();
        this.home = home;
        this.profile = profile;
        this.preset = presetSchema.parse(preset);
        this.inbox = [];
        this.scope = new AbortController();
        this.waiters = new Set();
    }

    record(type, detail = {}) {
        const event = { sequence: ++this.sequence, at: this.now(), type, ...detail };
        this.journal.push(event);
        if (this.journal.length > 128) this.journal.shift();
        this.emit('event', event);
        for (const listener of this.waiters) listener(event);
        return event;
    }

    configure(profile, preset = this.preset) {
        if (this.target) fail('ALREADY_CONNECTED', '请先断开当前游戏');
        const next = presetSchema.parse(preset);
        this.scope.abort();
        this.scope = new AbortController();
        this.inbox = [];
        this.journal = [];
        this.requests.clear();
        this.profile = profile;
        this.preset = next;
        this.record('configured', { game: profile?.name, role: next.role });
    }

    requireFeature(feature) {
        if (!this.preset.capabilities[feature]) fail('DISABLED', '用户已在当前预设中关闭此能力');
    }

    postInput(text, source = 'text', confidence) {
        this.requireFeature('questions');
        if (typeof text !== 'string' || !text.trim() || text.length > 1000) fail('BAD_INPUT', '问题须为 1 到 1000 个字符');
        const item = { id: randomUUID(), text: text.trim(), at: this.now(), source,
            observationId: this.target?.observationId, scene: this.target?.sample?.scene };
        if (Number.isFinite(confidence)) item.confidence = confidence;
        this.inbox.push(item);
        if (this.inbox.length > 16) this.inbox.shift();
        this.record('question', { question: item });
        return item;
    }

    events(after, limit = 12, questionsOnly = false, interactionsOnly = false) {
        const cursor = after ?? 0;
        const entries = this.journal.filter(event => event.sequence > cursor && matchesEvent(event, questionsOnly, interactionsOnly));
        // A snapshot shows the tail. An explicit consumer cursor must never jump over unread inputs.
        const events = after === undefined ? entries.slice(-limit) : entries.slice(0, limit);
        const hasMore = after !== undefined && entries.length > limit;
        const truncated = (after === undefined && entries.length > limit) || cursor > this.sequence ||
            (this.journal.length > 0 && cursor + 1 < this.journal[0].sequence);
        return { latest: hasMore ? events.at(-1).sequence : this.sequence, truncated, hasMore, events };
    }

    async waitForEvents({ after, limit = 12, waitMs = 0, questionsOnly = false, interactionsOnly = false } = {}, signal) {
        const relevant = event => matchesEvent(event, questionsOnly, interactionsOnly);
        const read = () => this.events(after, limit, questionsOnly, interactionsOnly);
        const available = read();
        if (available.events.length || !waitMs || after > this.sequence) return available;
        if (this.waiters.size >= 24) fail('BUSY', '等待事件的客户端过多');
        const combined = signal ? AbortSignal.any([signal, this.scope.signal]) : this.scope.signal;
        combined.throwIfAborted();
        return new Promise((resolve, reject) => {
            const finish = error => {
                clearTimeout(timer);
                combined.removeEventListener('abort', cancel);
                this.waiters.delete(wake);
                if (error) reject(error);
                else resolve(read());
            };
            const cancel = () => finish(new SessionError('INTERRUPTED', '已切换预设、游戏或取消请求'));
            const wake = event => { if (relevant(event)) finish(); };
            const timer = setTimeout(finish, waitMs);
            this.waiters.add(wake);
            combined.addEventListener('abort', cancel, { once: true });
        });
    }

    status() {
        const target = this.target;
        const details = {
            event: this.sequence, role: this.preset.role, control: this.preset.role === 'player',
            selected: this.profile?.id, pendingQuestions: this.inbox.length
        };
        if (!target) return { ...details, phase: 'offline' };
        return {
            ...details, phase: target.phase,
            game: { id: target.profile.id, name: target.profile.name, adapter: target.profile.adapter },
            frame: this.preset.capabilities.frames && !!target.adapter.capture &&
                (target.profile.adapter !== 'manual' || !!target.sample?.state.hasFrame), busy: target.acting,
            observationId: target.observationId, observedAt: target.observedAt,
            lastAction: target.lastAction
        };
    }

    async connect(profile) {
        if (this.target) fail('ALREADY_CONNECTED', '请先断开当前游戏');
        if (profile !== this.profile) this.configure(profile);
        const target = {
            adapter: this.adapterFactory(profile, { mode: this.preset.role, home: this.home }), profile, abort: new AbortController(),
            phase: 'connecting', acting: false, reading: null, lastAction: null
        };
        this.target = target;
        this.record('connecting', { game: profile.name });
        const signal = target.abort.signal;
        try {
            await target.adapter.connect({ signal });
            ensureActive(target, signal);
            const result = await this.read(target, true, signal);
            ensureActive(target, signal);
            target.phase = 'ready';
            this.record('connected', { game: profile.name, scene: result.scene });
            return result;
        } catch (error) {
            if (this.target === target) {
                this.record('error', { message: '游戏连接失败, 请在本机检查所选配置' });
                await this.disconnect();
            }
            throw error;
        }
    }

    async disconnect() {
        const target = this.target;
        if (!target) return;
        this.target = null;
        target.abort.abort();
        this.requests.clear();
        this.record('disconnected', { game: target.profile.name });
        await target.adapter.close();
    }

    pause() {
        const target = this.target;
        if (!target || target.phase === 'paused') return this.status();
        if (target.phase !== 'ready') fail('NOT_READY', '目标尚未就绪, 可断开连接');
        target.phase = 'paused';
        target.abort.abort();
        target.observationId = undefined;
        target.sample = null;
        this.record('paused');
        return this.status();
    }

    async resume() {
        const target = this.target;
        if (!target || target.phase !== 'paused') fail('NOT_PAUSED', '当前未暂停');
        if (target.acting || target.reading) fail('BUSY', '上一次操作正在结束, 请稍后恢复');
        target.abort = new AbortController();
        const signal = target.abort.signal;
        try {
            const snapshot = await this.read(target, true, signal);
            ensureActive(target, signal);
            target.phase = 'ready';
            this.record('resumed');
            return snapshot;
        } catch (error) {
            target.abort.abort();
            throw error;
        }
    }

    ready() {
        const target = this.target;
        if (!target) fail('OFFLINE', '请先用 game_session 或 CLI 连接已配置的游戏');
        if (target.phase === 'paused') fail('PAUSED', '已暂停, 只有用户可以恢复');
        if (target.phase !== 'ready') fail('NOT_READY', '正在连接游戏');
        return target;
    }

    snapshot(target) {
        const { sample, profile, observationId, observedAt, lastAction } = target;
        return {
            observationId, observedAt, scene: sample.scene, summary: sample.summary,
            state: sample.state, actions: this.preset.role === 'player' ? availableActions(profile, sample) : [],
            queries: this.queries(), lastAction
        };
    }

    describe() {
        const profile = this.profile;
        return {
            preset: info(this.preset),
            game: profile && { id: profile.id, name: profile.name, version: profile.gameVersion, adapter: profile.adapter },
            sources: this.preset.capabilities.guidance ? profile?.sources || [] : [],
            questions: this.preset.capabilities.questions ? this.inbox : [],
            status: this.status(), queries: this.queries()
        };
    }

    queries() {
        if (!this.preset.capabilities.queries) return [];
        return this.target?.adapter.queries?.() || [];
    }

    async query(id, params, signal, evidenceId) {
        this.requireFeature('queries');
        const target = this.ready();
        const spec = this.queries().find(item => item.id === id);
        if (!spec) fail('NO_QUERY', '游戏没有提供该只读查询');
        if (!validateParams(spec, params)) fail('INVALID_PARAMS', '查询参数不符合声明');
        const combined = signal ? AbortSignal.any([target.abort.signal, signal]) : target.abort.signal;
        ensureActive(target, combined);
        const data = await target.adapter.query(id, params, { signal: combined });
        ensureActive(target, combined);
        const event = this.record('query', { queryId: id, source: spec.label, summary: `读取了${spec.label}`, observationId: target.observationId,
            facts: selectedFacts(data, target.profile.queryFacts?.[id]) });
        const historyId = await evidenceId?.(event);
        ensureActive(target, combined);
        return { id, data, at: event.at, ...(historyId ? { historyId } : {}) };
    }

    async share(details) {
        const target = this.ready();
        if (!target.adapter.share) fail('NO_SHARE', '当前配置不接受手动分享');
        if (details.bytes) this.requireFeature('frames');
        if (target.reading || target.sharing) fail('BUSY', '正在更新, 请稍后再试');
        const signal = target.abort.signal;
        target.sharing = true;
        try {
            await target.adapter.share(details);
            ensureActive(target, signal);
            return await this.read(target, true, signal);
        } finally { target.sharing = false; }
    }

    async read(target, fresh, signal) {
        ensureActive(target, signal);
        if (!fresh && target.sample && this.now() - target.observedAt < target.profile.cacheMs) {
            return this.snapshot(target);
        }
        // One capture serves concurrent waiters. A single client cancelling must not cancel other readers.
        if (!target.reading) {
            const generation = target.abort.signal;
            target.reading = (async () => {
                const sample = await target.adapter.observe({ signal: generation });
                ensureActive(target, generation);
                if (Buffer.byteLength(JSON.stringify(sample)) > 64 * 1024) {
                    fail('STATE_TOO_LARGE', '请在适配器中将状态摘要限制为 64 KiB 以内');
                }
                const changed = !sameState(target.sample, sample);
                if (changed || this.now() - target.observedAt >= target.profile.maxAgeMs) target.observationId = randomUUID();
                target.observedAt = this.now();
                target.sample = sample;
                const hasEvidence = target.profile.adapter !== 'manual' || sample.state.description || sample.state.hasFrame;
                if (changed && hasEvidence) this.record('observed', { scene: sample.scene, summary: sample.summary,
                    observationId: target.observationId, source: target.profile.adapter });
                return this.snapshot(target);
            })().catch(error => {
                target.sample = null;
                target.observationId = undefined;
                throw error;
            }).finally(() => { target.reading = null; });
        }
        return whileConnected(target.reading, signal);
    }

    async observe({ fresh = false, after, waitMs = 0 } = {}, signal) {
        const target = this.ready();
        const combined = signal ? AbortSignal.any([target.abort.signal, signal]) : target.abort.signal;
        const deadline = performance.now() + waitMs;
        for (;;) {
            ensureActive(target, combined);
            if (target.acting || target.sharing) {
                if (!after || !waitMs) fail('BUSY', '动作执行中, 请等待回执');
            } else {
                const result = await this.read(target, fresh, combined);
                ensureActive(target, combined);
                if (!after || result.observationId !== after) return result;
            }
            const remaining = deadline - performance.now();
            if (remaining <= 0) return { unchanged: true, observationId: after, busy: target.acting || !!target.sharing };
            await wait(Math.min(remaining, target.profile.pollMs), undefined, { signal: combined });
            fresh = true;
        }
    }

    async frame(options = {}, signal) {
        this.requireFeature('frames');
        const target = this.ready();
        if (!target.adapter.capture || (target.profile.adapter === 'manual' && !target.sample?.state?.hasFrame)) {
            fail('NO_FRAME', '当前没有可读取的游戏截图');
        }
        const combined = signal ? AbortSignal.any([target.abort.signal, signal]) : target.abort.signal;
        const snapshot = await this.observe({ fresh: !!options.fresh }, combined);
        const bytes = await target.adapter.capture({ signal: combined, width: options.width, region: options.region });
        const image = await encodeFrame(bytes, options);
        ensureActive(target, combined);
        if (snapshot.observationId !== target.observationId || target.acting) {
            fail('STALE', '取图期间局面已变化, 请重新取图');
        }
        return { observationId: snapshot.observationId, scene: snapshot.scene, ...image };
    }

    resolveQuestion(id) {
        this.requireFeature('questions');
        const index = this.inbox.findIndex(item => item.id === id);
        if (index < 0) fail('QUESTION_GONE', '问题不存在或已经答复');
        this.inbox.splice(index, 1);
    }

    answer({ replyTo, text }) {
        this.resolveQuestion(replyTo);
        const event = this.record('answer', { replyTo, text });
        return { accepted: true, sequence: event.sequence };
    }

    say(cue) {
        this.requireFeature('narration');
        if (cue.replyTo) this.resolveQuestion(cue.replyTo);
        const event = this.record('commentary', { cue });
        return { accepted: true, sequence: event.sequence };
    }

    act(input, signal) {
        if (this.preset.role !== 'player') fail('READ_ONLY', '当前预设只读, 仅用户可切换到主控主播');
        if (input.commentary) {
            this.requireFeature('narration');
            if (input.commentary.replyTo) fail('INVALID_PARAMS', '请单独使用 vtb_say 回复问题');
        }
        const previous = this.requests.get(input.requestId);
        if (previous) {
            if (!isDeepStrictEqual(previous.input, input)) {
                fail('REQUEST_CONFLICT', '相同请求号用于不同内容, 请为新操作生成新请求号');
            }
            return previous.result;
        }
        const target = this.ready();
        ensureActive(target, signal);
        if (target.acting || target.reading) fail('BUSY', '有正在进行的操作, 请先重新观察');
        if (!target.sample || target.observationId !== input.observationId ||
            this.now() - target.observedAt >= target.profile.maxAgeMs) {
            fail('STALE', '观察已失效, 请重新观察后决定动作');
        }
        const definition = availableActions(target.profile, target.sample).find(item => item.id === input.action);
        if (!definition) fail('ACTION_UNAVAILABLE', '当前画面没有该动作');
        if (!validateParams(definition, input.params)) fail('INVALID_PARAMS', '动作参数与当前画面声明的范围不符');
        const revision = target.sample.revision;
        target.acting = true;
        target.sample = null;
        target.observationId = undefined;
        // Consume the observation before dispatch so even different IDs cannot double-click.
        const result = Promise.resolve().then(() => this.dispatch(target, input, revision, signal));
        this.requests.set(input.requestId, { input, result });
        if (this.requests.size > 256) this.requests.delete(this.requests.keys().next().value);
        return result;
    }

    async dispatch(target, input, revision, signal) {
        const { requestId, action, params, commentary } = input;
        const combined = signal ? AbortSignal.any([target.abort.signal, signal]) : target.abort.signal;
        let sent = false;
        try {
            ensureActive(target, combined);
            this.record('action', { requestId, action, params });
            ensureActive(target, combined);
            const operation = target.adapter.act(action, params, { signal: combined, requestId, revision });
            sent = true;
            if (commentary) this.say(commentary);
            const receipt = await operation;
            ensureActive(target, combined);
            target.lastAction = { requestId, action, outcome: receipt.dryRun ? 'dry-run' : 'acknowledged',
                summary: receipt.summary, verification: receipt.verification };
            this.record('receipt', target.lastAction);
            if (input.observe === false) return { receipt: target.lastAction };
            try {
                if (target.profile.settleMs) await wait(target.profile.settleMs, undefined, { signal: combined });
                const observation = await this.read(target, true, combined);
                return { receipt: target.lastAction, observation };
            } catch {
                return { receipt: target.lastAction, observationPending: true };
            }
        } catch (error) {
            if (!sent) throw error;
            target.lastAction = { requestId, action, outcome: 'unknown', summary: '未能确认执行结果, 请先重新观察, 不要补发动作' };
            if (this.target === target) this.record('receipt', target.lastAction);
            throw new SessionError('OUTCOME_UNKNOWN', target.lastAction.summary);
        } finally {
            target.acting = false;
            this.emit('idle');
        }
    }
}

module.exports = { GameSession, SessionError };

'use strict';

const { createNotebook } = require('./notebook');
const { field } = require('./notebook/schema');
const { createDataStore, numeric } = require('./data');
const { createGuidance } = require('./guidance');
const { SessionError } = require('./session');

function numericFacts(data) {
    const row = Array.isArray(data) ? data.at(-1) : data;
    if (!row || typeof row !== 'object') return undefined;
    const entries = Object.entries(row).map(([name, value]) => [name, numeric(value)])
        .filter(([name, value]) => Number.isFinite(value) && field.safeParse(name).success);
    return entries.length ? Object.fromEntries(entries.slice(0, 8)) : undefined;
}

function createWorkspace(home, session) {
    const data = createDataStore(home);
    const guidance = createGuidance(home);
    const book = createNotebook(home);
    const writes = new WeakMap();
    let lastError;
    function profile() {
        if (!session.profile) throw new SessionError('NO_PROFILE', '请先选择游戏配置');
        return session.profile;
    }

    function remember(event) {
        if (event.type === 'configured') {
            lastError = undefined;
            book.setEnabled(session.preset.capabilities.notebook);
            return;
        }
        const id = session.profile?.id;
        if (!id || !session.preset.capabilities.notebook) return;
        if (!['observed', 'receipt', 'query', 'data'].includes(event.type)) return;
        const write = book.append(id, event).catch(() => {
            if (id !== session.profile?.id || lastError) return;
            lastError = '游玩记录写入失败, 请检查本机记录文件';
            session.record('warning', { message: lastError });
        });
        if (event.type === 'data' || event.type === 'query') writes.set(event, write);
    }
    book.setEnabled(session.preset.capabilities.notebook);
    session.on('event', remember);

    // Resolve the exact append even when two clients read equally named sources concurrently.
    async function evidenceId(event) {
        const entry = await writes.get(event);
        if (entry?.delta?.length || Object.keys(entry?.facts || {}).length) return entry.id;
    }

    async function context({ includeNotes = true, includeSources = true } = {}) {
        const current = profile();
        const { preset, scope } = session;
        const caps = preset.capabilities;
        const [files, sources, skill, notebook] = await Promise.all([
            caps.files ? data.list(current.id) : [],
            caps.guidance && includeSources ? guidance.sources(current) : [],
            caps.guidance ? guidance.read(current, preset) : null,
            caps.notebook && includeNotes ? book.context(current.id) : null
        ]);
        scope.signal.throwIfAborted();
        const draft = caps.guidance && guidance.pending(current, preset);
        const latest = session.target?.sample;
        const snapshot = latest && {
            scene: latest.scene, summary: latest.summary, observedAt: session.target.observedAt,
            observationId: session.target.observationId, fresh: session.now() - session.target.observedAt < current.maxAgeMs
        };
        return {
            ...session.describe(), snapshot, files, sources,
            skill: skill && { name: skill.name, revision: skill.revision },
            pendingSkill: draft ? { id: draft.id, name: draft.name, goal: draft.goal, status: 'pending-local-review' } : null,
            notebook, warning: lastError
        };
    }

    async function readData({ id, ...options }, signal) {
        session.requireFeature('files');
        const current = profile();
        const combined = signal ? AbortSignal.any([signal, session.scope.signal]) : session.scope.signal;
        const result = await data.read(current.id, id, { ...options, signal: combined });
        combined.throwIfAborted();
        if (!result.unchanged && result.data) {
            const facts = numericFacts(result.data);
            const delta = result.changes?.filter(change => Number.isFinite(change.delta) && field.safeParse(change.field).success)
                .slice(0, 8).map(change => ({ field: change.field, from: numeric(change.before), to: numeric(change.after) }));
            const event = session.record('data', { source: result.label, sourceId: result.id, dataRevision: result.revision,
                summary: `读取了${result.label}`, facts, delta });
            const historyId = await evidenceId(event);
            combined.throwIfAborted();
            if (historyId) result.historyId = historyId;
        }
        return result;
    }

    async function notebook(action, input) {
        session.requireFeature('notebook');
        const current = profile();
        const scope = session.scope;
        const value = await book[action](current.id, input);
        scope.signal.throwIfAborted();
        if (action !== 'history') session.record(action, { summary: value.goal || value.text });
        return value;
    }

    async function draft(input) {
        session.requireFeature('guidance');
        const scope = session.scope;
        const value = await guidance.draft(profile(), session.preset, input, scope.signal);
        scope.signal.throwIfAborted();
        session.record('draft', { summary: input.goal });
        return value;
    }

    async function readSkill() {
        session.requireFeature('guidance');
        const scope = session.scope;
        const skill = await guidance.read(profile(), session.preset);
        scope.signal.throwIfAborted();
        return skill || { active: false, message: '本游戏和角色尚无已确认的 Skill, 可用 skill_draft 生成草稿' };
    }

    return { context, data, book, guidance, readData, notebook, draft, readSkill, evidenceId,
        async close() { session.off('event', remember); await book.flush(); } };
}

module.exports = { createWorkspace, numericFacts };

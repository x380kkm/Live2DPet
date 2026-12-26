'use strict';

const { randomUUID } = require('node:crypto');
const { createStore, NotebookError } = require('./store');
const {
    MAX_NOTES, MAX_ENTRIES, noteSchema, planSchema, historySchema,
    recordSchema, supportedEvidence, delta, field, factValue
} = require('./schema');

function checkInput(schema, input) {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
        throw new NotebookError('INVALID_INPUT', '请检查记录字段、长度和版本, 只填写简短公开的游戏信息');
    }
    return parsed.data;
}

function projectEvent(event) {
    if (!['observed', 'receipt', 'query', 'data'].includes(event?.type)) return null;
    if (typeof event.summary !== 'string' || event.summary.length > 4096) return null;
    const record = {
        id: randomUUID(), at: event.at ?? Date.now(), kind: event.type,
        summary: event.summary.replace(/\s+/gu, ' ').trim().slice(0, 360).replace(/[\uD800-\uDBFF]$/u, ''),
        source: event.source, observationId: event.observationId
    };
    if (event.type === 'receipt') {
        record.action = event.action;
        record.outcome = event.outcome;
    } else {
        record.scene = event.scene;
        if (event.type === 'data') {
            record.sourceId = event.sourceId;
            record.dataRevision = event.dataRevision;
        }
        if (event.type === 'query') record.queryId = event.queryId;
        const changes = delta.safeParse(event.delta);
        if (changes.success && changes.data.length) record.delta = changes.data;
        if (['data', 'query'].includes(event.type) && event.facts && typeof event.facts === 'object' && !Array.isArray(event.facts)) {
            const selected = Object.entries(event.facts).slice(0, 32)
                .filter(([name, value]) => field.safeParse(name).success && factValue.safeParse(value).success)
                .slice(0, 8);
            if (selected.length) record.facts = Object.fromEntries(selected);
        }
    }
    // Never spread an adapter event into storage. Even ignored fields may contain a raw save or frame.
    const validated = recordSchema.safeParse(record);
    if (!validated.success) return null;
    return Object.fromEntries(Object.entries(validated.data).filter(([, value]) => value !== undefined));
}

function remember(document, record) {
    document.entries.push(record);
    if (document.entries.length <= MAX_ENTRIES) return;
    const pinned = new Set(document.notes.flatMap(note => note.evidence));
    const firstRecent = document.entries.length - MAX_ENTRIES;
    document.entries = document.entries.filter((item, index) => index >= firstRecent || pinned.has(item.id));
}

function updateNote(document, input) {
    const previous = document.notes.find(item => item.id === input.id);
    if (input.id && (!previous || previous.revision !== input.revision)) {
        throw new NotebookError('STALE_NOTE', '经验不存在或已更新, 请先重新读取');
    }
    const keepPrevious = previous?.text === input.text;
    const note = {
        id: previous?.id || randomUUID(), revision: (previous?.revision || 0) + 1,
        text: input.text, updatedAt: Date.now(),
        status: input.status ?? (keepPrevious ? previous.status : 'hypothesis'),
        evidence: input.evidence ?? (keepPrevious ? previous.evidence : [])
    };
    if (!supportedEvidence(new Map(document.entries.map(entry => [entry.id, entry])), note)) {
        throw new NotebookError('INVALID_EVIDENCE', '请引用本游戏的局面或含已选字段的查询、存档记录, 演练及单独回执无法验证结果');
    }
    if (!previous && document.notes.length >= MAX_NOTES) {
        const retired = document.notes.findLastIndex(item => ['refuted', 'outdated'].includes(item.status));
        if (retired < 0) throw new NotebookError('NOTES_FULL', '经验已满, 请更新旧条目或先将失效经验标为 outdated');
        document.notes.splice(retired, 1);
    }
    document.notes = [note, ...document.notes.filter(item => item.id !== note.id)];
    remember(document, {
        id: randomUUID(), kind: 'note', at: note.updatedAt, noteId: note.id,
        summary: note.text, status: note.status, evidence: note.evidence, revision: note.revision
    });
    return note;
}

function updatePlan(document, input) {
    if (document.plan?.revision !== input.revision) {
        throw new NotebookError('STALE_PLAN', '计划版本已变化, 请先重新读取并合并进度');
    }
    const plan = {
        id: document.plan?.id || randomUUID(), revision: (input.revision || 0) + 1,
        goal: input.goal, steps: input.steps, updatedAt: Date.now()
    };
    const done = plan.steps.filter(step => step.status === 'done').length;
    const current = plan.steps.find(step => step.status === 'active');
    const summary = `${plan.goal} (${done}/${plan.steps.length})${current ? ` · ${current.text}` : ''}`;
    document.plan = plan;
    remember(document, {
        id: randomUUID(), kind: 'plan', at: plan.updatedAt, planId: plan.id, revision: plan.revision, summary
    });
    return plan;
}

function readHistory(document, { before, kind, limit, ids }) {
    if (ids) {
        const records = new Map(document.entries.map(item => [item.id, item]));
        const entries = ids.map(id => records.get(id));
        if (entries.includes(undefined)) throw new NotebookError('RECORD_MISSING', '记录不存在或已过期, 请重新观察');
        return { entries, nextBefore: null };
    }
    const filtered = document.entries.filter(entry => !kind || entry.kind === kind);
    const end = before ? filtered.findIndex(entry => entry.id === before) : filtered.length;
    if (end < 0) throw new NotebookError('CURSOR_EXPIRED', '游玩记录游标无效, 请重新查询第一页');
    const entries = filtered.slice(Math.max(0, end - limit), end).reverse();
    return { entries, nextBefore: end > limit ? entries.at(-1).id : null };
}

function createNotebook(home, { enabled = true } = {}) {
    const store = createStore(home);
    let generation = 0;
    let active = enabled === true;
    function setEnabled(value) {
        if (typeof value !== 'boolean') throw new TypeError('Expected a boolean');
        if (active !== value) generation++;
        active = value;
    }

    async function run(profileId, mode, operation, disabled) {
        const request = generation;
        function checkActive() {
            if (!active || request !== generation) throw new NotebookError('NOTEBOOK_DISABLED', '本机已关闭游玩记录');
        }
        try {
            checkActive();
            return await store.run(profileId, mode, operation, checkActive);
        } catch (error) {
            if (error.code === 'NOTEBOOK_DISABLED' && disabled !== undefined) return disabled;
            throw error;
        }
    }

    return {
        setEnabled,
        flush: store.flush,
        async append(profileId, event) {
            if (!active) return null;
            const record = projectEvent(event);
            if (!record) return null;
            return run(profileId, 'write', document => {
                remember(document, record);
                return record;
            }, null);
        },
        async context(profileId) {
            return run(profileId, 'read', ({ plan, notes, entries }) => ({
                plan, notes, recent: entries.slice(-8).reverse()
            }), { plan: null, notes: [], recent: [] });
        },
        async history(profileId, input = {}) {
            const options = checkInput(historySchema, input);
            return run(profileId, 'read', document => readHistory(document, options), { entries: [], nextBefore: null });
        },
        async note(profileId, input) {
            const note = checkInput(noteSchema, input);
            return run(profileId, 'write', document => updateNote(document, note));
        },
        async plan(profileId, input) {
            const plan = checkInput(planSchema, input);
            return run(profileId, 'write', document => updatePlan(document, plan));
        },
        async clear(profileId) {
            return store.run(profileId, 'clear', () => ({ cleared: true }), () => {});
        }
    };
}

module.exports = { createNotebook, NotebookError, noteSchema, planSchema, historySchema };

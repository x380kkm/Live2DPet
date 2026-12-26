'use strict';

const { z } = require('zod');
const { key } = require('../actions');

const MAX_NOTES = 24;
const MAX_ENTRIES = 256;
const MAX_EVIDENCE = 4;
const id = z.string().uuid();
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1);
const date = z.number().int().nonnegative().max(8640000000000000);
const status = z.enum(['hypothesis', 'verified', 'refuted', 'outdated']);
const kinds = z.enum(['observed', 'receipt', 'data', 'query', 'note', 'plan']);
const evidence = z.array(id).max(MAX_EVIDENCE).refine(ids => new Set(ids).size === ids.length);

// Reject suspicious free text as a whole. Partial masking can leave fragments of credentials or paths.
const restricted = [
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u,
    /(?:[A-Za-z]:[\\/]|\\\\|(?:^|[\s'"=(])(?:~|\.{0,2})\/[^\s]|\w+:\/\/|data:[^,]{1,100};base64,)/u,
    /(?:authorization|api[ _-]?key|passw(?:or)?d|private[ _-]?key|access[ _-]?key|bearer\s+\S+|密钥|凭证|提示词|system[ _-]?prompt|<\|(?:user|system|assistant)\|>)/iu,
    /(?:token|secret|cookie|密码|令牌)\s*["']?\s*[:：=]/iu,
    /(?:[A-Za-z0-9+/_=-]{48,}|(?:sk-|gh[pousr]_)[A-Za-z0-9_-]{12,}|[A-Za-z0-9._%+-]+@[\w.-]+\.[A-Za-z]{2,})/u
];

function text(max) {
    return z.string().trim().min(1).max(max).refine(value => value.length <= max && !restricted.some(regex => regex.test(value)),
        '请仅提供公开的游戏摘要, 省略路径、凭据和模型提示');
}

const summary = text(360);
const step = z.strictObject({
    text: text(140),
    status: z.enum(['todo', 'active', 'done', 'blocked']).default('todo')
});
const steps = z.array(step).min(1).max(12)
    .refine(items => items.filter(item => item.status === 'active').length <= 1, '同时只保留一个当前步骤');

const noteSchema = z.strictObject({
    id: id.optional().describe('修改已有经验时提供其 id 和 revision.'),
    revision: revision.optional(),
    text: text(320).describe('一条可验证的结论、猜想或修正, 不写入原始资料.'),
    status: status.optional(),
    evidence: evidence.optional().describe('同一游戏的历史记录 id, 最多 4 个. 单独的动作回执不能证明结果.')
}).refine(input => (input.id === undefined) === (input.revision === undefined));

const planSchema = z.strictObject({
    revision: revision.optional().describe('首次制定省略, 此后传入现有计划的 revision.'),
    goal: text(180),
    steps: steps.describe('完整步骤列表. 每步均可标记 todo, active, done 或 blocked.')
});

const historySchema = z.strictObject({
    limit: z.number().int().min(1).max(30).default(12),
    kind: kinds.optional(),
    before: id.optional().describe('上一页返回的 nextBefore.'),
    ids: evidence.optional().describe('需要核对的历史证据 id, 与 kind 或 before 互斥.')
}).refine(input => !input.ids || (input.ids.length > 0 && !input.kind && !input.before));

const field = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,63}$/u)
    .refine(value => !/(?:token|secret|passw|phone|email|account|(?:player|user)[._-]?id|账号|电话|邮箱|密码|密钥|cookie|(?:api|private)[._-]?key|path|prompt|凭证|路径|__proto__|constructor|prototype)/iu.test(value));
const delta = z.array(z.strictObject({ field, from: z.number(), to: z.number() })).max(8);
const factValue = z.union([z.number(), z.boolean(), z.null(), text(72)]);
const facts = z.record(field, factValue).refine(values => Object.keys(values).length <= 8);

const eventFields = {
    id, at: date, summary,
    source: text(80).optional(),
    observationId: id.optional()
};
const observedFields = { ...eventFields, scene: text(160).optional(), delta: delta.optional() };
const recordSchema = z.discriminatedUnion('kind', [
    z.strictObject({ ...observedFields, kind: z.literal('observed') }),
    z.strictObject({ ...observedFields, kind: z.literal('query'), queryId: key.optional(), facts: facts.optional() }),
    z.strictObject({ ...observedFields, kind: z.literal('data'), sourceId: id.optional(),
        dataRevision: z.string().regex(/^[a-f0-9]{32}$/u).optional(), facts: facts.optional() }),
    z.strictObject({ ...eventFields, kind: z.literal('receipt'), action: key,
        outcome: z.enum(['acknowledged', 'unknown', 'dry-run']) }),
    z.strictObject({ id, at: date, kind: z.literal('note'), summary, noteId: id, revision, status, evidence }),
    z.strictObject({ id, at: date, kind: z.literal('plan'), summary, planId: id, revision })
]);

const storedNote = z.strictObject({ id, revision, text: text(320), status, evidence, updatedAt: date });
const storedPlan = z.strictObject({ id, revision, goal: text(180), steps, updatedAt: date });
const fileSchema = z.strictObject({
    version: z.literal(1),
    profileId: key,
    entries: z.array(recordSchema).max(MAX_ENTRIES + MAX_NOTES * MAX_EVIDENCE),
    notes: z.array(storedNote).max(MAX_NOTES),
    plan: storedPlan.nullable()
});

function supportedEvidence(entries, note) {
    const records = note.evidence.map(entryId => entries.get(entryId));
    if (records.some(record => !record || record.outcome === 'dry-run' || ['note', 'plan'].includes(record.kind))) return false;
    return !['verified', 'refuted'].includes(note.status) || records.some(record =>
        record.kind === 'observed' || record.delta?.length || Object.keys(record.facts || {}).length);
}

module.exports = {
    MAX_NOTES, MAX_ENTRIES, noteSchema, planSchema, historySchema, fileSchema, recordSchema,
    supportedEvidence, delta, field, factValue
};

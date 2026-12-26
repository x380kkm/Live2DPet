'use strict';

const { z } = require('zod');
const { action: operation, bindings } = require('../../runtime/actions');

const safeKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
    .refine(name => !['constructor', 'prototype'].includes(name), 'Reserved name');
const selector = z.string().max(256).refine(path => {
    const parts = path.split('.');
    return parts.length <= 8 && parts.every(part => safeKey.safeParse(part).success);
}, 'Expected a dotted object path');
const endpoint = z.string().max(256).regex(/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/);
const scalar = z.union([z.string().max(512), z.number(), z.boolean(), z.null()]);

function mapping(valueSchema) {
    // Zod strips __proto__ from records. Reject it explicitly so invalid profiles fail closed.
    return z.unknown().refine(value => value === null || value === undefined || !Object.hasOwn(value, '__proto__'),
        'Reserved key').pipe(z.record(safeKey, valueSchema));
}

const action = z.strictObject({
    path: endpoint,
    body: mapping(scalar).optional(),
    params: mapping(safeKey).optional(),
    summaryPath: selector.optional()
}).refine(rule => {
    const names = [...Object.keys(rule.body || {}), ...Object.values(rule.params || {})];
    return names.length <= 32 && names.length === new Set(names).size;
}, 'Each action must have at most 32 distinct body fields');

// Use literal loopback addresses. The adapter must never resolve a profile through DNS.
const loopback = z.string().regex(/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}$/)
    .refine(url => Number(url.slice(url.lastIndexOf(':') + 1)) <= 65535, 'Invalid port');

const bridgeConfig = z.strictObject({
    baseUrl: loopback,
    tokenEnv: z.string().regex(/^ALICE_[A-Z][A-Z0-9_]{0,63}_TOKEN$/).optional(),
    timeoutMs: z.number().int().min(100).max(15000).default(3000),
    observe: z.strictObject({
        path: endpoint,
        fields: z.strictObject({
            scene: selector.optional(),
            summary: selector.optional(),
            state: selector.optional(),
            actions: selector.optional(),
            revision: selector.optional()
        }).optional()
    }),
    capture: z.strictObject({ path: endpoint }).optional(),
    queries: bindings(z.strictObject({ ...operation.shape, path: endpoint, resultPath: selector.optional() })),
    actions: mapping(action).refine(rules => Object.keys(rules).length <= 128, 'Too many bridge actions').default({})
});

module.exports = { bridgeConfig, scalar };

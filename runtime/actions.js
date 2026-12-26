'use strict';

const { z } = require('zod');

const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
    .refine(value => !Object.hasOwn(Object.prototype, value) && value !== 'prototype');
const range = z.strictObject({
    type: z.enum(['number', 'integer']), min: z.number(), max: z.number()
}).refine(value => value.min <= value.max &&
    (value.type !== 'integer' || [value.min, value.max].every(Number.isSafeInteger)));
const parameter = z.union([
    range,
    z.strictObject({ type: z.literal('boolean') }),
    z.strictObject({ type: z.literal('string'), maxLength: z.number().int().min(1).max(500) }),
    z.strictObject({ type: z.literal('enum'), values: z.array(z.string().min(1).max(80)).min(1).max(128) })
]);
const action = z.strictObject({
    id: key,
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(320).optional(),
    params: z.record(key, parameter).default({})
});

function validateParams(definition, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== Object.keys(definition.params).length) return false;
    return Object.entries(definition.params).every(([name, spec]) => {
        if (!Object.hasOwn(input, name)) return false;
        const value = input[name];
        if (spec.type === 'boolean') return typeof value === 'boolean';
        if (spec.type === 'enum') return spec.values.includes(value);
        if (spec.type === 'string') return typeof value === 'string' && value.trim().length > 0 &&
            value.length <= spec.maxLength && !/[\0-\x1f\x7f]/u.test(value);
        return Number.isFinite(value) && (spec.type !== 'integer' || Number.isSafeInteger(value)) &&
            value >= spec.min && value <= spec.max;
    });
}

function bindings(schema) {
    return z.array(schema).max(128).refine(items =>
        new Set(items.map(item => item.id)).size === items.length &&
        items.every(item => Object.keys(item.params).length <= 32), 'Invalid tool bindings').default([]);
}

function publicBindings(items) {
    return items.map(({ id, label, description, params }) => ({
        id, label, ...(description ? { description } : {}), params: structuredClone(params)
    }));
}

module.exports = { key, parameter, action, validateParams, bindings, publicBindings };

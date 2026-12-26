'use strict';

const { z } = require('zod');
const { t } = require('../i18n');

// The description of a character made of pictures. Layers are listed from the back to the front. `parts` holds the
// pictures of every layer, everything else only names them.
const name = z.string().regex(/^[\p{L}\p{N}_-]{1,40}$/u);
const length = z.number().positive().max(8192);
const place = z.number().min(-8192).max(8192);
const choice = z.record(name, name.or(z.array(name).min(1).max(8)));
const puppetSchema = z.object({
    version: z.literal(1),
    view: z.object({ x: place, y: place, w: length, h: length }),
    layers: z.array(name).min(1).max(40),
    parts: z.record(name, z.record(name, z.object({ file: z.string().regex(/\.png$/iu), x: place, y: place }))),
    rest: choice,
    faces: z.record(name, choice).default({}),
    states: z.record(name, choice).default({}),
    poses: z.record(name, choice).default({}),
    // The gestures that go with poses.
    moves: z.record(name, name).default({}),
    gaze: z.array(z.object({ x: place, y: place, eyes: name })).max(12).default([]),
    blink: z.object({ eyes: name, from: z.array(name) }).optional(),
    sway: z.record(name, z.object({ x: place, y: place, degrees: z.number().min(-20).max(20), seconds: z.number().min(0.5).max(60) })).default({})
});

function parsePuppet(json) {
    const { success, data } = puppetSchema.safeParse(json);
    if (!success) throw new Error(t('model.badPuppet'));
    const { parts, layers, rest, faces, states, poses, gaze, blink } = data;
    const used = [rest, ...[faces, states, poses].flatMap(group => Object.values(group)),
        ...gaze.map(({ eyes }) => ({ eyes })), ...(blink ? [blink.eyes, ...blink.from].map(eyes => ({ eyes })) : [])];
    for (const slot of layers) if (!parts[slot]) throw new Error(t('model.noLayer', slot));
    for (const shown of used) {
        for (const [slot, value] of Object.entries(shown)) {
            const missing = [value].flat().find(part => !Object.hasOwn(parts[slot] ?? {}, part));
            if (missing !== undefined) throw new Error(t('model.noPart', slot, missing));
        }
    }
    return data;
}

const puppetFiles = ({ parts }) => Object.values(parts).flatMap(options => Object.values(options)).map(({ file }) => file);

module.exports = { parsePuppet, puppetFiles };

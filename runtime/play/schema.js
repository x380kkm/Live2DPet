'use strict';

const { z } = require('zod');
const { translate } = require('../../i18n');

// Checked here instead of by a pattern, which would be repeated in every schema sent to the client.
const printable = value => !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(value);
const unit = z.number().min(0).max(1);
const box = z.strictObject({ x: unit, y: unit, w: unit, h: unit });
const emotion = z.enum(['neutral', 'happy', 'focused', 'surprised', 'sad']);
const only = (...names) => value => names.filter(name => value[name] !== undefined).length === 1;

// What a program does many times in a second. It comes from code, so it is checked as well.
const direct = {
    hold: z.strictObject({ keys: z.array(z.string().max(16)).max(8).optional(), at: z.strictObject({ x: unit, y: unit }).optional(), by: z.strictObject({ x: z.number().min(-5).max(5), y: z.number().min(-5).max(5) }).optional(), down: z.boolean().optional(), button: z.enum(['left', 'middle', 'right']).optional() }),
    pixels: z.strictObject({ area: box, columns: z.number().int().min(4).max(400) }),
    shot: z.strictObject({ name: z.string().max(40), area: box.optional() })
};

// The shapes carry their explanations, so every language has its own.
function build(t) {
    const text = max => z.string().trim().min(1).max(max).refine(printable, t('bad.signs'));
    const line = z.union([text(280), z.strictObject({
        text: text(280), speech: text(500).optional(), emotion: emotion.optional(), motion: text(64).optional()
    })]);

    const target = z.strictObject({
        n: z.number().int().positive().optional().describe(t('arg.n')),
        text: text(120).optional().describe(t('arg.text')),
        row: text(120).optional().describe(t('arg.row')),
        nth: z.number().int().min(1).max(50).optional().describe(t('arg.nth')),
        box: box.optional().describe(t('arg.box'))
    }).refine(only('n', 'text', 'box'), t('bad.target'))
        .refine(({ text, nth, row }) => text || !(nth || row), t('bad.nth'));
    const expect = z.strictObject({
        appear: text(120).optional().describe(t('arg.appear')),
        gone: text(120).optional().describe(t('arg.gone')),
        change: z.literal(true).optional().describe(t('arg.change')),
        within: z.number().int().min(0).max(15000).default(2000).describe(t('arg.within'))
    }).refine(only('appear', 'gone', 'change'), t('bad.expect'));
    const step = z.strictObject({
        target: target.optional().describe(t('arg.target')),
        do: z.enum(['click', 'double', 'hover', 'scroll', 'swipe', 'key', 'type', 'wait']).describe(t('arg.do')),
        to: z.strictObject({ x: unit, y: unit }).optional().describe(t('arg.to')),
        path: z.array(z.strictObject({ x: unit, y: unit })).min(1).max(100).optional().describe(t('arg.path')),
        ms: z.number().int().min(50).max(15000).optional().describe(t('arg.ms')),
        by: z.number().min(-5).max(5).optional().describe(t('arg.by')),
        times: z.number().int().min(1).max(50).optional().describe(t('arg.times')),
        key: z.string().regex(/^[\x21-\x7E]{1,32}$/u).optional().describe(t('arg.key')),
        text: z.string().min(1).max(500).optional().describe(t('arg.typed')),
        replace: z.literal(true).optional().describe(t('arg.replace')),
        button: z.enum(['middle', 'right']).optional().describe(t('arg.button')),
        answer: text(200).optional().describe(t('arg.answer')),
        expect: expect.optional(),
        thought: text(120).optional().describe(t('arg.stepThought')),
        say: z.strictObject({
            before: line.optional().describe(t('arg.before')),
            hit: line.optional().describe(t('arg.hit')),
            miss: line.optional().describe(t('arg.miss'))
        }).optional().describe(t('arg.stepSay'))
    }).superRefine((value, context) => {
        const issue = message => context.addIssue({ code: 'custom', message });
        if (['click', 'double', 'hover', 'scroll', 'swipe'].includes(value.do) && !value.target) issue(t('bad.needs', value.do, 'target'));
        if (value.do === 'swipe' && !value.to === !value.path) issue(t('bad.swipe'));
        if (value.do === 'scroll' && !value.by) issue(t('bad.needs', 'scroll', 'by'));
        if (value.times > 1 && value.do !== 'click') issue(t('bad.only', 'click', 'times'));
        if (value.do === 'key' && !value.key) issue(t('bad.needs', 'key', 'key'));
        if (value.do === 'type' && !value.text) issue(t('bad.needs', 'type', 'text'));
        if (value.replace && value.do !== 'type') issue(t('bad.only', 'type', 'replace'));
        if (value.answer && !['click', 'key'].includes(value.do)) issue(t('bad.only', 'click, key', 'answer'));
        if (value.button && !['click', 'double', 'swipe'].includes(value.do)) issue(t('bad.only', 'click, double, swipe', 'button'));
    });

    const lastSeen = z.number().int().positive();
    const sentence = z.strictObject({
        text: text(280), speech: text(500).optional(), emotion: emotion.optional(), motion: text(64).optional().describe(t('arg.sentenceMotion')),
        pause: z.number().min(0).max(4).optional().describe(t('arg.pause'))
    });
    const steps = z.array(step).min(1).max(5);
    const cell = z.union([z.number(), z.boolean(), z.null(), z.string().max(200).refine(printable, t('bad.signs'))]);
    const row = z.array(cell).min(1).max(10);
    const inputs = {
        look: z.strictObject({
            image: z.enum(['none', 'plain', 'numbered', 'grid']).default('none').describe(t('arg.image')),
            area: box.optional().describe(t('arg.area')),
            frames: z.number().int().min(2).max(9).optional().describe(t('arg.frames')),
            every: z.number().int().min(50).max(2000).default(300).describe(t('arg.gap')),
            wait: z.number().min(0).max(110).default(0).describe(t('arg.wait')),
            rules: z.literal(true).optional().describe(t('arg.rules')),
            script: z.literal(true).optional().describe(t('arg.scriptOnly')),
            until: text(200).optional().describe(t('arg.until'))
        }),
        act: z.strictObject({
            v: lastSeen.describe(t('arg.v')),
            frame: z.union([z.string().min(1).max(128), z.number()]).optional().describe(t('arg.frame')),
            steps
        }).refine(({ frame, steps }) => frame !== undefined || steps.every(item => !item.target || item.target.text), t('bad.frame')),
        say: z.strictObject({
            v: lastSeen.optional().describe(t('arg.sayV')),
            text: text(280).optional().describe(t('arg.sayText')),
            speech: text(500).optional().describe(t('arg.speech')),
            emotion: emotion.optional(),
            motion: text(64).optional().describe(t('arg.motion')),
            thought: z.boolean().optional().describe(t('arg.thought')),
            reply: z.string().min(1).max(64).optional().describe(t('arg.reply')),
            lines: z.array(sentence).min(1).max(8).optional().describe(t('arg.lines'))
        }),
        script: z.strictObject({
            v: lastSeen.describe(t('arg.v')),
            name: text(40).optional().describe(t('arg.scriptName')),
            code: z.string().min(1).max(8000).optional().describe(t('arg.code')),
            args: z.record(z.string().max(40), z.unknown()).refine(value => JSON.stringify(value).length <= 4000, t('bad.args')).optional().describe(t('arg.args')),
            seconds: z.number().int().min(5).max(600).optional().describe(t('arg.seconds')),
            stop: z.literal(true).optional().describe(t('arg.stop'))
        }).refine(({ name, code, stop }) => stop ? !code : !!(code || name), t('bad.script')),
        table: z.strictObject({
            name: z.string().regex(/^[\p{L}\p{N}_]{1,20}$/u).describe(t('arg.tableName')),
            columns: z.array(text(24)).min(1).max(10).optional().describe(t('arg.columns')),
            rows: z.array(row).max(40).optional().describe(t('arg.rows')),
            append: z.array(row).max(40).optional().describe(t('arg.append')),
            set: z.record(z.string().regex(/^[A-J][1-9]\d?$/), cell).optional().describe(t('arg.set')),
            remove: z.array(z.number().int().min(2).max(41)).max(40).optional().describe(t('arg.remove')),
            record: row.optional().describe(t('arg.record')),
            every: z.number().int().min(0).max(600).optional().describe(t('arg.every')),
            note: text(200).optional().describe(t('arg.note')),
            focus: z.number().int().min(2).max(41).optional().describe(t('arg.focus')),
            show: z.boolean().optional().describe(t('arg.show')),
            drop: z.literal(true).optional().describe(t('arg.drop'))
        }).refine(({ every }) => !every || every >= 10, t('bad.every'))
    };

    // The names of motions depend on the character, so this check is added after they are filled in.
    const complete = {
        say: shape => shape.refine(only('text', 'lines'), t('bad.lines'))
            .refine(({ lines, thought, speech, emotion, motion }) => !lines || !(thought || speech || emotion || motion), t('bad.inLines'))
    };

    return { inputs, steps, text, complete };
}

const built = new Map();
function schemaIn(language) {
    if (!built.has(language)) built.set(language, build((...key) => translate(language, ...key)));
    return built.get(language);
}

module.exports = { schemaIn, direct };

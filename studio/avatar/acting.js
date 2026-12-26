'use strict';

// Head angles use the degrees and directions of the Cubism parameters: right, up and clockwise are positive.
// `sink` presses the character down by a share of its height. There is no room above the head to jump.
(() => {
    const swing = (t, turns) => Math.sin(Math.PI * 2 * turns * t);
    const hold = t => Math.min(1, t * 6, (1 - t) * 4);

    // These work on every character. `pose` receives the progress from 0 to 1.
    const gestures = {
        nod: { ms: 720, pose: t => ({ y: -17 * Math.abs(swing(t, 1)) * (1 - 0.4 * t) }) },
        shake: { ms: 820, pose: t => ({ x: 19 * swing(t, 2) * (1 - 0.5 * t), y: -4 * hold(t) }) },
        tilt: { ms: 1500, pose: t => ({ z: -13 * hold(t), y: 3 * hold(t) }) },
        cheer: { ms: 1050, pose: t => ({
            sink: 0.055 * Math.abs(swing(t, 1.5)) * (1 - 0.4 * t), z: 7 * swing(t, 1.5), y: 6 * hold(t)
        }) },
        startle: { ms: 620, pose: t => ({ sink: 0.08 * swing(t, 0.5) * (1 - t), y: 10 * hold(t) }) },
        droop: { ms: 1700, pose: t => ({ sink: 0.02 * hold(t), y: -18 * hold(t), z: 5 * hold(t) }) }
    };

    // What the character does while the AI is in each state.
    const poses = {
        listening: { z: 5, y: 2 },
        thinking: { z: -8, y: 7 },
        acting: { y: -5 },
        offline: { z: 9, y: -17 }
    };

    // Model authors name expressions freely. Only well-known names stand in for an emotion.
    const aliases = {
        happy: /^(happy|smile|joy|laugh|fun|开心|高兴|笑|喜)/i,
        focused: /^(focus|serious|determined|认真|专注|真剣)/i,
        surprised: /^(surprise|shock|惊|吃惊|驚)/i,
        sad: /^(sad|cry|tear|伤心|难过|哭|悲|泣)/i
    };

    const bare = file => file.split('/').at(-1).replace(/\.(motion3|exp3)\.json$/i, '');
    const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

    // Accepts a motion group, "group:index", a motion file name or an expression name of the current model.
    function findAct({ motions = {}, expressions = [] }, name) {
        const wanted = typeof name === 'string' ? name.trim() : '';
        if (!wanted) return null;
        const groups = Object.keys(motions);
        const group = groups.find(key => same(key, wanted));
        if (group !== undefined) return { group };
        const [, prefix, number] = wanted.match(/^(.*):(\d+)$/) ?? [];
        const numbered = prefix !== undefined && groups.find(key => same(key, prefix));
        if (motions[numbered]?.[number]) return { group: numbered, index: Number(number) };
        for (const key of groups) {
            const index = motions[key].findIndex(item => same(bare(item.File), wanted));
            if (index >= 0) return { group: key, index };
        }
        const expression = expressions.find(item => same(item.Name, wanted));
        return expression ? { expression: expression.Name } : null;
    }

    function expressionFor({ expressions = [] }, emotion) {
        const alias = Object.hasOwn(aliases, emotion) ? aliases[emotion] : null;
        return expressions.find(item => same(item.Name, emotion) || alias?.test(item.Name))?.Name;
    }

    // Every name that a cue can use as its motion, the most telling ones first.
    function motionNames({ FileReferences: { Motions = {}, Expressions = [] } = {}, poses = {} } = {}) {
        const files = Object.values(Motions).flat().map(item => bare(item.File));
        const names = [...Object.keys(gestures), ...Object.keys(poses), ...Object.keys(Motions), ...Expressions.map(item => item.Name), ...files];
        return [...new Set(names.filter(Boolean))];
    }

    const acting = { gestures, poses, findAct, expressionFor, motionNames };
    if (typeof window !== 'undefined') window.aliceActing = acting;
    if (typeof module !== 'undefined') module.exports = acting;
})();

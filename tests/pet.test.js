'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sizes, petBounds, resizedBounds, overlaps, sidestep, captionSlot, captionBounds, thoughtBounds, lookDirection } =
    require('../studio/pet/layout');
const { paginate } = require('../studio/pet/pages');
const { AliceAvatar } = require('../studio/avatar/avatar');

function inside(rect, area) {
    assert(rect.x >= area.x && rect.x + rect.width <= area.x + area.width);
    assert(rect.y >= area.y && rect.y + rect.height <= area.y + area.height);
}

test('desktop pet and captions stay within a single work area without overlapping', () => {
    const workAreas = [
        { x: 0, y: 0, width: 1707, height: 912 },
        { x: -1920, y: 80, width: 1920, height: 1040 },
        { x: 0, y: -1600, width: 900, height: 1600 },
        { x: 1920, y: 0, width: 800, height: 600 },
        { x: 20, y: 60, width: 640, height: 480 }
    ];
    for (const area of workAreas) {
        for (const size of sizes) {
            for (const u of [-1, 0, 0.25, 0.5, 0.75, 1, 2]) {
                for (const v of [-1, 0, 0.25, 0.5, 0.75, 1, 2]) {
                    const pet = petBounds(area, size, { x: area.x + (area.width - size) * u, y: area.y + (area.height - size) * v });
                    const space = captionSlot(area, pet);
                    assert(space);
                    const bubble = captionBounds(area, pet, space, { width: 10000, height: 10000 });
                    inside(pet, area);
                    inside(bubble, area);
                    assert(pet.x >= bubble.x + bubble.width || bubble.x >= pet.x + pet.width ||
                        pet.y >= bubble.y + bubble.height || bubble.y >= pet.y + pet.height);
                }
            }
        }
    }
});

test('the initial placement favors a caption above the head, with bottom anchoring on resize', () => {
    const area = { x: -1600, y: -300, width: 1600, height: 980 };
    const old = petBounds(area, 300);
    assert.equal(old.x + old.width, -16);
    assert.equal(old.y + old.height, area.y + area.height);
    assert.equal(captionSlot(area, old).side, 'top');
    const resized = resizedBounds(area, 200, old);
    assert.equal(resized.x + 100, old.x + 150);
    assert.equal(resized.y + 200, old.y + 300);
    const top = petBounds(area, 300, { x: area.x, y: area.y });
    assert.equal(captionSlot(area, top).side, 'bottom');
});

test('the pet steps aside just far enough and prefers to stay on the lower edge', () => {
    const area = { x: -1600, y: -300, width: 1600, height: 980 };
    const pet = petBounds(area, 300);
    const corner = { x: -120, y: 600, width: 60, height: 30 };
    const aside = sidestep(area, pet, corner);
    assert.equal(aside.y, pet.y);
    assert.equal(aside.x + aside.width, corner.x - 5);
    const wide = { x: -1600, y: 640, width: 1600, height: 40 };
    const above = sidestep(area, pet, wide);
    assert.deepEqual([above.x, above.y + above.height], [pet.x, wide.y - 5]);
    for (let x = area.x; x < 0; x += 170) for (let y = area.y; y < 680; y += 130) {
        const target = { x, y, width: 90, height: 40 };
        const place = sidestep(area, pet, target);
        inside(place, area);
        assert(!overlaps(place, target));
        const slot = captionSlot(area, place, target);
        assert(slot && !overlaps(captionBounds(area, place, slot, slot), target));
    }
    assert.equal(sidestep(area, pet, area), undefined);
    const outside = { ...pet, x: pet.x + 200, y: pet.y + 90 };
    inside(sidestep(area, outside, corner), area);
});

test('a thought stays beside the head without covering the caption or a target', () => {
    for (const area of [{ x: 0, y: 0, width: 1707, height: 912 }, { x: 1920, y: -200, width: 900, height: 1600 }]) {
        for (const u of [0, 0.3, 0.7, 1]) for (const v of [0, 0.5, 1]) {
            const pet = petBounds(area, 300, { x: area.x + (area.width - 300) * u, y: area.y + (area.height - 300) * v });
            const slot = captionSlot(area, pet);
            const caption = captionBounds(area, pet, slot, { width: 270, height: 90 });
            const target = { x: pet.x - 180, y: pet.y + 60, width: 80, height: 40 };
            const thought = thoughtBounds(area, pet, { width: 220, height: 80 }, [caption, target]);
            if (!thought) continue;
            inside(thought, area);
            assert(!overlaps(thought, caption) && !overlaps(thought, target));
            assert(thought.y < pet.y + pet.height * 0.6 || thought.side === 'bottom');
        }
    }
    const area = { x: 0, y: 0, width: 1707, height: 912 };
    const right = petBounds(area, 300);
    assert.equal(thoughtBounds(area, right, { width: 220, height: 80 }, []).side, 'left');
    assert.equal(thoughtBounds(area, petBounds(area, 300, { x: 0, y: 600 }), { width: 220, height: 80 }, []).side, 'right');
});

test('mixed captions keep all text, entire emoji and word boundaries across pages', () => {
    const input = {
        intent: '先确认任务目标和需要的道具. Check the bag.',
        text: 'Gather the missing ingredients before leaving. 再去工坊. 👩🏽‍🔧🏳️‍🌈🎮'.repeat(3)
    };
    const split = new Intl.Segmenter('zh', { granularity: 'grapheme' });
    const capacity = 24;
    const fits = page => Array.from(split.segment(page.intent + page.text)).length <= capacity;
    const pages = paginate(input, fits);
    assert(pages.length > 1);
    assert(pages.every(fits));
    assert.equal(pages.map(p => p.intent).join(''), input.intent);
    assert.equal(pages.map(p => p.text).join(''), input.text);
    const pageText = pages.map(p => p.intent + p.text).join('|');
    for (const word of ['ingredients', 'Gather', 'before', '👩🏽‍🔧', '🏳️‍🌈']) {
        assert.equal(pageText.split(word).length, 4);
    }
});

test('captions break at available punctuation and always progress with a narrow window', () => {
    const input = { text: '先清点材料。再核对完成进度。' };
    const parts = paginate(input, part => part.text.length <= 8);
    assert.equal(parts[0].text, '先清点材料。');
    const unbroken = { text: 'a'.repeat(170) + '👨‍👩‍👧‍👧', intent: '目标' };
    const pages = paginate(unbroken, () => false);
    assert.equal(pages.length, 173);
    assert.equal(pages.at(-1).text, '👨‍👩‍👧‍👧');
    assert.equal(pages.map(p => p.text).join(''), unbroken.text);
});

test('cursor tracking sends bounded directions and converts the vertical axis for Cubism', () => {
    const rect = { x: -1100, y: -50, width: 300, height: 300 };
    assert.deepEqual(lookDirection({ x: -950, y: 76 }, rect), { x: 0, y: 0 });
    assert.deepEqual(lookDirection({ x: 1700, y: -600 }, rect), { x: 1, y: -1 });
    const pet = Object.create(AliceAvatar.prototype);
    pet.root = { clientHeight: 300 };
    pet.pupils = { style: {} };
    pet.attention = { style: {} };
    let focus;
    pet.model = { internalModel: { focusController: { focus: (x, y) => { focus = [x, y]; } } },
        hitTest: () => ['Face'] };
    pet.look(-8, 2);
    assert.deepEqual(focus, [-0.72, -0.64]);
    assert.equal(pet.hitArea(10, 200), 'head');
    pet.model = null;
    pet.look(Infinity, NaN);
    assert.deepEqual(pet.gaze, { x: 0, y: 0 });
    assert.equal(pet.hitArea(10, 200), 'body');
});

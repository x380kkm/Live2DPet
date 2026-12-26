'use strict';

const sizes = [200, 300, 400, 500];
const gap = 5;

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, Math.round(value)));
}

// Coordinates are display-independent pixels. A monitor left of the primary can have negative x.
function petBounds(area, size, point) {
    const requested = sizes.includes(size) ? size : 300;
    // Keep space on at least one side for the smallest caption, even when centered.
    const room = Math.max(area.width - 2 * (166 + gap), area.height - 2 * (84 + gap));
    const edge = Math.min(requested, area.width, area.height, Math.max(100, room));
    const right = area.x + area.width - edge;
    const bottom = area.y + area.height - edge;
    return {
        x: clamp(point?.x ?? right - 16, area.x, right),
        y: clamp(point?.y ?? bottom, area.y, bottom),
        width: edge, height: edge
    };
}

function resizedBounds(area, size, old) {
    const edge = petBounds(area, size).width;
    return petBounds(area, size, {
        x: old.x + (old.width - edge) / 2,
        y: old.y + old.height - edge
    });
}

function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function inside(rect, area) {
    return rect.x >= area.x && rect.y >= area.y && rect.x + rect.width <= area.x + area.width &&
        rect.y + rect.height <= area.y + area.height;
}

// The nearest place in the area that leaves `target` uncovered, or undefined when there is no room beside it.
function sidestep(area, bounds, target) {
    const { width, height } = bounds;
    const x = clamp(bounds.x, area.x, area.x + area.width - width);
    const y = clamp(bounds.y, area.y, area.y + area.height - height);
    // Walking along the lower edge looks more natural than floating up, so a vertical move counts double.
    const distance = place => Math.abs(place.x - x) + 2 * Math.abs(place.y - y);
    return [
        { x: Math.floor(target.x - width - gap), y }, { x: Math.ceil(target.x + target.width + gap), y },
        { x, y: Math.floor(target.y - height - gap) }, { x, y: Math.ceil(target.y + target.height + gap) }
    ].map(place => ({ ...place, width, height })).filter(place => inside(place, area))
        .sort((a, b) => distance(a) - distance(b))[0];
}

// `target` is a part of the screen that has to stay visible.
function captionSlot(area, pet, target) {
    const width = clamp(pet.width * 1.15, 270, 408);
    const height = 204;
    const candidates = [
        { side: 'top', width: area.width, height: pet.y - area.y - gap },
        { side: 'bottom', width: area.width, height: area.y + area.height - pet.y - pet.height - gap },
        { side: 'left', width: pet.x - area.x - gap, height: area.height },
        { side: 'right', width: area.x + area.width - pet.x - pet.width - gap, height: area.height }
    ].filter(slot => slot.width >= 166 && slot.height >= 84).map(slot => ({
        side: slot.side, width: Math.min(slot.width, width), height: Math.min(slot.height, height)
    })).filter(slot => !target || !overlaps(captionBounds(area, pet, slot, slot), target));
    // Prefer the classic above-head placement unless the caption would be cramped.
    return candidates.find(slot => slot.side === 'top' && slot.height >= 160)
        ?? candidates.sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

function captionBounds(area, pet, slot, measured) {
    const width = clamp(measured.width, 166, slot.width);
    const height = clamp(measured.height, 84, slot.height);
    let x = pet.x + (pet.width - width) / 2;
    let y = pet.y + (pet.height - height) / 2;
    if (slot.side === 'top') y = pet.y - height - gap;
    if (slot.side === 'bottom') y = pet.y + pet.height + gap;
    if (slot.side === 'left') x = pet.x - width - gap;
    if (slot.side === 'right') x = pet.x + pet.width + gap;
    return {
        x: clamp(x, area.x, area.x + area.width - width),
        y: clamp(y, area.y, area.y + area.height - height),
        width, height
    };
}

// A thought appears beside the head and never covers the caption or any other rectangle in `taken`.
function thoughtBounds(area, pet, { width, height }, taken) {
    const reach = Math.round(pet.width * 0.12);
    const besideHead = pet.y + pet.height * 0.27 - height / 2;
    const left = { side: 'left', x: pet.x - width + reach, y: besideHead };
    const right = { side: 'right', x: pet.x + pet.width - reach, y: besideHead };
    const roomLeft = pet.x - area.x > area.x + area.width - pet.x - pet.width;
    const center = pet.x + (pet.width - width) / 2;
    const top = Math.min(pet.y, ...taken.map(rect => rect.y));
    return [
        ...(roomLeft ? [left, right] : [right, left]),
        { side: 'top', x: center, y: top - height - gap }, { side: 'bottom', x: center, y: pet.y + pet.height + gap }
    ].map(({ side, x, y }) => ({
        side, x: Math.round(x), y: clamp(y, area.y, area.y + area.height - height), width, height
    })).find(place => inside(place, area) && !taken.some(rect => overlaps(place, rect)) &&
        (place.side === 'left' || place.side === 'right' || !overlaps(place, pet)));
}

function lookDirection(point, bounds) {
    const radius = Math.max(260, bounds.width);
    const offset = value => Math.round(Math.max(-1, Math.min(1, value / radius)) * 100) / 100;
    return {
        x: offset(point.x - bounds.x - bounds.width / 2),
        y: offset(point.y - bounds.y - bounds.height * 0.42)
    };
}

module.exports = {
    sizes, petBounds, resizedBounds, overlaps, sidestep, captionSlot, captionBounds, thoughtBounds, lookDirection
};

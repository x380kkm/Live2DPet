'use strict';

// Numbers that the window shows next to a name, and how fast they change.
const KEPT_MS = 120_000;
const KEPT_SAMPLES = 60;
const MIN_STEP_MS = 1500;
// Japanese writes 億 and 兆. English writes a billion as B, which only counts right behind the digits, because it is a grade as well.
const SCALES = { k: 1e3, m: 1e6, g: 1e9, b: 1e9, t: 1e12, 万: 1e4, 亿: 1e8, 億: 1e8, 兆: 1e12 };
// `.25` is a quarter, but the dot of `Lv.5` belongs to the word.
const NUMBER = /([-+]?(?:\d[\d,]*(?:\.\d+)?|(?<![\p{L}\d])\.\d+))\s*([kmgt万亿億兆](?![a-z])|(?<=\d)b(?![\p{L}\d]))?/giu;

// A text with a name and a number of its own, such as the next button. `x12` and `Lv. 5` are only numbers.
const NAMED = /^(?!\p{Script=Latin}{1,3}[.:]?\d)\p{L}/u;

const plain = text => String(text ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const numbersIn = text => [...String(text ?? '').normalize('NFKC').matchAll(NUMBER)]
    .map(([, digits, scale]) => Number(digits.replaceAll(',', '')) * (SCALES[scale?.toLowerCase()] ?? 1));
const median = values => values.toSorted((a, b) => a - b)[values.length >> 1];

class Readings {
    constructor(now) {
        this.now = now;
        this.clear();
    }

    clear() {
        this.items = [];
        this.at = -Infinity;
        this.labels = new Set();
        this.series = new Map();
    }

    // Only names that somebody asks for are followed over time.
    follow(labels) {
        for (const label of labels) if (!this.labels.has(label)) {
            this.labels.add(label);
            this.sample(label);
        }
    }

    take(items = []) {
        // Set by whoever changed something in the window since then.
        this.stale = false;
        this.items = items;
        this.at = this.now();
        for (const label of this.labels) this.sample(label);
    }

    sample(label) {
        const [value] = this.find(label);
        if (value === undefined) return;
        const series = (this.series.get(label) ?? []).filter(({ at }) => this.at - at < KEPT_MS);
        this.series.set(label, [...series, { at: this.at, value }].slice(-KEPT_SAMPLES));
    }

    // All numbers of the row that starts with the name. The name must end there, so that a resource is not
    // mistaken for a building whose name merely begins the same way.
    find(label) {
        const wanted = plain(label);
        if (!wanted) return [];
        for (const { text } of this.items) {
            const rest = plain(text).startsWith(wanted) ? plain(text).slice(wanted.length) : undefined;
            if (rest && !/^\p{L}/u.test(rest) && /\d/u.test(rest)) {
                // The original spacing separates numbers that would otherwise run together.
                const spaced = String(text).normalize('NFKC');
                const start = [...spaced].findIndex((_, i, all) => plain(all.slice(0, i).join('')) === wanted);
                return numbersIn([...spaced].slice(start < 0 ? 0 : start).join(''));
            }
        }
        // Recognized texts often split a row into the name and the number to its right.
        const name = this.items.find(item => plain(item.text) === wanted);
        if (!name?.box) return [];
        const middle = ({ y, h }) => y + h / 2;
        const numbers = this.items.filter(item => item !== name && item.box && item.box.x >= name.box.x + name.box.w * 0.8 &&
            Math.abs(middle(item.box) - middle(name.box)) < name.box.h / 2 && /\d/u.test(item.text))
            .sort((a, b) => a.box.x - b.box.x);
        const next = numbers.findIndex(({ text }) => NAMED.test(plain(text)));
        return numbers.slice(0, next < 0 ? 4 : Math.min(next, 4)).flatMap(item => numbersIn(item.text));
    }

    // The last known value counts while the name is out of sight, for example on another page of the game.
    value(label, index = 1) {
        const values = this.find(label);
        return index > 1 || values.length ? values[index - 1] : this.series.get(label)?.at(-1)?.value;
    }

    // Per second. The median ignores sudden jumps, which come from spending and rewards.
    rate(label) {
        const slopes = [];
        let last;
        for (const sample of this.series.get(label) ?? []) {
            if (last && sample.at - last.at < MIN_STEP_MS) continue;
            if (last) slopes.push((sample.value - last.value) / (sample.at - last.at) * 1000);
            last = sample;
        }
        return slopes.length ? median(slopes) : undefined;
    }
}

module.exports = { Readings, numbersIn, plain };

'use strict';

// A part of the usual spreadsheet language. As in a spreadsheet, a mistake is a value that spreads.
class Fault {
    constructor(code) { this.code = code; }
    toString() { return this.code; }
}
const fault = code => new Fault(code);
const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|"((?:[^"]|"")*)"|(<>|<=|>=|[-+*/^&=<>(),:%!])|([\p{L}_][\p{L}\p{N}_]*))/uy;
const CELL = /^([A-Z])(\d{1,3})$/;

function tokens(source) {
    const text = source.normalize('NFKC');
    const list = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < text.trimEnd().length) {
        const match = TOKEN.exec(text);
        if (!match) throw fault('#ERROR!');
        const [, number, string, sign, name] = match;
        if (number !== undefined) list.push({ number: Number(number) });
        else if (string !== undefined) list.push({ string: string.replaceAll('""', '"') });
        else list.push(sign ? { sign } : { name });
    }
    return list;
}

function toNumber(value) {
    if (value instanceof Fault) throw value;
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return Number(value);
    const text = String(value ?? '').trim();
    if (!text) return 0;
    const [, digits, percent] = /^([-+]?\d+(?:\.\d+)?)(%)?$/u.exec(text) ?? [];
    if (digits === undefined) throw fault('#VALUE!');
    return Number(digits) / (percent ? 100 : 1);
}
const toText = value => {
    if (value instanceof Fault) throw value;
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    return typeof value === 'number' ? String(Math.round(value * 1e6) / 1e6) : String(value ?? '');
};
const toBoolean = value => typeof value === 'string' && /^(true|false)$/i.test(value) ? /^true$/i.test(value) : toNumber(value) !== 0;
const isNumber = value => typeof value === 'number' || typeof value === 'boolean';
function compare(a, b) {
    if (a instanceof Fault) throw a;
    if (b instanceof Fault) throw b;
    if (isNumber(a ?? 0) && isNumber(b ?? 0)) return Math.sign(Number(a ?? 0) - Number(b ?? 0));
    return toText(a).toLowerCase().localeCompare(toText(b).toLowerCase());
}
const rounded = (method, value, digits = 0) => {
    const scale = 10 ** toNumber(digits);
    // Without the small step 1.005 would lose its last digit to binary rounding.
    return method(toNumber(value) * scale + (method === Math.round ? 1e-9 : 0)) / scale;
};
// A range arrives as a list. Like a spreadsheet, functions over ranges skip texts and empty cells.
const numbers = args => args.flatMap(arg => Array.isArray(arg) ? arg.flat().filter(value => {
    if (value instanceof Fault) throw value;
    return typeof value === 'number';
}) : [toNumber(arg)]);
const flat = arg => Array.isArray(arg) ? arg.flat() : [arg];
const finite = value => { if (!Number.isFinite(value)) throw fault('#NUM!'); return value; };

const functions = {
    SUM: (...args) => numbers(args).reduce((sum, value) => sum + value, 0),
    MIN: (...args) => Math.min(...numbers(args), ...(numbers(args).length ? [] : [0])),
    MAX: (...args) => Math.max(...numbers(args), ...(numbers(args).length ? [] : [0])),
    COUNT: (...args) => numbers(args).length,
    COUNTA: (...args) => args.flatMap(flat).filter(value => value !== undefined && value !== '').length,
    AVERAGE(...args) {
        const list = numbers(args);
        if (!list.length) throw fault('#DIV/0!');
        return list.reduce((sum, value) => sum + value, 0) / list.length;
    },
    ROUND: (value, digits) => rounded(Math.round, value, digits), ROUNDUP: (value, digits) => rounded(Math.ceil, value, digits),
    ROUNDDOWN: (value, digits) => rounded(Math.floor, value, digits), INT: value => Math.floor(toNumber(value)),
    CEILING: (value, step = 1) => Math.ceil(toNumber(value) / toNumber(step)) * toNumber(step),
    FLOOR: (value, step = 1) => Math.floor(toNumber(value) / toNumber(step)) * toNumber(step),
    ABS: value => Math.abs(toNumber(value)), SQRT: value => finite(Math.sqrt(toNumber(value))),
    POWER: (value, power) => finite(toNumber(value) ** toNumber(power)), MOD: (value, by) => toNumber(value) - toNumber(by) * Math.floor(toNumber(value) / toNumber(by)),
    LN: value => finite(Math.log(toNumber(value))), LOG: (value, base = 10) => finite(Math.log(toNumber(value)) / Math.log(toNumber(base))), EXP: value => Math.exp(toNumber(value)),
    IF: (test, yes = true, no = false) => {
        if (test instanceof Fault) throw test;
        return toBoolean(test) ? yes : no;
    },
    AND: (...args) => args.flatMap(flat).every(toBoolean), OR: (...args) => args.flatMap(flat).some(toBoolean), NOT: value => !toBoolean(value),
    IFERROR: (value, other = '') => value instanceof Fault ? other : value,
    INDEX(range, row, column = 1) {
        const value = (Array.isArray(range) ? range : [[range]])[toNumber(row) - 1]?.[toNumber(column) - 1];
        if (value === undefined) throw fault('#REF!');
        return value;
    },
    MATCH(value, range) {
        const at = flat(range).findIndex(item => !(item instanceof Fault) && item !== undefined && compare(item, value) === 0);
        if (at < 0) throw fault('#N/A');
        return at + 1;
    },
    RANK(value, range, ascending = 0) {
        const own = toNumber(value);
        return 1 + numbers([range]).filter(other => toNumber(ascending) ? other < own : other > own).length;
    }
};
functions.CEIL = functions.CEILING;
functions.AVG = functions.AVERAGE;

/**
 * Calculates a formula, given without its leading equals sign.
 *
 * `cell(table, column, row)` gives the value of a cell, with `table` undefined for the own one. `size(table)`
 * gives its number of rows. `extra` adds functions, whose arguments are plain values.
 */
function calculate(source, { cell, size, extra = {} }) {
    let list, at = 0;
    const peek = sign => list[at]?.sign === sign;
    const take = sign => peek(sign) ? !!++at : false;
    const need = sign => { if (!take(sign)) throw fault('#ERROR!'); };
    // Mistakes in one part must not hide the rest, because IFERROR may want to replace them.
    const attempt = run => { try { return run(); } catch (error) { if (error instanceof Fault) return error; throw error; } };
    const operate = (a, b, run) => attempt(() => run(a, b));

    function comparison() {
        let left = joined();
        for (;;) {
            const sign = list[at]?.sign;
            if (!['=', '<>', '<', '>', '<=', '>='].includes(sign)) return left;
            at++;
            left = operate(left, joined(), (a, b) => {
                const order = compare(a, b);
                return { '=': order === 0, '<>': order !== 0, '<': order < 0, '>': order > 0, '<=': order <= 0, '>=': order >= 0 }[sign];
            });
        }
    }
    function joined() {
        let left = sum();
        while (take('&')) left = operate(left, sum(), (a, b) => toText(a) + toText(b));
        return left;
    }
    function sum() {
        let left = product();
        for (;;) {
            if (take('+')) left = operate(left, product(), (a, b) => toNumber(a) + toNumber(b));
            else if (take('-')) left = operate(left, product(), (a, b) => toNumber(a) - toNumber(b));
            else return left;
        }
    }
    function product() {
        let left = power();
        for (;;) {
            if (take('*')) left = operate(left, power(), (a, b) => toNumber(a) * toNumber(b));
            else if (take('/')) left = operate(left, power(), (a, b) => {
                if (toNumber(b) === 0) throw fault('#DIV/0!');
                return toNumber(a) / toNumber(b);
            });
            else return left;
        }
    }
    function power() {
        const left = signed();
        return take('^') ? operate(left, power(), (a, b) => finite(toNumber(a) ** toNumber(b))) : left;
    }
    function signed() {
        if (take('-')) return operate(signed(), undefined, a => -toNumber(a));
        if (take('+')) return signed();
        let value = primary();
        while (take('%')) value = operate(value, undefined, a => toNumber(a) / 100);
        return value;
    }
    function place(table) {
        const [, column, row] = CELL.exec(list[at]?.name?.toUpperCase() ?? '') ?? [];
        if (!column) return null;
        at++;
        return { table, column: column.charCodeAt(0) - 65, row: Number(row) };
    }
    function reference(table) {
        const from = place(table);
        if (!from) throw fault('#NAME?');
        if (!take(':')) return attempt(() => cell(table, from.column, from.row));
        const to = place(table);
        if (!to) throw fault('#ERROR!');
        const last = Math.min(to.row, size(table));
        return Array.from({ length: Math.max(0, last - from.row + 1) }, (_, i) =>
            Array.from({ length: Math.max(0, to.column - from.column + 1) }, (_unused, j) => attempt(() => cell(table, from.column + j, from.row + i))));
    }
    function primary() {
        const token = list[at];
        if (!token) throw fault('#ERROR!');
        if (token.number !== undefined || token.string !== undefined) { at++; return token.number ?? token.string; }
        if (take('(')) {
            const value = comparison();
            need(')');
            return value;
        }
        if (!token.name) throw fault('#ERROR!');
        const next = list[at + 1]?.sign;
        if (next === '!') { at += 2; return reference(token.name); }
        if (next !== '(') {
            if (/^(true|false)$/i.test(token.name)) { at++; return /^true$/i.test(token.name); }
            return reference();
        }
        const name = token.name.toUpperCase();
        const run = Object.hasOwn(extra, name) ? extra[name] : Object.hasOwn(functions, name) ? functions[name] : undefined;
        if (!run) throw fault('#NAME?');
        at += 2;
        const args = [];
        if (!take(')')) {
            do args.push(comparison()); while (take(','));
            need(')');
        }
        return attempt(() => run(...args));
    }
    return attempt(() => {
        list = tokens(source);
        const value = comparison();
        if (at < list.length) throw fault('#ERROR!');
        return Array.isArray(value) ? value[0]?.[0] ?? '' : value ?? '';
    });
}

module.exports = { calculate, fault, Fault };

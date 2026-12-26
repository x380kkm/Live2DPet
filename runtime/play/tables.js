'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../storage');
const { calculate, fault, Fault } = require('./formula');
const { t } = require('../../i18n');

const MAX_TABLES = 8;
const MAX_ROWS = 40;
const COLUMNS = 'ABCDEFGHIJ';
const OPEN = Symbol('being calculated');

const problem = (code, message) => Object.assign(new Error(message), { code });
// Small numbers keep three digits that matter, all others two decimals.
const tidy = value => Math.abs(value) < 1 ? Number(value.toPrecision(3)) : Math.round(value * 100) / 100;
const shown = value => value instanceof Fault ? value.code : typeof value === 'number' ? tidy(value) : value ?? '';
const csv = value => /[",\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);

/**
 * The tables in which the AI keeps its accounts and plans. They follow the habits of a spreadsheet: row 1 holds
 * the names of the columns, and a cell that starts with an equals sign is calculated. SCREEN and RATE bring in
 * what the window shows, so a plan stays current without the AI.
 */
class Tables {
    constructor({ readings, now }) {
        this.readings = readings;
        this.now = now;
        this.reset();
    }

    reset() {
        this.list = new Map();
        this.board = undefined;
        this.since = this.now();
        this.folder = undefined;
    }

    get names() { return [...this.list.keys()]; }
    // Whether anything depends on the window at all.
    get live() { return this.readings.labels.size > 0; }

    // Continues with the tables of an earlier session of the same game.
    async open(folder) {
        if (folder === this.folder) return;
        await this.saving;
        this.reset();
        this.folder = folder;
        try {
            const { tables, board } = JSON.parse(await fs.readFile(path.join(folder, 'tables.json'), 'utf8'));
            for (const table of tables.slice(0, MAX_TABLES)) if (typeof table.name === 'string' && Array.isArray(table.columns) && Array.isArray(table.rows)) {
                // Automatic records belong to the session that asked for them.
                this.list.set(table.name, { ...table, every: undefined });
            }
            if (this.list.has(board)) this.board = board;
        } catch { /* A new game has no tables yet. */ }
    }

    // Failures to save must not disturb the game. The tables themselves stay in memory.
    save() {
        const { folder } = this;
        if (!folder) return;
        const files = [['tables.json', JSON.stringify({ board: this.board, tables: [...this.list.values()].map(({ due: _due, ...table }) => table) }, null, 2)],
            // The mark makes a spreadsheet recognize the encoding.
            ...this.names.map(name => [`${name}.csv`, `\uFEFF${[this.list.get(name).columns, ...this.values(name)].map(row => row.map(csv).join()).join('\r\n')}\r\n`])];
        this.saving = (this.saving ?? Promise.resolve()).then(async () => {
            await fs.mkdir(folder, { recursive: true });
            for (const [file, text] of files) await writeAtomic(path.join(folder, file), text);
        }).catch(() => {});
    }

    // Returns a function that gives the value of any cell. Each cell is calculated once for all that refer to it.
    solver() {
        const known = new Map();
        const solve = (name, column, row) => {
            const table = this.list.get(name);
            if (!table) throw fault('#REF!');
            const raw = row === 1 ? table.columns[column] : table.rows[row - 2]?.[column];
            if (typeof raw !== 'string' || !raw.startsWith('=')) return raw ?? undefined;
            const key = `${name}!${column}:${row}`;
            if (known.get(key) === OPEN) throw fault('#CYCLE!');
            if (!known.has(key)) {
                known.set(key, OPEN);
                known.set(key, this.calculate(raw, name, solve));
            }
            return known.get(key);
        };
        return solve;
    }

    calculate(formula, own, solve = this.solver()) {
        const follow = label => {
            this.readings.follow([String(label)]);
            return String(label);
        };
        const known = value => {
            if (value === undefined) throw fault('#N/A');
            return value;
        };
        return calculate(formula.replace(/^=/, ''), {
            cell: (table, column, row) => solve(table ?? own, column, row),
            size: table => (this.list.get(table ?? own)?.rows.length ?? 0) + 1,
            extra: {
                SCREEN: (label, index = 1) => known(this.readings.value(follow(label), Number(index))),
                RATE: label => known(this.readings.rate(follow(label))),
                TIME: () => Math.round((this.now() - this.since) / 1000)
            }
        });
    }

    values(name) {
        const { columns, rows } = this.list.get(name);
        const solve = this.solver();
        return rows.map((_, row) => columns.map((_column, column) => {
            try { return shown(solve(name, column, row + 2)); }
            catch (error) { if (error instanceof Fault) return error.code; throw error; }
        }));
    }

    // Rows carry the numbers that formulas and `set` use for them.
    read(name) {
        const table = this.list.get(name);
        if (!table) throw problem('NO_TABLE', t('table.missing', name));
        const { columns, note, focus, every } = table;
        return { name, columns, rows: Object.fromEntries(this.values(name).map((row, index) => [index + 2, row])),
            ...(note ? { note } : {}), ...(focus ? { focus } : {}), ...(every ? { every } : {}) };
    }

    // What the AI does not know yet about a table that it just wrote: the results of formulas, and the numbers of new rows.
    echo({ name, append }) {
        const { rows, record } = this.list.get(name) ?? {};
        const table = this.read(name);
        if (record || rows.some(row => row.some(cell => typeof cell === 'string' && cell.startsWith('=')))) return table;
        const list = Object.entries(table.rows);
        return { name, size: list.length, ...(append ? { rows: Object.fromEntries(list.slice(-append.length)) } : {}) };
    }

    write({ name, columns, rows, set, append, remove, record, every, note, focus, show, drop }) {
        if (drop) {
            this.list.delete(name);
            if (this.board === name) this.board = undefined;
            return this.save();
        }
        if (columns) {
            if (!this.list.has(name) && this.list.size >= MAX_TABLES) throw problem('TABLES_FULL', t('table.many', MAX_TABLES));
            // Records grow in the background. The plan is what viewers want to see.
            if (!this.board && !record && show !== false) this.board = name;
            this.list.set(name, { name, columns, rows: [] });
        }
        const table = this.list.get(name);
        if (!table) throw problem('NO_TABLE', t('table.missing', name));
        if (rows) table.rows = rows.map(row => [...row]);
        for (const row of [...new Set(remove ?? [])].sort((a, b) => b - a)) table.rows.splice(row - 2, row >= 2 ? 1 : 0);
        for (const [place, value] of Object.entries(set ?? {})) {
            const column = COLUMNS.indexOf(place[0]);
            const row = Number(place.slice(1));
            if (column >= table.columns.length || row < 1 || row > table.rows.length + 1) throw problem('NO_CELL', t('table.noCell', name, place));
            if (row === 1) table.columns = table.columns.with(column, String(value));
            else table.rows[row - 2][column] = value;
        }
        table.rows.push(...(append ?? []).map(row => [...row]));
        if (table.rows.length > MAX_ROWS) throw problem('TABLE_FULL', t('table.long', MAX_ROWS));
        if (note !== undefined) table.note = note;
        if (focus !== undefined) table.focus = focus;
        if (record) {
            table.record = record;
            this.enter(table);
        }
        if (every !== undefined) table.every = every || undefined;
        table.due = table.every && table.record ? this.now() + table.every * 1000 : undefined;
        if (show === true) this.board = name;
        else if (show === false && this.board === name) this.board = undefined;
        this.save();
    }

    // Writes down how things stand now. Recorded rows never change again.
    enter(table) {
        const row = table.record.map(cell => typeof cell === 'string' && cell.startsWith('=') ? shown(this.calculate(cell, table.name)) : cell);
        table.rows = [...table.rows, row].slice(-MAX_ROWS);
    }

    recordDue() {
        const due = [...this.list.values()].filter(table => table.due && this.now() >= table.due);
        for (const table of due) {
            table.due = this.now() + table.every * 1000;
            this.enter(table);
        }
        if (due.length) this.save();
    }

    // Judges a condition. A name that is not in sight makes it neither true nor false.
    holds(formula) {
        const value = this.calculate(formula, undefined);
        return value instanceof Fault ? value : typeof value === 'string' ? value !== '' : !!value;
    }
}

module.exports = { Tables, COLUMNS };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../storage');

const MOST_TOOLS = 100;
const FILE = 'scripts.json';

/**
 * The programs that the AI wrote for a game. Whatever got a name stays. It can be started again and used by other
 * programs, so the AI builds what it lacks out of what it already has. The next session of the same game goes on with them.
 */
class Toolbox {
    constructor() { this.tools = new Map(); }

    get names() { return [...this.tools.keys()]; }
    get(name) { return this.tools.get(name); }
    // Everything but the program itself, which must not call its own old version.
    codes(except) { return Object.fromEntries([...this.tools].filter(([name]) => name !== except).map(([name, { code }]) => [name, code])); }

    // The tools that a program calls, and those that they call themselves.
    uses(code, found = new Set()) {
        for (const [, , name] of code.matchAll(/\brun\(\s*(['"`])(.+?)\1/gu)) {
            if (found.has(name) || !this.tools.has(name)) continue;
            found.add(name);
            this.uses(this.tools.get(name).code, found);
        }
        return found;
    }

    // What was used last stands at the end. The tool that rested for the longest time makes room. A small tool that
    // others are built on is seldom started by itself, so being called counts as being used.
    keep(name, tool) {
        for (const used of this.uses(tool.code)) {
            const known = this.tools.get(used);
            this.tools.delete(used);
            this.tools.set(used, known);
        }
        this.tools.delete(name);
        this.tools.set(name, tool);
        if (this.tools.size > MOST_TOOLS) this.tools.delete(this.tools.keys().next().value);
        this.save();
    }

    async open(folder) {
        if (folder === this.folder) return;
        await this.saving;
        this.tools = new Map();
        this.folder = folder;
        try {
            for (const { name, code, args, seconds } of JSON.parse(await fs.readFile(path.join(folder, FILE), 'utf8')).slice(-MOST_TOOLS)) {
                if (typeof name === 'string' && typeof code === 'string') this.tools.set(name, { code, args, seconds });
            }
        } catch { /* Nobody wrote a program for this game yet. */ }
    }

    // Failures to save must not disturb the game. The tools themselves stay in memory.
    save() {
        const { folder } = this;
        if (!folder) return;
        const text = JSON.stringify([...this.tools].map(([name, tool]) => ({ name, ...tool })), null, 2);
        this.saving = (this.saving ?? Promise.resolve()).then(async () => {
            await fs.mkdir(folder, { recursive: true });
            await writeAtomic(path.join(folder, FILE), text);
        }).catch(() => {});
    }
}

module.exports = { Toolbox };

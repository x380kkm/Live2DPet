'use strict';

const QUIET_MS = 120_000;

// Tells the user whether anyone is there to answer. Tool calls and open waits count, a mere connection does not.
class Presence {
    constructor({ clock, onChange = () => {} }) {
        this.clock = clock;
        this.onChange = onChange;
        this.open = { acting: 0, listening: 0, calling: 0, running: 0 };
        this.lastCall = -Infinity;
        this.state = 'offline';
    }

    // Returns the function that ends this activity. A wait may linger after it ends, because the CLI
    // reconnects between bounded requests and that gap must not look like a lost listener.
    // A program works on its own. With `counts` set to false it is no sign that the AI is still there.
    enter(kind, { counts = true } = {}) {
        const note = () => counts ? this.touch() : this.update();
        this.open[kind]++;
        note();
        let left = false;
        const leave = () => {
            this.open[kind]--;
            note();
        };
        return (lingerMs = 0) => {
            if (left) return;
            left = true;
            if (lingerMs) this.clock.setTimeout(leave, lingerMs)?.unref?.();
            else leave();
        };
    }

    touch() {
        this.lastCall = this.clock.now();
        this.update();
    }

    update() {
        const { acting, listening, calling, running } = this.open;
        const quietIn = this.lastCall + QUIET_MS - this.clock.now();
        const near = listening || calling || quietIn > 0;
        const next = acting || (running && near) ? 'acting' : listening ? 'listening' : near ? 'thinking' : 'offline';
        this.clock.clearTimeout(this.timer);
        if (!acting && !listening && !calling && quietIn > 0) {
            this.timer = this.clock.setTimeout(() => this.update(), quietIn);
            this.timer?.unref?.();
        }
        if (next !== this.state) {
            this.state = next;
            this.onChange(next);
        }
        return next;
    }

    close() {
        this.clock.clearTimeout(this.timer);
        this.onChange = () => {};
    }
}

module.exports = { Presence, QUIET_MS };

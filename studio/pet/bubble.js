'use strict';

(() => {
    const api = window.aliceBubble;
    const payload = document.getElementById('payload');
    const intent = document.getElementById('intent');
    const text = document.getElementById('message-text');
    const counter = document.getElementById('pages');
    const state = document.body.dataset;
    // The lace covers a fixed share of the speech frame. A thought keeps constant margins for its border and tail.
    const styles = {
        speech: {
            least: 180, margin: 38, room: height => height * 0.61 - 14,
            height: (outer, content, paged) => Math.max(84, outer / 3.75, (content + (paged ? 14 : 4)) / 0.61)
        },
        thought: { least: 116, margin: 84, room: height => height - 58, height: (_outer, content) => content + 58 }
    };
    let timer, sequence, started, duration;
    let pages = [];

    function fill(page) {
        intent.textContent = page.intent || '';
        text.textContent = page.text;
    }

    function advance() {
        clearTimeout(timer);
        const elapsed = performance.now() - started;
        const interval = duration / pages.length;
        const index = Math.min(pages.length - 1, Math.floor(elapsed / interval));
        fill(pages[index]);
        counter.textContent = `${index + 1} / ${pages.length}`;
        if (index + 1 < pages.length) timer = setTimeout(advance, Math.ceil((index + 1) * interval - elapsed));
    }

    function layout({ id, style, cue, width, height, lang, reading, sequence: next }) {
        clearTimeout(timer);
        document.documentElement.lang = lang;
        if (sequence !== next) {
            state.shown = 'pending';
            sequence = next;
            started = performance.now();
            duration = reading;
        }
        state.style = style;
        const frame = styles[style];
        payload.style.width = 'max-content';
        fill(cue);
        const natural = payload.offsetWidth + 5;
        const outer = Math.min(width, Math.max(frame.least, natural + frame.margin));
        payload.style.width = `${outer - frame.margin}px`;
        pages = window.paginateCue(cue, candidate => {
            fill(candidate);
            return payload.offsetHeight <= frame.room(height);
        });
        if (!pages.length) return;
        const tallest = Math.max(...pages.map(page => { fill(page); return payload.offsetHeight; }));
        const paged = pages.length > 1;
        state.paged = paged;
        advance();
        api.measured(id, outer, Math.min(height, Math.ceil(frame.height(outer, tallest, paged))));
    }

    api.listen((type, detail) => {
        if (type === 'layout') layout(detail);
        if (type === 'reveal') {
            state.side = detail.side ?? '';
            state.shown = 'true';
        }
        if (type === 'conceal') {
            clearTimeout(timer);
            state.shown = 'false';
        }
        // Turn the pages at the speed of the voice as soon as its length is known.
        if (type === 'pace' && detail.sequence === sequence) {
            started = performance.now();
            duration = detail.duration;
            advance();
        }
    });
    window.addEventListener('pagehide', () => clearTimeout(timer));
})();

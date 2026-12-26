'use strict';

(() => {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
    const graphemes = text => Array.from(segmenter.segment(text), part => part.segment);
    const word = /[\p{Script=Latin}\p{Number}]/u;
    const punctuation = /[。！？；，、.!?;,\n]/u;

    function breakAt(content, start, end, goalLength) {
        if (end === content.length || end === goalLength) return end;
        const earliest = start + Math.ceil((end - start) * 0.7);
        for (let i = end; i >= earliest; i--) {
            if (punctuation.test(content[i - 1]) && !word.test(content[i])) return i;
        }
        let boundary = end;
        while (boundary > start && boundary !== goalLength &&
            word.test(content[boundary - 1]) && word.test(content[boundary])) boundary--;
        return boundary > start ? boundary : end;
    }

    // The renderer supplies actual font measurements. Use complete graphemes even for oversized words.
    function paginate(cue, fits) {
        const goal = graphemes(cue.intent || '');
        const content = [...goal, ...graphemes(cue.text)];
        const page = (start, end) => ({
            intent: content.slice(start, Math.min(end, goal.length)).join(''),
            text: content.slice(Math.max(start, goal.length), end).join('')
        });
        const pages = [];
        for (let start = 0; start < content.length;) {
            let low = start + 1;
            let high = content.length;
            while (low < high) {
                const middle = Math.ceil((low + high) / 2);
                if (fits(page(start, middle))) low = middle;
                else high = middle - 1;
            }
            const end = breakAt(content, start, low, goal.length);
            pages.push(page(start, end));
            start = end;
        }
        return pages;
    }

    if (typeof module === 'object') module.exports = { paginate };
    else window.paginateCue = paginate;
})();

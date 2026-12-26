'use strict';

// Draws the keys that the game uses and the mouse, and lights up what is active.
(() => {
    const GROUPS = { wasd: ['w', 'a', 's', 'd'], arrows: ['up', 'left', 'down', 'right'] };
    const LABELS = { up: '↑', left: '←', down: '↓', right: '→', escape: 'Esc', tab: 'Tab', delete: 'Del', insert: 'Ins', pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End' };
    const NAMED = ['space', 'enter', 'backspace', 'type'];
    const { aliceText } = window;

    function box(name, keys) {
        const element = document.createElement('div');
        element.className = name;
        element.append(...keys.map(key => {
            const cap = document.createElement('kbd');
            cap.dataset.key = key;
            cap.textContent = NAMED.includes(key) ? aliceText.t(`key.${key}`) : LABELS[key] ?? key.toUpperCase();
            return cap;
        }));
        return element;
    }

    window.aliceKeys = root => {
        const caps = root.querySelector('.caps'), mouse = root.querySelector('.mouse');
        let drawn;
        return state => {
            root.dataset.shown = !!state;
            if (!state) return;
            const { move, keys, down } = state, layout = [aliceText.language, move, ...keys].join();
            if (layout !== drawn) {
                drawn = layout;
                caps.replaceChildren(...(move ? [box('move', GROUPS[move])] : []), box('more', [...keys, 'type']));
            }
            for (const cap of caps.querySelectorAll('kbd')) cap.classList.toggle('on', down.includes(cap.dataset.key));
            for (const name of ['click', 'rclick', 'mclick', 'drag', 'scroll']) mouse.classList.toggle(name, down.includes(name));
        };
    };
})();

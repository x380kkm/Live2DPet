'use strict';

const { captionSlot, captionBounds, thoughtBounds } = require('./layout');
const { floatingWindow } = require('./window');
const { lengthOf } = require('../../runtime/speech/language');
const { t } = require('../../i18n');

const thoughtRoom = { width: 252, height: 150 };

// The window stays loaded between lines, because creating one takes longer than a short line.
function createBubble(style, { show, onMeasured }) {
    let view, line, layout, size, hiding, count = 0;

    function open() {
        if (view) return;
        const next = floatingWindow('bubble.html', `AliceVTB · ${t('pet.bubble')}`, { width: 270, height: 100, focusable: false });
        view = next;
        next.receive('measured', (id, width, height) => {
            if (view !== next || id !== layout?.id || !Number.isFinite(width) || !Number.isFinite(height)) return;
            size = { width: Math.ceil(width), height: Math.ceil(height) };
            onMeasured();
        });
        // Neither a closed nor a crashed window may silence the captions for good. The next line opens a new one.
        const lost = () => { if (view === next) close(); };
        next.win.on('closed', lost);
        next.win.webContents.on('render-process-gone', lost);
        next.ready.then(() => {
            if (view !== next) return;
            next.loaded = true;
            onMeasured();
        }).catch(error => {
            if (view !== next) return;
            close();
            console.warn('[Pet]', error.message);
        });
    }

    function close() {
        const old = view;
        view = line = layout = size = null;
        clearTimeout(hiding);
        if (old && !old.win.isDestroyed()) old.win.destroy();
    }

    function clear() {
        if (!line) return;
        line = layout = size = null;
        if (!view?.loaded) return;
        view.send('conceal');
        clearTimeout(hiding);
        // Hide after the empty page was drawn. Otherwise the next line would start with a flash of this one.
        hiding = setTimeout(() => { if (view && !line) view.win.hide(); }, 90);
    }

    return {
        open, close, clear,
        get line() { return line; },
        get win() { return view?.win; },
        set(next) {
            line = next;
            layout = size = null;
            open();
        },
        send(type, data) { view?.send(type, data); },
        // Returns the size of the current line, once the page has measured it for this much room.
        fit(room) {
            if (!line || !view?.loaded) return null;
            if (layout?.width !== room.width || layout.height !== room.height) {
                layout = { id: ++count, style, ...line, width: room.width, height: room.height, lang: t('lang.tag'),
                    reading: Math.max(2000, Math.min(11200, lengthOf(line.cue.text) * 165)) };
                view.send('layout', layout);
            }
            return size;
        },
        place({ side, ...bounds }) {
            clearTimeout(hiding);
            view.win.setBounds(bounds);
            if (show && !view.win.isVisible()) view.win.showInactive();
            view.send('reveal', { side });
        },
        hide() {
            if (view?.loaded && line) view.win.hide();
        }
    };
}

// The speech bubble and the silent thought bubble are separate windows, so that neither covers more than its text.
function createBubbles({ show, surroundings }) {
    const speech = createBubble('speech', { show, onMeasured: arrange });
    const thought = createBubble('thought', { show, onMeasured: arrange });

    function arrange() {
        const place = surroundings();
        if (!place) return;
        const { area, pet, target } = place;
        const taken = target ? [target] : [];
        const slot = captionSlot(area, pet, target);
        const caption = slot && speech.fit(slot);
        if (caption) {
            const bounds = captionBounds(area, pet, slot, caption);
            speech.place(bounds);
            taken.push(bounds);
        } else if (!slot) speech.hide();
        const size = thought.fit(thoughtRoom);
        const spot = size && thoughtBounds(area, pet, size, taken);
        if (spot) thought.place(spot);
        else if (size) thought.hide();
    }

    return { speech, thought, arrange };
}

module.exports = { createBubbles };

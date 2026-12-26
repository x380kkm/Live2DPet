'use strict';

const { Menu, screen } = require('electron');
const { sizes, petBounds, resizedBounds, overlaps, lookDirection } = require('./layout');
const { createBubbles } = require('./bubbles');
const { floatingWindow, moveAside } = require('./window');
const { t } = require('../../i18n');

// A target must stay visible until its action has been checked.
const TARGET_MS = 4000;
// The pet returns to the spot the user chose once nothing has been needed there for this long.
const AWAY_MS = 120_000;

const middle = rect => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

function createPet({ getSettings, showSettings, onInteract = () => {}, onVisibility = () => {},
    onSize = () => {}, show = true }) {
    let pet, settings, savedBounds, pointer, cursorTimer, lastLook, exposed, exposedTimer, home, homeTimer;
    let ready = false;
    let disposed = false;
    let touchable = false;
    let lastSwipe = -Infinity;
    // The latest line, thought, input and AI state are repeated to a pet window that opens later.
    let current, thought, ai, input;
    const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed'];
    const visible = () => !!pet && !pet.win.isDestroyed();
    const areaFor = rect => screen.getDisplayMatching(rect).workArea;
    const bubbles = createBubbles({ show, surroundings() {
        if (!ready) return null;
        const bounds = pet.win.getBounds();
        return { area: areaFor(bounds), pet: bounds, target: exposed };
    } });

    function syncBubbles() {
        for (const [bubble, line] of [[bubbles.speech, current], [bubbles.thought, thought]]) {
            if (!ready || !settings.captions) bubble.close();
            else if (!line) bubble.clear();
            else if (bubble.line !== line) bubble.set(line);
            // Short lines follow each other quickly during play, so have the windows ready before the first one.
            if (ready && settings.captions && ai) bubble.open();
        }
        bubbles.arrange();
    }

    // While the pet covers a target that it could not step away from, every click belongs to the game.
    function setTouchable(wanted) {
        if (!visible()) return;
        const value = wanted && !(exposed && overlaps(pet.win.getBounds(), exposed));
        if (value === touchable) return;
        touchable = value;
        pet.win.setIgnoreMouseEvents(!value);
    }

    // The renderer receives a normalized gaze direction. It only learns the position of a cursor above the pet,
    // to decide whether the character or a transparent part is under it.
    function trackCursor() {
        clearInterval(cursorTimer);
        lastLook = null;
        if (!settings.followCursor) pet.send('look', { x: 0, y: 0 });
        let above = false;
        cursorTimer = setInterval(() => {
            if (!ready || !visible() || pointer) return;
            const cursor = screen.getCursorScreenPoint();
            const bounds = pet.win.getBounds();
            const wasAbove = above;
            above = overlaps({ ...cursor, width: 1, height: 1 }, bounds);
            if (above) pet.send('probe', { x: cursor.x - bounds.x, y: cursor.y - bounds.y });
            else {
                setTouchable(false);
                if (wasAbove) pet.send('probe', null);
            }
            if (!settings.followCursor) return;
            const look = lookDirection(cursor, bounds);
            if (look.x === lastLook?.x && look.y === lastLook?.y) return;
            lastLook = look;
            pet.send('look', look);
        }, 50);
    }

    function applySettings(next) {
        const previous = settings;
        settings = {
            uiLanguage: next.uiLanguage, modelUrl: next.modelUrl ?? null, modelName: next.modelName, modelRevision: next.modelRevision,
            captions: next.captions !== false, inputs: next.inputs === true, background: next.background || 'transparent',
            followCursor: next.followCursor !== false, petSize: sizes.includes(next.petSize) ? next.petSize : 300
        };
        if (!ready) return;
        if (settings.petSize !== previous?.petSize) {
            const old = pet.win.getBounds();
            pet.win.setBounds(resizedBounds(areaFor(old), settings.petSize, old));
        }
        pet.send('settings', settings);
        if (settings.followCursor !== previous?.followCursor) trackCursor();
        syncBubbles();
    }

    function changeSize(size) {
        if (!ready || !sizes.includes(size) || size === settings.petSize) return;
        applySettings({ ...settings, petSize: size });
        onSize(size);
        onInteract({ type: 'resize', area: 'body' });
    }

    function reflow() {
        if (!ready) return;
        const old = pet.win.getBounds();
        pet.win.setBounds(petBounds(areaFor(old), settings.petSize, old));
        bubbles.arrange();
    }

    function stayHere() {
        home = null;
        clearTimeout(homeTimer);
    }

    function goHome() {
        if (!home || !ready) return;
        const place = petBounds(areaFor(home), settings.petSize, home);
        stayHere();
        pet.win.setBounds(place);
        pet.send('hop');
    }

    // Uncovers a rectangle of the desktop, given in display-independent pixels. Returns whether anything moved.
    function avoid(rect) {
        exposed = rect;
        clearTimeout(exposedTimer);
        exposedTimer = setTimeout(() => { exposed = null; }, TARGET_MS);
        if (!ready || pointer) return false;
        const bounds = pet.win.getBounds();
        const covered = [bubbles.speech, bubbles.thought].some(({ line, win }) => line && win && overlaps(win.getBounds(), rect));
        const moved = moveAside(pet.win, rect);
        setTouchable(false);
        if (moved) {
            home ??= bounds;
            pet.send('hop');
        }
        if (home && overlaps(home, rect)) {
            clearTimeout(homeTimer);
            homeTimer = setTimeout(goHome, AWAY_MS);
        }
        bubbles.arrange();
        pet.send('glance', lookDirection(middle(rect), pet.win.getBounds()));
        return moved || covered;
    }

    function showMenu() {
        if (!show || !ready) return;
        Menu.buildFromTemplate([
            { label: t('pet.settings'), click: showSettings },
            { label: t('pet.sizes'), submenu: sizes.map(size => ({
                label: `${size} × ${size}`, type: 'radio', checked: size === settings.petSize,
                click: () => changeSize(size)
            })) },
            { label: t('pet.corner'), click: () => {
                stayHere();
                if (ready) pet.win.setBounds(petBounds(screen.getPrimaryDisplay().workArea, settings.petSize));
            } },
            { type: 'separator' },
            { label: t('pet.hide'), click: hide }
        ]).popup({ window: pet.win });
    }

    function handlePointer(type, x, y, hit) {
        if (!ready) return;
        if (type === 'cancel') { pointer = null; return; }
        if (!Number.isFinite(x) || !Number.isFinite(y) || Math.max(Math.abs(x), Math.abs(y)) > 100000) return;
        const area = hit === 'head' ? 'head' : 'body';
        const now = performance.now();
        if (type === 'enter' && !pointer && now - lastSwipe > 3000) {
            lastSwipe = now;
            onInteract({ type: 'swipe', area });
        } else if (type === 'down') {
            pointer = { x, y, at: now, area, origin: pet.win.getBounds(), dragging: false };
        } else if (pointer && (type === 'move' || type === 'up')) {
            const dx = x - pointer.x, dy = y - pointer.y;
            if (Math.hypot(dx, dy) >= 8) pointer.dragging = true;
            if (pointer.dragging) {
                stayHere();
                const display = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) });
                pet.win.setBounds(petBounds(display.workArea, settings.petSize, {
                    x: pointer.origin.x + dx, y: pointer.origin.y + dy
                }));
            }
            if (type === 'up') {
                const action = pointer.dragging ? 'drag' : now - pointer.at >= 300 ? 'touch' : 'click';
                const target = pointer.area;
                pointer = null;
                onInteract({ type: action, area: target });
            }
        }
    }

    function hide() {
        const old = pet;
        if (!old) return;
        pet = null;
        const wasReady = ready;
        ready = touchable = false;
        pointer = null;
        clearInterval(cursorTimer);
        for (const event of displayEvents) screen.off(event, reflow);
        syncBubbles();
        if (!old.win.isDestroyed()) {
            savedBounds = old.win.getBounds();
            old.win.destroy();
        }
        if (wasReady) onVisibility(false);
    }

    async function open() {
        if (disposed) return;
        if (visible()) return pet.opening;
        applySettings(getSettings());
        const area = savedBounds ? areaFor(savedBounds) : screen.getPrimaryDisplay().workArea;
        const view = floatingWindow('pet.html', `AliceVTB · ${t('pet.title')}`, petBounds(area, settings.petSize, savedBounds));
        pet = view;
        view.receive('pointer', handlePointer);
        view.receive('resize', direction => {
            if (direction === -1 || direction === 1) changeSize(sizes[sizes.indexOf(settings.petSize) + direction]);
        });
        view.receive('touch', solid => { if (pet === view && !pointer) setTouchable(solid === true); });
        view.receive('settings', () => showSettings());
        view.receive('hide', hide);
        view.win.webContents.on('context-menu', showMenu);
        view.win.on('closed', () => { if (pet === view) hide(); });
        view.win.on('move', bubbles.arrange);
        view.win.on('resize', bubbles.arrange);
        view.opening = view.ready.then(() => {
            if (pet !== view) return;
            ready = true;
            for (const event of displayEvents) screen.on(event, reflow);
            reflow();
            view.send('settings', settings);
            if (ai) sendState();
            if (input) view.send('input', input);
            if (current) view.send('cue', current);
            trackCursor();
            syncBubbles();
            if (show) view.win.showInactive();
            onVisibility(true);
        }).catch(error => {
            if (pet !== view) return;
            hide();
            throw error;
        });
        return view.opening;
    }

    // The game usually fills the display, so its middle is a good place to look at between two targets.
    function sendState() {
        const bounds = pet.win.getBounds();
        pet.send('ai', { ...ai, game: lookDirection(middle(areaFor(bounds)), bounds) });
    }

    function send(type, data) {
        if (disposed) return;
        if (type === 'settings') return applySettings(data);
        if (type === 'ai') ai = data;
        else if (type === 'input') input = data;
        else if (type === 'cue') current = data;
        else if (type === 'thought') thought = data;
        else if (type === 'forgotten') {
            if (data.sequence !== thought?.sequence) return;
            thought = null;
        } else if (type !== 'heard') {
            if (!current || data?.sequence !== current.sequence) return;
            if (type === 'ended') current = null;
        }
        if (!ready) return;
        if (type === 'ai') sendState();
        else pet.send(type, data);
        if (type === 'voice') bubbles.speech.send('pace', data);
        if (['ai', 'cue', 'ended', 'thought', 'forgotten'].includes(type)) syncBubbles();
    }

    const shown = bubble => bubble.line && bubble.win ? bubble.win : null;
    return {
        open, hide, visible, send, avoid,
        window: () => pet?.win ?? null,
        bubble: () => shown(bubbles.speech),
        thought: () => shown(bubbles.thought),
        destroy() {
            disposed = true;
            clearTimeout(exposedTimer);
            stayHere();
            hide();
            current = thought = null;
        }
    };
}

module.exports = { createPet };

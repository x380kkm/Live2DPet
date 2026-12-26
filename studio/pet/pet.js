'use strict';

(() => {
    const $ = id => document.getElementById(id);
    const api = window.alicePet;
    const { t, setLanguage } = window.aliceText;
    const surface = $('avatar');
    const avatar = new window.AliceAvatar(surface);
    const showKeys = window.aliceKeys($('keys'));
    const front = { x: 0, y: 0 };
    // Where the character looks in each AI state. The cursor only holds its attention when there is nothing else.
    const views = { thinking: { x: 0.6, y: -1 }, offline: { x: 0, y: 0.5 }, acting: null };
    let cursor = front;
    let selected, captions, sequence, kind, state, notice, attention, hands, generation = 0;
    let pointerId;
    let lastWheel = -Infinity;

    async function appearance(settings) {
        if (setLanguage(settings.uiLanguage)) showKeys(hands);
        document.body.dataset.background = settings.background;
        captions = settings.captions;
        document.body.dataset.inputs = settings.inputs;
        $('btn-smaller').disabled = settings.petSize <= 200;
        $('btn-bigger').disabled = settings.petSize >= 500;
        const key = JSON.stringify([settings.modelUrl, settings.modelRevision]);
        if (key === selected) return;
        selected = key;
        const token = ++generation;
        document.body.dataset.model = 'loading';
        const result = await avatar.load(settings.modelUrl);
        if (token !== generation) return;
        document.body.dataset.model = result.type;
        surface.setAttribute('aria-label', result.type === 'live2d' ? settings.modelName : 'Alice');
    }

    function aim() {
        // A line about the move goes along with watching the game. Everything else is said to the audience.
        const absorbed = sequence === undefined || (state === 'acting' && ['before', 'hit', 'miss'].includes(kind));
        const { x, y } = attention ?? (absorbed ? views[state] : null) ?? cursor;
        avatar.look(x, y);
    }

    function attend(point, ms) {
        clearTimeout(attention?.timer);
        attention = { ...point, timer: setTimeout(() => { attention = null; aim(); }, ms) };
        aim();
    }

    // Speaking wakes the character up, even when the AI has already disconnected.
    function settle() {
        const speaking = sequence !== undefined;
        document.body.dataset.ai = state ?? '';
        document.body.dataset.speaking = speaking;
        avatar.pose(speaking && state === 'offline' ? undefined : state);
        aim();
    }

    function acknowledge(offline) {
        clearTimeout(notice);
        const box = $('heard');
        box.textContent = t(offline ? 'pet.away' : 'pet.heard');
        box.dataset.offline = offline;
        box.dataset.shown = 'true';
        notice = setTimeout(() => { box.dataset.shown = 'false'; }, offline ? 4200 : 1500);
        if (offline) return;
        attend(front, 1800);
        avatar.gesture('nod');
    }

    // Reports whether the mouse should reach the pet here or pass through to the window below.
    function probe(point) {
        const solid = !!point && (document.body.dataset.background !== 'transparent' ||
            !!document.elementFromPoint(point.x, point.y)?.closest('.controls') || avatar.solidAt(point.x, point.y));
        document.body.dataset.near = solid;
        api.touch(solid);
    }

    api.listen((type, data) => {
        if (type === 'settings') void appearance(data);
        if (type === 'look') { cursor = data; aim(); }
        if (type === 'glance') attend(data, 2600);
        if (type === 'probe') probe(data);
        if (type === 'hop') avatar.gesture('startle');
        if (type === 'heard') acknowledge(data.offline);
        if (type === 'input') { hands = data; showKeys(hands); }
        if (type === 'ai') {
            state = data.state;
            views.acting = data.game;
            if (state !== 'offline' && $('heard').dataset.offline === 'true') $('heard').dataset.shown = 'false';
            settle();
        }
        if (type === 'thought' || type === 'forgotten') {
            document.body.dataset.thought = type === 'thought' && captions;
            if (sequence === undefined) avatar.cue(data.cue);
        }
        if (type === 'cue') {
            ({ sequence, kind } = data);
            avatar.setMouth(0);
            avatar.cue(data.cue);
            settle();
            if (kind === 'reply') attend(front, 2600);
        }
        if (!data || data.sequence !== sequence) return;
        if (type === 'mouth') avatar.setMouth(data.level);
        if (type === 'quiet') avatar.setMouth(0);
        if (type === 'ended') {
            sequence = undefined;
            avatar.setMouth(0);
            avatar.cue({ emotion: 'neutral' });
            settle();
        }
    });

    $('btn-smaller').addEventListener('click', () => api.resize(-1));
    $('btn-bigger').addEventListener('click', () => api.resize(1));
    $('btn-settings').addEventListener('click', () => api.settings());
    $('btn-close').addEventListener('click', () => api.hide());

    surface.addEventListener('wheel', event => {
        if (pointerId !== undefined || !event.deltaY || event.timeStamp - lastWheel < 180) return;
        lastWheel = event.timeStamp;
        api.resize(event.deltaY < 0 ? 1 : -1);
    }, { passive: true });

    function report(type, event) {
        const area = type === 'down' || type === 'enter' ? avatar.hitArea(event.clientX, event.clientY) : undefined;
        api.pointer(type, event.screenX, event.screenY, area);
    }

    surface.addEventListener('pointerenter', event => {
        if (!event.buttons && event.pointerType === 'mouse') report('enter', event);
    });
    surface.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary || pointerId !== undefined) return;
        pointerId = event.pointerId;
        surface.setPointerCapture(pointerId);
        report('down', event);
    });
    surface.addEventListener('pointermove', event => {
        if (event.pointerId === pointerId) report('move', event);
    });
    surface.addEventListener('pointerup', event => {
        if (event.pointerId !== pointerId) return;
        pointerId = undefined;
        report('up', event);
    });
    surface.addEventListener('lostpointercapture', event => {
        if (event.pointerId !== pointerId) return;
        pointerId = undefined;
        api.pointer('cancel');
    });
    window.addEventListener('pagehide', () => { generation++; avatar.destroy(); });
})();

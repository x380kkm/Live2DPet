'use strict';

(() => {
    const { gestures, poses, findAct, expressionFor } =
        typeof window === 'undefined' ? require('./acting') : window.aliceActing;
    const { loadPuppet } = typeof window === 'undefined' ? require('./puppet') : window.alicePuppet;
    const { t } = typeof window === 'undefined' ? require('../../i18n') : window.aliceText;
    // MotionPriority of the SDK. A cue replaces whatever the model is playing.
    const FORCE = 3;
    const emotions = {
        neutral:   { brow: 0,     angle: 0,     smile: 0.32,  eyes: 0,   tilt: 0 },
        happy:     { brow: 0.42,  angle: -0.18, smile: 0.95,  eyes: 1,   tilt: -7 },
        focused:   { brow: -0.25, angle: 0.62,  smile: 0,     eyes: 0,   tilt: 3 },
        surprised: { brow: 0.85,  angle: 0,     smile: -0.22, eyes: 0,   tilt: -3 },
        sad:       { brow: -0.42, angle: -0.7,  smile: -0.75, eyes: 0.2, tilt: 6 }
    };
    let nextId = 0;

    // The built-in character turns its head within the drawing. Lengths use the units of the SVG view box.
    // The face moves further than the hair around it, which gives the flat drawing some depth.
    // The hair already touches the upper edge, so looking up mostly shows in the face.
    const turnHead = ({ x = 0, y = 0, z = 0 }) => ({
        translate: `${x * 0.5}px ${-y * (y > 0 ? 0.3 : 0.9)}px`, rotate: `${z * 0.65}deg`
    });
    const turnFace = ({ x = 0, y = 0 }) => ({ translate: `${x * 0.55}px ${-y * (y > 0 ? 0.8 : 0.5)}px` });

    // The parts of Live2D are only there when the user has installed them. They are loaded with the first model that needs them.
    let live2d;
    function live2dModel() {
        const add = name => new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = `alice-model://live2d/${name}`;
            script.onload = resolve;
            script.onerror = () => reject(new Error(t('model.noLive2d')));
            document.head.append(script);
        });
        live2d ??= add('live2dcubismcore.min.js').then(() => add('cubism4.min.js')).then(() => window.PIXI.live2d.Live2DModel);
        live2d.catch(() => { live2d = undefined; });
        return live2d;
    }

    function checkModelUrl(value) {
        const url = new URL(value);
        if (url.protocol !== 'alice-model:' || url.host !== 'current' || url.username || url.password ||
            url.search || url.hash || !/^\/[^/]+\.(model3|pngtuber)\.json$/i.test(url.pathname) ||
            /[\\/:?#%\x00-\x1f]/.test(decodeURIComponent(url.pathname.slice(1)))) {
            throw new Error(t('model.pick'));
        }
        return url.href;
    }

    function checkFile(name) {
        if (typeof name !== 'string' || /[\\:?#%\x00-\x1f]/.test(name) ||
            name.split('/').some(part => !part || part === '..' || part !== part.trim())) {
            throw new Error(t('model.badPath'));
        }
    }

    function prepareSettings(json, url) {
        const files = json?.FileReferences;
        if (json?.Version !== 3 || !Array.isArray(files?.Textures) || files.Textures.length === 0) {
            throw new Error(t('model.incomplete'));
        }
        checkFile(files.Moc);
        files.Textures.forEach(checkFile);
        for (const key of ['Physics', 'Pose', 'UserData', 'DisplayInfo']) {
            if (files[key] != null) checkFile(files[key]);
        }
        for (const expression of files.Expressions || []) checkFile(expression.File);
        for (const [group, motions] of Object.entries(files.Motions || {})) {
            if (Object.hasOwn(Object.prototype, group) || !Array.isArray(motions)) {
                throw new Error(t('model.badMotions'));
            }
            for (const motion of motions) {
                checkFile(motion.File);
                if (motion.Sound != null) checkFile(motion.Sound);
                // Commentary is the only audio source on the stage.
                delete motion.Sound;
            }
        }
        // Two models can both call an unrelated atlas "texture_00.png". Pixi caches by URL.
        const generation = ++nextId;
        const Textures = files.Textures.map(name => `${name}?avatar=${generation}`);
        return { ...json, FileReferences: { ...files, Textures }, url };
    }

    // Ignore unused transparent canvas around the meshes when framing a full-body model.
    function portraitBounds(internal) {
        const { coreModel, localTransform: matrix, width, height } = internal;
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (let i = 0; i < coreModel.getDrawableCount(); i++) {
            if (coreModel.getDrawableOpacity(i) <= 0.05) continue;
            const box = internal.getDrawableBounds(i);
            left = Math.min(left, box.x);
            right = Math.max(right, box.x + box.width);
            top = Math.min(top, box.y);
            bottom = Math.max(bottom, box.y + box.height);
        }
        if (!(right > left && bottom > top)) return { x: 0, y: 0, width, height };
        return {
            x: left * matrix.a + matrix.tx,
            y: top * matrix.d + matrix.ty,
            width: (right - left) * matrix.a,
            height: (bottom - top) * matrix.d
        };
    }

    function fitPortrait(box, width, height) {
        const portraitHeight = Math.min(box.height, box.width * 1.15);
        const scale = Math.min(width * 0.98 / box.width, height * 0.94 / portraitHeight);
        return {
            scale,
            x: width / 2 - (box.x + box.width / 2) * scale,
            y: Math.max(height * 0.05, height - box.height * scale) - box.y * scale
        };
    }

    // Cubism parameters have no transitions. Move the current values part of the way on every frame.
    function follower(ms) {
        const current = {};
        let last = -Infinity;
        return target => {
            const now = performance.now();
            const share = 1 - Math.exp((last - now) / ms);
            last = now;
            for (const [key, value] of Object.entries(target)) {
                const from = current[key] ?? value;
                current[key] = from + (value - from) * share;
            }
            return current;
        };
    }

    function parameterDriver(internal, avatar) {
        const core = internal.coreModel;
        const lips = internal.settings.getLipSyncParameters();
        const parameters = new Map();
        const indexOf = id => {
            if (!parameters.has(id)) parameters.set(id, core.getParameterIndex(id));
            return parameters.get(id);
        };
        const set = (id, value, weight = 1) => {
            const index = indexOf(id);
            if (index < core.getParameterCount()) core.setParameterValueByIndex(index, value, weight);
        };
        const mouthIds = lips?.length ? lips : ['ParamMouthOpenY'];
        const eyelids = internal.settings.getEyeBlinkParameters?.() ?? ['ParamEyeLOpen', 'ParamEyeROpen'];
        const smiles = indexOf('ParamEyeLSmile') < core.getParameterCount();
        return () => {
            const mood = avatar.face?.() ?? emotions[avatar.emotion];
            const { share = 1, asleep = 0 } = mood;
            for (const id of mouthIds) set(id, avatar.mouth);
            set('ParamMouthForm', mood.smile, 0.84 * share);
            for (const side of ['L', 'R']) {
                set(`ParamBrow${side}Y`, mood.brow, 0.78 * share);
                set(`ParamBrow${side}Angle`, mood.angle, 0.78 * share);
                set(`ParamEye${side}Smile`, mood.eyes, 0.85 * share);
            }
            set('ParamCheek', 0.6 * mood.eyes, 0.8 * share);
            // The smile only shapes the eyes of most models while they are closed.
            const closed = Math.max(asleep, smiles && mood.eyes > 0.5 ? mood.eyes * share : 0);
            if (closed > 0.01) for (const id of eyelids) set(id, 0, closed);
        };
    }

    // Head turns are added before the physics step, so that hair and clothes follow them.
    function postureDriver(internal, avatar) {
        const { coreModel: core, updateNaturalMovements: natural } = internal;
        internal.updateNaturalMovements = function (...args) {
            natural.apply(this, args);
            const { x, y, z } = avatar.posture();
            core.addParameterValueById('ParamAngleX', x);
            core.addParameterValueById('ParamAngleY', y);
            core.addParameterValueById('ParamAngleZ', z);
            core.addParameterValueById('ParamBodyAngleX', x / 3);
            core.addParameterValueById('ParamBodyAngleZ', z / 3);
        };
    }

    class AliceAvatar {
        constructor(container) {
            this.root = document.createElement('div');
            this.root.className = 'alice-avatar';
            this.root.setAttribute('aria-hidden', 'true');
            this.root.innerHTML = portrait(`alice-${++nextId}`);
            this.drawing = this.root.querySelector('svg');
            this.lips = this.root.querySelector('.alice-lips');
            this.pupils = this.root.querySelector('.alice-pupils');
            this.features = this.root.querySelector('.alice-face');
            this.attention = this.root.querySelector('.alice-attention');
            this.gaze = { x: 0, y: 0 };
            this.emotion = 'neutral';
            this.mouth = 0;
            this.animations = [];
            this.easeFace = follower(80);
            this.easePose = follower(220);
            container.append(this.root);
            this.resize = new ResizeObserver(() => this.fit());
            this.resize.observe(this.root);
            this.cue({});
        }

        async load(modelUrl) {
            if (!this.root) throw new Error(t('model.closed'));
            this.releaseModel();
            if (!modelUrl) return { type: 'fallback' };
            const controller = new AbortController();
            this.pending = controller;
            let model;
            try {
                const url = checkModelUrl(modelUrl);
                const response = await fetch(url, { signal: controller.signal, redirect: 'error' });
                if (!response.ok) throw new Error(t('model.http', response.status));
                if (/\.pngtuber\.json$/i.test(new URL(url).pathname)) return this.showPuppet(await loadPuppet(await response.json(), url, controller.signal));
                const pixi = window.PIXI;
                const Live2DModel = pixi.live2d?.Live2DModel ?? await live2dModel();
                const settings = prepareSettings(await response.json(), url);
                controller.signal.throwIfAborted();
                Live2DModel.registerTicker(pixi.Ticker);
                const idleMotionGroup = Object.keys(settings.FileReferences.Motions || {}).find(name => /^idle/i.test(name));
                model = await Live2DModel.from(settings, { autoInteract: false, autoUpdate: true, idleMotionGroup });
                controller.signal.throwIfAborted();
                this.app = new pixi.Application({
                    width: 1, height: 1, autoDensity: true, backgroundAlpha: 0, antialias: true,
                    resolution: Math.min(2, window.devicePixelRatio || 1), powerPreference: 'low-power'
                });
                this.app.stage.addChild(model);
                this.model = model;
                this.box = portraitBounds(model.internalModel);
                this.look(this.gaze.x, this.gaze.y);
                postureDriver(model.internalModel, this);
                // The SDK restores saved motion parameters immediately after mesh evaluation.
                model.internalModel.on('beforeModelUpdate', parameterDriver(model.internalModel, this));
                this.root.append(this.app.view);
                this.fit();
                this.cue({ emotion: this.emotion });
                this.app.render();
                this.root.dataset.live = 'true';
                return { type: 'live2d' };
            } catch (error) {
                if (model && model !== this.model) model.destroy({ texture: true, baseTexture: true });
                if (controller.signal.aborted) return { type: 'fallback', error: t('model.cancelled') };
                this.releaseModel();
                return { type: 'fallback', error: error.message || t('model.failed') };
            }
        }

        showPuppet(puppet) {
            this.puppet = puppet;
            this.root.append(puppet.canvas);
            this.fit();
            this.root.dataset.live = 'true';
            const step = () => {
                if (this.puppet !== puppet) return;
                puppet.draw({ emotion: this.emotion, state: this.state, level: this.mouth, gaze: this.gaze, turn: this.posture() });
                requestAnimationFrame(step);
            };
            step();
            return { type: 'pngtuber' };
        }

        fit() {
            if (!this.model && !this.puppet) return;
            const { clientWidth: width, clientHeight: height } = this.root;
            if (!width || !height) return;
            if (this.puppet) return this.puppet.fit(width, height, Math.min(2, window.devicePixelRatio || 1));
            this.app.renderer.resize(width, height);
            const { x, y, scale } = fitPortrait(this.box, width, height);
            this.model.scale.set(scale);
            this.model.position.set(x, y);
        }

        // A motion that the model does not have falls back to a shared gesture, or to the emotion alone.
        cue({ emotion, motion } = {}) {
            this.emotion = Object.hasOwn(emotions, emotion) ? emotion : 'neutral';
            if (!this.root) return;
            this.root.dataset.emotion = this.emotion;
            this.setMouth(this.mouth);
            const move = this.puppet?.act(motion) ?? motion;
            const files = this.model?.internalModel.settings ?? {};
            const act = findAct(files, motion);
            this.express(act?.expression ?? expressionFor(files, emotion));
            if (act?.group !== undefined) this.model.motion(act.group, act.index, FORCE).catch(() => {});
            else if (!act && Object.hasOwn(gestures, move)) this.gesture(move);
        }

        express(name) {
            const manager = this.model?.internalModel.motionManager.expressionManager;
            if (!manager || name === this.expression) return;
            this.expression = name;
            if (name !== undefined) return void manager.setExpression(name);
            // Without this the SDK ignores the next request for the same expression, or applies one that is still loading.
            manager.reserveExpressionIndex = -1;
            manager.resetExpression();
            manager.currentExpression = manager.defaultExpression;
        }

        gesture(name) {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const { ms, pose } = gestures[name];
            this.playing = { ms, pose, start: performance.now() };
            for (const animation of this.animations) animation.cancel();
            this.animations = [];
            const steps = Array.from({ length: 21 }, (_, index) => pose(index / 20));
            const play = (node, shape) => this.animations.push(
                node.animate(steps.map(shape), { duration: ms, composite: 'add' }));
            play(this.app?.view ?? this.puppet?.canvas ?? this.drawing, ({ sink = 0 }) => ({ scale: `${1 + sink / 3} ${1 - sink}` }));
            if (this.model || this.puppet) return;
            play(this.attention.firstElementChild, turnHead);
            play(this.features, turnFace);
        }

        pose(state) {
            if (!this.root) return;
            this.state = Object.hasOwn(poses, state) ? state : undefined;
            this.root.dataset.pose = this.state ?? '';
            const lean = poses[this.state] ?? {};
            Object.assign(this.attention.style, turnHead(lean));
            Object.assign(this.features.style, turnFace(lean));
        }

        // Angles to add to a Live2D model on this frame.
        posture() {
            const now = performance.now();
            const lean = { x: 0, y: 0, z: 0, ...poses[this.state] };
            const { x, y, z, voice } = this.easePose({ ...lean, z: lean.z + emotions[this.emotion].tilt / 2, voice: this.mouth });
            const { ms, pose, start } = this.playing ?? {};
            const gesture = now - start < ms ? pose((now - start) / ms) : {};
            return {
                x: x + (gesture.x ?? 0) + voice * 9 * Math.sin(now / 640),
                y: y + (gesture.y ?? 0) + voice * 6,
                z: z + (gesture.z ?? 0) + voice * 5 * Math.sin(now / 910)
            };
        }

        // A model expression, or a model motion without an emotion, draws the face itself.
        face() {
            const { currentPriority } = this.model.internalModel.motionManager.state;
            const own = this.expression !== undefined || (this.emotion === 'neutral' && currentPriority > 1);
            return this.easeFace({ ...emotions[this.emotion], share: own ? 0 : 1, asleep: this.state === 'offline' ? 1 : 0 });
        }

        look(x, y) {
            if (!this.root) return;
            const clamp = n => Number.isFinite(n) ? Math.max(-1, Math.min(n, 1)) : 0;
            const gaze = this.gaze = { x: clamp(x), y: clamp(y) };
            // Cubism uses positive y for looking up. Screen and SVG coordinates point down.
            this.model?.internalModel.focusController.focus(gaze.x * 0.72, -gaze.y * 0.64);
            this.pupils.style.transform = `translate(${gaze.x * 5.4}px, ${gaze.y * 3.8}px)`;
            this.attention.style.transform = `translate(${gaze.x * 4}px, ${gaze.y * 2}px) rotate(${gaze.x * 2}deg)`;
            if (this.features) this.features.style.transform = `translate(${gaze.x * 5}px, ${gaze.y * 3}px)`;
        }

        // Whether the drawing covers this point of the viewport. Transparent parts let the mouse through.
        solidAt(x, y) {
            if (this.puppet) return this.puppet.solidAt(x, y);
            if (!this.model) return this.root.contains(document.elementFromPoint(x, y));
            const { view, renderer } = this.app;
            const { left, bottom } = view.getBoundingClientRect();
            const pixel = new Uint8Array(4);
            // The drawing buffer is only readable in the task that rendered it.
            this.app.render();
            renderer.gl.readPixels(Math.floor((x - left) * renderer.resolution), Math.floor((bottom - y) * renderer.resolution),
                1, 1, renderer.gl.RGBA, renderer.gl.UNSIGNED_BYTE, pixel);
            return pixel[3] > 40;
        }

        hitArea(x, y) {
            const hits = this.model?.hitTest(x, y) || [];
            if (hits.some(name => /head|face|头|頭|顔/i.test(name))) return 'head';
            if (hits.length) return 'body';
            return y < this.root.clientHeight * 0.62 ? 'head' : 'body';
        }

        setMouth(value) {
            this.mouth = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
            if (this.model || this.puppet || !this.root) return;
            this.root.style?.setProperty('--voice', this.mouth);
            const opening = Math.max(this.mouth, this.emotion === 'surprised' ? 0.36 : 0);
            const half = this.emotion === 'surprised' ? 7 : this.emotion === 'happy' ? 16 : 11;
            const curve = emotions[this.emotion].smile * 8;
            const upper = curve - opening * 7;
            const lower = curve + opening * 27;
            this.lips.setAttribute('d', `M${230 - half} 263 Q230 ${263 + upper} ${230 + half} 263 Q230 ${263 + lower} ${230 - half} 263Z`);
        }

        releaseModel() {
            this.pending?.abort();
            this.pending = null;
            if (this.root) delete this.root.dataset.live;
            this.app?.destroy(true, { children: true, texture: true, baseTexture: true });
            this.app = null;
            this.model = null;
            this.puppet?.destroy();
            this.puppet = null;
            this.expression = undefined;
            this.setMouth(this.mouth);
        }

        destroy() {
            this.resize.disconnect();
            this.releaseModel();
            this.root?.remove();
            this.root = null;
            this.lips = null;
            this.attention = null;
            this.features = null;
            this.pupils = null;
        }
    }

    if (typeof window !== 'undefined') window.AliceAvatar = AliceAvatar;
    if (typeof module !== 'undefined') {
        module.exports = { AliceAvatar, prepareSettings, checkModelUrl, fitPortrait, parameterDriver, portraitBounds };
    }

    function portrait(id) {
        return `<svg viewBox="0 0 460 480" preserveAspectRatio="xMidYMax meet" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="${id}-hair" x2=".26" y2="1">
              <stop stop-color="#fffdfd"/><stop offset=".4" stop-color="#e7eaff"/>
              <stop offset=".75" stop-color="#b6c1ed"/><stop offset="1" stop-color="#8ff8e0"/>
            </linearGradient>
            <linearGradient id="${id}-under" x2="0" y2="1">
              <stop stop-color="#555986"/><stop offset=".65" stop-color="#9399d9"/><stop offset="1" stop-color="#84e9e1"/>
            </linearGradient>
            <linearGradient id="${id}-iris" x2="0" y2="1">
              <stop stop-color="#28294a"/><stop offset=".44" stop-color="#3e4c9a"/>
              <stop offset=".75" stop-color="#499eca"/><stop offset="1" stop-color="#82fbdb"/>
            </linearGradient>
            <linearGradient id="${id}-skin" x2=".04" y2="1">
              <stop stop-color="#f6bfba"/><stop offset=".55" stop-color="#fff0e6"/>
              <stop offset=".87" stop-color="#ffede4"/><stop offset="1" stop-color="#ffd1c8"/>
            </linearGradient>
            <linearGradient id="${id}-jacket" x2=".9" y2="1">
              <stop stop-color="#505786"/><stop offset=".5" stop-color="#353955"/><stop offset="1" stop-color="#1b1d37"/>
            </linearGradient>
            <linearGradient id="${id}-metal" x2=".45" y2="1">
              <stop stop-color="#cdd6ff"/><stop offset=".6" stop-color="#fff"/><stop offset="1" stop-color="#92a4d8"/>
            </linearGradient>
            <radialGradient id="${id}-blush">
              <stop stop-color="#ff888b" stop-opacity=".54"/><stop offset="1" stop-color="#ff929e" stop-opacity="0"/>
            </radialGradient>
            <path id="${id}-spark" d="M0-14 Q3-3 12 0 Q3 3 0 14 Q-3 3-12 0 Q-3-3 0-14Z"/>
            <g id="${id}-eye">
              <path d="M142 205 Q158 184 184 190 Q204 195 205 215 Q202 237 177 238 Q150 239 142 205Z" fill="#fff9f8"/>
            </g>
            <g id="${id}-iris-art">
              <ellipse cx="176" cy="213" rx="20.8" ry="24" fill="url(#${id}-iris)" stroke="#34375a" stroke-width="2.5"/>
              <path d="M158 216 Q174 231 194 216 Q189 236 175 235 Q162 234 158 216Z" fill="#58e4cc" opacity=".73"/>
              <ellipse cx="176" cy="209" rx="9.5" ry="16" fill="#262748"/>
              <path d="M159 220 Q175 235 193 220 M169 232 L171 228 M181 232 L180 228" stroke="#cbfffb" stroke-width="2" fill="none"/>
              <circle cx="167" cy="201" r="6.8" fill="white"/><circle cx="185" cy="216" r="2.7" fill="white"/>
              <use href="#${id}-spark" transform="translate(184 227) scale(.42)" fill="#fff5bd"/>
            </g>
            <g id="${id}-lash">
              <path d="M139 213 Q143 201 136 194 L146 197 L140 186 Q150 194 157 190 Q185 180 202 200 Q207 207 206 216 Q200 196 182 194 Q154 189 145 215Z" fill="#32334e"/>
              <path d="M150 190 Q166 179 188 187 M151 229 Q154 234 161 235" stroke="#784f63" stroke-width="2" fill="none" stroke-linecap="round"/>
            </g>
            <g id="${id}-phone" stroke="#333850" stroke-width="3" stroke-linejoin="round">
              <path d="M98 159 Q74 153 62 177 L58 226 Q72 255 97 242 Q115 212 98 159Z" fill="#242941"/>
              <rect x="53" y="167" width="43" height="70" rx="20" fill="url(#${id}-metal)"/>
              <rect x="57" y="173" width="30" height="56" rx="15" fill="#555a85"/>
              <path class="alice-light" d="M72 180 Q61 185 63 202 T73 222" stroke="#8fffe6" stroke-width="4.5" fill="none" stroke-linecap="round"/>
              <path d="M74 192 L80 199 L73 209" stroke="#f6fffa" stroke-width="2.5" fill="none"/>
            </g>
          </defs>
          <g stroke-linecap="round" stroke-linejoin="round">
            <g class="alice-locks" stroke="#393955" stroke-width="3">
              <path d="M93 170 C58 217 102 284 55 338 Q90 325 105 293 C89 353 37 337 33 412 Q68 350 98 370 Q69 420 96 462 C124 393 303 405 337 457 Q381 414 365 354 Q405 380 395 428 C442 366 370 332 371 279 Q380 310 418 326 C383 287 396 212 365 164Z" fill="url(#${id}-under)"/>
              <path d="M100 174 C62 239 103 272 44 331 C70 332 84 321 101 304 C95 348 23 367 64 439 Q65 394 120 370 Q153 353 137 273Z" fill="url(#${id}-hair)"/>
              <path d="M368 170 C406 223 361 291 423 326 Q392 328 372 305 C384 357 425 367 398 433 Q397 394 344 374 Q313 348 325 261Z" fill="url(#${id}-hair)"/>
              <path d="M68 402 C75 351 135 366 110 253 M391 394 C386 354 331 352 354 250" fill="none" stroke="#737ba6" stroke-width="2"/>
            </g>
            <g class="alice-body" stroke="#31354e" stroke-width="3">
              <path d="M123 346 Q104 323 149 306 Q225 286 308 305 Q351 320 336 353 L384 395 L397 486 H62 L77 398Z" fill="url(#${id}-jacket)"/>
              <path d="M197 276 L197 324 L157 344 L225 423 L309 349 L263 322 L263 276Z" fill="url(#${id}-skin)"/>
              <path d="M196 302 Q219 320 263 306 L263 294 L196 277Z" fill="#d48d90" stroke="none"/>
              <path d="M193 317 Q228 330 267 316 L267 329 Q233 345 193 330Z" fill="#2d3353" stroke-width="2"/>
              <path d="M166 337 L222 363 L238 363 L295 336 L316 442 L301 485 H157Z" fill="url(#${id}-metal)"/>
              <path d="M169 359 L222 382 L240 382 L291 357 L274 446 H186Z" fill="#d4ddfa" stroke="none"/>
              <path d="M180 343 L229 375 L281 343 L264 413 L230 464 L193 415Z" fill="#2c3452"/>
              <path d="M221 378 L239 378 L249 426 L230 449 L211 426Z" fill="#71ebd9"/>
              <path d="M211 366 L230 359 L249 366 L239 384 H221Z" fill="#826eda"/>
              <use href="#${id}-spark" transform="translate(230 371) scale(.61)" fill="#fff5b9" stroke="none"/>
              <path d="M140 335 Q67 352 58 403 L41 487 H188 L210 441 L177 374Z M320 335 Q393 352 402 403 L419 487 H272 L250 441 L283 374Z" fill="url(#${id}-jacket)"/>
              <path d="M128 359 Q95 358 74 401 L55 484 H85 L105 415 L151 381Z M332 359 Q365 358 386 401 L405 484 H375 L355 415 L309 381Z" fill="#6f78b7" stroke="none"/>
              <path d="M72 425 L82 397 Q93 376 123 367 M388 425 L378 397 Q367 376 337 367" fill="none" stroke="#a6fff0" stroke-width="6"/>
              <path d="M117 312 Q153 315 182 349 L230 456 L278 349 Q307 315 343 312 L341 350 L312 399 L285 395 L261 484 H199 L175 395 L148 399 L119 350Z" fill="url(#${id}-metal)"/>
              <path d="M131 338 L147 368 L175 374 L226 475 M329 338 L313 368 L285 374 L234 475" fill="none" stroke="#747cb5" stroke-width="5"/>
              <path d="M137 357 L150 384 L171 385 L211 476 M323 357 L310 384 L289 385 L249 476" fill="none" stroke="#97fce2" stroke-width="4"/>
              <path d="M113 423 L139 436 L135 460 L107 448Z" fill="#282c4e" stroke="#9ca8de" stroke-width="2"/>
              <path d="M116 433 L113 443 M123 436 L120 446 M130 439 L127 449" stroke="#85ebdf" stroke-width="3"/>
              <path d="M331 418 L349 418 L356 435 L340 452 L324 435Z" fill="#6269a5" stroke="#c5d5ff"/>
              <use href="#${id}-spark" transform="translate(340 434) scale(.83)" fill="#fff3b8" stroke="none"/>
            </g>
            <g class="alice-attention"><g class="alice-head">
              <path d="M76 201 Q56 58 194 39 Q283 19 350 100 Q392 161 363 229 L329 280 Q229 346 127 270Z" fill="url(#${id}-hair)" stroke="#373a55" stroke-width="3"/>
              <path d="M77 177 C67 14 381-12 383 181" fill="none" stroke="#333652" stroke-width="17"/>
              <path d="M78 177 C69 15 379-8 382 182" fill="none" stroke="#9aa4cf" stroke-width="9"/>
              <path d="M78 172 Q72 137 108 98 M382 172 Q388 137 352 98" fill="none" stroke="#b8fff3" stroke-width="4"/>
              <path d="M104 161 Q109 257 157 278 Q212 306 230 306 Q249 306 303 278 Q351 251 356 162 L324 91 L137 97Z" fill="url(#${id}-skin)" stroke="#673f52" stroke-width="2.6"/>
              <path d="M123 145 L138 212 L155 163 Q160 176 184 184 L181 156 Q205 185 228 187 L221 147 Q243 180 263 184 L261 158 Q305 180 330 172 L321 136 L266 101 L145 119Z" fill="#ecafaf" opacity=".45"/>
              <g class="alice-face">
                <ellipse cx="151" cy="246" rx="35" ry="18" fill="url(#${id}-blush)"/>
                <ellipse cx="309" cy="246" rx="35" ry="18" fill="url(#${id}-blush)"/>
                <path d="M143 243 L140 248 M151 244 L148 249 M159 243 L156 248 M301 243 L298 248 M309 244 L306 249 M317 243 L314 248" stroke="#ea9397" stroke-width="1.7"/>
                <g class="alice-brows" fill="none" stroke="#7a6786" stroke-width="3.6">
                  <path d="M150 175 Q173 164 194 174"/><path d="M310 175 Q287 164 266 174"/>
                </g>
                <g class="alice-eyes">
                  <use href="#${id}-eye"/><use href="#${id}-eye" transform="translate(460 0) scale(-1 1)"/>
                  <g class="alice-pupils">
                    <use href="#${id}-iris-art"/><use href="#${id}-iris-art" transform="translate(460 0) scale(-1 1)"/>
                  </g>
                  <use href="#${id}-lash"/><use href="#${id}-lash" transform="translate(460 0) scale(-1 1)"/>
                </g>
                <path class="alice-smile" d="M148 217 Q177 193 202 219 M258 219 Q284 193 312 217" stroke="#43304b" stroke-width="5.5" fill="none"/>
                <path class="alice-rest" d="M147 214 Q176 236 203 216 M257 216 Q285 236 313 214 M151 220 L145 226 M309 220 L315 226" stroke="#43304b" stroke-width="4.6" fill="none"/>
                <path d="M228 238 L226 241 L230 242" fill="none" stroke="#e7aeab" stroke-width="1.8"/>
                <path class="alice-lips" stroke="#8b4755" stroke-width="2.8" fill="#d36a81"/>
              </g>
              <use href="#${id}-phone" transform="rotate(6 72 200)"/>
              <use href="#${id}-phone" transform="translate(460 0) scale(-1 1) rotate(6 72 200)"/>
              <path d="M217 60 C203 4 254 2 276 23 Q242 11 228 59Z" fill="url(#${id}-hair)" stroke="#484e70" stroke-width="2.7"/>
              <path d="M101 194 C82 111 139 50 213 48 C276 27 370 83 358 189 Q353 244 381 283 Q355 275 342 249 Q353 302 318 349 Q302 376 343 391 C311 401 282 373 298 331 Q328 264 321 211 Q321 175 303 156 Q303 172 312 184 Q272 172 249 130 Q248 158 266 180 Q229 171 208 126 Q203 143 218 174 Q183 162 180 128 Q170 170 138 189 Q143 176 142 154 Q120 191 137 264 C161 327 152 366 103 384 Q138 349 110 294 Q101 278 105 248 Q97 266 78 267 Q103 242 101 194Z" fill="url(#${id}-hair)" stroke="#474866" stroke-width="3"/>
              <path d="M122 144 C143 79 199 73 217 71 Q153 95 146 132 Q134 126 122 144Z M201 78 Q274 41 327 122 Q296 99 268 103 L260 94 Q249 99 216 99Z" fill="#fff" opacity=".78"/>
              <path d="M128 122 L121 134 M153 105 L146 115 M180 87 L172 95 M292 91 L306 100 M312 107 L320 116" stroke="#fff" stroke-width="4"/>
              <path d="M209 79 Q191 97 197 131 M162 128 Q165 152 145 171 M229 90 Q230 130 251 156 M267 108 Q274 144 299 160 M308 123 Q342 152 341 206 M114 167 Q104 190 116 226" fill="none" stroke="#999fd0" stroke-width="2.4"/>
              <path d="M113 220 Q110 259 128 306 Q141 338 123 364 M340 187 Q345 259 320 323 Q307 361 331 382" fill="none" stroke="#8796cb" stroke-width="2.8"/>
              <path d="M123 253 Q147 312 137 329 M338 230 Q333 284 313 326" fill="none" stroke="#edfaff" stroke-width="4"/>
              <g transform="translate(326 139) rotate(14)">
                <rect x="-19" y="-5" width="42" height="10" rx="5" fill="#6b70b3" stroke="#3d426b" stroke-width="2.3"/>
                <use href="#${id}-spark" transform="scale(1.36)" fill="#ffda79" stroke="#945d54" stroke-width="1.6"/>
                <use href="#${id}-spark" transform="translate(13 -19) scale(.49)" fill="#fff4c1" stroke="#ae7755" stroke-width="2.5"/>
                <circle cx="0" cy="0" r="3.8" fill="#fffae0"/>
              </g>
              <path d="M69 225 C62 263 94 289 151 288" fill="none" stroke="#30344f" stroke-width="7.5"/>
              <path d="M68 230 Q67 277 128 283" fill="none" stroke="#7e88b5" stroke-width="2.5"/>
              <rect x="133" y="278" width="34" height="17" rx="8.5" fill="#313752" stroke="#1c2140" stroke-width="2.5"/>
              <path d="M154 282 L154 291" stroke="#8cfff0" stroke-width="3"/>
            </g></g>
          </g>
        </svg>`;
    }
})();

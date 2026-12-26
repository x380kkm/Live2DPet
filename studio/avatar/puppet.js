'use strict';

// A character made of pictures, as PNGTubers use them. Every layer shows one of its pictures at a time: the mouth
// follows the voice, the eyes blink and follow the gaze, and the hands can take poses.
(() => {
    // The voice pauses between words. The character keeps speaking for this long after the last sound.
    const PAUSE_MS = 700;
    const POSE_MS = 1800;
    const BLINK_MS = 130;
    // A shape of the mouth stays long enough to be seen.
    const SHAPE_MS = 66;
    const QUIET = 0.08;
    const FRAME_MS = 1000 / 30;

    // The first shape is the closed mouth. The others open further the louder the voice is.
    function shapeFor(shapes, level) {
        if (!Array.isArray(shapes)) return shapes;
        if (level < QUIET || shapes.length === 1) return shapes[0];
        const share = (level - QUIET) / (0.8 - QUIET);
        return shapes[Math.min(shapes.length - 1, 1 + Math.floor(share * (shapes.length - 1)))];
    }

    // Names the picture of every layer. `gaze` uses the directions of the screen, up is negative.
    function choose({ rest = {}, faces = {}, states = {}, poses = {}, gaze: looks = [], blink }, { emotion, state, pose, speaking, level = 0, gaze, blinking }) {
        const { x = 0, y = 0 } = gaze ?? {};
        const nearest = looks.reduce((best, look) => !best || Math.hypot(look.x - x, look.y - y) < Math.hypot(best.x - x, best.y - y) ? look : best, null);
        const shown = { ...rest, ...(nearest ? { eyes: nearest.eyes } : {}), ...faces.neutral, ...faces[emotion], ...(speaking ? {} : states[state]), ...poses[pose] };
        shown.mouth = shapeFor(shown.mouth, speaking ? level : 0);
        if (blinking && blink?.from.includes(shown.eyes)) shown.eyes = blink.eyes;
        return shown;
    }

    class Puppet {
        constructor(manifest, pictures) {
            this.manifest = manifest;
            this.pictures = pictures;
            this.canvas = document.createElement('canvas');
            // Hit tests read single pixels of the drawing.
            this.context = this.canvas.getContext('2d', { willReadFrequently: true });
            this.heardAt = this.posedAt = this.shapedAt = this.drawnAt = -Infinity;
            this.blinkAt = 2000;
        }

        // Returns the movement that belongs to the pose.
        act(name = '') {
            const { poses = {}, moves = {} } = this.manifest;
            this.posed = Object.hasOwn(poses, name) ? name : undefined;
            this.posedAt = performance.now();
            return Object.hasOwn(moves, name) ? moves[name] : name;
        }

        speaking(now) { return now - this.heardAt < PAUSE_MS; }

        fit(width, height, ratio) {
            this.width = width;
            this.height = height;
            this.ratio = ratio;
            this.canvas.width = Math.round(width * ratio);
            this.canvas.height = Math.round(height * ratio);
            this.drawnAt = -Infinity;
        }

        // `turn` holds the angles that the character adds for its state, gestures and voice.
        draw({ emotion, state, level, gaze, turn }) {
            const now = performance.now();
            if (!this.width || now - this.drawnAt < FRAME_MS - 2) return;
            this.drawnAt = now;
            if (level > QUIET) this.heardAt = now;
            const speaking = this.speaking(now);
            if (now > this.blinkAt + BLINK_MS) this.blinkAt = now + (Math.random() < 0.15 ? 160 : 2200 + Math.random() * 3400);
            const pose = this.posed && (speaking || now - this.posedAt < POSE_MS) ? this.posed : undefined;
            const shown = choose(this.manifest, { emotion, state, pose, speaking, level, gaze, blinking: now >= this.blinkAt });
            if (shown.mouth !== this.shape && now - this.shapedAt >= SHAPE_MS) {
                this.shape = shown.mouth;
                this.shapedAt = now;
            }
            this.paint({ ...shown, mouth: this.shape }, turn, now / 1000);
        }

        paint(shown, { x = 0, y = 0, z = 0 }, seconds) {
            const { context, manifest: { view, layers, parts, sway = {} } } = this;
            const scale = Math.min(this.width / view.w, this.height / view.h) * this.ratio;
            context.setTransform(1, 0, 0, 1, 0, 0);
            context.clearRect(0, 0, this.canvas.width, this.canvas.height);
            context.imageSmoothingQuality = 'high';
            // The feet of the view stand on the lower edge. Everything turns around that point.
            context.translate(this.canvas.width / 2 + x * 0.9 * scale, this.canvas.height + Math.max(-14, -y * 0.9) * scale);
            context.rotate(z * 0.3 * Math.PI / 180);
            // The lower edge may not leave a gap when the character rises or leans.
            context.scale(scale * 1.02, scale * (1.02 + 0.005 * Math.sin(seconds * Math.PI / 1.8)));
            context.translate(-(view.x + view.w / 2), -(view.y + view.h));
            for (const slot of layers) {
                const part = parts[slot]?.[shown[slot]];
                const picture = part && this.pictures.get(part.file);
                if (!picture) continue;
                const swing = sway[slot];
                if (!swing) { context.drawImage(picture, part.x, part.y); continue; }
                context.save();
                context.translate(swing.x, swing.y);
                context.rotate((swing.degrees * Math.sin(seconds * 2 * Math.PI / swing.seconds) - z * 0.35 - x * 0.2) * Math.PI / 180);
                context.drawImage(picture, part.x - swing.x, part.y - swing.y);
                context.restore();
            }
        }

        solidAt(x, y) {
            const { left, top } = this.canvas.getBoundingClientRect();
            return this.context.getImageData(Math.floor((x - left) * this.ratio), Math.floor((y - top) * this.ratio), 1, 1).data[3] > 40;
        }

        destroy() {
            this.canvas.remove();
            this.pictures.clear();
        }
    }

    // Loads every picture first, so that no expression is missing when it is needed.
    async function loadPuppet(manifest, base, signal) {
        const files = new Set(Object.values(manifest.parts).flatMap(options => Object.values(options)).map(({ file }) => file));
        const pictures = new Map(await Promise.all([...files].map(async file => {
            const image = new Image();
            image.crossOrigin = 'anonymous';
            image.src = new URL(file.split('/').map(encodeURIComponent).join('/'), base).href;
            await image.decode();
            return [file, image];
        })));
        signal.throwIfAborted();
        return new Puppet(manifest, pictures);
    }

    const puppet = { loadPuppet, choose, shapeFor };
    if (typeof window !== 'undefined') window.alicePuppet = puppet;
    if (typeof module !== 'undefined') module.exports = puppet;
})();

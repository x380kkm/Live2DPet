'use strict';

// Keep a single audio owner while settings are hidden or the character is being reloaded.
(() => {
    let context, source, output, timer, current;
    function stop() {
        clearInterval(timer);
        current = null;
        if (!source) return;
        source.onended = null;
        // A short fade avoids a click when a line is interrupted.
        output.gain.setTargetAtTime(0, context.currentTime, 0.01);
        source.stop(context.currentTime + 0.05);
        source = null;
    }
    async function play({ sequence, wav, volume }) {
        stop();
        current = sequence;
        try {
            context ??= new AudioContext();
            await context.resume();
            const buffer = await context.decodeAudioData(new Uint8Array(wav).buffer);
            if (current !== sequence) return;
            output = context.createGain();
            output.gain.value = volume / 100;
            const analyser = context.createAnalyser();
            analyser.fftSize = 1024;
            source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(analyser).connect(output).connect(context.destination);
            source.onended = () => {
                if (current === sequence) window.alice.playback(sequence, null);
            };
            const samples = new Float32Array(analyser.fftSize);
            let smoothed = 0;
            timer = setInterval(() => {
                analyser.getFloatTimeDomainData(samples);
                let power = 0;
                for (const sample of samples) power += sample * sample;
                const mouth = Math.min(1, Math.sqrt(power / samples.length) * 6);
                smoothed += (mouth - smoothed) * (mouth > smoothed ? 0.76 : 0.48);
                window.alice.playback(sequence, smoothed);
            }, 33);
            source.start();
            window.dispatchEvent(new CustomEvent('speech-play'));
        } catch {
            window.dispatchEvent(new CustomEvent('speech-failed'));
            setTimeout(() => window.alice.playback(sequence, null), 3000);
        }
    }
    window.alice.listen((type, data) => {
        // An interrupting line announces itself with a cue before its audio is ready.
        if (type === 'cue' || (['quiet', 'ended'].includes(type) && current === data.sequence)) stop();
        if (type === 'audio') void play(data);
    });
    window.addEventListener('pagehide', () => { stop(); void context?.close(); });
})();

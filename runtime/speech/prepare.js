'use strict';

const { synthesize } = require('.');

const sameRequest = (a, b) => ['text', 'provider', 'voice', 'rate', 'emotion'].every(key => a[key] === b[key]);

// Synthesizes lines before they are needed, in the given order. Work that has started is never aborted,
// because stopping the warm Windows helper would delay the next line by about a second.
function createVoices({ speak = synthesize, limit = 40 } = {}) {
    const ready = new Map();
    const queue = [];
    let active = 0;

    function pump() {
        const job = queue.find(item => item.urgent) ?? queue[0];
        // The Windows helper handles one line at a time. An HTTP engine can take an urgent line in parallel.
        const lanes = job?.urgent && job.request.provider !== 'system' ? 2 : 1;
        if (!job || active >= lanes) return;
        queue.splice(queue.indexOf(job), 1);
        active++;
        const { text, ...voice } = job.request;
        new Promise(resolve => resolve(speak(text, voice))).then(job.resolve, job.reject)
            .finally(() => { active--; pump(); });
        pump();
    }

    function release(id, job) {
        if (ready.get(id) === job) ready.delete(id);
    }

    function discard(id) {
        const job = ready.get(id);
        ready.delete(id);
        if (queue.includes(job)) queue.splice(queue.indexOf(job), 1);
    }

    function add(id, request, urgent) {
        discard(id);
        const job = { request, urgent, ...Promise.withResolvers() };
        ready.set(id, job);
        // A failed line gets another chance when it is needed.
        job.promise.catch(() => release(id, job));
        queue.push(job);
        pump();
        return job;
    }

    return {
        prepare(id, request) {
            const known = ready.get(id);
            if (known && sameRequest(known.request, request)) return;
            add(id, request, false);
            if (ready.size > limit) discard(ready.keys().next().value);
        },
        // The voice may have been changed since the line was prepared. Synthesize it again in that case.
        take(id, request) {
            const known = ready.get(id);
            const job = known && sameRequest(known.request, request) ? known : add(id, request, true);
            job.urgent = true;
            pump();
            return job.promise.then(wav => {
                release(id, job);
                return wav;
            });
        },
        // Drops a line unless its synthesis has already begun.
        discard,
        clear() {
            ready.clear();
            queue.length = 0;
        }
    };
}

module.exports = { createVoices };

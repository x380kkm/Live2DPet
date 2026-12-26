'use strict';

const { t } = require('../../i18n');

const MAX_REPLY = 24 * 1024 * 1024;
const operation = /^[A-Za-z][A-Za-z0-9_.:/-]{0,95}$/;
const sensitiveKey = /^(?:stack|authorization|password|secret|(?:access[_-]?|refresh[_-]?)?token|api[_-]?key|private[_-]?key)$/i;
const sensitiveText = /(?:\bBearer\s+\S+|(?:authorization|token|password|secret|api[_-]?key)\s*[:=]\s*\S+|:\/\/[^\s/]+:[^\s/]+@|\n\s*at\s)/i;

function failure(error, secrets) {
    // Only messages explicitly classified for the operator can cross this boundary.
    const { SessionError } = require('../session');
    if (error instanceof SessionError && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) &&
        error.message.length <= 2048 && !sensitiveText.test(error.message) &&
        !secrets.some(secret => error.message.includes(secret))) {
        return { code: error.code, message: error.message };
    }
    return { code: 'CONTROL_FAILED', message: t('control.failed') };
}

function send(res, status, bytes) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(bytes);
}

function fail(res, status, code, message) {
    send(res, status, JSON.stringify({ error: { code, message } }));
}

function createControl(onControl, secrets, deadlineMs, urgent = []) {
    const pending = new Set();

    async function handle(body, res) {
        const { operation: name, args = {} } = body;
        if (typeof name !== 'string' || !operation.test(name) || Object.hasOwn(Object.prototype, name) ||
            !args || typeof args !== 'object' || Array.isArray(args) ||
            Object.keys(body).some(key => key !== 'operation' && key !== 'args')) {
            return fail(res, 400, 'INVALID_REQUEST', t('control.badRequest'));
        }
        // Keep management capacity independent of MCP clients waiting for events. The user can always stop the AI.
        if (pending.size >= 16 && !urgent.includes(name)) return fail(res, 429, 'BUSY', t('control.crowded'));
        const controller = new AbortController();
        const cancel = () => {
            controller.abort();
            release();
        };
        function release() {
            clearTimeout(timer);
            res.off('close', cancel);
            pending.delete(cancel);
        }
        const timer = setTimeout(() => {
            cancel();
            fail(res, 504, 'REQUEST_TIMEOUT', t('control.timeout'));
        }, deadlineMs);
        pending.add(cancel);
        res.once('close', cancel);
        try {
            const result = await onControl(name, args, controller.signal);
            if (controller.signal.aborted) return;
            const bytes = JSON.stringify({ result: result ?? null }, (key, value) => {
                if (value === process.env || value instanceof Error || sensitiveKey.test(key)) {
                    throw new Error('Sensitive control result');
                }
                return value;
            });
            if (secrets.some(secret => bytes.includes(secret))) throw new Error('Sensitive control result');
            if (Buffer.byteLength(bytes) > MAX_REPLY) return fail(res, 500, 'RESPONSE_TOO_LARGE', t('control.long'));
            send(res, 200, bytes);
        } catch (error) {
            if (controller.signal.aborted) return;
            const problem = failure(error, secrets);
            fail(res, problem.code === 'CONTROL_FAILED' ? 500 : 400, problem.code, problem.message);
        } finally {
            release();
        }
    }

    function close() {
        for (const cancel of pending) cancel();
    }
    return { handle, close };
}

module.exports = { createControl };

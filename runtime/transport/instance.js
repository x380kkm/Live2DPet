'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { writeAtomic } = require('../storage');

function leaseAddress(home) {
    const windows = process.platform === 'win32';
    const key = createHash('sha256').update(windows ? home.toLowerCase() : home).digest('hex').slice(0, 32);
    if (windows) return `\\\\.\\pipe\\alicevtb-${key}`;
    if (process.platform === 'linux') return `\0alicevtb-${key}`;
    return path.join(os.tmpdir(), `alicevtb-${key}.sock`);
}

async function removeAbandonedSocket(address) {
    if (process.platform === 'win32' || process.platform === 'linux') return false;
    const original = await fs.lstat(address);
    if (!original.isSocket()) return false;
    const probe = net.createConnection(address);
    try {
        await once(probe, 'connect');
        return false;
    } catch (error) {
        if (error.code !== 'ECONNREFUSED') return false;
        const current = await fs.lstat(address);
        if (current.ino !== original.ino || current.dev !== original.dev) return false;
        await fs.unlink(address);
        return true;
    } finally {
        probe.destroy();
    }
}

async function acquireInstance(directory) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const home = await fs.realpath(directory);
    const runtimePath = path.join(home, 'runtime.json');
    const controlPath = path.join(home, 'control.json');
    // The OS releases this lease on process death, even when runtime.json survives.
    const address = leaseAddress(home);
    const lease = net.createServer(socket => socket.destroy());
    try {
        await once(lease.listen(address), 'listening');
    } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
        if (!await removeAbandonedSocket(address)) {
            throw new Error('AliceVTB is already running in this home.', { cause: error });
        }
        await once(lease.listen(address), 'listening');
    }

    const published = [];
    async function publish(record, control) {
        if (control) {
            await writeAtomic(controlPath, JSON.stringify(control));
            published.push(controlPath);
        }
        await writeAtomic(runtimePath, JSON.stringify(record));
        published.push(runtimePath);
    }

    async function release() {
        try {
            const results = await Promise.allSettled(published.map(file => fs.rm(file, { force: true })));
            const failed = results.find(item => item.status === 'rejected');
            if (failed) throw failed.reason;
        } finally {
            await new Promise(resolve => lease.close(resolve));
        }
    }
    return { runtimePath, controlPath, publish, release };
}

module.exports = { acquireInstance };

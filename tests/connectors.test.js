'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { connectorStore } = require('../runtime/connectors');
const { trustedConnector, mcpConfig } = require('../adapters/mcp/config');

const local = { transport: 'http', url: 'http://127.0.0.1:9035/mcp', readTools: ['inventory.get'], writeTools: [] };
const config = mcpConfig.parse({ connector: 'journal', observe: { tool: 'inventory.get' } });

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-connectors-'));
    const file = path.join(home, 'connectors.json');
    t.after(async () => {
        assert.equal(path.dirname(await fs.realpath(home)), await fs.realpath(os.tmpdir()));
        assert(path.basename(home).startsWith('alice-connectors-'));
        await fs.rm(home, { recursive: true, force: true });
    });
    return { home, file, store: connectorStore(home) };
}

test('local registration supports adding, editing and revoking one connector without changing the others', async t => {
    const { home, file, store } = await fixture(t);
    assert.deepEqual(await store.read(), { revision: null, connectors: {} });
    const untouched = { transport: 'stdio', command: process.execPath, args: ['file with spaces.cjs'], readTools: ['read'] };
    await fs.writeFile(file, JSON.stringify({ connectors: { other: untouched } }));
    const { revision } = await store.read();
    const saved = await store.save({ base: revision, operation: 'add', id: 'journal', target: local });
    assert.deepEqual(saved.connectors.other, untouched);
    assert.equal((await trustedConnector(home, config, false)).target.timeoutMs, 8000);
    await assert.rejects(store.save({ base: saved.revision, operation: 'add', id: 'journal', target: local }), /已存在/);
    const updated = await store.save({ base: saved.revision, operation: 'edit', id: 'journal', target: { ...local, timeoutMs: 3000 } });
    assert.equal((await trustedConnector(home, config, false)).target.timeoutMs, 3000);
    await assert.rejects(store.save({ base: saved.revision, operation: 'remove', id: 'journal' }), /更新/);
    const final = await store.save({ base: updated.revision, operation: 'remove', id: 'journal' });
    assert.deepEqual(final.connectors, { other: untouched });
    await assert.rejects(trustedConnector(home, config, false), /登记/);
});

test('registration refuses unknown launch fields, overlapping grants, stale and damaged registry writes', async t => {
    const { file, store } = await fixture(t);
    const add = { base: null, operation: 'add', id: 'journal', target: local };
    for (const patch of [{ url: 'http://example.invalid:8760/mcp' }, { token: 'secret' }, { writeTools: local.readTools }]) {
        await assert.rejects(store.save({ ...add, target: { ...local, ...patch } }));
    }
    const writes = await Promise.allSettled([store.save(add), store.save({ ...add, id: 'second' })]);
    assert.deepEqual(writes.map(result => result.status), ['fulfilled', 'rejected']);
    await fs.writeFile(file, '{broken');
    await assert.rejects(store.save(add), /connectors\.json/);
    assert.equal(await fs.readFile(file, 'utf8'), '{broken');
});

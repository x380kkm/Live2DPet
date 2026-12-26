'use strict';

const path = require('node:path');
const { z } = require('zod');
const { key } = require('./actions');
const { connector, readRegistry } = require('../adapters/mcp/config');
const { writeAtomic } = require('./storage');

const change = z.strictObject({
    id: key, base: z.string().length(64).nullable(),
    operation: z.enum(['add', 'edit', 'remove']), target: connector.optional()
});

function connectorStore(home) {
    let writes = Promise.resolve();
    async function update(input) {
        const { id, base, operation, target } = change.parse(input);
        const { connectors, revision } = await readRegistry(home);
        if (revision !== base) throw new Error('连接器已在其他窗口更新, 请重新打开');
        const exists = Object.hasOwn(connectors, id);
        if (operation === 'add' && exists) throw new Error('连接器名称已存在');
        if (operation !== 'add' && !exists) throw new Error('请先选择已登记的连接器');
        if (operation === 'remove') delete connectors[id];
        else {
            if (!target) throw new Error('连接器信息不完整');
            connectors[id] = target;
        }
        const content = JSON.stringify({ connectors }, null, 2) + '\n';
        if (Buffer.byteLength(content) > 128 * 1024) throw new Error('连接器配置超过 128 KiB');
        await writeAtomic(path.join(home, 'connectors.json'), content);
        return readRegistry(home);
    }
    return {
        read: () => readRegistry(home),
        save(input) {
            const result = writes.then(() => update(input));
            writes = result.catch(() => {});
            return result;
        }
    };
}

module.exports = { connectorStore };

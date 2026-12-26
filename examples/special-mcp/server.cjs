'use strict';

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const sharp = require('sharp');

const entries = [
    { name: '石英', category: '矿石', color: '#a7cfe8' },
    { name: '云母', category: '矿石', color: '#efb075' },
    { name: '薄荷', category: '草本', color: '#81c49b' }
];

function result(data) {
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

// This fixture never opens a game. Only the selected page is kept in memory.
function createJournal(state = { page: 1, version: 0 }) {
    const server = new McpServer({ name: 'sample-journal', version: '1.0.0' });
    const read = { annotations: { readOnlyHint: true } };
    server.registerTool('journal.page', { ...read, inputSchema: {} }, async () => {
        const item = entries[state.page - 1];
        return result({
            view: { title: '材料资料册', caption: `第 ${state.page} 页 · ${item.name}`,
                details: { ...item, page: state.page } },
            available: ['journal.select'], version: state.version
        });
    });
    server.registerTool('journal.lookup', {
        ...read, inputSchema: { term: z.string().min(1).max(32) }
    }, async ({ term }) => result({
        matches: entries.filter(entry => entry.name.includes(term) || entry.category.includes(term))
    }));
    server.registerTool('journal.swatch', { ...read, inputSchema: {} }, async () => {
        const background = entries[state.page - 1].color;
        const png = await sharp({ create: { width: 240, height: 135, channels: 3, background } }).png().toBuffer();
        return { content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }] };
    });
    server.registerTool('journal.select', {
        annotations: { readOnlyHint: false },
        inputSchema: {
            page: z.number().int().min(1).max(3), operation: z.string().min(1), expected: z.number().int()
        }
    }, async ({ page, operation, expected }) => {
        if (expected !== state.version) return { isError: true, content: [{ type: 'text', text: '页面已变化' }] };
        state.page = page;
        state.version++;
        return result({ receipt: { message: `已选择第 ${page} 页`, operation } });
    });
    return server;
}

if (require.main === module) {
    createJournal().connect(new StdioServerTransport()).catch(() => {
        process.stderr.write('MCP journal failed to start.\n');
        process.exitCode = 1;
    });
}

module.exports = { createJournal };

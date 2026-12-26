'use strict';

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { version } = require('../../package.json');
const { SessionError } = require('../session');
const { schemaIn } = require('./schema');
const { language, t } = require('../../i18n');

// One line for each text. Coordinates would double the size, and an AI points at texts by number or by words.
const listed = items => items.map(({ n, text, off }) => `${n} ${text.replace(/\s+/gu, ' ')}${off ? ` (${t('ai.gray')})` : ''}`).join('\n');

function failure(error) {
    if (error instanceof SessionError) return { code: error.code, message: error.message };
    if (error?.name === 'AbortError') return { code: 'INTERRUPTED', message: t('ai.interrupted') };
    // Details of an unexpected error can contain local paths.
    return { code: 'PLAY_FAILED', message: t('ai.trouble') };
}

// Who the AI plays. Clients keep the descriptions of tools at hand for the whole session.
function casting({ character, persona, language: voice }) {
    return {
        say: [!voice && t('ai.lines'), character && t('ai.role', character), persona, voice && t('ai.dubbed', voice)].filter(Boolean).join(' '),
        act: voice ? t('ai.dubbedAct', voice) : ''
    };
}

function createPlayServer(play) {
    const { inputs, text, complete } = schemaIn(language());
    const server = new McpServer({ name: 'alicevtb', version }, { instructions: t('ai.instructions') });
    server.server.oninitialized = () => play.arrive();
    const motions = play.motions();
    const role = casting(play.cast());
    const say = complete.say(!motions.length ? inputs.say : inputs.say.extend({
        motion: text(64).optional().describe(t('ai.motions', motions.join(', ')))
    }));
    for (const [name, inputSchema] of Object.entries({ ...inputs, say })) {
        server.registerTool(name, {
            description: [t(`ai.${name}`), role[name]].filter(Boolean).join(' '), inputSchema,
            annotations: { readOnlyHint: name === 'look', destructiveHint: ['act', 'script'].includes(name), idempotentHint: name === 'look', openWorldHint: false }
        }, async (input, { signal }) => {
            try {
                signal.throwIfAborted();
                const { picture, ...data } = await play[name](input, signal);
                if (data.items) data.items = listed(data.items);
                const content = [{ type: 'text', text: JSON.stringify(data) }];
                // Clients that receive structured content tend to ignore the rest, which would lose the picture.
                if (!picture) return { content, structuredContent: data };
                content.push({ type: 'image', mimeType: picture.mimeType, data: picture.data.toString('base64') });
                return { content };
            } catch (error) {
                const data = { ...failure(error), ...play.reply() };
                return { isError: true, content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
            }
        });
    }
    return server;
}

module.exports = { createPlayServer };

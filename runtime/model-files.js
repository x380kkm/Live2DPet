'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { parsePuppet, puppetFiles } = require('./puppet');
const { t } = require('../i18n');

const formats = {
    '.json': ['application/json', 6 * 1024 * 1024],
    '.moc3': ['application/octet-stream', 64 * 1024 * 1024],
    '.png': ['image/png', 48 * 1024 * 1024],
    '.jpg': ['image/jpeg', 32 * 1024 * 1024],
    '.jpeg': ['image/jpeg', 32 * 1024 * 1024],
    '.webp': ['image/webp', 32 * 1024 * 1024]
};

const isPuppet = name => /\.pngtuber\.json$/iu.test(name);

function references(json) {
    if (json.parts) return puppetFiles(json);
    const files = json.FileReferences;
    if (json.Version !== 3 || !files?.Moc || !Array.isArray(files.Textures) || !files.Textures.length) {
        throw new Error(t('model.incomplete'));
    }
    return [
        files.Moc, ...files.Textures, files.Physics, files.Pose, files.UserData, files.DisplayInfo,
        ...(files.Expressions || []).map(item => item.File),
        ...Object.values(files.Motions || {}).flat().map(item => item.File)
    ].filter(Boolean);
}

function isLocalName(name) {
    return typeof name === 'string' && !/[\\:%#?\x00-\x1f]/u.test(name) &&
        name.split('/').every(item => item && item !== '..' && item === item.trim());
}

// Many models are exported for players that find motions and expressions on disk instead of in the manifest.
async function addUnlistedFiles(root, files) {
    if (files.Expressions?.length && Object.keys(files.Motions || {}).length) return;
    const entries = await fs.readdir(root, { withFileTypes: true });
    const names = entries.filter(entry => entry.isFile()).map(entry => entry.name);
    for (const folder of entries.filter(entry => entry.isDirectory()).slice(0, 40)) {
        const nested = await fs.readdir(path.join(root, folder.name), { withFileTypes: true }).catch(() => []);
        names.push(...nested.filter(entry => entry.isFile()).map(entry => `${folder.name}/${entry.name}`));
    }
    const matching = suffix => names.filter(name => name.toLowerCase().endsWith(suffix) && isLocalName(name)).slice(0, 200);
    const expressions = matching('.exp3.json');
    if (!files.Expressions?.length && expressions.length) {
        files.Expressions = expressions.map(name => ({ Name: path.posix.basename(name).slice(0, -'.exp3.json'.length), File: name }));
    }
    const motions = matching('.motion3.json');
    if (!Object.keys(files.Motions || {}).length && motions.length) files.Motions = { Default: motions.map(File => ({ File })) };
}

async function modelManifest(file) {
    if (!file) return null;
    const absolute = await fs.realpath(file);
    const basename = path.basename(absolute);
    if (!/\.(model3|pngtuber)\.json$/iu.test(basename) || /[%#?]/.test(basename) ||
        (await fs.stat(absolute)).size > 2 * 1024 * 1024) throw new Error(t('model.pick'));
    let json = JSON.parse((await fs.readFile(absolute, 'utf8')).replace(/^\uFEFF/, ''));
    const root = path.dirname(absolute);
    const allowed = new Set([basename]);
    if (isPuppet(basename)) json = parsePuppet(json);
    else await addUnlistedFiles(root, json.FileReferences ?? {});
    for (const name of references(json)) {
        if (!isLocalName(name)) throw new Error(t('model.outside'));
        allowed.add(path.posix.normalize(name));
    }
    return { root, file: absolute, allowed, json };
}

async function modelResponse(manifest, request) {
    const denied = () => new Response(null, { status: 404 });
    try {
        const url = new URL(request.url);
        const name = decodeURIComponent(url.pathname.slice(1));
        if (!manifest || url.protocol !== 'alice-model:' || url.host !== 'current' || request.method !== 'GET' ||
            !manifest.allowed.has(name)) return denied();
        const spec = formats[path.extname(name).toLowerCase()];
        if (!spec) return denied();
        const headers = {
            'Content-Type': spec[0], 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*',
            'X-Content-Type-Options': 'nosniff'
        };
        // The manifest is completed in memory. The files of the model are never written.
        if (name === path.basename(manifest.file)) return new Response(JSON.stringify(manifest.json), { headers });
        const file = await fs.realpath(path.join(manifest.root, name));
        const relative = path.relative(manifest.root, file);
        if (relative.startsWith('..') || path.isAbsolute(relative)) return denied();
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > spec[1]) return denied();
        return new Response(await fs.readFile(file), { headers });
    } catch { return denied(); }
}

module.exports = { modelManifest, modelResponse };

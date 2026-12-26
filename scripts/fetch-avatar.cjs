#!/usr/bin/env node
'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const revision = 'b1de66b0b1f1cb881d95fb6158622aeb6a2827bd';
const source = `https://raw.githubusercontent.com/Live2D/CubismWebSamples/${revision}/Samples/Resources/Hiyori/`;
const directory = path.resolve(__dirname, '..', '.local', 'avatar', 'Hiyori');

// Pin the entire sample, including motions loaded lazily by Cubism.
const files = [
    ['Hiyori.model3.json', 1736, '973cb3392f7b01f5f73e9d3fedc495a81a0f3ee8014e5df72ef943311c56ee12'],
    ['Hiyori.moc3', 443648, '0323f5f377b9afef54318be09e9b4eea2a8cb266190ff9d2f843f95ecb77716c'],
    ['Hiyori.physics3.json', 26160, 'c7a6d641893519c0bbc615545887f03f6c5b8031b4096873740b618370452fc1'],
    ['Hiyori.pose3.json', 166, 'ff1cc242790f196c87a7379dc1340b608723db60af1b2825e00da8f351ffc1bf'],
    ['Hiyori.userdata3.json', 623, '75fe50a89ea695b46c98dce8991c2f3d67e3d7a479786e6310460289b552d29b'],
    ['Hiyori.cdi3.json', 9660, '0fc3fc76b7a68136056c8832c930c8af9f93899f359eded7349b481ea2342d03'],
    ['Hiyori.2048/texture_00.png', 1814312, '560aea0d910dc04950d669640b2ef17c0d817969e9909f477f166bb5cbd8ffbe'],
    ['Hiyori.2048/texture_01.png', 2504416, '87fe9ab7db81ab3025e0407229e449233581e00fa92c8e911923bc6c7d98ce84'],
    ['motions/Hiyori_m01.motion3.json', 10622, 'c4f0d982c685b81c1af0ced96c8f6bd5118b8a3fa972c3a12a46652b8d78461d'],
    ['motions/Hiyori_m02.motion3.json', 14248, '858c582874a0c4badfec38d4caf19e232fea5ba714f5a2ac6a282c617910c154'],
    ['motions/Hiyori_m03.motion3.json', 12732, 'de33a8ce78226a5ff80cfa941fb5a4c50b6c1c4b346031ed44b384f772b62cf9'],
    ['motions/Hiyori_m04.motion3.json', 8772, '54ddb94d0494772e10355429c547bb7e29601f38d663087804b0c793b29cc51f'],
    ['motions/Hiyori_m05.motion3.json', 16061, '7f71061c9207ac1da6e06098ede9318307a7e75715a3ef97c82646acd9ee8620'],
    ['motions/Hiyori_m06.motion3.json', 19492, '55c007646febe4cb76d20cbb0623086986dbb55c7ef82212693a5e26636a32ef'],
    ['motions/Hiyori_m07.motion3.json', 9636, '3f06cb70f5654eed3389978885e4dff151b6cf9e8d59248680addcd267ff793a'],
    ['motions/Hiyori_m08.motion3.json', 10551, '66022fff5cff3c30b7fc1295bf92e4975e3ab9980d5cb296b5e24a2a8acc6daf'],
    ['motions/Hiyori_m09.motion3.json', 11479, '9edbd6a88e977221fa90625b5f94c9fd27212e1183288105584be8272543ade7'],
    ['motions/Hiyori_m10.motion3.json', 9604, 'ba0ba6764a80459432ffd48d6bd5ba261fd25f196208ade3016be74efb9d3dfc']
];

function verify(data, [name, size, digest]) {
    if (data.length !== size || createHash('sha256').update(data).digest('hex') !== digest) {
        throw new Error(`与官方固定版本不符, 保留现有文件且停止安装: ${name}`);
    }
}

async function download([name, size], fetchImpl) {
    const response = await fetchImpl(source + name, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`下载失败 ${name} (HTTP ${response.status})`);
    const data = Buffer.alloc(size);
    let offset = 0;
    for await (const chunk of response.body) {
        if (offset + chunk.length > size) throw new Error(`文件长度超出预期: ${name}`);
        data.set(chunk, offset);
        offset += chunk.length;
    }
    return data.subarray(0, offset);
}

async function fetchSample(root = directory, fetchImpl = fetch) {
    // A prior manual installation may have inserted linked folders under the sample.
    const folders = new Set([path.dirname(path.dirname(root)), path.dirname(root), root]);
    for (const [name] of files) folders.add(path.dirname(path.join(root, name)));
    for (const folder of folders) {
        const stat = await fs.lstat(folder).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (stat && !stat.isDirectory()) throw new Error(`请检查样本目录, 不能使用文件或符号链接: ${folder}`);
    }
    const missing = [];
    for (const file of files) {
        const target = path.join(root, file[0]);
        try {
            const stat = await fs.lstat(target);
            if (!stat.isFile() || stat.size !== file[1]) throw new Error(`保留原有文件, 请检查 ${target}`);
            verify(await fs.readFile(target), file);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            missing.push(file);
        }
    }

    // Do not publish a new entry point until all referenced assets have passed verification.
    const pending = new Map();
    for (let i = 0; i < missing.length; i += 4) {
        await Promise.all(missing.slice(i, i + 4).map(async file => {
            const data = await download(file, fetchImpl);
            verify(data, file);
            pending.set(file[0], data);
        }));
    }
    for (const [name] of missing.reverse()) {
        const target = path.join(root, name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, pending.get(name), { flag: 'wx' });
    }
    return { model: path.join(root, files[0][0]), downloaded: pending.size };
}

if (require.main === module) {
    console.log('Live2D Hiyori Momose © Live2D Inc. | 开发样本, 使用条款见 docs/avatar.md');
    fetchSample().then(({ model, downloaded }) => {
        console.log(`已核对全部 ${files.length} 个文件, 本次下载 ${downloaded} 个.\n${model}`);
    }).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { fetchSample, files };

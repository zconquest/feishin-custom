/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- Node CommonJS test harness loads compiled source in a controlled VM. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const album = {
    artist: 'Artist',
    groupId: 'bb4a574d-ccad-4036-9ad4-81f9f3dace47',
    releaseId: 'a20a64dd-7c09-40f3-aa35-3b99a44ae207',
    title: 'Album',
    year: 2013,
};
const source = fs.readFileSync(
    path.join(__dirname, '../../../src/main/features/core/discovery/wishlist.ts'),
    'utf8',
);
const compiled = ts.transpileModule(source, {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS },
}).outputText;

function client(options = {}) {
    const requests = [];
    const descriptors = [];
    const axios = {
        isAxiosError: (error) => error.isAxiosError === true,
        request: async (request) => {
            requests.push(request);
            if (options.down) throw new Error('ECONNREFUSED');
            return {
                data: options.response || { ...album, query: 'Artist Album 2013', status: 'added' },
            };
        },
    };
    const exports = {};
    const context = vm.createContext({
        exports,
        require: (name) => {
            if (name === 'axios') return axios;
            if (name === 'electron')
                return { app: { getPath: () => 'C:/profile/AppData/Roaming' } };
            if (name === 'path') return path;
            if (name === 'fs')
                return {
                    promises: {
                        readFile: async (file) => {
                            descriptors.push(file);
                            if (options.missing) throw new Error('ENOENT');
                            return JSON.stringify(
                                options.descriptor || {
                                    port: 45678,
                                    token: 'a'.repeat(43),
                                    version: 1,
                                },
                            );
                        },
                        stat: async () => ({ size: 200 }),
                    },
                };
            throw new Error('Unexpected import: ' + name);
        },
    });
    vm.runInContext(compiled, context);
    return { api: exports, descriptors, requests };
}

test('uses only fixed loopback descriptor, bearer auth, bounded request, no proxy or redirects', async () => {
    const { api, descriptors, requests } = client();
    const result = await api.addWishlist(album);
    assert.equal(result.status, 'added');
    assert.match(descriptors[0], /nicotine[\\/]feishin-discovery-bridge\.json$/);
    assert.equal(requests[0].url, 'http://127.0.0.1:45678/wishlist');
    assert.equal(requests[0].headers.Authorization, 'Bearer ' + 'a'.repeat(43));
    assert.equal(requests[0].proxy, false);
    assert.equal(requests[0].maxRedirects, 0);
    assert.equal(requests[0].timeout, 8000);
});

test('invalid payloads and descriptor never reach network', async () => {
    const { api, requests } = client();
    for (const invalid of [
        { ...album, groupId: 'bad' },
        { ...album, artist: 'bad\nname' },
        { ...album, title: '' },
        { ...album, year: 1 },
    ]) {
        await assert.rejects(api.addWishlist(invalid), /valid MusicBrainz album/);
    }
    assert.equal(requests.length, 0);
    const invalid = client({ descriptor: { port: 80, token: 'bad', version: 1 } });
    await assert.rejects(invalid.api.addWishlist(album), /Invalid Nicotine/);
    assert.equal(invalid.requests.length, 0);
});

test('missing or closed plugin is actionable; discovery health returns unavailable', async () => {
    await assert.rejects(client({ missing: true }).api.addWishlist(album), /Open Nicotine/);
    const { api } = client({ down: true });
    await assert.rejects(api.addWishlist(album), /Retrying is safe/);
    const health = await api.wishlistHealth();
    assert.equal(health.available, false);
});

test('rejects empty/control queries, wrong group and negative add confirmation', async () => {
    for (const response of [
        { groupId: album.groupId, query: '', status: 'added' },
        { groupId: album.groupId, query: 'bad\nquery', status: 'added' },
        { groupId: album.releaseId, query: 'Artist Album', status: 'added' },
        { groupId: album.groupId, query: 'Artist Album', status: 'not-wishlisted' },
    ]) {
        await assert.rejects(client({ response }).api.addWishlist(album), /invalid confirmation/);
    }
});

test('status accepts only confirmed present or absent states', async () => {
    const { api } = client({
        response: { groupId: album.groupId, query: 'Artist Album', status: 'not-wishlisted' },
    });
    assert.equal((await api.wishlistStatus(album)).status, 'not-wishlisted');
});

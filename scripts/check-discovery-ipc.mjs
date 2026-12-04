/* eslint-disable @typescript-eslint/explicit-function-return-type -- Runnable JavaScript integration check. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
globalThis.discoveryIpcHandlers = new Map();
globalThis.discoveryIpcCalls = [];
const methods = [
    'getArtist',
    'getDiscography',
    'getEditions',
    'getNewReleases',
    'getRelease',
    'initDiscoveryMetadata',
    'searchAlbums',
    'searchArtists',
];
const mocks = {
    './metadata': methods
        .map(
            (name) => `export const ${name} = async (...args) => {
        globalThis.discoveryIpcCalls.push({name:'${name}',args}); return {data:args}; };`,
        )
        .join('\n'),
    './wishlist': ['addWishlist', 'wishlistHealth', 'wishlistStatus']
        .map((name) => `export const ${name} = async (...args) => ({name:'${name}',args});`)
        .join('\n'),
    electron: `export const app = { whenReady: () => Promise.resolve(), getPath: () => '/profile', isPackaged: true };
        export const ipcMain = { handle: (name, handler) => globalThis.discoveryIpcHandlers.set(name, handler) };`,
};
const result = await build({
    bundle: true,
    entryPoints: ['src/main/features/core/discovery/index.ts'],
    format: 'cjs',
    platform: 'node',
    plugins: [
        {
            name: 'discovery-ipc-boundaries',
            setup(api) {
                api.onResolve({ filter: /.*/ }, (args) =>
                    args.path in mocks ? { namespace: 'mock', path: args.path } : undefined,
                );
                api.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({
                    contents: mocks[args.path],
                    loader: 'js',
                }));
            },
        },
    ],
    write: false,
});
const module = { exports: {} };
new Function('require', '__dirname', 'module', 'exports', result.outputFiles[0].text)(
    require,
    resolve('out/main'),
    module,
    module.exports,
);
const localUrl = pathToFileURL(resolve('out/renderer/index.html')).href;
const event = (url) => {
    const frame = { url };
    return { sender: { mainFrame: frame }, senderFrame: frame };
};
const trusted = event(`${localUrl}#/explore`);
const { isDiscoverySenderTrusted } = module.exports;
assert.equal(isDiscoverySenderTrusted(trusted), true);
for (const url of [
    'https://example.com/',
    'http://127.0.0.1:4533/',
    pathToFileURL(resolve('out/remote/index.html')).href,
    `${localUrl}/other`,
])
    assert.equal(isDiscoverySenderTrusted(event(url)), false, url);
const iframe = event(localUrl);
iframe.senderFrame = { url: localUrl };
assert.equal(isDiscoverySenderTrusted(iframe), false);
const handlers = globalThis.discoveryIpcHandlers;
assert.equal(handlers.size, 10);
await assert.rejects(
    handlers.get('discovery-wishlist-health')(event('https://example.com/')),
    /Untrusted/,
);
await assert.rejects(handlers.get('discovery-artist')(trusted, '../../secrets'));
await assert.rejects(handlers.get('discovery-search-artists')(trusted, ' '.repeat(10)));
await assert.rejects(handlers.get('discovery-search-albums')(trusted, 'x'.repeat(201)));
const id = '12345678-1234-4234-8234-123456789012';
await assert.rejects(handlers.get('discovery-discography')(trusted, id, 'true'));
await handlers.get('discovery-discography')(trusted, id, true);
assert.deepEqual(globalThis.discoveryIpcCalls.at(-1), { args: [id, true], name: 'getDiscography' });
assert.deepEqual(await handlers.get('discovery-wishlist-health')(trusted), {
    args: [],
    name: 'wishlistHealth',
});
console.log(
    'PASS discovery IPC: trusted main frame, narrow methods, identifiers and payload bounds.',
);

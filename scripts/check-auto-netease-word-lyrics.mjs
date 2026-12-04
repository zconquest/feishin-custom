/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone JavaScript regression checks. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const root = process.cwd();
const records = new Map();
const logs = [];
const buildResult = await build({
    bundle: true,
    entryPoints: ['src/renderer/features/lyrics/api/automatic-netease-word-lyrics.ts'],
    format: 'cjs',
    platform: 'node',
    plugins: [
        {
            name: 'local-fixtures',
            setup(build) {
                build.onResolve({ filter: /^idb-keyval$/ }, () => ({
                    namespace: 'fixtures',
                    path: 'idb-keyval',
                }));
                build.onResolve({ filter: /renderer\/utils\/logger$/ }, () => ({
                    namespace: 'fixtures',
                    path: 'logger',
                }));
                build.onResolve({ filter: /^\/@\// }, ({ path: name }) => ({
                    path: path.join(root, 'src', name.slice(3)) + '.ts',
                }));
                build.onLoad({ filter: /.*/, namespace: 'fixtures' }, ({ path: name }) => ({
                    contents:
                        name === 'logger'
                            ? 'exports.logger = { warn: (...args) => globalThis.logs.push(args) };'
                            : `
                    exports.get = async key => structuredClone(globalThis.records.get(key));
                    exports.update = async (key, updater) => {
                        const value = updater(structuredClone(globalThis.records.get(key)));
                        globalThis.records.set(key, structuredClone(value));
                    };
                    exports.set = async (key, value) => globalThis.records.set(key, structuredClone(value));
                    exports.del = async key => globalThis.records.delete(key);
                `,
                    loader: 'js',
                }));
            },
        },
    ],
    write: false,
});
const context = vm.createContext({
    AbortController,
    AbortSignal,
    Buffer,
    console,
    crypto: globalThis.crypto,
    Date,
    exports: {},
    logs,
    module: { exports: {} },
    records,
    require,
    structuredClone,
    TextEncoder,
});
vm.runInContext(buildResult.outputFiles[0].text, context);
const api = context.module.exports;
const song = {
    _serverId: 'server',
    artistName: 'Kanye West',
    artists: [{ name: 'Kanye West' }],
    duration: 157000,
    id: 'local',
    name: 'On Sight',
};
const candidate = {
    album: 'Yeezus',
    artist: 'Kanye West',
    durationMs: 157173,
    id: '26524147',
    name: 'On Sight',
};
const lyrics = [
    {
        cueLines: [
            {
                words: [
                    { endMs: 1500, startMs: 1000, text: 'Hello ' },
                    { endMs: 2000, startMs: 1500, text: 'world' },
                ],
            },
        ],
        startMs: 1000,
        text: 'Hello world',
    },
];
const record = {
    artist: candidate.artist,
    createdAt: new Date().toISOString(),
    durationMs: candidate.durationMs,
    lyrics,
    name: candidate.name,
    quality: 'metadata-match',
    source: 'netease',
    warnings: [],
};
const signal = () => new AbortController().signal;
assert.equal(api.matchesAutoWordSong(song, candidate), true);
for (const change of [
    { artist: 'Ye' },
    { artist: 'Mission Pine, Kanye West', durationMs: 161024 },
    { artist: 'Kanye West Tribute' },
    { name: 'On Sight Live' },
    { name: 'On Sight (Remix)' },
    { durationMs: 170000 },
    { durationMs: NaN },
    { durationMs: 0 },
    { name: 'On Sight 2' },
])
    assert.equal(
        api.matchesAutoWordSong(song, { ...candidate, ...change }),
        false,
        JSON.stringify(change),
    );
assert.equal(
    api.matchesAutoWordSong(
        { ...song, artistName: 'Ye', artists: [] },
        { ...candidate, artist: 'Yes' },
    ),
    false,
);
assert.equal(
    api.matchesAutoWordSong({ ...song, name: 'Café: 東京!' }, { ...candidate, name: 'CAFE 東京' }),
    true,
);
assert.equal(
    api.matchesAutoWordSong({ ...song, name: 'On Sight (feat. Rihanna)' }, candidate),
    true,
);
assert.equal(
    api.matchesAutoWordSong(song, { ...candidate, name: 'On Sight feat. Rihanna - Remix' }),
    false,
);
assert.equal(api.matchesAutoWordSong(song, { ...candidate, artist: 'Kanye West, Rihanna' }), true);
assert.equal(
    api.matchesAutoWordSong(
        {
            ...song,
            artistName: 'Kanye West, Rihanna',
            artists: [{ name: 'Kanye West' }, { name: 'Rihanna' }],
        },
        { ...candidate, artist: 'Rihanna' },
    ),
    false,
    'A featured artist cannot replace the lead artist',
);
for (const change of [{ duration: 0 }, { duration: NaN }, { artistName: '' }, { name: '' }])
    assert.equal(api.matchesAutoWordSong({ ...song, ...change }, candidate), false);
let searches = 0;
let downloads = [];
const provider = {
    cancelNetEase: async () => {},
    getNetEase: async ({ id }) => {
        downloads.push(id);
        return { lyrics };
    },
    searchNetEase: async () => {
        searches++;
        return [
            { ...candidate, artist: 'Wrong artist', id: 'wrong' },
            candidate,
            { ...candidate, id: 'second-valid' },
        ];
    },
};
const manualKey = `word-lyrics:v1:${JSON.stringify([song._serverId, song.id])}`;
records.set(manualKey, { ...record, source: 'imported' });
const found = await api.loadAutoWordLyrics(song, provider, signal());
assert.equal(found.status, 'success');
assert.deepEqual(downloads, [candidate.id], 'Only the first eligible provider result is fetched');
assert.equal(
    records.get(manualKey).source,
    'imported',
    'Automatic lyrics cannot overwrite a saved record',
);
await api.loadAutoWordLyrics(song, provider, signal());
assert.equal(searches, 1, 'Successful results persist and are reused after a query remount');
assert.equal(
    api.readAutoWordCache(found, { ...song, duration: song.duration + 1 }),
    null,
    'Retagged songs cannot reuse stale metadata',
);
assert.equal(api.readAutoWordCache(found, song, found.checkedAt + api.AUTO_WORD_SUCCESS_TTL), null);
assert.equal(
    api.readAutoWordCache(
        {
            ...found,
            record: {
                ...record,
                lyrics: [
                    {
                        ...lyrics[0],
                        cueLines: [{ words: [{ endMs: 301000, startMs: 300000, text: 'bad' }] }],
                    },
                ],
            },
        },
        song,
    ),
    null,
);
assert.equal(api.readAutoWordCache({ ...found, record: { ...record, lyrics: [] } }, song), null);
assert.equal(api.readAutoWordCache({ ...found, offsetMs: Infinity }, song), null);
assert.equal(
    api.readAutoWordCache({ ...found, record: { ...record, artist: 'Wrong artist' } }, song),
    null,
);
assert.equal(
    api.readAutoWordCache({ ...found, record: { ...record, name: 'Another song' } }, song),
    null,
);
assert.equal(
    api.readAutoWordCache({ ...found, record: { ...record, durationMs: 190000 } }, song),
    null,
);
assert.equal(api.readAutoWordCache({ ...found, record: { ...record, extra: 1n } }, song), null);
await api.updateAutoWordOffset(song, 250);
assert.equal((await api.loadAutoWordLyrics(song, provider, signal())).offsetMs, 250);
assert.equal(records.get(manualKey).source, 'imported');
assert.equal(
    records.get(manualKey).offsetMs,
    undefined,
    'Automatic offset does not touch manual or local line offsets',
);
await assert.rejects(api.updateAutoWordOffset(song, NaN), /Invalid automatic/);
await api.resetAutoWordLyrics(song);
const noWords = await api.loadAutoWordLyrics(
    song,
    { ...provider, getNetEase: async () => ({ lyrics: [] }) },
    signal(),
);
assert.equal(noWords.status, 'missing');
await api.loadAutoWordLyrics(song, provider, signal());
assert.equal(searches, 2, 'Missing YRC uses cooldown instead of brute-force downloads');
assert.equal(
    api.readAutoWordCache(noWords, song, noWords.checkedAt + api.AUTO_WORD_RETRY_MS),
    null,
);
await api.resetAutoWordLyrics(song);
const failed = await api.loadAutoWordLyrics(
    song,
    {
        ...provider,
        searchNetEase: async () => {
            throw Error('offline');
        },
    },
    signal(),
);
assert.equal(failed.status, 'error');
assert.equal(logs.length, 1, 'Unexpected provider errors are diagnosable');
await api.loadAutoWordLyrics(song, provider, signal());
assert.equal(searches, 2, 'Network errors also use cooldown');
await api.resetAutoWordLyrics(song);
let resolveSearch;
let cancels = 0;
const slowProvider = {
    ...provider,
    cancelNetEase: async () => {
        cancels++;
    },
    searchNetEase: () =>
        new Promise((resolve) => {
            resolveSearch = resolve;
        }),
};
const controller = new AbortController();
const pending = api.loadAutoWordLyrics(song, slowProvider, controller.signal);
await new Promise((resolve) => setImmediate(resolve));
controller.abort();
resolveSearch([candidate]);
await assert.rejects(pending, { name: 'AbortError' });
assert.equal(cancels, 1);
assert.equal(records.get(api.autoWordKey(song)), undefined, 'Cancelled results are never cached');
const race = api.loadAutoWordLyrics(song, slowProvider, signal());
await new Promise((resolve) => setImmediate(resolve));
await api.blockAutoWordLyrics(song);
resolveSearch([candidate]);
assert.equal(
    (await race).status,
    'blocked',
    'Clear tombstone wins over an in-flight provider response',
);
const beforeBlocked = searches;
assert.equal((await api.loadAutoWordLyrics(song, provider, signal())).status, 'blocked');
assert.equal(searches, beforeBlocked);
await api.updateAutoWordOffset(song, 500);
assert.equal(
    records.get(api.autoWordKey(song)).status,
    'blocked',
    'Offset completion cannot erase Clear',
);
await api.resetAutoWordLyrics(song);
assert.equal(
    (await api.loadAutoWordLyrics(song, provider, signal())).status,
    'success',
    'Explicit retry re-enables matching',
);
const component = fs.readFileSync('src/renderer/features/lyrics/lyrics.tsx', 'utf8');
assert.match(component, /presentation === 'visual' &&/);
assert.match(component, /!data\.wordTiming &&/);
assert.match(component, /!data\.overrideSelection &&/);
assert.match(component, /!data\.suppressRemoteAuto &&/);
assert.match(component, /currentRecord: activeWordTiming/);
console.log(
    'PASS automatic NetEase word lyrics: conservative matching, first eligible result, cache/cooldown, cancellation, manual preservation, Clear race and offset isolation',
);

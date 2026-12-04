import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const result = await build({
    bundle: true,
    entryPoints: ['src/renderer/features/discovery/utils/native-album.ts'],
    format: 'esm',
    platform: 'node',
    write: false,
});
const { getNativeDiscoveryAlbum: native, getRemainingLocalAlbums: remaining } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);
const standard = { id: 'standard-edition', name: 'Album' };
const deluxe = { id: 'deluxe-edition', name: 'Album' };
const albums = [standard, deluxe];
assert.equal(native({ localAlbumId: standard.id, state: 'downloaded' }, albums), standard);
assert.equal(native({ localAlbumId: standard.id, state: 'partial' }, albums), undefined);
assert.equal(native({ localAlbumId: standard.id, state: 'missing' }, albums), undefined);
assert.equal(
    native(undefined, albums),
    undefined,
    'pending or failed verification has no native card',
);
assert.equal(
    native({ state: 'downloaded' }, albums),
    undefined,
    'a complete match without a server album cannot be played',
);
assert.equal(native({ localAlbumId: 'absent', state: 'downloaded' }, albums), undefined);
assert.equal(
    native({ localAlbumId: standard.id, state: 'downloaded' }, [{ ...standard, missing: true }]),
    undefined,
);
assert.deepEqual(
    remaining(albums, new Set([standard.id])),
    [deluxe],
    'a different edition with the same title remains accessible',
);
assert.deepEqual(
    remaining(albums, new Set()),
    albums,
    'unverified and failed matches never hide local albums',
);
assert.deepEqual(remaining(albums, new Set(['some-other-id'])), albums);
console.log('PASS discovery native card selection and exact local edition deduplication');

const tagged = [
    { ...standard, releaseDate: '2020-04-01', releaseTypes: ['album'] },
    { ...deluxe, name: 'Deluxe', releaseDate: '2021', releaseTypes: ['ep'] },
];
const filters = { availability: 'all', title: '', type: 'all', year: '' };
assert.deepEqual(remaining(tagged, new Set(), { ...filters, title: 'deluxe' }), [tagged[1]]);
assert.deepEqual(remaining(tagged, new Set(), { ...filters, year: '2020' }), [tagged[0]]);
assert.deepEqual(remaining(tagged, new Set(), { ...filters, type: 'EP' }), [tagged[1]]);
assert.deepEqual(remaining(tagged, new Set(), { ...filters, availability: 'unknown' }), tagged);
for (const availability of ['downloaded', 'partial', 'missing', 'checking']) {
    assert.deepEqual(
        remaining(tagged, new Set(), { ...filters, availability }),
        [],
        'unverified editions do not contradict the requested availability filter',
    );
}

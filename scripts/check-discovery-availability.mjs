/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const result = await build({
    bundle: true,
    entryPoints: ['src/renderer/features/discovery/utils/availability.ts'],
    format: 'esm',
    platform: 'node',
    write: false,
});
const { getDiscoveryAlbumCandidates: candidates, matchReleaseAvailability: match } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);
const track = (position, overrides = {}) => ({
    artist: 'Artist',
    artistIds: ['artist-id'],
    disc: 1,
    duration: 120000,
    id: `track-${position}`,
    number: String(position),
    position,
    recordingId: `recording-${position}`,
    title: `Song ${position}`,
    ...overrides,
});
const release = (overrides = {}) => ({
    artist: 'Artist',
    artistIds: ['artist-id'],
    complete: true,
    date: '2020-01-01',
    groupId: 'group-id',
    id: 'release-id',
    title: 'Album',
    tracks: [track(1), track(2)],
    ...overrides,
});
const song = (position, overrides = {}) => ({
    artistName: 'Artist',
    discNumber: 1,
    duration: 120000,
    id: `song-${position}`,
    mbzAlbumId: 'release-id',
    mbzRecordingId: `recording-${position}`,
    mbzTrackId: `track-${position}`,
    name: `Song ${position}`,
    trackNumber: position,
    ...overrides,
});
const album = (overrides = {}) => ({
    albumArtistName: 'Artist',
    id: 'local-album',
    mbzId: 'release-id',
    mbzReleaseGroupId: 'group-id',
    name: 'Album',
    releaseDate: '2020-01-01',
    songs: [song(1), song(2)],
    tags: null,
    ...overrides,
});
const external = release();
assert.equal(match(external, []).state, 'missing');
assert.equal(match(external, [album()]).state, 'downloaded');
assert.equal(
    match(external, [
        album({
            mbzId: null,
            releaseDate: null,
            songs: [song(1, { mbzAlbumId: null }), song(2, { mbzAlbumId: null })],
        }),
    ]).state,
    'downloaded',
);
assert.equal(match(external, [album({ songs: [song(1)] })]).state, 'partial');
assert.equal(match(external, [album({ songs: [song(1)] })]).tracks[1].match, 'missing');
assert.equal(match(external, [album({ albumArtistName: 'Other artist' })]).state, 'missing');
assert.equal(
    match(external, [album({ tags: { MUSICBRAINZ_ALBUMARTISTID: ['other-artist'] } })]).state,
    'missing',
);
assert.equal(match(external, [album({ mbzReleaseGroupId: 'other-group' })]).state, 'missing');
assert.equal(match(external, [album({ missing: true })]).state, 'missing');
assert.equal(
    match(external, [album({ songs: [song(1, { missing: true }), song(2)] })]).matchedCount,
    1,
);
const otherEdition = album({
    mbzId: 'different-release',
    songs: [
        song(1, { mbzAlbumId: 'different-release' }),
        song(2, { mbzAlbumId: 'different-release' }),
    ],
});
assert.equal(match(external, [otherEdition]).state, 'partial');
assert.match(match(external, [otherEdition]).explanation, /different edition/);
assert.equal(match(external, [otherEdition, album()]).state, 'downloaded');
const untagged = album({
    mbzId: null,
    songs: [1, 2].map((n) => song(n, { mbzAlbumId: null, mbzRecordingId: null, mbzTrackId: null })),
});
assert.equal(match(external, [untagged]).state, 'downloaded');
assert.equal(match(external, [untagged]).confidence, 'metadata');
assert.equal(match(external, [{ ...untagged, releaseDate: null }]).state, 'missing');
assert.equal(match(external, [{ ...untagged, releaseDate: '2021-01-01' }]).state, 'missing');
assert.equal(match(external, [{ ...untagged, version: 'Deluxe' }]).state, 'missing');
assert.equal(match(external, [{ ...untagged, name: 'Album (Deluxe)' }]).state, 'missing');
assert.equal(
    match(external, [
        { ...untagged, songs: untagged.songs.map((s) => ({ ...s, duration: 140000 })) },
    ]).state,
    'missing',
);
assert.equal(
    match(external, [
        {
            ...untagged,
            songs: untagged.songs.map((s) => ({ ...s, mbzRecordingId: 'conflicting' })),
        },
    ]).state,
    'missing',
);
assert.equal(match(release({ complete: false }), [album()]).state, 'partial');
assert.equal(match(release({ tracks: [] }), [album()]).state, 'missing');
const repeat = release({ tracks: [track(1), track(2, { recordingId: 'recording-1' })] });
assert.equal(match(repeat, [album({ songs: [song(1)] })]).matchedCount, 1);
assert.equal(
    match(repeat, [
        album({ songs: [song(1), song(2, { mbzRecordingId: 'recording-1', mbzTrackId: null })] }),
    ]).matchedCount,
    2,
);
const group = { artist: 'Artist', artistIds: ['artist-id'], id: 'group-id', title: 'Album' };
assert.equal(candidates(group, [album(), album({ mbzReleaseGroupId: 'other-group' })]).length, 1);
assert.equal(
    candidates(group, [album({ albumArtistName: 'Other', mbzReleaseGroupId: null })]).length,
    0,
);
assert.equal(
    match(external, [
        album({ albumArtistName: 'Alias', tags: { musicbrainz_albumartistid: ['artist-id'] } }),
    ]).state,
    'downloaded',
);
assert.equal(
    match(external, [album({ songs: [song(1, { mbzReleaseGroupId: 'other-group' }), song(2)] })])
        .matchedCount,
    1,
);
console.log(
    'PASS discovery availability: identity, edition, metadata, partial, missing, repeated tracks, and candidate checks',
);

const { resolve } = await import('node:path');
const libraryBundle = await build({
    bundle: true,
    entryPoints: ['src/renderer/features/discovery/api/discovery-library.ts'],
    format: 'esm',
    platform: 'node',
    plugins: [
        {
            name: 'library-controller-test',
            setup(builder) {
                builder.onResolve({ filter: /^\/@\// }, ({ path }) => {
                    if (path === '/@/renderer/api' || path === '/@/shared/types/domain-types')
                        return { namespace: 'test', path };
                    return { path: resolve('src', path.slice(3) + '.ts') };
                });
                builder.onLoad({ filter: /.*/, namespace: 'test' }, ({ path }) => ({
                    contents:
                        path === '/@/renderer/api'
                            ? 'export const api = { controller: globalThis.discoveryTestController };'
                            : 'export const AlbumArtistListSort = {NAME:"name"}; export const AlbumListSort = {NAME:"name"}; export const SortOrder = {ASC:"ASC"};',
                }));
            },
        },
    ],
    write: false,
});
const localArtist = { id: 'local-artist', mbz: 'artist-id', name: 'Alias' };
let artistRows = [
    ...Array.from({ length: 200 }, (_, index) => ({
        id: `other-${index}`,
        name: `Unrelated ${index}`,
    })),
    localArtist,
];
let failDetail = false;
let requestedPages = [];
let albumsByArtist;
let detailAlbum = album({
    albumArtistName: 'Alias',
    albumArtists: [{ id: 'local-artist', name: 'Alias' }],
});
globalThis.discoveryTestController = {
    async getAlbumArtistList({ query }) {
        requestedPages.push(query.startIndex);
        return {
            items: artistRows.slice(query.startIndex, query.startIndex + query.limit),
            totalRecordCount: 0,
        };
    },
    async getAlbumDetail({ query }) {
        if (failDetail) throw new Error('Server unavailable');
        return { ...detailAlbum, id: query.id };
    },
    async getAlbumList({ query }) {
        if (albumsByArtist) {
            const items = albumsByArtist[query.artistIds[0]] ?? [];
            return { items, totalRecordCount: items.length };
        }
        return { items: [{ id: 'local-album' }], totalRecordCount: 1 };
    },
};
const { fetchDiscoveryLibrary } = await import(
    `data:text/javascript;base64,${Buffer.from(libraryBundle.outputFiles[0].text).toString('base64')}`
);
const artistArgs = {
    artist: { aliases: [], id: 'artist-id', name: 'Artist' },
    serverId: 'server-id',
};
let library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(library.albums.length, 1);
assert.deepEqual(requestedPages, [0, 200]);
assert.equal(match(external, library.albums).state, 'downloaded');
artistRows = [
    localArtist,
    { id: 'second-alias', mbz: 'ARTIST-ID', name: 'Completely Different Alias' },
    { id: 'same-name-conflict', mbz: 'different-artist-id', name: 'Artist' },
];
albumsByArtist = {
    'local-artist': [{ id: 'first-alias-album' }],
    'same-name-conflict': [{ id: 'wrong-artist-album' }],
    'second-alias': [{ id: 'second-alias-album' }],
};
library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(library.ambiguous, false);
assert.deepEqual(
    library.albums.map((item) => item.id).sort(),
    ['first-alias-album', 'second-alias-album'],
    'Exact MBID aliases contribute distinct albums regardless of names; conflicting identities are excluded',
);
artistRows = [
    { id: 'first-unidentified', mbz: null, name: 'Artist' },
    { id: 'second-unidentified', mbz: null, name: 'Artist' },
];
albumsByArtist = {
    'first-unidentified': [{ id: 'first-unidentified-album' }],
    'second-unidentified': [{ id: 'second-unidentified-album' }],
};
library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(library.ambiguous, true, 'Names alone must not merge unidentified artists');
assert.deepEqual(library.albums, []);
library = await fetchDiscoveryLibrary({ ...artistArgs, localArtistId: 'second-unidentified' });
assert.equal(library.ambiguous, false);
assert.deepEqual(
    library.albums.map((item) => item.id),
    ['second-unidentified-album'],
    'An explicit unidentified artist selection remains restricted to that local row',
);
albumsByArtist = undefined;
const collaborator = { id: 'collaborator', mbz: 'collaborator-id', name: 'Collaborator' };
const collaboration = release({
    artist: 'Artist & Collaborator',
    artistIds: ['artist-id', 'collaborator-id'],
});
artistRows = [localArtist, collaborator];
detailAlbum = album({
    albumArtistName: 'Alias; Collaborator',
    albumArtists: [localArtist, collaborator],
});
library = await fetchDiscoveryLibrary(artistArgs);
assert.deepEqual(library.albums[0].tags.musicbrainz_albumartistid, [
    'artist-id',
    'collaborator-id',
]);
assert.equal(detailAlbum.tags, null, 'Artist enrichment must not mutate the controller album');
assert.equal(match(collaboration, library.albums).state, 'downloaded');
assert.equal(
    candidates(
        { ...group, artist: collaboration.artist, artistIds: collaboration.artistIds },
        library.albums,
    ).length,
    1,
);
artistRows = [localArtist, { ...collaborator, mbz: 'conflicting' }];
library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(match(collaboration, library.albums).state, 'missing');
artistRows = [localArtist, { ...collaborator, mbz: null }];
library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(library.albums[0].tags, null, 'Incomplete artist identity must not be synthesized');
assert.equal(match(collaboration, library.albums).state, 'missing');
artistRows = [localArtist, { ...collaborator, missing: true }];
library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(library.albums[0].tags, null, 'Missing artists must not establish identity');
detailAlbum = { ...detailAlbum, tags: { musicbrainz_albumartistid: ['explicit-conflict'] } };
artistRows = [localArtist, collaborator];
library = await fetchDiscoveryLibrary(artistArgs);
assert.deepEqual(
    library.albums[0].tags,
    detailAlbum.tags,
    'Explicit artist tags must be preserved',
);
assert.equal(match(collaboration, library.albums).state, 'missing');
artistRows = [
    { id: 'a', mbz: null, name: 'Artist' },
    { id: 'b', mbz: 'conflicting', name: 'Artist' },
];
library = await fetchDiscoveryLibrary(artistArgs);
assert.equal(library.ambiguous, true);
assert.equal(library.albums.length, 0);
artistRows = [{ ...localArtist, name: 'Artist' }];
failDetail = true;
await assert.rejects(fetchDiscoveryLibrary(artistArgs), /Server unavailable/);
const abort = new AbortController();
abort.abort();
await assert.rejects(fetchDiscoveryLibrary({ ...artistArgs, signal: abort.signal }), {
    name: 'AbortError',
});
delete globalThis.discoveryTestController;
console.log(
    'PASS discovery library: paginated MBID alias lookup, collisions, detail failures, cancellation',
);

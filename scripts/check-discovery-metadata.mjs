/* eslint-disable @typescript-eslint/explicit-function-return-type -- JavaScript verification script. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const bundled = await build({
    bundle: true,
    entryPoints: ['src/main/features/core/discovery/metadata.ts'],
    format: 'cjs',
    platform: 'node',
    plugins: [
        {
            name: 'test-logger',
            setup(builder) {
                builder.onResolve({ filter: /^\/@\/main\/logger$/ }, () => ({
                    namespace: 'test',
                    path: 'logger',
                }));
                builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
                    contents: 'export default { warn() {} };',
                }));
            },
        },
    ],
    write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
    require,
    module,
    module.exports,
);
const { DiscoveryMetadataProvider } = module.exports;
const directory = await mkdtemp(join(tmpdir(), 'feishin-metadata-'));
const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const ac = [{ artist: { id: id(1), name: 'Artist' }, joinphrase: '', name: 'Credited Artist' }];
const group = (number) => ({
    'artist-credit': ac,
    'first-release-date': '2026-01-01',
    id: id(number),
    'primary-type': 'Album',
    'secondary-types': ['Live'],
    title: `Album ${number}`,
});
const release = (number) => ({
    'artist-credit': ac,
    date: '2026-01-02',
    id: id(number + 100),
    media: [
        {
            position: 1,
            'track-count': 1,
            tracks: [
                {
                    id: id(1000 + number),
                    number: 'A1',
                    position: 1,
                    recording: { id: id(2000 + number), length: 123000, title: 'Recording title' },
                },
            ],
        },
    ],
    'release-group': group(number),
    status: 'Official',
    title: `Edition ${number}`,
});
try {
    let time = 100000000;
    const starts = [];
    const requests = [];
    let offline = false;
    const options = {
        now: () => time,
        sleep: async (delay) => {
            time += delay;
        },
        transport: async (url) => {
            if (offline) {
                throw new Error('Offline');
            }
            starts.push(time);
            const parsed = new URL(url);
            requests.push(parsed);
            assert.equal(parsed.hostname, 'musicbrainz.org');
            if (parsed.pathname.endsWith(`/artist/${id(1)}`)) {
                return { aliases: [{ name: 'Alias' }], id: id(1), name: 'Artist' };
            }
            if (parsed.pathname.endsWith('/artist')) {
                return { artists: [{ id: id(1), name: 'Artist' }] };
            }
            if (parsed.pathname.endsWith(`/release/${id(101)}`)) {
                return release(1);
            }
            if (parsed.pathname.endsWith('/release-group')) {
                return { 'release-groups': [group(1)] };
            }
            const offset = Number(parsed.searchParams.get('offset'));
            if (parsed.searchParams.has('release-group')) {
                return { 'release-count': 2, releases: offset === 0 ? [release(1)] : [release(2)] };
            }
            return {
                'release-count': 3,
                releases: offset === 0 ? [release(1), release(2)] : [release(3)],
            };
        },
        warn(message) {
            assert.ok(message);
        },
    };
    const provider = new DiscoveryMetadataProvider(directory, options);
    const [discography, duplicate] = await Promise.all([
        provider.getDiscography(id(1)),
        provider.getDiscography(id(1)),
    ]);
    assert.equal(discography.data.length, 3);
    assert.deepEqual(duplicate, discography);
    assert.deepEqual(
        requests.map((url) => url.searchParams.get('offset')),
        ['0', '2'],
    );
    assert.ok(requests.every((url) => url.searchParams.get('status') === 'official'));
    assert.equal(discography.data[0].secondaryTypes[0], 'Live');
    await provider.getDiscography(id(1), true);
    assert.equal(requests.at(-1).searchParams.has('status'), false);
    const full = await provider.getRelease(id(101));
    assert.equal(full.data.complete, true);
    assert.equal(full.data.tracks[0].title, 'Recording title');
    assert.equal(full.data.tracks[0].recordingId, id(2001));
    assert.equal(full.data.tracks[0].duration, 123000);
    assert.equal(full.data.tracks[0].artist, 'Credited Artist');
    assert.equal((await provider.getEditions(id(1))).data.length, 2);
    await Promise.all([provider.getArtist(id(1)), provider.searchArtists('AC/DC " +test')]);
    assert.ok(starts.every((value, index) => !index || value - starts[index - 1] >= 1100));
    assert.match(requests.at(-1).searchParams.get('query'), /AC\\\/DC/);
    assert.equal((await provider.searchAlbums('Album')).data.length, 1);
    assert.equal((await provider.getNewReleases()).data.length, 2);
    const count = starts.length;
    assert.equal((await provider.getArtist(id(1))).cached, true);
    assert.equal(starts.length, count);
    assert.throws(() => provider.getArtist('../../etc'), /Invalid uuid/);
    assert.throws(() => provider.searchArtists(' '.repeat(5)), /at least 1/);
    offline = true;
    const restored = new DiscoveryMetadataProvider(directory, options);
    assert.equal((await restored.getArtist(id(1))).cached, true);
    time += 86400001;
    const stale = await restored.getDiscography(id(1));
    assert.equal(stale.stale, true);
    assert.equal(stale.cached, true);
    assert.equal(stale.data.length, 3);
    await assert.rejects(restored.getArtist(id(999)), /Check your internet/);
    const cache = JSON.parse(await readFile(join(directory, 'metadata-v1.json'), 'utf8'));
    assert.equal(cache.version, 1);
    const badDirectory = await mkdtemp(join(tmpdir(), 'feishin-bad-cache-'));
    try {
        await writeFile(join(badDirectory, 'metadata-v1.json'), 'broken');
        const bad = new DiscoveryMetadataProvider(badDirectory, {
            ...options,
            transport: async () => ({ 'release-count': 2, releases: [] }),
        });
        await assert.rejects(bad.getDiscography(id(1)), /could not be loaded/);
        const overlap = new DiscoveryMetadataProvider(badDirectory, {
            ...options,
            transport: async () => ({ 'release-count': 2, releases: [release(1)] }),
        });
        await assert.rejects(overlap.getDiscography(id(1)), /could not be loaded/);
        await assert.rejects(readFile(join(badDirectory, 'metadata-v1.json.tmp')));
        let attempts = 0;
        const retryStarts = [];
        const retry = new DiscoveryMetadataProvider(join(badDirectory, 'retry'), {
            ...options,
            transport: async () => {
                retryStarts.push(time);
                if (++attempts < 3) {
                    throw {
                        isAxiosError: true,
                        response: { headers: { 'retry-after': '2' }, status: 503 },
                    };
                }
                return { id: id(2), name: 'Recovered' };
            },
        });
        assert.equal((await retry.getArtist(id(2))).data.name, 'Recovered');
        assert.equal(attempts, 3);
        assert.ok(retryStarts[1] - retryStarts[0] >= 2000);
        attempts = 0;
        const unavailable = new DiscoveryMetadataProvider(join(badDirectory, 'unavailable'), {
            ...options,
            transport: async () => {
                attempts++;
                throw {
                    isAxiosError: true,
                    response: { headers: { 'retry-after': '1' }, status: 429 },
                };
            },
        });
        await assert.rejects(unavailable.getArtist(id(2)), /could not be loaded/);
        assert.equal(attempts, 3);
        const incompleteRelease = release(1);
        incompleteRelease.media[0]['track-count'] = 2;
        const incomplete = new DiscoveryMetadataProvider(join(badDirectory, 'incomplete'), {
            ...options,
            transport: async () => incompleteRelease,
        });
        assert.equal((await incomplete.getRelease(id(101))).data.complete, false);
    } finally {
        await rm(badDirectory, { force: true, recursive: true });
    }
    console.log(
        'PASS metadata: full variable-size pagination, dedup, official filters, release normalization, rate ordering, escaped search, persistent cache/offline fallback, invalid IDs, corrupt cache and pagination failures',
    );
    if (process.argv.includes('--live')) {
        const live = new DiscoveryMetadataProvider(join(directory, 'live'));
        const artists = await live.searchArtists('The Postal Service');
        const selected = artists.data.find((item) => item.name === 'The Postal Service');
        assert.ok(selected, 'Known artist must appear in live MusicBrainz search');
        assert.equal((await live.getArtist(selected.id)).data.id, selected.id);
        const discography = await live.getDiscography(selected.id);
        assert.ok(discography.data.length > 0);
        const selectedAlbum = discography.data.find((item) => item.title === 'Give Up');
        assert.ok(selectedAlbum);
        const editions = await live.getEditions(selectedAlbum.id);
        assert.ok(editions.data.length > 0);
        const completeRelease = await live.getRelease(editions.data[0].id);
        assert.ok(completeRelease.data.complete);
        assert.ok(completeRelease.data.tracks.length > 0);
        assert.ok((await live.searchAlbums('Give Up')).data.length > 0);
        console.log(
            `PASS live MusicBrainz: ${selected.name}, ${discography.data.length} groups, ${editions.data.length} Give Up editions, ${completeRelease.data.tracks.length} tracks`,
        );
    }
} finally {
    await rm(directory, { force: true, recursive: true });
}

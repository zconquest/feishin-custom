import type {
    DiscoveryAlbum,
    DiscoveryArtist,
    DiscoveryEdition,
    DiscoveryRelease,
    DiscoveryResult,
} from '/@/shared/types/discovery';

import axios from 'axios';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import log from '/@/main/logger';

const uuid = z.string().uuid();
const text = z
    .string()
    .nullish()
    .transform((value) => value ?? '');
const creditSchema = z.array(
    z.object({
        artist: z.object({ id: uuid, name: z.string() }),
        joinphrase: text,
        name: text,
    }),
);
const credits = creditSchema.optional().default([]);
const artistSchema = z.object({
    aliases: z
        .array(z.object({ name: z.string() }))
        .optional()
        .default([]),
    country: text,
    disambiguation: text,
    id: uuid,
    name: z.string(),
    'sort-name': text,
    type: text,
});
const groupSchema = z.object({
    'artist-credit': credits,
    'first-release-date': text,
    id: uuid,
    'primary-type': text,
    'secondary-types': z.array(z.string()).optional().default([]),
    title: z.string(),
});
const recordingSchema = z.object({
    'artist-credit': credits,
    id: uuid,
    length: z.number().nullish(),
    title: z.string(),
});
const trackSchema = z.object({
    'artist-credit': credits,
    id: uuid,
    length: z.number().nullish(),
    number: text,
    position: z.number().int().nonnegative(),
    recording: recordingSchema,
    title: text,
});
const mediumSchema = z.object({
    format: text,
    position: z.number().int().nonnegative(),
    title: text,
    'track-count': z.number().int().nonnegative(),
    tracks: z.array(trackSchema).optional().default([]),
});
const releaseSchema = z.object({
    'artist-credit': credits,
    country: text,
    date: text,
    disambiguation: text,
    id: uuid,
    media: z.array(mediumSchema).optional().default([]),
    'release-group': groupSchema.optional(),
    status: text,
    title: z.string(),
});
const cacheSchema = z.object({
    entries: z
        .array(
            z.object({
                data: z.unknown(),
                fetchedAt: z.number().finite(),
                key: z.string(),
            }),
        )
        .max(200),
    version: z.literal(1),
});
type Entry = z.infer<typeof cacheSchema>['entries'][number];
type Options = {
    now?: () => number;
    sleep?: (milliseconds: number) => Promise<void>;
    transport?: Transport;
    ttl?: number;
    warn?: (message: string, error: unknown) => void;
};
type Transport = (url: string) => Promise<unknown>;
const credit = (items: z.infer<typeof creditSchema>) => ({
    artist: items.map((item) => `${item.name || item.artist.name}${item.joinphrase}`).join(''),
    artistIds: [...new Set(items.map((item) => item.artist.id))],
});
const album = (value: z.infer<typeof groupSchema>): DiscoveryAlbum => ({
    id: value.id,
    title: value.title,
    ...credit(value['artist-credit']),
    date: value['first-release-date'],
    primaryType: value['primary-type'],
    secondaryTypes: value['secondary-types'],
});
const artist = (value: z.infer<typeof artistSchema>): DiscoveryArtist => ({
    aliases: value.aliases.map((item) => item.name),
    country: value.country,
    disambiguation: value.disambiguation,
    id: value.id,
    name: value.name,
    sortName: value['sort-name'],
    type: value.type,
});

/** Owns the single MusicBrainz request queue and complete-result cache. */
export class DiscoveryMetadataProvider {
    private readonly cache = new Map<string, Entry>();
    private lastStart = -Infinity;
    private readonly now: () => number;
    private readonly pending = new Map<string, Promise<DiscoveryResult<unknown>>>();
    private queue: Promise<unknown> = Promise.resolve();
    private readonly ready: Promise<void>;
    private readonly sleep: (milliseconds: number) => Promise<void>;
    private readonly transport: Transport;
    private readonly warn: (message: string, error: unknown) => void;
    private writes: Promise<void> = Promise.resolve();

    constructor(
        private readonly directory: string,
        private readonly options: Options = {},
    ) {
        this.now = options.now ?? Date.now;
        this.sleep =
            options.sleep ??
            ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
        this.warn = options.warn ?? ((message, error) => log.warn(message, error));
        this.transport =
            options.transport ??
            (async (url) =>
                (
                    await axios.get(url, {
                        headers: {
                            Accept: 'application/json',
                            'User-Agent':
                                'Feishin-Discovery/1.17.0 (https://github.com/jeffvli/feishin)',
                        },
                        maxContentLength: 8 * 1024 * 1024,
                        maxRedirects: 0,
                        timeout: 20000,
                    })
                ).data);
        this.ready = this.load();
    }

    getArtist(id: string) {
        id = uuid.parse(id);
        return this.result(`artist:${id}`, parseArtist, async () =>
            artist(artistSchema.parse(await this.request(`artist/${id}`, { inc: 'aliases' }))),
        );
    }

    getDiscography(id: string, includeUnofficial = false) {
        id = uuid.parse(id);
        return this.result(`discography:${id}:${includeUnofficial}`, parseAlbums, async () => {
            const releases = await this.browse({
                artist: id,
                inc: 'release-groups+artist-credits',
                ...(includeUnofficial ? {} : { status: 'official' }),
            });
            const groups = new Map<string, DiscoveryAlbum>();
            for (const release of releases) {
                const group = release['release-group'];
                if (!group) {
                    throw new Error('MusicBrainz omitted a release group');
                }
                const summary = album(group);
                if (!summary.artistIds.length) {
                    Object.assign(summary, credit(release['artist-credit']));
                }
                groups.set(group.id, summary);
            }
            return [...groups.values()].sort(
                (a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title),
            );
        });
    }

    getEditions(id: string, includeUnofficial = false) {
        id = uuid.parse(id);
        return this.result(`editions:${id}:${includeUnofficial}`, parseEditions, async () =>
            (
                await this.browse({
                    inc: 'media',
                    'release-group': id,
                    ...(includeUnofficial ? {} : { status: 'official' }),
                })
            )
                .map((value) => ({
                    country: value.country,
                    date: value.date,
                    disambiguation: value.disambiguation,
                    id: value.id,
                    status: value.status,
                    title: value.title,
                    trackCount: value.media.reduce((sum, item) => sum + item['track-count'], 0),
                }))
                .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
        );
    }

    /** A bounded selection of up to 100 recent indexed releases, not an exhaustive feed. */
    getNewReleases() {
        const end = new Date(this.now()).toISOString().slice(0, 10);
        const start = new Date(this.now() - 90 * 86400000).toISOString().slice(0, 10);
        return this.result(`recent:${end}`, parseAlbums, async () => {
            const response = z.object({ releases: z.array(releaseSchema) }).parse(
                await this.request('release', {
                    limit: '100',
                    query: `status:official AND date:[${start} TO ${end}]`,
                }),
            );
            const groups = new Map<string, DiscoveryAlbum>();
            for (const release of response.releases) {
                if (release['release-group']) {
                    const summary = album(release['release-group']);
                    if (!summary.artistIds.length) {
                        Object.assign(summary, credit(release['artist-credit']));
                    }
                    groups.set(summary.id, summary);
                }
            }
            return [...groups.values()].sort((a, b) => b.date.localeCompare(a.date));
        });
    }

    getRelease(id: string) {
        id = uuid.parse(id);
        return this.result(`release:${id}`, parseRelease, async () => {
            const value = releaseSchema.parse(
                await this.request(`release/${id}`, {
                    inc: 'recordings+artist-credits+release-groups',
                }),
            );
            if (!value['release-group']) {
                throw new Error('MusicBrainz omitted the release group');
            }
            const media = value.media.map((medium) => ({
                format: medium.format,
                position: medium.position,
                title: medium.title,
                trackCount: medium['track-count'],
                tracks: medium.tracks.map((track) => ({
                    disc: medium.position,
                    duration: track.length ?? track.recording.length ?? null,
                    id: track.id,
                    number: track.number,
                    position: track.position,
                    recordingId: track.recording.id,
                    title: track.title || track.recording.title,
                    ...credit(
                        track['artist-credit'].length
                            ? track['artist-credit']
                            : track.recording['artist-credit'].length
                              ? track.recording['artist-credit']
                              : value['artist-credit'],
                    ),
                })),
            }));
            return {
                groupId: value['release-group'].id,
                id: value.id,
                primaryType: value['release-group']['primary-type'],
                secondaryTypes: value['release-group']['secondary-types'],
                title: value.title,
                ...credit(value['artist-credit']),
                complete:
                    media.length > 0 &&
                    media.every((item) => item.trackCount === item.tracks.length),
                date: value.date,
                media,
                status: value.status,
                tracks: media.flatMap((item) => item.tracks),
            };
        });
    }

    searchAlbums(query: string) {
        const name = z.string().trim().min(1).max(200).parse(query);
        const escaped = name.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, '\\$&');
        return this.result(`album-search:${name}`, parseAlbums, async () => {
            const response = z.object({ 'release-groups': z.array(groupSchema) }).parse(
                await this.request('release-group', {
                    limit: '50',
                    query: `releasegroup:"${escaped}"`,
                }),
            );
            return response['release-groups'].map(album);
        });
    }

    searchArtists(query: string) {
        const name = z.string().trim().min(1).max(200).parse(query);
        const escaped = name.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, '\\$&');
        return this.result(`search:${name}`, parseArtists, async () => {
            const response = z.object({ artists: z.array(artistSchema) }).parse(
                await this.request('artist', {
                    limit: '50',
                    query: `artist:"${escaped}" OR alias:"${escaped}"`,
                }),
            );
            return response.artists.map(artist);
        });
    }

    private async browse(params: Record<string, string>) {
        const items: z.infer<typeof releaseSchema>[] = [];
        const seen = new Set<string>();
        let total = Infinity;
        while (items.length < total) {
            const page = z
                .object({
                    'release-count': z.number().int().nonnegative(),
                    releases: z.array(releaseSchema),
                })
                .parse(
                    await this.request('release', {
                        ...params,
                        limit: '100',
                        offset: String(items.length),
                    }),
                );
            if (total !== Infinity && total !== page['release-count']) {
                throw new Error('Discography changed during pagination. Please retry.');
            }
            total = page['release-count'];
            if (items.length < total && !page.releases.length) {
                throw new Error('MusicBrainz returned an incomplete discography');
            }
            for (const release of page.releases) {
                if (seen.has(release.id)) {
                    throw new Error('MusicBrainz returned overlapping discography pages');
                }
                seen.add(release.id);
                items.push(release);
            }
        }
        return items;
    }

    private async load() {
        try {
            const raw = await readFile(join(this.directory, 'metadata-v1.json'), 'utf8');
            if (Buffer.byteLength(raw) > 16 * 1024 * 1024) {
                throw new Error('Metadata cache exceeds size limit');
            }
            for (const entry of cacheSchema.parse(JSON.parse(raw)).entries) {
                this.cache.set(entry.key, entry);
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                this.warn(
                    'Discovery cache could not be loaded; metadata will be fetched again',
                    error,
                );
            }
        }
    }

    private persist() {
        this.writes = this.writes
            .then(async () => {
                const entries = [...this.cache.values()]
                    .sort((a, b) => b.fetchedAt - a.fetchedAt)
                    .slice(0, 200);
                while (
                    Buffer.byteLength(JSON.stringify(entries)) > 16 * 1024 * 1024 &&
                    entries.length
                ) {
                    entries.pop();
                }
                this.cache.clear();
                for (const entry of entries) {
                    this.cache.set(entry.key, entry);
                }
                await mkdir(this.directory, { recursive: true });
                const path = join(this.directory, 'metadata-v1.json');
                await writeFile(`${path}.tmp`, JSON.stringify({ entries, version: 1 }), {
                    mode: 0o600,
                });
                await rename(`${path}.tmp`, path);
            })
            .catch((error) => this.warn('Discovery metadata cache could not be saved', error));
        return this.writes;
    }

    private request(path: string, params: Record<string, string> = {}): Promise<unknown> {
        const url = new URL(`https://musicbrainz.org/ws/2/${path}`);
        url.search = new URLSearchParams({ ...params, fmt: 'json' }).toString();
        const operation = this.queue.then(async () => {
            for (let attempt = 0; ; attempt++) {
                await this.sleep(Math.max(0, 1100 - (this.now() - this.lastStart)));
                this.lastStart = this.now();
                try {
                    return await this.transport(url.toString());
                } catch (error) {
                    const response = axios.isAxiosError(error) ? error.response : undefined;
                    if (attempt >= 2 || !response || ![429, 503].includes(response.status)) {
                        throw error;
                    }
                    const retryAfter = response.headers['retry-after'];
                    const seconds = Number(retryAfter);
                    const delay = Number.isFinite(seconds)
                        ? seconds * 1000
                        : Date.parse(String(retryAfter)) - this.now();
                    // Refuse unbounded server waits; the caller can explicitly retry later.
                    if (delay > 30000) {
                        throw error;
                    }
                    await this.sleep(
                        Math.max(1100 * (attempt + 1), Number.isFinite(delay) ? delay : 0),
                    );
                }
            }
        });
        this.queue = operation.catch(() => undefined);
        return operation;
    }

    private async result<T>(
        key: string,
        parse: (data: unknown) => T,
        fetch: () => Promise<T>,
    ): Promise<DiscoveryResult<T>> {
        await this.ready;
        const existing = this.pending.get(key);
        if (existing) {
            return existing as Promise<DiscoveryResult<T>>;
        }
        const operation = (async () => {
            const entry = this.cache.get(key);
            let previous: T | undefined;
            if (entry) {
                try {
                    previous = parse(entry.data);
                } catch (error) {
                    this.cache.delete(key);
                    this.warn('Invalid discovery cache entry discarded', error);
                }
            }
            if (
                entry &&
                previous !== undefined &&
                this.now() - entry.fetchedAt < (this.options.ttl ?? 86400000)
            ) {
                return {
                    cached: true,
                    data: previous,
                    fetchedAt: new Date(entry.fetchedAt).toISOString(),
                    stale: false,
                };
            }
            try {
                const data = await fetch();
                const fetchedAt = this.now();
                this.cache.set(key, { data, fetchedAt, key });
                await this.persist();
                return {
                    cached: false,
                    data,
                    fetchedAt: new Date(fetchedAt).toISOString(),
                    stale: false,
                };
            } catch (error) {
                if (entry && previous !== undefined) {
                    this.warn(
                        'MusicBrainz request failed; serving explicitly stale discovery metadata',
                        error,
                    );
                    return {
                        cached: true,
                        data: previous,
                        fetchedAt: new Date(entry.fetchedAt).toISOString(),
                        stale: true,
                    };
                }
                throw new Error(
                    'MusicBrainz metadata could not be loaded. Check your internet connection and retry.',
                    { cause: error },
                );
            }
        })();
        this.pending.set(key, operation);
        try {
            return await operation;
        } finally {
            this.pending.delete(key);
        }
    }
}

// Validate persisted normalized data independently of MusicBrainz response shapes.
const normalizedArtist = z.object({
    aliases: z.array(z.string()),
    country: z.string(),
    disambiguation: z.string(),
    id: uuid,
    name: z.string(),
    sortName: z.string(),
    type: z.string(),
});
const normalizedAlbum = z.object({
    artist: z.string(),
    artistIds: z.array(uuid),
    date: z.string(),
    id: uuid,
    primaryType: z.string(),
    secondaryTypes: z.array(z.string()),
    title: z.string(),
});
const normalizedEdition = z.object({
    country: z.string(),
    date: z.string(),
    disambiguation: z.string(),
    id: uuid,
    status: z.string(),
    title: z.string(),
    trackCount: z.number().int().nonnegative(),
});
const normalizedTrack = z.object({
    artist: z.string(),
    artistIds: z.array(uuid),
    disc: z.number(),
    duration: z.number().nullable(),
    id: uuid,
    number: z.string(),
    position: z.number(),
    recordingId: uuid,
    title: z.string(),
});
const normalizedRelease = z.object({
    artist: z.string(),
    artistIds: z.array(uuid),
    complete: z.boolean(),
    date: z.string(),
    groupId: uuid,
    id: uuid,
    media: z.array(
        z.object({
            format: z.string(),
            position: z.number(),
            title: z.string(),
            trackCount: z.number(),
            tracks: z.array(normalizedTrack),
        }),
    ),
    primaryType: z.string(),
    secondaryTypes: z.array(z.string()),
    status: z.string(),
    title: z.string(),
    tracks: z.array(normalizedTrack),
});
const parseArtist = (data: unknown): DiscoveryArtist => normalizedArtist.parse(data);
const parseArtists = (data: unknown): DiscoveryArtist[] => z.array(normalizedArtist).parse(data);
const parseAlbums = (data: unknown): DiscoveryAlbum[] => z.array(normalizedAlbum).parse(data);
const parseEditions = (data: unknown): DiscoveryEdition[] => z.array(normalizedEdition).parse(data);
const parseRelease = (data: unknown): DiscoveryRelease => normalizedRelease.parse(data);
let provider: DiscoveryMetadataProvider | undefined;
export function initDiscoveryMetadata(cacheDirectory: string) {
    provider = new DiscoveryMetadataProvider(cacheDirectory);
}
function current() {
    if (!provider) {
        throw new Error('Discovery metadata has not been initialized');
    }
    return provider;
}
export const searchArtists = (query: string) => current().searchArtists(query);
export const searchAlbums = (query: string) => current().searchAlbums(query);
export const getArtist = (id: string) => current().getArtist(id);
export const getDiscography = (id: string, includeUnofficial = false) =>
    current().getDiscography(id, includeUnofficial);
export const getEditions = (id: string, includeUnofficial = false) =>
    current().getEditions(id, includeUnofficial);
export const getRelease = (id: string) => current().getRelease(id);
export const getNewReleases = () => current().getNewReleases();

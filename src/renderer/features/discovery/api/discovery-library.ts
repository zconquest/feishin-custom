import type { DiscoveryArtist } from '/@/shared/types/discovery';

import { api } from '/@/renderer/api';
import { normalizeDiscoveryName } from '/@/renderer/features/discovery/utils/availability';
import {
    Album,
    AlbumArtist,
    AlbumArtistListSort,
    AlbumListSort,
    SortOrder,
} from '/@/shared/types/domain-types';

export type DiscoveryLibrary = {
    albums: Album[];
    ambiguous: boolean;
    artists: AlbumArtist[];
    explanation: string;
};

export type DiscoveryLibraryArgs = {
    artist: DiscoveryArtist;
    localArtistId?: string;
    serverId: string;
    signal?: AbortSignal;
};

const PAGE_SIZE = 200;

export async function fetchDiscoveryLibrary({
    artist,
    localArtistId,
    serverId,
    signal,
}: DiscoveryLibraryArgs): Promise<DiscoveryLibrary> {
    const apiClientProps = { serverId, signal };
    const allArtists: AlbumArtist[] = [];
    // Read all pages: searching by name would omit artists tagged with a known MBID under an alias.
    for (let startIndex = 0; ; startIndex += PAGE_SIZE) {
        signal?.throwIfAborted();
        const page = await api.controller.getAlbumArtistList({
            apiClientProps,
            query: {
                limit: PAGE_SIZE,
                sortBy: AlbumArtistListSort.NAME,
                sortOrder: SortOrder.ASC,
                startIndex,
            },
        });
        const newArtists = page.items.filter(
            (item) => !allArtists.some((existing) => existing.id === item.id),
        );
        allArtists.push(...newArtists);
        if (
            !newArtists.length ||
            page.items.length < PAGE_SIZE ||
            (page.totalRecordCount !== null &&
                page.totalRecordCount > 0 &&
                allArtists.length >= page.totalRecordCount)
        )
            break;
    }
    const names = [artist.name, ...artist.aliases].map(normalizeDiscoveryName);
    const candidates = allArtists.filter(
        (item) =>
            !item.missing &&
            (item.mbz?.toLowerCase() === artist.id.toLowerCase() ||
                names.includes(normalizeDiscoveryName(item.name))),
    );
    const exact = candidates.filter((item) => item.mbz?.toLowerCase() === artist.id.toLowerCase());
    const compatible = candidates.filter(
        (item) => !item.mbz || item.mbz.toLowerCase() === artist.id.toLowerCase(),
    );
    const selected = localArtistId
        ? compatible.filter((item) => item.id === localArtistId)
        : exact.length
          ? exact
          : compatible.length === 1 && candidates.length === 1
            ? compatible
            : [];
    if (!selected.length) {
        return {
            albums: [],
            ambiguous: candidates.length > 0,
            artists: compatible,
            explanation: candidates.length
                ? 'The local artist identity is ambiguous or has a conflicting MusicBrainz ID. Select a verified local artist before matching.'
                : 'This artist is absent from the local library.',
        };
    }
    const summaries: Album[] = [];
    for (const localArtist of selected) {
        const seenAlbumIds = new Set<string>();
        for (let startIndex = 0; ; startIndex += PAGE_SIZE) {
            signal?.throwIfAborted();
            const page = await api.controller.getAlbumList({
                apiClientProps,
                query: {
                    artistIds: [localArtist.id],
                    limit: PAGE_SIZE,
                    sortBy: AlbumListSort.NAME,
                    sortOrder: SortOrder.ASC,
                    startIndex,
                },
            });
            const freshPage = page.items.some((item) => !seenAlbumIds.has(item.id));
            page.items.forEach((item) => seenAlbumIds.add(item.id));
            const newAlbums = page.items.filter(
                (item) => !summaries.some((existing) => existing.id === item.id),
            );
            summaries.push(...newAlbums);
            if (
                !freshPage ||
                page.items.length < PAGE_SIZE ||
                (page.totalRecordCount !== null &&
                    page.totalRecordCount > 0 &&
                    startIndex + page.items.length >= page.totalRecordCount)
            )
                break;
        }
    }
    const albums: Album[] = [];
    // Limit detail requests to four concurrent calls rather than flooding the server.
    for (let index = 0; index < summaries.length; index += 4) {
        signal?.throwIfAborted();
        albums.push(
            ...(await Promise.all(
                summaries
                    .slice(index, index + 4)
                    .map((album) =>
                        api.controller.getAlbumDetail({ apiClientProps, query: { id: album.id } }),
                    ),
            )),
        );
    }
    return {
        albums: albums.map((album) => {
            const localArtists = album.albumArtists.map((related) =>
                allArtists.find((item) => item.id === related.id && !item.missing),
            );
            const knownIds = localArtists.flatMap((item) => (item?.mbz ? [item.mbz] : []));
            const hasArtistTags = Object.keys(album.tags ?? {}).some(
                (key) => key.toLowerCase().replace(/[^a-z]/g, '') === 'musicbrainzalbumartistid',
            );
            return knownIds.length === album.albumArtists.length &&
                knownIds.length &&
                !hasArtistTags
                ? { ...album, tags: { ...album.tags, musicbrainz_albumartistid: knownIds } }
                : album;
        }),
        ambiguous: false,
        artists: selected,
        explanation: 'Local artist albums and track metadata loaded.',
    };
}

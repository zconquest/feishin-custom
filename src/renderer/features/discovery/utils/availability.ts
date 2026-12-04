import type { DiscoveryAlbum, DiscoveryRelease, DiscoveryTrack } from '/@/shared/types/discovery';
import type { Album, Song } from '/@/shared/types/domain-types';

export type ReleaseAvailability = {
    confidence: 'identifiers' | 'metadata' | 'none';
    explanation: string;
    localAlbumId?: string;
    matchedCount: number;
    state: 'downloaded' | 'missing' | 'partial';
    totalCount: number;
    tracks: TrackAvailability[];
};

export type TrackAvailability = {
    match: 'metadata' | 'missing' | 'recording-id' | 'release-track-id';
    song?: Song;
    track: DiscoveryTrack;
};

export const normalizeDiscoveryName = (value: string) =>
    value
        .normalize('NFKC')
        .toLocaleLowerCase('en')
        .replace(/[\p{P}\p{Z}\s]+/gu, ' ')
        .trim();

const sameName = (a: string, b: string) =>
    Boolean(a && b) && normalizeDiscoveryName(a) === normalizeDiscoveryName(b);

const tagIds = (tags: Album['tags'], key: string): string[] =>
    Object.entries(tags ?? {})
        .filter(([name]) => name.toLowerCase().replace(/[^a-z]/g, '') === key)
        .flatMap(([, values]) => values.flatMap((value) => value.toLowerCase().split(/[; /]+/)))
        .filter(Boolean);

const idMatches = (a: null | string | undefined, b: null | string | undefined) =>
    Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const idConflicts = (a: null | string | undefined, b: null | string | undefined) =>
    Boolean(a && b) && !idMatches(a, b);

/** Candidates only: group identity does not establish that a selected edition is complete. */
export function getDiscoveryAlbumCandidates(group: DiscoveryAlbum, albums: Album[]): Album[] {
    return albums.filter(
        (album) =>
            !album.missing &&
            !idConflicts(group.id, album.mbzReleaseGroupId) &&
            (idMatches(group.id, album.mbzReleaseGroupId) || sameName(group.title, album.name)) &&
            artistCompatible(group, album),
    );
}

export function matchReleaseAvailability(
    release: DiscoveryRelease,
    albums: Album[],
): ReleaseAvailability {
    const empty: ReleaseAvailability = {
        confidence: 'none',
        explanation: 'No tracks could be safely matched to this release.',
        matchedCount: 0,
        state: 'missing',
        totalCount: release.tracks.length,
        tracks: release.tracks.map((track) => ({ match: 'missing', track })),
    };
    return albums.reduce((best, album) => {
        const result = matchAlbum(release, album);
        return (result.state === 'downloaded' && best.state !== 'downloaded') ||
            (best.state !== 'downloaded' && result.matchedCount > best.matchedCount)
            ? result
            : best;
    }, empty);
}

function artistCompatible(
    release: Pick<DiscoveryRelease, 'artist' | 'artistIds'>,
    album: Album,
): boolean {
    const ids = tagIds(album.tags, 'musicbrainzalbumartistid');
    if (ids.length && release.artistIds.length) {
        return (
            ids.length === release.artistIds.length &&
            ids.every((id) => release.artistIds.some((external) => idMatches(id, external)))
        );
    }
    return sameName(release.artist, album.albumArtistName);
}

function matchAlbum(release: DiscoveryRelease, album: Album): ReleaseAvailability {
    const tracks: TrackAvailability[] = release.tracks.map((track) => ({
        match: 'missing',
        track,
    }));
    const compatible =
        !album.missing &&
        artistCompatible(release, album) &&
        !idConflicts(release.groupId, album.mbzReleaseGroupId);
    const songs = compatible
        ? (album.songs ?? []).filter(
              (song) => !song.missing && !idConflicts(release.groupId, song.mbzReleaseGroupId),
          )
        : [];
    const used = new Set<string>();
    const exactEdition = idMatches(release.id, album.mbzId);
    const conflictingEdition =
        idConflicts(release.id, album.mbzId) ||
        songs.some((song) => idConflicts(release.id, song.mbzAlbumId));
    const metadataEdition = !conflictingEdition && metadataEditionCompatible(release, album);
    const metadataTrackMatches = (track: DiscoveryTrack, song: Song) =>
        !idConflicts(track.id, song.mbzTrackId) &&
        !idConflicts(track.recordingId, song.mbzRecordingId) &&
        !idConflicts(release.id, song.mbzAlbumId) &&
        sameName(track.title, song.name) &&
        sameName(track.artist, song.artistName) &&
        track.disc === song.discNumber &&
        track.position === song.trackNumber &&
        track.duration !== null &&
        track.duration > 0 &&
        Number.isFinite(song.duration) &&
        Math.abs(track.duration - song.duration) <= 2000;

    // Identifier passes run first so a metadata match cannot consume another track's identified song.
    for (const match of ['release-track-id', 'recording-id', 'metadata'] as const) {
        for (const item of tracks) {
            if (item.song) continue;
            const song = songs.find((candidate) => {
                if (used.has(candidate.id)) return false;
                if (match === 'release-track-id')
                    return (
                        !idConflicts(release.id, candidate.mbzAlbumId) &&
                        idMatches(item.track.id, candidate.mbzTrackId)
                    );
                if (match === 'recording-id')
                    return idMatches(item.track.recordingId, candidate.mbzRecordingId);
                return (
                    (exactEdition || metadataEdition) && metadataTrackMatches(item.track, candidate)
                );
            });
            if (song) {
                item.song = song;
                item.match = match;
                used.add(song.id);
            }
        }
    }
    const matchedCount = tracks.filter((track) => track.song).length;
    const allMatched = release.complete && tracks.length > 0 && matchedCount === tracks.length;
    const fullEdition =
        !conflictingEdition &&
        (exactEdition ||
            tracks.every((track) => track.match === 'release-track-id') ||
            (metadataEdition && songs.length === tracks.length));
    const state = allMatched && fullEdition ? 'downloaded' : matchedCount ? 'partial' : 'missing';
    return {
        confidence: matchedCount
            ? tracks.some(
                  (track) => track.match === 'release-track-id' || track.match === 'recording-id',
              )
                ? 'identifiers'
                : 'metadata'
            : 'none',
        explanation:
            conflictingEdition && matchedCount
                ? 'Shared recordings are present, but local tags identify a different edition.'
                : !release.complete
                  ? 'The external tracklist is incomplete; full availability cannot be confirmed.'
                  : state === 'downloaded'
                    ? 'All tracks match this edition.'
                    : state === 'partial'
                      ? 'Some tracks match; the complete selected edition is not verified.'
                      : 'No tracks could be safely matched to this release.',
        localAlbumId: matchedCount ? album.id : undefined,
        matchedCount,
        state,
        totalCount: tracks.length,
        tracks,
    };
}

function metadataEditionCompatible(release: DiscoveryRelease, album: Album): boolean {
    // A date is required: a title and track count alone cannot identify an edition.
    return (
        sameName(release.title, album.name) &&
        !album.version &&
        Boolean(release.date) &&
        release.date === album.releaseDate &&
        !idConflicts(release.groupId, album.mbzReleaseGroupId)
    );
}

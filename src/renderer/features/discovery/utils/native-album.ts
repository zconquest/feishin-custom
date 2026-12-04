import type { Album } from '/@/shared/types/domain-types';

import type { ReleaseAvailability } from './availability';

/** Native controls require a verified complete edition and a real server album. */
export const getNativeDiscoveryAlbum = (
    availability: Pick<ReleaseAvailability, 'localAlbumId' | 'state'> | undefined,
    albums: Album[],
) =>
    availability?.state === 'downloaded'
        ? albums.find((album) => album.id === availability.localAlbumId && !album.missing)
        : undefined;

export const getRemainingLocalAlbums = (
    albums: Album[],
    representedIds: Set<string>,
    filters: { availability: string; title: string; type: string; year: string } = {
        availability: 'all',
        title: '',
        type: 'all',
        year: '',
    },
) =>
    albums.filter((album) => {
        // These are unverified external editions, even when their local files are playable.
        if (!['all', 'unknown'].includes(filters.availability) || representedIds.has(album.id))
            return false;
        const types = [
            ...(album.releaseTypes ?? []),
            album.releaseType ?? '',
            ...(album.isCompilation ? ['compilation'] : []),
        ];
        return (
            album.name.toLocaleLowerCase().includes(filters.title.trim().toLocaleLowerCase()) &&
            (!filters.year || album.releaseDate?.startsWith(filters.year)) &&
            (filters.type === 'all' ||
                types.some((type) => type.toLocaleLowerCase() === filters.type.toLocaleLowerCase()))
        );
    });

import type {
    DiscoveryAlbum,
    DiscoveryArtist,
    DiscoveryEdition,
    DiscoveryRelease,
    DiscoveryResult,
} from '/@/shared/types/discovery';
import type {
    WishlistAlbumRequest,
    WishlistAlbumResult,
    WishlistHealth,
} from '/@/shared/types/discovery-wishlist';

import { ipcRenderer } from 'electron';

export const discovery = {
    addWishlist: (album: WishlistAlbumRequest): Promise<WishlistAlbumResult> =>
        ipcRenderer.invoke('discovery-wishlist-add', album),
    artist: (id: string): Promise<DiscoveryResult<DiscoveryArtist>> =>
        ipcRenderer.invoke('discovery-artist', id),
    discography: (
        id: string,
        includeUnofficial = false,
    ): Promise<DiscoveryResult<DiscoveryAlbum[]>> =>
        ipcRenderer.invoke('discovery-discography', id, includeUnofficial),
    editions: (
        groupId: string,
        includeUnofficial = false,
    ): Promise<DiscoveryResult<DiscoveryEdition[]>> =>
        ipcRenderer.invoke('discovery-editions', groupId, includeUnofficial),
    newReleases: (): Promise<DiscoveryResult<DiscoveryAlbum[]>> =>
        ipcRenderer.invoke('discovery-new-releases'),
    release: (id: string): Promise<DiscoveryResult<DiscoveryRelease>> =>
        ipcRenderer.invoke('discovery-release', id),
    searchAlbums: (query: string): Promise<DiscoveryResult<DiscoveryAlbum[]>> =>
        ipcRenderer.invoke('discovery-search-albums', query),
    searchArtists: (query: string): Promise<DiscoveryResult<DiscoveryArtist[]>> =>
        ipcRenderer.invoke('discovery-search-artists', query),
    wishlistHealth: (): Promise<WishlistHealth> => ipcRenderer.invoke('discovery-wishlist-health'),
    wishlistStatus: (album: WishlistAlbumRequest): Promise<WishlistAlbumResult> =>
        ipcRenderer.invoke('discovery-wishlist-status', album),
};

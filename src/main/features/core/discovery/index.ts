import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import {
    getArtist,
    getDiscography,
    getEditions,
    getNewReleases,
    getRelease,
    initDiscoveryMetadata,
    searchAlbums,
    searchArtists,
} from './metadata';
import { addWishlist, wishlistHealth, wishlistStatus } from './wishlist';

const ready = app
    .whenReady()
    .then(() => initDiscoveryMetadata(join(app.getPath('userData'), 'discovery-cache')));
const identifier = z.string().uuid();

/** Only the local application document may use discovery IPC, never the remote player. */
export function isDiscoverySenderTrusted(event: IpcMainInvokeEvent): boolean {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
    try {
        const url = new URL(event.senderFrame.url);
        if (url.protocol === 'file:') {
            url.hash = '';
            url.search = '';
            return (
                resolve(fileURLToPath(url)).toLowerCase() ===
                resolve(join(__dirname, '../renderer/index.html')).toLowerCase()
            );
        }
        const developmentUrl = process.env.ELECTRON_RENDERER_URL;
        return (
            !app.isPackaged &&
            Boolean(developmentUrl) &&
            url.origin === new URL(developmentUrl!).origin &&
            url.pathname === new URL(developmentUrl!).pathname
        );
    } catch {
        return false;
    }
}

function handle<T extends unknown[], R>(channel: string, action: (...args: T) => Promise<R>): void {
    ipcMain.handle(channel, async (event, ...args: T) => {
        if (!isDiscoverySenderTrusted(event)) throw new Error('Untrusted discovery client.');
        await ready;
        return action(...args);
    });
}

handle('discovery-search-artists', (query: string) =>
    searchArtists(z.string().trim().min(1).max(200).parse(query)),
);
handle('discovery-search-albums', (query: string) =>
    searchAlbums(z.string().trim().min(1).max(200).parse(query)),
);
handle('discovery-artist', (id: string) => getArtist(identifier.parse(id)));
handle('discovery-discography', (id: string, includeUnofficial = false) =>
    getDiscography(identifier.parse(id), z.boolean().parse(includeUnofficial)),
);
handle('discovery-editions', (id: string, includeUnofficial = false) =>
    getEditions(identifier.parse(id), z.boolean().parse(includeUnofficial)),
);
handle('discovery-release', (id: string) => getRelease(identifier.parse(id)));
handle('discovery-new-releases', getNewReleases);
handle('discovery-wishlist-status', wishlistStatus);
handle('discovery-wishlist-add', addWishlist);
handle('discovery-wishlist-health', wishlistHealth);

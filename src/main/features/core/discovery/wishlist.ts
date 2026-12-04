import type {
    WishlistAlbumRequest,
    WishlistAlbumResult,
    WishlistHealth,
} from '/@/shared/types/discovery-wishlist';

import axios from 'axios';
import { app } from 'electron';
import { promises as fs } from 'fs';
import { join } from 'path';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const validText = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 200 &&
    !/\p{C}/u.test(value);

async function albumRequest(
    path: string,
    album: WishlistAlbumRequest,
): Promise<WishlistAlbumResult> {
    const result = await request(path, album);
    if (
        !record(result) ||
        result.groupId !== album.groupId.toLowerCase() ||
        typeof result.query !== 'string' ||
        !result.query.trim() ||
        result.query.length > 410 ||
        /\p{C}/u.test(result.query) ||
        !(
            path === '/wishlist'
                ? ['added', 'already-wishlisted']
                : ['already-wishlisted', 'not-wishlisted']
        ).includes(String(result.status))
    ) {
        throw new Error('Nicotine+ returned an invalid confirmation. Restart it and retry.');
    }
    return result as WishlistAlbumResult;
}

async function request(path: string, album?: WishlistAlbumRequest): Promise<unknown> {
    if (album) validateAlbum(album);
    let descriptor: unknown;
    try {
        const file = join(app.getPath('appData'), 'nicotine', 'feishin-discovery-bridge.json');
        const size = (await fs.stat(file)).size;
        if (size > 4096) throw new Error('Invalid bridge descriptor.');
        descriptor = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
        throw new Error('Open Nicotine+ and enable the Feishin Discovery plugin, then retry.');
    }
    if (
        !record(descriptor) ||
        descriptor.version !== 1 ||
        typeof descriptor.port !== 'number' ||
        !Number.isInteger(descriptor.port) ||
        descriptor.port < 1024 ||
        descriptor.port > 65535 ||
        typeof descriptor.token !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(descriptor.token)
    ) {
        throw new Error('Invalid Nicotine+ bridge configuration. Restart Nicotine+ and retry.');
    }
    try {
        const response = await axios.request({
            data: album,
            headers: { Authorization: `Bearer ${descriptor.token}` },
            maxContentLength: 16_384,
            maxRedirects: 0,
            method: album ? 'POST' : 'GET',
            proxy: false,
            timeout: 8000,
            url: `http://127.0.0.1:${descriptor.port}${path}`,
        });
        return response.data;
    } catch (error) {
        if (axios.isAxiosError(error) && record(error.response?.data)) {
            const message = error.response.data.error;
            if (typeof message === 'string' && message.length <= 500) throw new Error(message);
        }
        throw new Error(
            'Nicotine+ did not confirm the request. Open Nicotine+, check the plugin, then retry. Retrying is safe.',
        );
    }
}

function validateAlbum(value: WishlistAlbumRequest) {
    if (
        !record(value) ||
        typeof value.groupId !== 'string' ||
        !uuid.test(value.groupId) ||
        typeof value.releaseId !== 'string' ||
        !uuid.test(value.releaseId) ||
        !validText(value.artist) ||
        !validText(value.title) ||
        (value.year !== undefined &&
            (!Number.isInteger(value.year) || value.year < 1000 || value.year > 9999))
    ) {
        throw new Error('Choose a valid MusicBrainz album before adding it to the wishlist.');
    }
}

export const wishlistStatus = (album: WishlistAlbumRequest) =>
    albumRequest('/wishlist/status', album);
export const addWishlist = (album: WishlistAlbumRequest) => albumRequest('/wishlist', album);

export async function wishlistHealth(): Promise<WishlistHealth> {
    try {
        const result = await request('/health');
        if (!record(result) || result.version !== 1 || typeof result.nicotineVersion !== 'string') {
            throw new Error('The Nicotine+ plugin returned an invalid health response.');
        }
        return {
            available: true,
            message:
                'Nicotine+ is ready. Wishlist searches are saved even while Soulseek is offline.',
            nicotineVersion: result.nicotineVersion,
        };
    } catch (error) {
        return {
            available: false,
            message: error instanceof Error ? error.message : String(error),
        };
    }
}

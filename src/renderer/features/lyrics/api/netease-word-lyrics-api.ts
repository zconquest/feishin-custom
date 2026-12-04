import type { NetEaseWordLyricsResult, NetEaseWordLyricsSong } from '/@/shared/types/word-lyrics';

import isElectron from 'is-electron';

import { isValidLocalWordLyrics } from './word-lyrics-api';

export type NetEaseWordApi = Pick<
    typeof window.api.wordLyrics,
    'cancelNetEase' | 'getNetEase' | 'searchNetEase'
>;

let requestSequence = 0;
// These IDs identify in-flight requests and modal instances, without requiring HTTPS-only APIs.
export const createWordLyricsRequestId = () =>
    `word-${Date.now().toString(36)}-${(++requestSequence).toString(36)}`;

export const assertWordLyricsNotAborted = (signal: AbortSignal) => {
    if (signal.aborted) {
        const error = new Error('Word lyric lookup was cancelled.');
        error.name = 'AbortError';
        throw signal.reason ?? error;
    }
};

const pending = new Map<string, AbortController>();
const request = async (requestId: string, path: string, body: object): Promise<unknown> => {
    if (pending.has(requestId) || pending.size >= 4)
        throw new Error('Another NetEase lookup is already running. Wait for it to finish.');
    const controller = new AbortController();
    pending.set(requestId, controller);
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
        const response = await fetch(path, {
            body: JSON.stringify(body),
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            method: 'POST',
            redirect: 'error',
            signal: controller.signal,
        });
        if (!response.ok) throw new Error('NetEase word lyrics are unavailable. Try again later.');
        const text = await response.text();
        if (text.length > 2 * 1024 * 1024)
            throw new Error('NetEase word lyric response is too large.');
        return JSON.parse(text) as unknown;
    } finally {
        clearTimeout(timeout);
        pending.delete(requestId);
    }
};

const browserApi: NetEaseWordApi = {
    cancelNetEase: async (requestId) => {
        pending.get(requestId)?.abort();
    },
    getNetEase: async ({ id, requestId }) => {
        const response = await request(requestId, '/tv-api/netease/words', { id });
        const result = response as NetEaseWordLyricsResult | null;
        if (
            !result ||
            !isValidLocalWordLyrics({
                createdAt: new Date().toISOString(),
                lyrics: result.lyrics,
                name: '',
                quality: 'source',
                source: 'netease',
                warnings: result.warnings ?? [],
            }) ||
            (result.warnings !== undefined &&
                (!Array.isArray(result.warnings) ||
                    !result.warnings.every((warning) => typeof warning === 'string')))
        )
            throw new Error('NetEase returned invalid word lyrics.');
        return result;
    },
    searchNetEase: async ({ artist, requestId, title }) => {
        const response = await request(requestId, '/tv-api/netease/search', { artist, title });
        if (
            !Array.isArray(response) ||
            response.length > 20 ||
            !response.every(
                (song: NetEaseWordLyricsSong) =>
                    song &&
                    typeof song.id === 'string' &&
                    /^[1-9]\d{0,15}$/.test(song.id) &&
                    typeof song.name === 'string' &&
                    typeof song.artist === 'string' &&
                    typeof song.album === 'string' &&
                    Number.isSafeInteger(song.durationMs) &&
                    song.durationMs > 0,
            )
        )
            throw new Error('NetEase returned invalid search results.');
        return response as NetEaseWordLyricsSong[];
    },
};

export const getNetEaseWordApi = (): NetEaseWordApi | null => {
    if (isElectron()) return window.api?.wordLyrics ?? null;
    return (window as Window & { FEISHIN_TV_WORD_LYRICS?: boolean }).FEISHIN_TV_WORD_LYRICS === true
        ? browserApi
        : null;
};

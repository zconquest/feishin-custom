import type { QueueSong } from '/@/shared/types/domain-types';
import type { NetEaseWordLyricsSong } from '/@/shared/types/word-lyrics';

import { get, update } from 'idb-keyval';

import {
    assertWordLyricsNotAborted,
    createWordLyricsRequestId,
    type NetEaseWordApi,
} from './netease-word-lyrics-api';
import { isValidLocalWordLyrics, type LocalWordLyrics } from './word-lyrics-api';

import { logger } from '/@/renderer/utils/logger';

export const AUTO_WORD_SUCCESS_TTL = 30 * 24 * 60 * 60 * 1000;
export const AUTO_WORD_RETRY_MS = 5 * 60 * 1000;
export type AutoWordResult = {
    checkedAt: number;
    fingerprint: string;
    offsetMs: number;
    record: LocalWordLyrics | null;
    status: 'blocked' | 'error' | 'missing' | 'success';
};
export type AutoWordSong = Pick<
    QueueSong,
    '_serverId' | 'artistName' | 'artists' | 'duration' | 'id' | 'name'
>;
type NetEaseApi = NetEaseWordApi;
export const autoWordKey = (song: Pick<AutoWordSong, '_serverId' | 'id'>) =>
    `automatic-netease-word-lyrics:v1:${JSON.stringify([song._serverId, song.id])}`;
export const autoWordFingerprint = (song: AutoWordSong) =>
    JSON.stringify([
        song.name,
        song.artistName,
        song.artists.map((artist) => artist.name),
        song.duration,
    ]);
export const autoWordQueryKey = (song: AutoWordSong | undefined) => [
    'automatic-netease-word-lyrics',
    song?._serverId ?? '',
    song?.id ?? '',
    song ? autoWordFingerprint(song) : '',
];

const normalize = (value: string) =>
    value
        .normalize('NFKD')
        .replace(/\p{Mark}/gu, '')
        .toLowerCase()
        .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
        .trim();
const credits = (artist: string) =>
    artist
        .split(/\s*(?:,|;|\s\/\s|\s&\s|\sfeat\.?\s|\sft\.?\s|\sfeaturing\s)\s*/i)
        .map(normalize)
        .filter(Boolean);
// Only remove explicit featured-artist suffixes. Live, remix and other version labels stay significant.
const versions = (value: string) =>
    (
        normalize(value).match(
            /\b(?:live|remix|acoustic|instrumental|demo|karaoke|remaster(?:ed)?|edit)\b/g,
        ) ?? []
    )
        .sort()
        .join(' ');
const title = (value: string) =>
    normalize(value.replace(/\s*[([]?(?:feat\.?|ft\.?|featuring)\s+.+?[)\]]?$/i, ''));
export const hasAutoWordMetadata = (song: AutoWordSong) =>
    !!song._serverId &&
    !!song.id &&
    !!title(song.name) &&
    song.name.length <= 200 &&
    !!normalize(song.artistName) &&
    song.artistName.length <= 200 &&
    Number.isFinite(song.duration) &&
    song.duration > 0;
export const matchesAutoWordSong = (song: AutoWordSong, candidate: NetEaseWordLyricsSong) => {
    if (
        !hasAutoWordMetadata(song) ||
        !Number.isFinite(candidate.durationMs) ||
        candidate.durationMs <= 0
    )
        return false;
    const localLead = normalize(song.artists[0]?.name ?? '') || credits(song.artistName)[0];
    const providerCredits = credits(candidate.artist);
    return (
        title(song.name) === title(candidate.name) &&
        versions(song.name) === versions(candidate.name) &&
        (normalize(candidate.artist) === normalize(song.artistName) ||
            (!!localLead && providerCredits[0] === localLead)) &&
        Math.abs(song.duration - candidate.durationMs) <=
            Math.min(8000, Math.max(3000, song.duration * 0.02))
    );
};
export const validAutoWordRecord = (
    record: unknown,
    durationMs: number,
): record is LocalWordLyrics => {
    if (
        !isValidLocalWordLyrics(record) ||
        record.source !== 'netease' ||
        !record.warnings.every((warning) => typeof warning === 'string') ||
        record.lyrics.length > 10000
    )
        return false;
    try {
        if (JSON.stringify(record).length > 2 * 1024 * 1024) return false;
    } catch {
        return false;
    }
    let words = 0;
    const limit = durationMs + 3000;
    return (
        record.lyrics.every(
            (line) =>
                line.startMs <= limit &&
                (line.cueLines ?? []).every((cue) =>
                    cue.words.every((word) => {
                        words++;
                        return word.startMs <= limit && word.endMs <= limit;
                    }),
                ),
        ) && words > 0
    );
};
export const readAutoWordCache = (
    value: unknown,
    song: AutoWordSong,
    now = Date.now(),
): AutoWordResult | null => {
    if (!value || typeof value !== 'object') return null;
    const result = value as AutoWordResult;
    if (result.status === 'blocked')
        return {
            checkedAt: now,
            fingerprint: autoWordFingerprint(song),
            offsetMs: 0,
            record: null,
            status: 'blocked',
        };
    if (
        result.fingerprint !== autoWordFingerprint(song) ||
        !Number.isFinite(result.checkedAt) ||
        result.checkedAt > now ||
        !Number.isFinite(result.offsetMs) ||
        Math.abs(result.offsetMs) > 600000 ||
        !['error', 'missing', 'success'].includes(result.status)
    )
        return null;
    const ttl = result.status === 'success' ? AUTO_WORD_SUCCESS_TTL : AUTO_WORD_RETRY_MS;
    if (now - result.checkedAt >= ttl) return null;
    if (result.status === 'success') {
        if (
            !validAutoWordRecord(result.record, song.duration) ||
            typeof result.record.artist !== 'string' ||
            typeof result.record.durationMs !== 'number' ||
            !matchesAutoWordSong(song, {
                album: result.record.album ?? '',
                artist: result.record.artist,
                durationMs: result.record.durationMs,
                id: '',
                name: result.record.name,
            })
        )
            return null;
    }
    if (result.status !== 'success' && result.record !== null) return null;
    return result;
};
const aborted = assertWordLyricsNotAborted;
const request = async <T>(
    api: NetEaseApi,
    signal: AbortSignal,
    run: (id: string) => Promise<T>,
): Promise<T> => {
    aborted(signal);
    const id = createWordLyricsRequestId();
    const cancel = () => {
        void api
            .cancelNetEase(id)
            .catch((error) => logger.warn('Could not cancel automatic NetEase request', { error }));
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        const result = await run(id);
        aborted(signal);
        return result;
    } finally {
        signal.removeEventListener('abort', cancel);
    }
};
export const fetchAutoWordLyrics = async (
    song: AutoWordSong,
    api: NetEaseApi,
    signal: AbortSignal,
): Promise<AutoWordResult> => {
    const result: AutoWordResult = {
        checkedAt: Date.now(),
        fingerprint: autoWordFingerprint(song),
        offsetMs: 0,
        record: null,
        status: 'missing',
    };
    if (!hasAutoWordMetadata(song)) return result;
    try {
        const candidates = await request(api, signal, (requestId) =>
            api.searchNetEase({ artist: song.artistName, requestId, title: song.name }),
        );
        const candidate = candidates.slice(0, 20).find((entry) => matchesAutoWordSong(song, entry));
        if (!candidate) return result;
        const response = await request(api, signal, (requestId) =>
            api.getNetEase({ id: candidate.id, requestId }),
        );
        const record: LocalWordLyrics = {
            album: candidate.album,
            artist: candidate.artist,
            createdAt: new Date().toISOString(),
            durationMs: candidate.durationMs,
            lyrics: response.lyrics,
            name: candidate.name,
            origin: `https://music.163.com/#/song?id=${candidate.id}`,
            quality: 'metadata-match',
            source: 'netease',
            warnings: response.warnings ?? [],
        };
        if (validAutoWordRecord(record, song.duration))
            return { ...result, record, status: 'success' };
        return result;
    } catch (error) {
        aborted(signal);
        logger.warn('Automatic NetEase word lyrics unavailable', { error });
        return { ...result, status: 'error' };
    }
};
export const loadAutoWordLyrics = async (
    song: AutoWordSong,
    api: NetEaseApi,
    signal: AbortSignal,
): Promise<AutoWordResult> => {
    const key = autoWordKey(song);
    const cached = readAutoWordCache(await get(key), song);
    aborted(signal);
    if (cached) return cached;
    const result = await fetchAutoWordLyrics(song, api, signal);
    aborted(signal);
    let committed = result;
    // IDB's atomic update keeps Clear's tombstone even if a provider request was already running.
    await update(key, (previous: unknown) => {
        aborted(signal);
        const blocked = readAutoWordCache(previous, song);
        if (blocked?.status === 'blocked') committed = blocked;
        return committed;
    });
    aborted(signal);
    return committed;
};
export const blockAutoWordLyrics = (song: Pick<AutoWordSong, '_serverId' | 'id'>) =>
    update(autoWordKey(song), () => ({ status: 'blocked' }));
export const resetAutoWordLyrics = (song: Pick<AutoWordSong, '_serverId' | 'id'>) =>
    update(autoWordKey(song), () => undefined);
export const updateAutoWordOffset = (song: AutoWordSong, offsetMs: number) => {
    if (!Number.isFinite(offsetMs) || Math.abs(offsetMs) > 600000)
        return Promise.reject(new Error('Invalid automatic word lyric offset.'));
    return update(autoWordKey(song), (previous: unknown) => {
        const cached = readAutoWordCache(previous, song);
        return cached?.status === 'success' ? { ...cached, offsetMs } : previous;
    });
};

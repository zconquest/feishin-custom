import type { PlayerContext } from '/@/renderer/features/player/context/player-context';

import { api } from '/@/renderer/api';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { usePlayerStoreBase } from '/@/renderer/store/player.store';
import { useTimestampStoreBase } from '/@/renderer/store/timestamp.store';
import { ServerType, SongListSort, SortOrder } from '/@/shared/types/domain-types';
import { Play } from '/@/shared/types/types';

export type PhoneRemoteRequest = {
    action: 'add' | 'move' | 'queue' | 'remove' | 'search';
    direction?: 'down' | 'up';
    id?: string;
    offset?: number;
    requestId: string;
    term?: string;
    timeoutMs?: number;
};

export class PhoneRemoteRequestError extends Error {}

const safeText = (text: string) => text.replace(/\p{Cc}/gu, ' ').slice(0, 300);
const pageOffset = (offset: unknown) => {
    if (offset === undefined) return 0;
    if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > 1000000)
        throw new PhoneRemoteRequestError('Choose a valid page.');
    return offset as number;
};

export const seekPhoneRemote = (direction: 'back15' | 'forward15') => {
    const player = usePlayerStoreBase.getState();
    const song = player.getCurrentSong();
    if (!song) return;
    if (direction === 'back15') {
        player.mediaSkipBackward(15);
        return;
    }
    // Song duration is milliseconds. The player timestamp and skip offset are seconds.
    const remaining = song.duration / 1000 - useTimestampStoreBase.getState().timestamp - 0.001;
    if (Number.isFinite(remaining) && remaining > 0)
        player.mediaSkipForward(Math.min(15, remaining));
};

export const handlePhoneRemoteRequest = async (
    request: PhoneRemoteRequest,
    player: PlayerContext,
    isActive: () => boolean,
    signal: AbortSignal,
): Promise<unknown> => {
    const assertActive = () => {
        if (signal.aborted || !isActive())
            throw new PhoneRemoteRequestError('The phone remote session ended.');
    };
    assertActive();
    if (request.action === 'queue') {
        const requestedOffset = pageOffset(request.offset);
        const queue = player.getQueue();
        const lastPage = Math.max(0, Math.floor((queue.length - 1) / 40) * 40);
        const offset = Math.min(requestedOffset, lastPage);
        const playback = usePlayerStoreBase.getState();
        const currentSong = playback.getCurrentSong();
        const elapsed = useTimestampStoreBase.getState().timestamp;
        const durationSeconds =
            currentSong && Number.isFinite(currentSong.duration) && currentSong.duration > 0
                ? currentSong.duration / 1000
                : null;
        return {
            items: queue.slice(offset, offset + 40).map((song) => ({
                artistName: safeText(song.artistName),
                current: song._uniqueId === currentSong?._uniqueId,
                id: song._uniqueId,
                name: safeText(song.name),
            })),
            nowPlaying: currentSong
                ? {
                      artistName: safeText(currentSong.artistName),
                      durationSeconds,
                      elapsedSeconds: Math.min(
                          Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0,
                          durationSeconds ?? Infinity,
                      ),
                      name: safeText(currentSong.name),
                      status: playback.player.status,
                  }
                : null,
            offset,
            total: queue.length,
        };
    }
    const server = useAuthStore.getState().currentServer;
    if (!server || server.type !== ServerType.NAVIDROME)
        throw new PhoneRemoteRequestError('Connect the laptop to Navidrome first.');
    if (request.action === 'search') {
        const offset = pageOffset(request.offset);
        if (typeof request.term !== 'string' || !request.term.trim() || request.term.length > 200)
            throw new PhoneRemoteRequestError('Enter a song or artist to search.');
        const response = await api.controller.getSongList({
            apiClientProps: { serverId: server.id, signal },
            query: {
                limit: 26,
                searchTerm: request.term.trim(),
                sortBy: SongListSort.NAME,
                sortOrder: SortOrder.ASC,
                startIndex: offset,
            },
        });
        assertActive();
        return {
            hasMore: response.items.length > 25,
            items: response.items.slice(0, 25).map((song) => ({
                artistName: safeText(song.artistName),
                id: song.id,
                name: safeText(song.name),
            })),
        };
    }
    if (typeof request.id !== 'string' || !request.id || request.id.length > 256)
        throw new PhoneRemoteRequestError('Choose a valid song.');
    if (request.action === 'add') {
        const song = await api.controller.getSongDetail({
            apiClientProps: { serverId: server.id, signal },
            query: { id: request.id },
        });
        assertActive();
        if (!song || song.id !== request.id || song._serverId !== server.id)
            throw new PhoneRemoteRequestError('That song is unavailable. Search again.');
        const position = player.getQueue().length ? Play.NEXT : Play.LAST;
        player.addToQueueByData([song], position, undefined, undefined, true);
        return { ok: true };
    }
    const queue = player.getQueue();
    const index = queue.findIndex((song) => song._uniqueId === request.id);
    if (index < 0)
        throw new PhoneRemoteRequestError('The queue changed. Refresh it and try again.');
    if (request.action === 'remove') {
        player.clearSelected([queue[index]]);
        return { ok: true };
    }
    if (request.action !== 'move' || !['down', 'up'].includes(request.direction ?? ''))
        throw new PhoneRemoteRequestError('Choose a valid queue action.');
    const adjacent = queue[index + (request.direction === 'up' ? -1 : 1)];
    if (adjacent)
        player.moveSelectedTo(
            [queue[index]],
            request.direction === 'up' ? 'top' : 'bottom',
            adjacent._uniqueId,
        );
    return { ok: true };
};

import type {
    NetEaseWordLyricsGetRequest,
    NetEaseWordLyricsSearchRequest,
} from '/@/shared/types/word-lyrics';

import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { join } from 'path';
import { pathToFileURL } from 'url';

import { getNetEaseWords, searchNetEaseWords } from './netease-provider';

export { getNetEaseWords, searchNetEaseWords } from './netease-provider';

const requests = new Map<WebContents, Map<string, AbortController>>();

export function registerNetEaseWordLyrics() {
    ipcMain.handle('word-lyrics-netease-search', (event, query: NetEaseWordLyricsSearchRequest) => {
        assertTrustedSender(event);
        return ownedRequest(event.sender, query?.requestId, (signal) =>
            searchNetEaseWords(query, signal),
        );
    });
    ipcMain.handle('word-lyrics-netease-get', (event, query: NetEaseWordLyricsGetRequest) => {
        assertTrustedSender(event);
        return ownedRequest(event.sender, query?.requestId, (signal) =>
            getNetEaseWords(query, signal),
        );
    });
    ipcMain.handle('word-lyrics-netease-cancel', (event, requestId: unknown) => {
        assertTrustedSender(event);
        if (typeof requestId === 'string') {
            requests.get(event.sender)?.get(requestId)?.abort();
        }
    });
    app.on('before-quit', () => {
        for (const pending of requests.values()) {
            for (const controller of pending.values()) {
                controller.abort();
            }
        }
    });
}

function assertTrustedSender(event: IpcMainInvokeEvent) {
    try {
        const expected =
            !app.isPackaged && process.env.ELECTRON_RENDERER_URL
                ? new URL(process.env.ELECTRON_RENDERER_URL)
                : pathToFileURL(join(app.getAppPath(), 'out/renderer/index.html'));
        const actual = new URL(event.senderFrame?.url ?? '');
        if (
            event.senderFrame !== event.sender.mainFrame ||
            actual.protocol !== expected.protocol ||
            actual.host !== expected.host ||
            actual.pathname !== expected.pathname
        ) {
            throw new Error('Untrusted frame');
        }
    } catch {
        throw new Error('NetEase lyric requests must come from the Feishin player.');
    }
}

async function ownedRequest<T>(
    owner: WebContents,
    requestId: unknown,
    operation: (signal: AbortSignal) => Promise<T>,
) {
    if (typeof requestId !== 'string' || !/^[\w-]{1,100}$/.test(requestId) || owner.isDestroyed()) {
        throw new Error('Invalid NetEase lyric request.');
    }
    let pending = requests.get(owner);
    if (!pending) {
        pending = new Map();
        requests.set(owner, pending);
    }
    if (pending.has(requestId) || pending.size >= 4) {
        throw new Error(
            'Another NetEase lookup is already running. Cancel it or wait for it to finish.',
        );
    }
    const controller = new AbortController();
    pending.set(requestId, controller);
    const destroyed = () => controller.abort();
    owner.once('destroyed', destroyed);
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
        return await operation(controller.signal);
    } finally {
        clearTimeout(timeout);
        owner.removeListener('destroyed', destroyed);
        pending.delete(requestId);
        if (!pending.size) {
            requests.delete(owner);
        }
    }
}

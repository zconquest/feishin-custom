import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import netease from './netease-provider.cjs';
import { createPhoneRemote } from './tv-remote.mjs';

const { getNetEaseWords, searchNetEaseWords } = netease;
const phoneRemote = createPhoneRemote();

const { values: options } = parseArgs({
    options: {
        interface: { default: 'Wi-Fi', type: 'string' },
        'loopback-test': { type: 'boolean' },
        'navidrome-port': { default: '4533', type: 'string' },
        port: { default: '9180', type: 'string' },
        supervised: { type: 'boolean' },
    },
});
const port = Number(options.port);
const navidromePort = Number(options['navidrome-port']);
for (const value of [port, navidromePort]) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('Invalid port');
}
if (port === navidromePort) throw new Error('Feishin TV and Navidrome need separate ports');

if (options.supervised) {
    const launcherPid = process.ppid;
    // Task Scheduler can stop PowerShell without terminating its Node child.
    setInterval(() => {
        try {
            process.kill(launcherPid, 0);
        } catch (error) {
            if (error.code === 'ESRCH') process.exit(0);
        }
    }, 1_000).unref();
}

const root = fileURLToPath(new URL('./web/', import.meta.url));
const contentTypes = new Map([
    ['.css', 'text/css; charset=utf-8'],
    ['.gif', 'image/gif'],
    ['.gz', 'application/gzip'],
    ['.html', 'text/html; charset=utf-8'],
    ['.ico', 'image/x-icon'],
    ['.jpg', 'image/jpeg'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.png', 'image/png'],
    ['.svg', 'image/svg+xml'],
    ['.ttf', 'font/ttf'],
    ['.webmanifest', 'application/manifest+json'],
    ['.webp', 'image/webp'],
    ['.wasm', 'application/wasm'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2'],
]);
const proxyRequestHeaders = [
    'accept',
    'accept-encoding',
    'authorization',
    'content-length',
    'content-type',
    'if-modified-since',
    'if-none-match',
    'if-range',
    'range',
    'x-nd-authorization',
];
const proxyResponseHeaders = [
    'accept-ranges',
    'content-disposition',
    'content-encoding',
    'content-length',
    'content-range',
    'content-type',
    'etag',
    'last-modified',
    'retry-after',
    'www-authenticate',
    'x-nd-authorization',
    'x-total-count',
];
const lyricOperations = new Map([
    ['/tv-api/netease/search', searchNetEaseWords],
    ['/tv-api/netease/words', getNetEaseWords],
]);

const tvPlaybackDefaults = `
window.FS_PLAYBACK_WEB_AUDIO = 'false';
window.FS_PLAYBACK_AUDIO_FADE_ON_STATUS_CHANGE = 'false';
window.FS_PLAYBACK_TRANSCODE_ENABLED = 'true';
window.FS_PLAYBACK_TRANSCODE_FORMAT = 'mp3';
window.FS_PLAYBACK_TRANSCODE_BITRATE = '320';
(function () {
    try {
        var revision = 'feishin-tv:playback-compatibility-1';
        if (localStorage.getItem(revision)) return;
        var key = 'store_settings_playback';
        var saved = localStorage.getItem(key);
        if (saved) {
            var playback = JSON.parse(saved);
            if (playback && typeof playback === 'object' && !Array.isArray(playback)) {
                playback.webAudio = false;
                playback.audioFadeOnStatusChange = false;
                playback.transcode = { enabled: true, format: 'mp3', bitrate: 320 };
                localStorage.setItem(key, JSON.stringify(playback));
            }
        }
        localStorage.setItem(revision, '1');
    } catch (_) { /* Browser storage can be unavailable in private mode. */ }
})();
`;

function loopbackOrWifi() {
    if (options['loopback-test']) return { address: '127.0.0.1', netmask: '255.255.255.255' };
    return networkInterfaces()[options.interface]?.find(
        (entry) =>
            entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.'),
    );
}

function ipv4Bits(address) {
    return address.split('.').reduce((bits, octet) => (bits << 8) | Number(octet), 0);
}

function json(response, status, body) {
    response.writeHead(status, {
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
    });
    response.end(JSON.stringify(body));
}

function selectHeaders(headers, allowed) {
    return Object.fromEntries(
        allowed.filter((name) => headers[name] != null).map((name) => [name, headers[name]]),
    );
}

function proxyNavidrome(req, res, url) {
    const path = url.pathname.slice('/navidrome'.length);
    if (
        !/^\/(?:auth\/login$|(?:api|rest)\/[A-Za-z0-9._~%/\-]+$)/.test(path) ||
        /%(?:00|25|2e|2f|5c)/i.test(path)
    ) {
        return json(res, 404, { error: 'Unknown Navidrome route' });
    }
    const upstream = httpRequest(
        {
            headers: selectHeaders(req.headers, proxyRequestHeaders),
            hostname: '127.0.0.1',
            method: req.method,
            path: path + url.search,
            port: navidromePort,
            timeout: 90_000,
        },
        (navidrome) => {
            if (
                navidrome.statusCode >= 300 &&
                navidrome.statusCode < 400 &&
                navidrome.statusCode !== 304
            ) {
                navidrome.resume();
                return json(res, 502, { error: 'Unexpected Navidrome redirect' });
            }
            res.writeHead(navidrome.statusCode, {
                ...selectHeaders(navidrome.headers, proxyResponseHeaders),
                'cache-control': 'private, no-store',
            });
            void pipeline(navidrome, res).catch(() => {});
        },
    );
    upstream.on('timeout', () => upstream.destroy(new Error('Navidrome timed out')));
    upstream.on('error', () => {
        if (res.headersSent) res.destroy();
        else json(res, 502, { error: 'Navidrome is unavailable' });
    });
    req.on('error', () => upstream.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
}

let pendingNetEase = 0;
async function serveNetEase(req, res, path) {
    const method = lyricOperations.get(path);
    if (!method) return json(res, 404, { error: 'Unknown lyric route' });
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST for lyric lookup' });
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return json(res, 415, { error: 'Expected a JSON request' });
    }
    if (pendingNetEase >= 4) return json(res, 429, { error: 'Too many lyric requests' });
    pendingNetEase++;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
        const chunks = [];
        let size = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            size += chunk.length;
            if (size > 4096) {
                req.resume();
                return json(res, 413, { error: 'Lyric request is too large' });
            }
            chunks.push(chunk);
        }
        let query;
        try {
            query = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (!query || typeof query !== 'object' || Array.isArray(query)) throw new Error();
            if (method === searchNetEaseWords) {
                if (
                    typeof query.title !== 'string' ||
                    !query.title.trim() ||
                    query.title.length > 200 ||
                    typeof query.artist !== 'string' ||
                    query.artist.length > 200
                )
                    throw new Error();
                query = { artist: query.artist, title: query.title };
            } else {
                if (
                    typeof query.id !== 'string' ||
                    !/^[1-9]\d{0,15}$/.test(query.id) ||
                    !Number.isSafeInteger(Number(query.id))
                )
                    throw new Error();
                query = { id: query.id };
            }
        } catch {
            return json(res, 400, { error: 'Invalid lyric request' });
        }
        const result = await method({ ...query, requestId: 'feishin-tv' }, controller.signal);
        return json(res, 200, result);
    } catch (error) {
        if (!res.destroyed)
            json(res, 502, { error: error.message || 'NetEase lookup unavailable' });
    } finally {
        pendingNetEase--;
        clearTimeout(timeout);
        res.off('close', abort);
    }
}

async function serveStatic(req, res, path, origin) {
    if (req.method !== 'GET' && req.method !== 'HEAD')
        return json(res, 405, { error: 'Use GET or HEAD' });
    if (path === '/settings.js') {
        const body =
            `window.SERVER_URL = ${JSON.stringify(`${origin}/navidrome`)};\n` +
            'window.SERVER_NAME = "Navidrome"; window.SERVER_TYPE = "navidrome"; window.SERVER_LOCK = true;\n' +
            'window.ANALYTICS_DISABLED = true; window.FS_LYRICS_FETCH = "true"; window.FEISHIN_TV_WORD_LYRICS = true;\n' +
            tvPlaybackDefaults;
        res.writeHead(200, {
            'cache-control': 'no-store',
            'content-type': contentTypes.get('.js'),
        });
        return res.end(req.method === 'HEAD' ? undefined : body);
    }

    const webPath = path === '/' ? '/index.html' : path === '/remote' ? '/remote.html' : path;
    const remoteFile = path === '/remote' || path === '/remote.js';
    const asset = /^\/assets\/(?:[\w.-]+\/)*[\w.-]+$/.test(webPath);
    const extension = extname(webPath);
    if (
        (webPath !== '/index.html' && !asset && !remoteFile) ||
        !contentTypes.has(extension) ||
        webPath.split('/').some((part) => part.startsWith('.'))
    ) {
        return json(res, 404, { error: 'File not found' });
    }
    const filename = join(root, webPath.slice(1));
    const metadata = await stat(filename).catch(() => null);
    if (!metadata?.isFile()) return json(res, 404, { error: 'File not found' });
    const immutable = /-[\w-]{8,}\.[\w.]+$/.test(webPath);
    res.writeHead(200, {
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'content-length': metadata.size,
        'content-type': contentTypes.get(extension),
    });
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(filename), res);
}

// Windows can start the user task before the Wi-Fi interface has an address.
let network;
for (let attempt = 0; !network && attempt < 30; attempt++) {
    network = loopbackOrWifi();
    if (!network) await new Promise((resolve) => setTimeout(resolve, 2_000));
}
if (!network) throw new Error(`No IPv4 address on ${options.interface}`);
await stat(join(root, 'index.html'));

const host = port === 80 ? network.address : `${network.address}:${port}`;
const origin = `http://${host}`;
const mask = ipv4Bits(network.netmask);
const subnet = ipv4Bits(network.address) & mask;
const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (req, res) => {
    void (async () => {
        res.setHeader('x-content-type-options', 'nosniff');
        res.setHeader('x-frame-options', 'DENY');
        res.setHeader('referrer-policy', 'no-referrer');
        if (req.headers.host !== host || (ipv4Bits(req.socket.remoteAddress) & mask) !== subnet) {
            return json(res, 403, {
                error: 'Feishin TV is available on the local Wi-Fi address only',
            });
        }
        if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
            return json(res, 400, { error: 'Invalid request path' });
        }
        const url = new URL(req.url, origin);
        if (url.pathname.startsWith('/navidrome/') || url.pathname.startsWith('/tv-api/')) {
            if (
                (req.headers.origin != null && req.headers.origin !== origin) ||
                ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])
            ) {
                return json(res, 403, { error: 'Requests must come from the Feishin TV page' });
            }
            if (url.pathname.startsWith('/tv-api/remote/')) {
                return phoneRemote.handle(req, res, url.pathname);
            }
            if (url.pathname.startsWith('/tv-api/')) return serveNetEase(req, res, url.pathname);
            if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
                return json(res, 405, { error: 'Unsupported Navidrome method' });
            }
            return proxyNavidrome(req, res, url);
        }
        return serveStatic(req, res, url.pathname, origin);
    })().catch(() => {
        if (res.headersSent) res.destroy();
        else json(res, 500, { error: 'Feishin TV could not serve this request' });
    });
});
server.once('close', phoneRemote.close);
server.listen(port, network.address, () => console.log(`Feishin TV is listening on ${origin}/`));

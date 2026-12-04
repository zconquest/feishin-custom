import { randomBytes, randomInt, randomUUID } from 'node:crypto';

const HOST_TIMEOUT_MS = 60_000;
const CODE_TIMEOUT_MS = 5 * 60_000;
const POLL_TIMEOUT_MS = 15_000;
const COMMAND_TIMEOUT_MS = 10_000;
const MAX_SESSIONS = 32;
const MAX_QUEUED_COMMANDS = 20;
const RPC_TIMEOUT_MS = 12_000;
const MAX_PENDING_REQUESTS = 6;
const ALLOWED_COMMANDS = new Set(['previous', 'toggle', 'next', 'back15', 'forward15']);
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const REQUEST_PATTERN = /^[a-f0-9-]{36}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value, maxLength) =>
    typeof value === 'string' && value.length <= maxLength && !/[\u0000-\u001f]/.test(value);
const isId = (value) => isText(value, 200) && !!value.trim() && !/^https?:\/\//i.test(value);
const isOffset = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
const isPlaybackTime = (value) => Number.isFinite(value) && value >= 0 && value <= 1_000_000;

function parseNowPlaying(value) {
    if (value === null) return null;
    if (
        !isRecord(value) ||
        !isText(value.name, 500) ||
        !isText(value.artistName, 500) ||
        !isPlaybackTime(value.elapsedSeconds) ||
        (value.durationSeconds !== null && !isPlaybackTime(value.durationSeconds)) ||
        !['playing', 'paused', 'stopped'].includes(value.status)
    )
        return undefined;
    return {
        artistName: value.artistName,
        durationSeconds: value.durationSeconds,
        elapsedSeconds: Math.min(value.elapsedSeconds, value.durationSeconds ?? Infinity),
        name: value.name,
        status: value.status,
    };
}

function parseAction(query) {
    switch (query.action) {
        case 'queue':
            return isOffset(query.offset) ? { action: 'queue', offset: query.offset } : null;
        case 'search':
            return isText(query.term, 160) && !!query.term.trim() && isOffset(query.offset)
                ? { action: 'search', term: query.term.trim(), offset: query.offset }
                : null;
        case 'add':
        case 'remove':
            return isId(query.id) ? { action: query.action, id: query.id } : null;
        case 'move':
            return isId(query.id) && ['up', 'down'].includes(query.direction)
                ? { action: 'move', id: query.id, direction: query.direction }
                : null;
        default:
            return null;
    }
}

function parseReply(action, data) {
    if (!isRecord(data)) return null;
    if (action !== 'queue' && action !== 'search') return {};
    const limit = action === 'queue' ? 40 : 25;
    if (
        !Array.isArray(data.items) ||
        data.items.length > limit ||
        !data.items.every(
            (item) =>
                isRecord(item) &&
                isId(item.id) &&
                isText(item.name, 500) &&
                isText(item.artistName, 500) &&
                (action !== 'queue' || typeof item.current === 'boolean'),
        )
    )
        return null;
    const items = data.items.map((item) => ({
        id: item.id,
        name: item.name,
        artistName: item.artistName,
        ...(action === 'queue' && { current: item.current }),
    }));
    if (action === 'queue') {
        return isOffset(data.total) && isOffset(data.offset)
            ? {
                  items,
                  total: data.total,
                  offset: data.offset,
                  nowPlaying: parseNowPlaying(data.nowPlaying),
              }
            : null;
    }
    return typeof data.hasMore === 'boolean' ? { items, hasMore: data.hasMore } : null;
}

function sendJson(response, status, body) {
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(status, {
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
    });
    response.end(JSON.stringify(body));
}

async function readBody(request, response, maxBytes) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
            request.resume();
            sendJson(response, 413, { error: 'Remote request is too large' });
            return null;
        }
        chunks.push(chunk);
    }
    try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        return value;
    } catch {
        sendJson(response, 400, { error: 'Expected a JSON object' });
        return null;
    }
}

/** Relay bounded player actions between an explicitly paired browser tab and phone. */
export function createPhoneRemote() {
    const sessions = new Map();
    const controllers = new Map();
    const codes = new Map();
    const requestRates = new Map();

    function finishPoll(session, status = 200, error) {
        const poll = session.poll;
        if (!poll) return;
        session.poll = null;
        clearTimeout(poll.timeout);
        poll.response.off('close', poll.onClose);
        if (status !== 200) {
            sendJson(poll.response, status, { error });
            return;
        }
        if (poll.response.destroyed) return;
        const now = Date.now();
        const commands = session.commands
            .filter((entry) => now - entry.createdAt < COMMAND_TIMEOUT_MS)
            .map((entry) => entry.command);
        session.commands = [];
        const requests = [];
        for (const [requestId, pending] of session.requests) {
            if (!pending.dispatched) {
                const timeoutMs = pending.expiresAt - now;
                if (timeoutMs <= 0) {
                    finishRequest(session, requestId, 504, {
                        error: 'The laptop did not answer. Keep Feishin open and try again.',
                    });
                    continue;
                }
                requests.push({ ...pending.payload, timeoutMs });
                pending.dispatched = true;
            }
        }
        sendJson(poll.response, 200, { commands, paired: !!session.controllerToken, requests });
    }

    function finishRequest(session, requestId, status, body) {
        const pending = session.requests.get(requestId);
        if (!pending) return;
        session.requests.delete(requestId);
        clearTimeout(pending.timeout);
        pending.response.off('close', pending.onClose);
        sendJson(pending.response, status, body);
    }

    function removeSession(session) {
        sessions.delete(session.hostToken);
        if (session.code) codes.delete(session.code);
        if (session.controllerToken) controllers.delete(session.controllerToken);
        finishPoll(session, 401, 'The laptop remote session ended');
        for (const requestId of session.requests.keys()) {
            finishRequest(session, requestId, 401, { error: 'The laptop remote session ended' });
        }
    }

    function prune() {
        const now = Date.now();
        for (const session of sessions.values()) {
            if (now - session.lastSeen > HOST_TIMEOUT_MS) {
                removeSession(session);
            } else if (session.code && now >= session.codeExpiresAt) {
                codes.delete(session.code);
                session.code = null;
            }
        }
        for (const [key, rate] of requestRates) {
            if (now >= rate.expiresAt) requestRates.delete(key);
        }
    }

    const cleanup = setInterval(prune, 15_000);
    cleanup.unref();

    function allowRequest(key, limit) {
        const now = Date.now();
        let rate = requestRates.get(key);
        if (!rate || now >= rate.expiresAt) {
            if (!rate && requestRates.size >= 128) return false;
            rate = { count: 0, expiresAt: now + 60_000 };
            requestRates.set(key, rate);
        }
        rate.count++;
        return rate.count <= limit;
    }

    function sessionByToken(token, controller = false) {
        if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
        const session = controller ? controllers.get(token) : sessions.get(token);
        return session ?? null;
    }

    async function handle(request, response, path) {
        if (request.method !== 'POST') {
            return sendJson(response, 405, { error: 'Use POST for remote controls' });
        }
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
            return sendJson(response, 415, { error: 'Expected a JSON request' });
        }
        const operation = path.slice('/tv-api/remote/'.length);
        if (
            ![
                'create',
                'listen',
                'disconnect',
                'pair',
                'command',
                'status',
                'request',
                'reply',
            ].includes(operation)
        ) {
            return sendJson(response, 404, { error: 'Unknown remote route' });
        }
        prune();
        const query = await readBody(request, response, operation === 'reply' ? 128 * 1024 : 1024);
        if (!query || response.destroyed) return;
        prune();

        if (operation === 'create') {
            if (
                !allowRequest(`create:${request.socket.remoteAddress}`, 10) ||
                sessions.size >= MAX_SESSIONS
            ) {
                return sendJson(response, 429, {
                    error: 'Too many pairing sessions. Try again in a minute.',
                });
            }
            let code;
            do {
                code = String(randomInt(100_000_000)).padStart(8, '0');
            } while (codes.has(code));
            const hostToken = randomBytes(32).toString('hex');
            const session = {
                hostToken,
                code,
                codeExpiresAt: Date.now() + CODE_TIMEOUT_MS,
                controllerToken: null,
                lastSeen: Date.now(),
                commands: [],
                requests: new Map(),
                poll: null,
            };
            sessions.set(hostToken, session);
            codes.set(code, session);
            return sendJson(response, 200, { hostToken, code });
        }

        if (operation === 'pair') {
            if (!allowRequest(`pair:${request.socket.remoteAddress}`, 10)) {
                return sendJson(response, 429, {
                    error: 'Too many pairing attempts. Try again in a minute.',
                });
            }
            const session =
                typeof query.code === 'string' && /^\d{8}$/.test(query.code)
                    ? codes.get(query.code)
                    : null;
            if (!session)
                return sendJson(response, 404, { error: 'The pairing code is invalid or expired' });
            codes.delete(session.code);
            session.code = null;
            session.controllerToken = randomBytes(32).toString('hex');
            controllers.set(session.controllerToken, session);
            finishPoll(session);
            return sendJson(response, 200, { controllerToken: session.controllerToken });
        }

        const isController = ['command', 'status', 'request'].includes(operation);
        const session = sessionByToken(
            isController ? query.controllerToken : query.hostToken,
            isController,
        );
        if (!session)
            return sendJson(response, 401, {
                error: 'The laptop remote session ended. Pair again.',
            });

        if (operation === 'status') return sendJson(response, 200, { ok: true });
        if (operation === 'request') {
            const payload = parseAction(query);
            if (!payload) return sendJson(response, 400, { error: 'Invalid player request' });
            if (
                session.requests.size >= MAX_PENDING_REQUESTS ||
                !allowRequest(`request:${session.hostToken}`, 120)
            ) {
                return sendJson(response, 429, {
                    error: 'Too many player requests. Wait a moment.',
                });
            }
            const requestId = randomUUID();
            const onClose = () =>
                finishRequest(session, requestId, 499, { error: 'Request cancelled' });
            session.requests.set(requestId, {
                payload: { requestId, ...payload },
                dispatched: false,
                expiresAt: Date.now() + RPC_TIMEOUT_MS,
                response,
                onClose,
                timeout: setTimeout(
                    () =>
                        finishRequest(session, requestId, 504, {
                            error: 'The laptop did not answer. Keep Feishin open and try again.',
                        }),
                    RPC_TIMEOUT_MS,
                ),
            });
            response.once('close', onClose);
            finishPoll(session);
            return;
        }
        if (operation === 'command') {
            if (!ALLOWED_COMMANDS.has(query.command)) {
                return sendJson(response, 400, { error: 'Unknown playback command' });
            }
            if (
                !allowRequest(`command:${session.hostToken}`, 120) ||
                session.commands.length >= MAX_QUEUED_COMMANDS
            ) {
                return sendJson(response, 429, {
                    error: 'Too many playback commands. Wait a moment.',
                });
            }
            session.commands.push({ command: query.command, createdAt: Date.now() });
            finishPoll(session);
            return sendJson(response, 200, { ok: true });
        }

        session.lastSeen = Date.now();
        if (operation === 'reply') {
            const pending =
                typeof query.requestId === 'string' && REQUEST_PATTERN.test(query.requestId)
                    ? session.requests.get(query.requestId)
                    : null;
            if (!pending) return sendJson(response, 404, { error: 'The player request expired' });
            if (Object.hasOwn(query, 'error')) {
                if (!isText(query.error, 500) || !query.error.trim()) {
                    return sendJson(response, 400, { error: 'Invalid player error' });
                }
                finishRequest(session, query.requestId, 422, { error: query.error });
            } else {
                const data = parseReply(pending.payload.action, query.data);
                if (!data) return sendJson(response, 400, { error: 'Invalid player reply' });
                finishRequest(session, query.requestId, 200, { data });
            }
            return sendJson(response, 200, { ok: true });
        }
        if (operation === 'disconnect') {
            removeSession(session);
            return sendJson(response, 200, { ok: true });
        }
        if (session.poll) {
            return sendJson(response, 409, {
                error: 'The laptop is already listening for remote controls',
            });
        }
        const onClose = () => {
            if (session.poll?.response !== response) return;
            clearTimeout(session.poll.timeout);
            session.poll = null;
        };
        session.poll = {
            response,
            onClose,
            timeout: setTimeout(() => finishPoll(session), POLL_TIMEOUT_MS),
        };
        response.once('close', onClose);
        if (
            session.commands.length ||
            [...session.requests.values()].some((entry) => !entry.dispatched)
        ) {
            finishPoll(session);
        }
    }

    function close() {
        clearInterval(cleanup);
        for (const session of sessions.values()) removeSession(session);
        requestRates.clear();
    }

    return { handle, close };
}

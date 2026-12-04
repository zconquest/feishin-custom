'use strict';

const storageKey = 'feishin-tv-controller';
const form = document.getElementById('pair-form');
const instructions = document.getElementById('pair-instructions');
const code = document.getElementById('pair-code');
const pairButton = form.querySelector('button');
const controls = document.getElementById('controls');
const seekControls = document.getElementById('seek-controls');
const status = document.getElementById('status');
const nowPlayingSection = document.getElementById('now-playing');
const nowPlayingTitle = document.getElementById('now-playing-title');
const nowPlayingArtist = document.getElementById('now-playing-artist');
const nowPlayingStatus = document.getElementById('now-playing-status');
const playbackProgress = document.getElementById('playback-progress');
const playbackTime = document.getElementById('playback-time');
const elapsedTime = document.getElementById('elapsed-time');
const totalTime = document.getElementById('total-time');
const commandButtons = Array.from(document.querySelectorAll('button[data-command]'));
const queueSection = document.getElementById('queue-section');
const queueStatus = document.getElementById('queue-status');
const queueItems = document.getElementById('queue-items');
const queuePages = document.getElementById('queue-pages');
const queuePrevious = document.getElementById('queue-previous');
const queueNext = document.getElementById('queue-next');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('song-search');
const searchStatus = document.getElementById('search-status');
const searchResults = document.getElementById('search-results');
const moreResults = document.getElementById('more-results');
const queuePageSize = 40;
const searchPageSize = 25;
const queueRefreshMs = 2000;

let controllerToken = readToken();
let sending = false;
let checking = false;
let queueOffset = 0;
let queueSnapshot = '';
let queueVersion = 0;
let queueLoading = false;
let queueEditing = false;
let queuedQueueOffset = null;
let searchTerm = '';
let searchOffset = 0;
let searchLoading = false;

function readToken() {
    try {
        return sessionStorage.getItem(storageKey);
    } catch {
        return null;
    }
}

function setToken(token) {
    controllerToken = token;
    try {
        if (token) sessionStorage.setItem(storageKey, token);
        else sessionStorage.removeItem(storageKey);
    } catch {
        // The current tab can still control playback when browser storage is unavailable.
    }
    form.hidden = Boolean(token);
    instructions.hidden = Boolean(token);
    controls.hidden = !token;
    seekControls.hidden = !token;
    nowPlayingSection.hidden = !token;
    queueSection.hidden = !token;
    if (!token) {
        ++queueVersion;
        queueOffset = 0;
        queuedQueueOffset = null;
        queueSnapshot = '';
        queueItems.textContent = '';
        queuePages.hidden = true;
        queueStatus.textContent = 'Loading queue…';
        showNowPlaying(undefined);
        searchResults.textContent = '';
        searchResults.hidden = true;
        searchStatus.hidden = true;
        searchInput.value = '';
        moreResults.hidden = true;
        searchTerm = '';
        searchOffset = 0;
    }
}

function formatTime(seconds) {
    const wholeSeconds = Math.floor(seconds);
    const hours = Math.floor(wholeSeconds / 3600);
    const minutes = Math.floor(wholeSeconds / 60) % 60;
    const remainder = String(wholeSeconds % 60).padStart(2, '0');
    return hours
        ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}`
        : `${minutes}:${remainder}`;
}

function showNowPlaying(track) {
    const title = track
        ? track.name
        : track === null
          ? 'Nothing playing'
          : 'Waiting for the laptop…';
    if (nowPlayingTitle.textContent !== title) nowPlayingTitle.textContent = title;
    nowPlayingArtist.textContent = (track && track.artistName) || '';
    nowPlayingArtist.hidden = !nowPlayingArtist.textContent;
    const state =
        track &&
        (track.status === 'paused' ? 'Paused' : track.status === 'stopped' ? 'Stopped' : '');
    nowPlayingStatus.textContent = state || '';
    nowPlayingStatus.hidden = !state;
    playbackTime.hidden = !track;
    const duration = track && track.durationSeconds;
    playbackProgress.hidden = !duration;
    if (track) {
        elapsedTime.textContent = formatTime(track.elapsedSeconds);
        totalTime.textContent = duration ? formatTime(duration) : '';
        if (duration) {
            playbackProgress.max = duration;
            playbackProgress.value = track.elapsedSeconds;
        }
    }
}

function showStatus(message) {
    if (status.textContent !== message) status.textContent = message;
}

async function post(action, body, waitMs = 8000) {
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), waitMs);
    try {
        const response = await fetch(`/tv-api/remote/${action}`, {
            body: JSON.stringify(body),
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            method: 'POST',
            signal: request.signal,
        });
        return { body: await response.json().catch(() => null), status: response.status };
    } finally {
        clearTimeout(timeout);
    }
}

async function queueRequest(action, values, token) {
    const result = await post('request', { controllerToken: token, action, ...values }, 15000);
    if (controllerToken !== token) return null;
    if (result.status === 401) {
        endPairing();
        return null;
    }
    if (result.status === 504)
        throw new Error('Laptop did not respond. Check that the Feishin tab is open.');
    if (result.status !== 200 || !result.body || !result.body.data) {
        throw new Error((result.body && result.body.error) || 'Queue request failed. Try again.');
    }
    return result.body.data;
}

function songRow(song) {
    const row = document.createElement('li');
    row.className = 'song-row';
    const info = document.createElement('div');
    info.className = 'song-info';
    const title = document.createElement('div');
    title.className = 'song-title';
    title.textContent = song.name;
    const artist = document.createElement('div');
    artist.className = 'song-artist';
    artist.textContent = song.current
        ? [song.artistName, 'Current track'].filter(Boolean).join(' · ')
        : song.artistName;
    if (song.current) row.setAttribute('aria-current', 'true');
    info.append(title, artist);
    row.append(info);
    return row;
}

function actionButton(label, name, action, values, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.disabled = disabled;
    button.setAttribute('aria-label', name);
    button.addEventListener('click', () => void editQueue(action, values));
    return button;
}

function showQueue(data) {
    queueOffset = data.offset;
    showNowPlaying(data.nowPlaying);
    const key = JSON.stringify([data.items, data.offset, data.total]);
    if (queueSnapshot !== key) {
        queueSnapshot = key;
        queueItems.textContent = '';
        data.items.forEach((song, index) => {
            const row = songRow(song);
            const position = data.offset + index;
            row.append(
                actionButton(
                    '↑',
                    `Move ${song.name} up`,
                    'move',
                    { id: song.id, direction: 'up' },
                    position === 0,
                ),
                actionButton(
                    '↓',
                    `Move ${song.name} down`,
                    'move',
                    { id: song.id, direction: 'down' },
                    position + 1 >= data.total,
                ),
                actionButton('×', `Remove ${song.name} from queue`, 'remove', { id: song.id }),
            );
            queueItems.append(row);
        });
    }
    queuePages.hidden = data.total <= queuePageSize;
    queuePrevious.disabled = data.offset === 0;
    queueNext.disabled = data.offset + data.items.length >= data.total;
    const message = !data.total
        ? 'The queue is empty.'
        : data.total > queuePageSize
          ? `${data.offset + 1}–${data.offset + data.items.length} of ${data.total} songs`
          : `${data.total} ${data.total === 1 ? 'song' : 'songs'}`;
    if (queueStatus.textContent !== message) queueStatus.textContent = message;
}

async function loadQueue(offset = queueOffset, reportError = false) {
    const token = controllerToken;
    if (!token) return;
    if (queueEditing || queueLoading) {
        if (reportError) queuedQueueOffset = offset;
        return;
    }
    queuedQueueOffset = null;
    queueLoading = true;
    const version = ++queueVersion;
    try {
        const data = await queueRequest('queue', { offset }, token);
        if (data && version === queueVersion) showQueue(data);
    } catch (error) {
        if (token === controllerToken && version === queueVersion) {
            queueStatus.textContent =
                queueSnapshot && !reportError
                    ? 'Showing the last known queue. Retrying…'
                    : error.message;
        }
    } finally {
        queueLoading = false;
        if (controllerToken && !queueEditing) {
            if (queuedQueueOffset !== null) void loadQueue(queuedQueueOffset, true);
            else if (version !== queueVersion) void loadQueue();
        }
    }
}

async function editQueue(action, values) {
    const token = controllerToken;
    if (!token || queueEditing) return;
    queueEditing = true;
    ++queueVersion;
    queueStatus.textContent = 'Updating queue…';
    let success = false;
    try {
        success = Boolean(await queueRequest(action, values, token));
    } catch (error) {
        if (token === controllerToken) queueStatus.textContent = error.message;
    } finally {
        queueEditing = false;
        if (queuedQueueOffset !== null || success)
            void loadQueue(queuedQueueOffset ?? queueOffset, true);
    }
}

async function listSearch(term, offset) {
    const token = controllerToken;
    if (!token || searchLoading || !term) return;
    searchLoading = true;
    searchForm.querySelector('button').disabled = true;
    moreResults.disabled = true;
    searchStatus.hidden = false;
    searchStatus.textContent = 'Searching…';
    try {
        const data = await queueRequest('search', { term, offset }, token);
        if (!data) return;
        searchOffset = offset;
        searchTerm = term;
        if (offset === 0) searchResults.textContent = '';
        data.items.forEach((song) => {
            const row = songRow(song);
            row.append(actionButton('Add next', `Add ${song.name} next`, 'add', { id: song.id }));
            searchResults.append(row);
        });
        searchResults.hidden = !searchResults.children.length;
        moreResults.hidden = !data.hasMore;
        searchStatus.hidden = Boolean(searchResults.children.length);
        searchStatus.textContent = 'No songs found.';
    } catch (error) {
        if (token === controllerToken) searchStatus.textContent = error.message;
    } finally {
        searchLoading = false;
        searchForm.querySelector('button').disabled = false;
        moreResults.disabled = false;
    }
}

function endPairing() {
    setToken(null);
    showStatus('Pairing ended. Get a new code on the laptop.');
}

async function checkConnection() {
    if (!controllerToken || document.hidden || sending || checking) return;
    checking = true;
    const token = controllerToken;
    try {
        const result = await post('status', { controllerToken: token });
        if (token !== controllerToken || sending) return;
        if (result.status === 401 || result.status === 404) endPairing();
        else if (result.body && result.body.ok) showStatus('Connected');
    } catch {
        if (token === controllerToken && !sending) showStatus('Trying to reconnect…');
    } finally {
        checking = false;
    }
}

async function pair(event) {
    event.preventDefault();
    if (pairButton.disabled || !/^[0-9]{8}$/.test(code.value.trim())) return;
    pairButton.disabled = true;
    showStatus('Pairing…');
    try {
        const result = await post('pair', { code: code.value.trim() });
        if (result.body && typeof result.body.controllerToken === 'string') {
            code.value = '';
            setToken(result.body.controllerToken);
            showStatus('Connected');
            commandButtons[1].focus();
            void loadQueue();
        } else if (result.status === 429) {
            showStatus('Too many attempts. Wait a minute and try again.');
        } else if (result.status === 404 || result.status === 409) {
            showStatus('That code has expired or was used. Get a new one on the laptop.');
        } else {
            showStatus('Could not pair. Try again.');
        }
    } catch {
        showStatus('Could not reach Feishin. Check the Wi-Fi connection and try again.');
    } finally {
        pairButton.disabled = false;
    }
}

async function sendCommand(command) {
    if (!controllerToken || sending) return;
    sending = true;
    try {
        const result = await post('command', { command, controllerToken });
        if (result.status === 401 || result.status === 404) endPairing();
        else if (result.body && result.body.ok) {
            showStatus('Connected');
            void loadQueue();
        } else showStatus('Command could not be sent. Try again.');
    } catch {
        showStatus('Could not reach Feishin. Try again.');
    } finally {
        sending = false;
    }
}

setToken(controllerToken);
if (controllerToken) showStatus('Checking connection…');
form.addEventListener('submit', pair);
pairButton.disabled = false;
commandButtons.forEach((button) => {
    button.addEventListener('click', () => void sendCommand(button.dataset.command));
});
function refreshVisibleRemote() {
    if (!document.hidden) {
        void checkConnection();
        void loadQueue();
    }
}
document.addEventListener('visibilitychange', refreshVisibleRemote);
window.addEventListener('pageshow', (event) => {
    if (event.persisted) refreshVisibleRemote();
});
queuePrevious.addEventListener(
    'click',
    () => void loadQueue(Math.max(0, queueOffset - queuePageSize), true),
);
queueNext.addEventListener('click', () => void loadQueue(queueOffset + queuePageSize, true));
searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void listSearch(searchInput.value.trim(), 0);
});
moreResults.addEventListener(
    'click',
    () => void listSearch(searchTerm, searchOffset + searchPageSize),
);
setInterval(() => void checkConnection(), 15000);
setInterval(() => {
    if (!document.hidden) void loadQueue();
}, queueRefreshMs);
void checkConnection();
void loadQueue();

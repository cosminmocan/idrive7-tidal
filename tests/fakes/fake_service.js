'use strict';
/**
 * fake_service.js - a stand-in for the cmocan-tidal service on the control socket (docs/PROTOCOL.md, section 1),
 * for the app's tests (stream D). Canned data, no TIDAL, no player. Node 8.9.4 syntax.
 *
 *   const svc = await createFakeService({ socketPath, state });   // state: partial status state to start from
 *   svc.state            // the status state; tests change it to drive the app
 *   svc.requests         // every request received, in order
 *   svc.answer = (req) => answerObject | undefined   // optional override per request
 *   await svc.close();   // ends connections, removes the socket
 *
 * Contracts 5 (Q5) and 6, simple behaviour for the app's tests: `play`, `jump`, `playNext`, `playLast` and `radio` set svc.queue
 * ({ items, index }: the play order) and status.player (playing the item, favorite from svc.favorites); `queue` pages
 * it; `favorite` keeps svc.favorites['<kind>:<id>'] (without `on`: only read); `mode` sets svc.mode and status.player's shuffle
 * and repeat (no reordering); `lyrics` answers svc.lyrics[trackId] (TRACK: timed, LYRICS_PLAIN_ID: plain, else none);
 * `playlistAdd` keeps svc.playlists[uuid] = [track ids]; `prefs` keeps normalize. Items it does not know are made up as the contract says ("Track <id>").
 */
const net = require('net');
const fs = require('fs');

const MAX_LINE = 64 * 1024;
const P = require('./protocol');

const TRACK = { id: 17927864, title: 'One More Time', artists: ['Daft Punk'], album: { id: 17927863, title: 'Discovery' },
    coverId: '24f52ab0-e7d6-414d-a650-20a4c686aa57', duration: 320, streamReady: true, explicit: false, artistId: 8847 };
const ALBUM = { id: 17927863, title: 'Discovery', artists: ['Daft Punk'], coverId: TRACK.coverId, numberOfTracks: 14, artistId: 8847 };
const PLAYLIST = { uuid: '36ea71a8-445e-41a4-82ab-6628c581535d', title: 'Road trip', numberOfTracks: 42, coverId: null, own: true };
const SAVED = { uuid: '4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e', title: 'Of a friend', numberOfTracks: 7, coverId: null, own: false };
const VIDEO = { kind: 'video', id: 143792065, title: 'Around the World', artists: ['Daft Punk'], album: null,
    coverId: 'a1b2c3d4-0000-4000-8000-000000000001', duration: 175, streamReady: true, explicit: false };
const ARTIST = { id: 8847, name: 'Daft Punk', coverId: '3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10' };
const MIX = { id: '0123456789abcdef0123456789abcd', title: 'My Mix 1', subTitle: 'Daft Punk', coverId: null };
// contract 5: a track radio's other tracks, and the lyrics the fake knows
const RADIO = [17927865, 17927866, 17927870].map((id, i) => ({ id: id, title: ['Aerodynamic', 'Digital Love', 'Harder, Better, Faster, Stronger'][i], artists: ['Daft Punk'],
    album: { id: 17927863, title: 'Discovery' }, coverId: TRACK.coverId, duration: [212, 301, 224][i], streamReady: true, explicit: false }));
const LYRICS_PLAIN_ID = 17927865;
function defaultLyrics() {
    const l = {};
    l[TRACK.id] = { provider: 'FAKE', plain: 'One more time\nWe are gonna celebrate\nOh yeah, all right\nDon\'t stop dancing',
        lines: [{ ms: 0, text: '' }, { ms: 23730, text: 'One more time' }, { ms: 26100, text: 'We are gonna celebrate' }, { ms: 29400, text: 'Oh yeah, all right' }, { ms: 32800, text: 'Don\'t stop dancing' }] };
    l[LYRICS_PLAIN_ID] = { provider: 'FAKE', plain: 'Line one\nLine two', lines: null };
    return l;
}
// the smallest valid JPEG header bytes, base64: enough for a contract test, not a real picture
const COVER = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';

function defaultState() {
    return {
        login: 'logged-out', online: true, version: '0.0.0-fake', prefs: { quality: 'HIGH', videoHeight: 720, normalize: false, eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, loginPending: null, loginError: null,
        player: { state: 'idle', track: null, position: 0, duration: null, queueIndex: -1, queueLength: 0, quality: null, error: null, skipped: [] },
    };
}

/* ---------- contract 5 ---------- */
const itemKey = (kind, id) => (kind || 'track') + ':' + id;
/** the item as the contract's object: one the fake knows, else made up ("Track <id>") */
function itemOf(id, kind) {
    const known = [TRACK, VIDEO].concat(RADIO).filter((t) => t.id === id && (t.kind || 'track') === (kind || 'track'))[0];
    if (known) return known;
    const o = { id: id, title: (kind === 'video' ? 'Video ' : 'Track ') + id, artists: [], album: null, coverId: null, duration: 0, streamReady: true, explicit: false };
    if (kind === 'video') o.kind = 'video';
    return o;
}
/** status.player playing the queue's item at index */
function playAt(svc, index) {
    svc.queue.index = index;
    const it = svc.queue.items[index];
    svc.state.player = Object.assign({}, svc.state.player, { state: 'playing', track: it, position: 0, duration: it.duration || null, queueIndex: index,
        queueLength: svc.queue.items.length, quality: 'HIGH', error: null, favorite: !!svc.favorites[itemKey(it.kind, it.id)] });
}
function contract5(svc, r, ok) {
    const bad = (m) => ({ id: r.id, ok: false, error: 'bad-request', message: m });
    const q = svc.queue;
    switch (r.cmd) {
        case 'play':
            svc.queue = { items: r.tracks.map((id, i) => itemOf(id, r.kinds ? r.kinds[i] : 'track')), index: r.index };
            playAt(svc, r.index);
            return ok();
        case 'queue': {
            const off = r.offset || 0, lim = r.limit || 50;
            return ok({ total: q.items.length, index: q.items.length ? q.index : -1, offset: off, items: q.items.slice(off, off + lim) });
        }
        case 'jump':
            if (r.index >= q.items.length) return bad('past the queue\'s end');
            playAt(svc, r.index);
            return ok();
        case 'playNext': case 'playLast': {
            const it = itemOf(r.itemId, r.kind);
            if (!q.items.length) { svc.queue = { items: [it], index: 0 }; playAt(svc, 0); return ok({ queueLength: 1 }); }
            if (q.items.length >= 1000) return bad('the queue is full');
            q.items.splice(r.cmd === 'playLast' ? q.items.length : q.index + 1, 0, it);
            svc.state.player = Object.assign({}, svc.state.player, { queueLength: q.items.length });
            return ok({ queueLength: q.items.length });
        }
        case 'radio':
            svc.queue = { items: (r.trackId ? [itemOf(r.trackId, 'track')] : []).concat(RADIO.filter((t) => t.id !== r.trackId)), index: 0 };
            playAt(svc, 0);
            return ok({ queueLength: svc.queue.items.length });
        case 'favorite': {
            const k = itemKey(r.kind, r.itemId);
            if (r.on === undefined) return ok({ favorite: !!svc.favorites[k] });
            if (r.on) svc.favorites[k] = true; else delete svc.favorites[k];
            const t = svc.state.player.track;
            if (t && itemKey(t.kind, t.id) === k) svc.state.player = Object.assign({}, svc.state.player, { favorite: r.on });
            return ok({ favorite: r.on });
        }
        case 'mode':
            if (r.shuffle !== undefined) svc.mode.shuffle = r.shuffle;
            if (r.repeat !== undefined) svc.mode.repeat = r.repeat;
            svc.state.player = Object.assign({}, svc.state.player, { shuffle: svc.mode.shuffle, repeat: svc.mode.repeat });
            return ok({ shuffle: svc.mode.shuffle, repeat: svc.mode.repeat });
        case 'lyrics': {
            const l = svc.lyrics[r.trackId];
            return ok(l ? { lines: l.lines || null, plain: l.plain || null, provider: l.provider || null } : { lines: null, plain: null });
        }
        default: return undefined;
    }
}

/** contract 7: moods and genres: two pages of links, a page of two sections, their lists */
const PAGES = {
    '': ['pages', [{ page: 'aaaaaaaa', title: 'Moods' }, { page: 'bbbbbbbb', title: 'Genres' }]],
    aaaaaaaa: ['pages', [{ page: 'aaaaaaaa-11111111', title: 'Party' }, { page: 'aaaaaaaa-22222222', title: 'Relax' }]],
    bbbbbbbb: ['pages', []],
    'aaaaaaaa-11111111': ['pages', [{ page: 'aaaaaaaa-11111111-33333333', title: 'Party Playlists', of: 'playlists' }, { page: 'aaaaaaaa-11111111-44444444', title: 'Party Tracks', of: 'tracks' }]],
    'aaaaaaaa-22222222': ['playlists', [SAVED]], 'aaaaaaaa-11111111-33333333': ['playlists', [SAVED]], 'aaaaaaaa-11111111-44444444': ['tracks', [TRACK].concat(RADIO)],
};
function browse(r, ok) {
    const p = PAGES[r.page || ''];
    return p ? ok({ kind: p[0], total: p[1].length, items: p[1] }) : { id: r.id, ok: false, error: 'not-found', message: 'no such page' };
}

function cannedAnswer(svc, r) {
    const ok = (fields) => Object.assign({ id: r.id, ok: true }, fields || {});
    const items = (list) => ok({ total: list.length, items: list });
    const c5 = contract5(svc, r, ok);
    if (c5) return c5;
    switch (r.cmd) {
        case 'status': return ok({ state: svc.state });
        case 'login-start':
            svc.state.login = 'login-pending'; svc.state.loginError = null;
            svc.state.loginPending = { url: 'https://link.tidal.com/ABCDE', userCode: 'ABCDE', expiresAt: Date.now() + 300000 };
            return ok({ url: svc.state.loginPending.url, userCode: 'ABCDE', expiresIn: 300 });
        case 'login-cancel': if (svc.state.login === 'login-pending') { svc.state.login = 'logged-out'; svc.state.loginPending = null; } return ok();
        case 'logout': svc.state.login = 'logged-out'; svc.state.loginPending = null; return ok();
        case 'favorites': return Object.assign(items([({ albums: ALBUM, artists: ARTIST, videos: VIDEO })[r.kind] || TRACK]), r.order ? { order: r.order } : {});
        case 'playlists': return items(r.own ? [PLAYLIST] : [PLAYLIST, SAVED]);
        case 'playlistAdd': {
            const l = svc.playlists[r.uuid] = svc.playlists[r.uuid] || [], added = l.indexOf(r.trackId) < 0;
            if (added) l.push(r.trackId);
            return ok({ added: added });
        }
        case 'mixes': return items([MIX]);
        case 'search': return items([({ albums: ALBUM, artists: ARTIST, playlists: PLAYLIST, videos: VIDEO })[r.kind] || TRACK]);
        case 'playlist': case 'album': case 'mix': case 'artist': return items([TRACK]);
        case 'artistAlbums': return items([ALBUM]);
        case 'artistVideos': return items([VIDEO]);
        case 'folders': return ok({ total: svc.folders.length, items: svc.folders.slice(r.offset || 0, (r.offset || 0) + (r.limit || 50)) });
        case 'folder': return svc.folders.some((f) => f.id === r.folderId) ? items([PLAYLIST, SAVED]) : { id: r.id, ok: false, error: 'not-found' };
        case 'saved': return items([Object.assign({}, TRACK, { saved: true })]);
        case 'browse': return browse(r, ok);
        case 'similar': return items([r.kind === 'artist' ? ARTIST : ALBUM]);
        case 'cover': return ok({ mime: 'image/jpeg', data: COVER });
        case 'seek':
            if (svc.state.player.state === 'idle' || !svc.state.player.track) return { id: r.id, ok: false, error: 'bad-request', message: 'nothing is playing' };
            svc.state.player.position = r.position; return ok();
        case 'log': return ok(Object.assign({ lines: (svc.logLines || ['12:00:00 fake service']).slice(-(r.lines || 200)) }, svc.logStart ? { start: svc.logStart } : {}));
        case 'prefs':
            if (r.quality) svc.state.prefs.quality = r.quality;
            if (r.videoHeight) svc.state.prefs.videoHeight = r.videoHeight;
            if (typeof r.normalize === 'boolean') svc.state.prefs.normalize = r.normalize;
            if (typeof r.keepSongs === 'boolean') svc.state.prefs.keepSongs = r.keepSongs;
            if (r.eq !== undefined && svc.state.prefs.eq !== undefined) svc.state.prefs.eq = r.eq;
            // as the real one: only one that has the setting takes it
            if (typeof r.debugLog === 'boolean' && svc.state.prefs.debugLog !== undefined) svc.state.prefs.debugLog = r.debugLog;
            return ok({ prefs: svc.state.prefs });
        default: return ok();   // play, pause, resume, next, prev, stop, exit
    }
}

function createFakeService(opts) {
    const o = opts || {};
    const svc = { state: Object.assign(defaultState(), o.state || {}), requests: [], answer: null, conns: [],
        queue: { items: [], index: -1 }, favorites: {}, playlists: {}, folders: [], mode: { shuffle: false, repeat: 'off' }, lyrics: defaultLyrics() };
    try { fs.unlinkSync(o.socketPath); } catch (e) { /* none there */ }

    function handleLine(conn, line) {
        let r;
        try { r = JSON.parse(line); } catch (e) { r = undefined; }
        const id = r && typeof r === 'object' && Number.isInteger(r.id) && r.id > 0 ? r.id : null;
        const errs = P.validateRequest(r);
        let a;
        if (errs.length) a = { id: id, ok: false, error: 'bad-request', message: errs.join('; ') };
        else { svc.requests.push(r); a = (svc.answer && svc.answer(r)) || cannedAnswer(svc, r); }
        conn.write(JSON.stringify(a) + '\n');
    }

    const server = net.createServer((conn) => {
        svc.conns.push(conn);
        let buf = '';
        let dropping = false;
        conn.setEncoding('utf8');
        conn.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i); buf = buf.slice(i + 1);
                if (dropping) { dropping = false; continue; }   // the rest of an over-long line
                handleLine(conn, line);
            }
            if (buf.length > MAX_LINE) {
                buf = '';
                if (!dropping) { dropping = true; conn.write(JSON.stringify({ id: null, ok: false, error: 'bad-request', message: 'line too long' }) + '\n'); }
            }
        });
        conn.on('error', () => {});
        conn.on('close', () => { svc.conns = svc.conns.filter((c) => c !== conn); });
    });

    svc.close = () => new Promise((resolve) => {
        svc.conns.forEach((c) => c.destroy());
        server.close(() => { try { fs.unlinkSync(o.socketPath); } catch (e) { /* gone */ } resolve(); });
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(o.socketPath, () => resolve(svc));
    });
}

module.exports = { createFakeService: createFakeService, defaultState: defaultState, TRACK: TRACK, VIDEO: VIDEO, ALBUM: ALBUM, PLAYLIST: PLAYLIST, SAVED: SAVED, ARTIST: ARTIST, RADIO: RADIO, LYRICS_PLAIN_ID: LYRICS_PLAIN_ID };

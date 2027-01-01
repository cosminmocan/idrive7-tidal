'use strict';
/**
 * protocol.js - docs/PROTOCOL.md as code. Every fake and every real part is tested against these validators, so a
 * part that breaks the contract fails its own tests. Each validate* returns a list of problems ([] = valid).
 * Node 8.9.4 syntax.
 */

const COMMANDS = ['status', 'login-start', 'login-cancel', 'logout', 'favorites', 'playlists', 'playlist', 'album',
    'mixes', 'mix', 'search', 'artist', 'cover', 'play', 'pause', 'resume', 'next', 'prev', 'stop', 'seek', 'prefs', 'log', 'exit',
    // contract 5 (Q5, phase 5)
    'favorite', 'mode', 'queue', 'jump', 'playNext', 'radio', 'lyrics',
    // contract 6
    'playLast',
    // contract 7
    'artistAlbums', 'artistVideos', 'similar', 'playlistAdd', 'browse', 'folders', 'folder', 'saved',
    // contract 9
    'debug'];
const ERROR_CODES = ['offline', 'not-logged-in', 'login-expired', 'not-found', 'not-available', 'rate-limited',
    'tidal-error', 'bad-request', 'busy'];
const PLAYER_EVENTS = ['open', 'audio', 'video', 'tick', 'end', 'error'];
const ITEM_KINDS = ['track', 'video'];
const FAVORITE_KINDS = ['track', 'video', 'album', 'artist', 'playlist', 'mix'];   // contract 6: albums and artists too; 7: playlists and mixes
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, MIX_ID = /^[0-9A-Za-z_-]{1,64}$/;
// contract 7: how `favorites` can be sorted (absent: DATE)
const FAVORITE_ORDERS = { tracks: ['DATE', 'NAME', 'ARTIST', 'ALBUM', 'LENGTH'], albums: ['DATE', 'NAME', 'ARTIST', 'RELEASE_DATE'], artists: ['DATE', 'NAME'], videos: ['DATE', 'NAME', 'ARTIST'] };
// contract 7: what a page of `browse` lists; its ids are the service's own
const PAGE_KINDS = ['pages', 'tracks', 'albums', 'artists', 'playlists', 'mixes'], PAGE_ID = /^[0-9a-f]{8}(-[0-9a-f]{8}){0,5}$/;
const SEARCH_KINDS = ['tracks', 'albums', 'artists', 'playlists', 'videos'];
const VIDEO_HEIGHTS = [480, 720, 1080];
const DEFAULT_VIDEO_HEIGHT = 720;
const PLAYER_ERROR_CODES = ['input', 'decode', 'audio', 'internal'];
const STATE_FILES = ['session', 'prefs', 'queue'];
const LOGIN_ERRORS = ['login-expired', 'login-denied'];
const DEFAULT_QUALITY = 'HIGH';
const LOGIN_STATES = ['logged-out', 'login-pending', 'logged-in'];
const PLAYER_STATES = ['idle', 'loading', 'playing', 'paused', 'buffering', 'error'];
// HIGH (AAC 320) only: FLAC was dropped (F0, 2026-11-28); the field stays so an app that sends it keeps working
const QUALITIES = ['HIGH'];
const MAX_LIMIT = 100;
const MAX_LOG_LINES = 200;
const MAX_LOG_START = 8;     // `log`'s start lines (the version, storage:), kept apart from the newest 200
// contract 5
const REPEAT_MODES = ['off', 'all', 'one'];
const MAX_QUEUE = 1000;              // play's tracks; playNext past it is bad-request
const MAX_LYRICS_LINES = 1000;
const MAX_LYRICS_TEXT = 500;         // characters a timed line
const MAX_LYRICS_PLAIN = 50000;      // characters of plain text

/* ---------- small checks: each pushes a problem into errs and returns whether the value was fine ---------- */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
function need(errs, ok, what) { if (!ok) errs.push(what); return ok; }
function str(errs, o, k, opt) { if (opt && o[k] === undefined) return true; return need(errs, typeof o[k] === 'string', k + ' must be a string'); }
function nestr(errs, o, k) { return need(errs, typeof o[k] === 'string' && o[k].length > 0, k + ' must be a non-empty string'); }
function int(errs, o, k, min, max, opt) {
    if (opt && o[k] === undefined) return true;
    return need(errs, isInt(o[k]) && o[k] >= min && (max === undefined || o[k] <= max), k + ' must be an integer' + ' >= ' + min + (max === undefined ? '' : ' and <= ' + max));
}
function num(errs, o, k, min, opt) {
    if (opt && o[k] === undefined) return true;
    return need(errs, typeof o[k] === 'number' && isFinite(o[k]) && o[k] >= min, k + ' must be a number >= ' + min);
}
function bool(errs, o, k, opt) { if (opt && o[k] === undefined) return true; return need(errs, typeof o[k] === 'boolean', k + ' must be true or false'); }
function oneOf(errs, o, k, list, opt) { if (opt && o[k] === undefined) return true; return need(errs, list.indexOf(o[k]) >= 0, k + ' must be one of ' + list.join(', ')); }
function nullable(errs, o, k, fn) { if (o[k] === null) return true; return fn(); }
function paging(errs, o) { int(errs, o, 'offset', 0, undefined, true); int(errs, o, 'limit', 1, MAX_LIMIT, true); }
function list(errs, o, k, itemFn) {
    if (!need(errs, Array.isArray(o[k]), k + ' must be a list')) return;
    o[k].forEach((it, i) => { const e = []; if (need(e, isObj(it), 'must be an object')) itemFn(e, it); e.forEach((m) => errs.push(k + '[' + i + '] ' + m)); });
}

/* ---------- the objects ---------- */
function track(errs, t) {
    oneOf(errs, t, 'kind', ITEM_KINDS, true);   // absent: a track
    int(errs, t, 'id', 1); nestr(errs, t, 'title');
    need(errs, Array.isArray(t.artists) && t.artists.every((a) => typeof a === 'string'), 'artists must be a list of strings');
    nullable(errs, t, 'album', () => need(errs, isObj(t.album) && isInt(t.album.id) && typeof t.album.title === 'string', 'album must be {id, title} or null'));
    nullable(errs, t, 'coverId', () => str(errs, t, 'coverId'));
    int(errs, t, 'duration', 0); bool(errs, t, 'streamReady'); bool(errs, t, 'explicit');
    int(errs, t, 'artistId', 1, undefined, true);   // contract 6: the first artist's id
    bool(errs, t, 'saved', true);                   // contract 8: kept in the car
}
function album(errs, a) {
    int(errs, a, 'id', 1); nestr(errs, a, 'title');
    need(errs, Array.isArray(a.artists) && a.artists.every((x) => typeof x === 'string'), 'artists must be a list of strings');
    nullable(errs, a, 'coverId', () => str(errs, a, 'coverId')); int(errs, a, 'numberOfTracks', 0);
    int(errs, a, 'artistId', 1, undefined, true);
}
function playlist(errs, p) {
    nestr(errs, p, 'uuid'); nestr(errs, p, 'title'); int(errs, p, 'numberOfTracks', 0);
    nullable(errs, p, 'coverId', () => str(errs, p, 'coverId'));
    bool(errs, p, 'own', true);   // contract 7: absent when TIDAL does not say
}
function artist(errs, a) { int(errs, a, 'id', 1); nestr(errs, a, 'name'); if (need(errs, a.coverId !== undefined, 'coverId is required (null when none)')) nullable(errs, a, 'coverId', () => str(errs, a, 'coverId')); }
/** an item of a search answer: the kind is told by its fields (uuid: a playlist; name: an artist; numberOfTracks: an album; else a track or video) */
function searchItem(errs, it) {
    if (it.uuid !== undefined) return playlist(errs, it);
    if (it.name !== undefined) return artist(errs, it);
    if (it.numberOfTracks !== undefined) return album(errs, it);
    return track(errs, it);
}
/** contract 7: a page that can be opened, or a section of one (of: what it lists, when known) */
function page(errs, p) { need(errs, typeof p.page === 'string' && PAGE_ID.test(p.page), 'page must be a page id'); nestr(errs, p, 'title'); oneOf(errs, p, 'of', PAGE_KINDS.slice(1).concat('videos'), true); }
function folder(errs, f) { nestr(errs, f, 'id'); nestr(errs, f, 'title'); int(errs, f, 'numberOfPlaylists', 0); }
function mix(errs, m) { nestr(errs, m, 'id'); nestr(errs, m, 'title'); str(errs, m, 'subTitle', true); nullable(errs, m, 'coverId', () => str(errs, m, 'coverId')); }

/* ---------- control socket: requests ---------- */
const REQUEST_PARAMS = {
    favorites: (e, r) => { if (oneOf(e, r, 'kind', ['tracks', 'albums', 'artists', 'videos'])) oneOf(e, r, 'order', FAVORITE_ORDERS[r.kind], true); paging(e, r); },
    playlists: (e, r) => { bool(e, r, 'own', true); paging(e, r); },
    playlist: (e, r) => { nestr(e, r, 'uuid'); paging(e, r); },
    album: (e, r) => { int(e, r, 'albumId', 1); paging(e, r); },
    mixes: (e, r) => paging(e, r),
    mix: (e, r) => { nestr(e, r, 'mixId'); paging(e, r); },
    search: (e, r) => { if (nestr(e, r, 'query')) need(e, r.query.length <= 200, 'query is at most 200 characters'); oneOf(e, r, 'kind', SEARCH_KINDS, true); paging(e, r); },
    artist: (e, r) => { int(e, r, 'artistId', 1); paging(e, r); },
    cover: (e, r) => { nestr(e, r, 'coverId'); },
    play: (e, r) => {
        if (need(e, Array.isArray(r.tracks) && r.tracks.length > 0 && r.tracks.length <= 1000 && r.tracks.every((t) => isInt(t) && t > 0), 'tracks must be 1 to 1000 track ids')) {
            int(e, r, 'index', 0, r.tracks.length - 1);
            if (r.kinds !== undefined) need(e, Array.isArray(r.kinds) && r.kinds.length === r.tracks.length && r.kinds.every((k) => ITEM_KINDS.indexOf(k) >= 0), 'kinds must name track or video for every id in tracks');
        }
    },
    prefs: (e, r) => { oneOf(e, r, 'quality', QUALITIES, true); oneOf(e, r, 'videoHeight', VIDEO_HEIGHTS, true); bool(e, r, 'normalize', true); bool(e, r, 'keepSongs', true); bool(e, r, 'debugLog', true); eqLevels(e, r); },
    // contract 5
    // (contract 6: without `on` it only reads)
    favorite: (e, r) => { 
        if (!oneOf(e, r, 'kind', FAVORITE_KINDS)) return;
        if (r.kind === 'playlist' || r.kind === 'mix') need(e, typeof r.itemId === 'string' && (r.kind === 'mix' ? MIX_ID : UUID).test(r.itemId), 'itemId must be the ' + r.kind + '\'s id'); else int(e, r, 'itemId', 1);
        bool(e, r, 'on', true);
    },
    playlistAdd: (e, r) => { need(e, typeof r.uuid === 'string' && UUID.test(r.uuid), 'uuid must be a playlist\'s'); int(e, r, 'trackId', 1); },
    mode: (e, r) => { bool(e, r, 'shuffle', true); oneOf(e, r, 'repeat', REPEAT_MODES, true); },
    queue: (e, r) => paging(e, r),
    jump: (e, r) => { int(e, r, 'index', 0, MAX_QUEUE - 1); },
    playNext: (e, r) => { int(e, r, 'itemId', 1); oneOf(e, r, 'kind', ITEM_KINDS, true); },
    playLast: (e, r) => { int(e, r, 'itemId', 1); oneOf(e, r, 'kind', ITEM_KINDS, true); },
    // (contract 7: an artist's instead)
    radio: (e, r) => { if (r.artistId !== undefined) { int(e, r, 'artistId', 1); need(e, r.trackId === undefined, 'radio takes trackId or artistId, not both'); } else int(e, r, 'trackId', 1); },
    lyrics: (e, r) => { int(e, r, 'trackId', 1); },
    artistAlbums: (e, r) => { int(e, r, 'artistId', 1); oneOf(e, r, 'filter', ['EPSANDSINGLES'], true); paging(e, r); },
    artistVideos: (e, r) => { int(e, r, 'artistId', 1); paging(e, r); },
    similar: (e, r) => { oneOf(e, r, 'kind', ['album', 'artist']); int(e, r, 'itemId', 1); paging(e, r); },
    folders: (e, r) => paging(e, r),
    saved: (e, r) => paging(e, r),
    // contract 9
    debug: (e, r) => {
        str(e, r, 'app', true);
        need(e, Array.isArray(r.lines) && r.lines.length <= 100 && r.lines.every((l) => isObj(l) && ['info', 'warn', 'error'].indexOf(l.level) >= 0 && typeof l.text === 'string' && (l.data === undefined || isObj(l.data))), 'lines must be at most 100 {level, text, data?}');
    },
    folder: (e, r) => { if (nestr(e, r, 'folderId')) need(e, MIX_ID.test(r.folderId), 'folderId must be an id'); paging(e, r); },
    browse: (e, r) => { if (r.page !== undefined) need(e, PAGE_ID.test(r.page), 'page must be an id from an answer to browse'); paging(e, r); },
    seek: (e, r) => { num(e, r, 'position', 0); },
    log: (e, r) => { int(e, r, 'lines', 1, MAX_LOG_LINES, true); },
};

function validateRequest(r) {
    const errs = [];
    if (!need(errs, isObj(r), 'a request is a JSON object')) return errs;
    int(errs, r, 'id', 1);
    if (!oneOf(errs, r, 'cmd', COMMANDS)) return errs;
    if (REQUEST_PARAMS[r.cmd]) REQUEST_PARAMS[r.cmd](errs, r);
    return errs;
}

/* ---------- control socket: answers ---------- */
function status(errs, s) {
    if (!need(errs, isObj(s), 'state must be an object')) return;
    oneOf(errs, s, 'login', LOGIN_STATES); bool(errs, s, 'online');
    // the pending login's details: there exactly while login is login-pending
    if (need(errs, s.loginPending !== undefined, 'loginPending is required (null when no login is pending)')) {
        if (s.login === 'login-pending') {
            if (need(errs, isObj(s.loginPending), 'loginPending must be {url, userCode, expiresAt} while login-pending')) {
                const lp = s.loginPending;
                if (str(errs, lp, 'url')) need(errs, /^https:\/\//.test(lp.url), 'loginPending.url must start with https://');
                nestr(errs, lp, 'userCode'); int(errs, lp, 'expiresAt', 0);
            }
        } else need(errs, s.loginPending === null, 'loginPending must be null unless login-pending');
    }
    if (need(errs, s.loginError !== undefined, 'loginError is required (null when none)')) nullable(errs, s, 'loginError', () => oneOf(errs, s, 'loginError', LOGIN_ERRORS));
    if (s.children !== undefined) need(errs, isObj(s.children), 'children must be an object');
    if (need(errs, isObj(s.player), 'state.player must be an object')) {
        const p = s.player;
        oneOf(errs, p, 'state', PLAYER_STATES);
        nullable(errs, p, 'track', () => { const e = []; if (need(e, isObj(p.track), 'must be an object')) track(e, p.track); e.forEach((m) => errs.push('player.track ' + m)); });
        num(errs, p, 'position', 0); nullable(errs, p, 'duration', () => num(errs, p, 'duration', 0));
        int(errs, p, 'queueIndex', -1); int(errs, p, 'queueLength', 0);
        nullable(errs, p, 'quality', () => oneOf(errs, p, 'quality', QUALITIES));
        nullable(errs, p, 'error', () => oneOf(errs, p, 'error', ERROR_CODES.concat(PLAYER_ERROR_CODES)));
        if (p.video !== undefined && p.video !== null) {
            if (need(errs, isObj(p.video), 'player.video must be {file, width, height} or null')) {
                need(errs, typeof p.video.file === 'string' && p.video.file[0] === '/', 'player.video.file must be an absolute path');
                int(errs, p.video, 'width', 16, 2048); int(errs, p.video, 'height', 16, 2048);
            }
        }
        // contract 5: all optional (a service before it has none of them)
        if (p.favorite !== undefined && p.favorite !== null) bool(errs, p, 'favorite');
        if (p.shuffle !== undefined || p.repeat !== undefined) {
            if (need(errs, p.shuffle !== undefined && p.repeat !== undefined, 'player.shuffle and player.repeat come together')) { bool(errs, p, 'shuffle'); oneOf(errs, p, 'repeat', REPEAT_MODES); }
        }
        if (need(errs, Array.isArray(p.skipped), 'player.skipped must be a list ([] when none)')) {
            p.skipped.forEach((k, i) => need(errs, isObj(k) && isInt(k.id) && k.id > 0 && ERROR_CODES.indexOf(k.error) >= 0, 'player.skipped[' + i + '] must be {id, error}'));
        }
    }
    if (need(errs, isObj(s.prefs), 'state.prefs must be an object')) prefsOut(errs, s.prefs);
    if (s.cache !== undefined) cache(errs, s.cache);
    nestr(errs, s, 'version');
}
/** eq (contract 10), optional: ten bands in whole dB */
function eqLevels(errs, p) { if (p.eq !== undefined) need(errs, Array.isArray(p.eq) && p.eq.length === 10 && p.eq.every((x) => isInt(x) && x >= -12 && x <= 12), 'eq must be ten whole numbers from -12 to 12'); }
/** prefs as status and the prefs answer give them; normalize (contract 5), keepSongs (contract 8) and debugLog (contract 9: only when it has somewhere to send it to) optional: a service before them has none */
function prefsOut(errs, p) { oneOf(errs, p, 'quality', QUALITIES); oneOf(errs, p, 'videoHeight', VIDEO_HEIGHTS, true); bool(errs, p, 'normalize', true); bool(errs, p, 'keepSongs', true); bool(errs, p, 'debugLog', true); eqLevels(errs, p); }
/** status.cache (contract 5; filled since contract 8) */
function cache(errs, c) {
    if (!need(errs, isObj(c), 'cache must be an object')) return;
    list(errs, c, 'ahead', (e, x) => { int(e, x, 'id', 1); oneOf(e, x, 'kind', ITEM_KINDS); int(e, x, 'bytes', 0); bool(e, x, 'complete'); });
    int(errs, c, 'keptBytes', 0);
    nullable(errs, c, 'keptLimit', () => int(errs, c, 'keptLimit', 0));
}
/** a lyrics answer's timed lines: null, or 1 to MAX_LYRICS_LINES {ms, text} in time order */
function lyricLines(errs, a) {
    if (!need(errs, a.lines !== undefined, 'lines is required (null when not timed)')) return;
    if (a.lines === null) return;
    if (!need(errs, Array.isArray(a.lines) && a.lines.length >= 1 && a.lines.length <= MAX_LYRICS_LINES, 'lines must be null or 1 to ' + MAX_LYRICS_LINES + ' lines')) return;
    let last = 0;
    a.lines.forEach((l, i) => {
        const ok = isObj(l) && isInt(l.ms) && l.ms >= last && typeof l.text === 'string' && l.text.length <= MAX_LYRICS_TEXT;
        need(errs, ok, 'lines[' + i + '] must be {ms (whole, not before the line before), text (at most ' + MAX_LYRICS_TEXT + ')}');
        if (ok) last = l.ms;
    });
}
const listAnswer = (itemFn) => (e, a) => { list(e, a, 'items', itemFn); int(e, a, 'total', 0, undefined, true); bool(e, a, 'stale', true); };
const ANSWER_FIELDS = {
    status: (e, a) => status(e, a.state),
    'login-start': (e, a) => { if (str(e, a, 'url')) need(e, /^https:\/\//.test(a.url), 'url must start with https://'); nestr(e, a, 'userCode'); int(e, a, 'expiresIn', 1); },
    favorites: (e, a) => { oneOf(e, a, 'order', FAVORITE_ORDERS.tracks.concat(FAVORITE_ORDERS.albums), true); list(e, a, 'items', (x, it) => (it.name !== undefined ? artist(x, it) : it.numberOfTracks !== undefined ? album(x, it) : track(x, it))); },
    playlists: listAnswer(playlist),
    playlist: listAnswer(track),
    album: listAnswer(track),
    mixes: (e, a) => { listAnswer(mix)(e, a); bool(e, a, 'partial', true); },
    mix: listAnswer(track),
    search: listAnswer(searchItem),
    artist: listAnswer(track),
    artistAlbums: listAnswer(album),
    artistVideos: listAnswer((e, v) => { need(e, v.kind === 'video', 'kind must be video'); track(e, v); }),
    similar: listAnswer((e, v) => (v.name !== undefined ? artist(e, v) : album(e, v))),
    folders: listAnswer(folder),
    saved: listAnswer(track),
    folder: listAnswer(playlist),
    browse: (e, a) => { if (oneOf(e, a, 'kind', PAGE_KINDS)) listAnswer({ pages: page, tracks: track, albums: album, artists: artist, playlists: playlist, mixes: mix }[a.kind])(e, a); bool(e, a, 'partial', true); },
    cover: (e, a) => { oneOf(e, a, 'mime', ['image/jpeg']); if (nestr(e, a, 'data')) need(e, /^[A-Za-z0-9+/]+=*$/.test(a.data), 'data must be base64'); },
    prefs: (e, a) => { if (need(e, isObj(a.prefs), 'prefs must be an object')) prefsOut(e, a.prefs); },
    // contract 5
    favorite: (e, a) => { bool(e, a, 'favorite'); },
    playlistAdd: (e, a) => { bool(e, a, 'added'); },
    mode: (e, a) => { bool(e, a, 'shuffle'); oneOf(e, a, 'repeat', REPEAT_MODES); },
    queue: (e, a) => {
        list(e, a, 'items', track); int(e, a, 'total', 0); int(e, a, 'offset', 0);
        if (int(e, a, 'index', -1) && isInt(a.total)) need(e, a.index < a.total, 'index must be -1 or below total');
    },
    playNext: (e, a) => { int(e, a, 'queueLength', 1, MAX_QUEUE); },
    playLast: (e, a) => { int(e, a, 'queueLength', 1, MAX_QUEUE); },
    radio: (e, a) => { int(e, a, 'queueLength', 1, MAX_QUEUE); },
    lyrics: (e, a) => {
        lyricLines(e, a);
        if (need(e, a.plain !== undefined, 'plain is required (null when none)') && a.plain !== null) {
            need(e, typeof a.plain === 'string' && a.plain.length >= 1 && a.plain.length <= MAX_LYRICS_PLAIN, 'plain must be null or 1 to ' + MAX_LYRICS_PLAIN + ' characters');
        }
        if (a.provider !== undefined && a.provider !== null) str(e, a, 'provider');
    },
    log: (e, a) => {
        need(e, Array.isArray(a.lines) && a.lines.length <= MAX_LOG_LINES && a.lines.every((l) => typeof l === 'string'), 'lines must be at most ' + MAX_LOG_LINES + ' strings');
        if (a.start !== undefined) need(e, Array.isArray(a.start) && a.start.length <= MAX_LOG_START && a.start.every((l) => typeof l === 'string'), 'start must be at most ' + MAX_LOG_START + ' strings');
    },
};

function validateAnswer(cmd, a) {
    const errs = [];
    if (!need(errs, isObj(a), 'an answer is a JSON object')) return errs;
    // an answer to a line that was not a request has no id
    if (a.id !== null) int(errs, a, 'id', 1);
    if (!bool(errs, a, 'ok')) return errs;
    if (a.ok === false) {
        oneOf(errs, a, 'error', ERROR_CODES); str(errs, a, 'message', true);
        int(errs, a, 'retryAfter', 1, undefined, true);
        return errs;
    }
    if (ANSWER_FIELDS[cmd]) ANSWER_FIELDS[cmd](errs, a);
    return errs;
}

/* ---------- player events ---------- */
const EVENT_FIELDS = {
    // flac: the players still read it (their test files); the service gives them AAC only
    open: (e, v) => { oneOf(e, v, 'codec', ['flac', 'aac']); int(e, v, 'rate', 8000, 384000); int(e, v, 'channels', 1, 8); nullable(e, v, 'duration', () => num(e, v, 'duration', 0));
        if (v.video !== undefined && need(e, isObj(v.video), 'open.video must be an object')) { oneOf(e, v.video, 'codec', ['h264']); int(e, v.video, 'width', 16, 2048); int(e, v.video, 'height', 16, 2048); } },
    audio: (e, v) => { oneOf(e, v, 'state', ['open', 'busy', 'error']); nestr(e, v, 'device'); str(e, v, 'message', true); },
    video: (e, v) => { oneOf(e, v, 'state', ['open', 'error']); oneOf(e, v, 'decoder', ['msdk', 'sw']); int(e, v, 'width', 16, 2048, true); int(e, v, 'height', 16, 2048, true); str(e, v, 'file', true); str(e, v, 'message', true); },
    tick: (e, v) => { num(e, v, 'pos', 0); oneOf(e, v, 'state', ['playing', 'paused', 'buffering']); num(e, v, 'buffered', 0); int(e, v, 'dropped', 0); int(e, v, 'vframes', 0, undefined, true); int(e, v, 'vdropped', 0, undefined, true);
        // contract 9: what the sound device did
        ['xruns', 'taken', 'again', 'part'].forEach((k) => int(e, v, k, 0, undefined, true)); ['taken_ms', 'late_ms', 'cpu_ms', 'eq_ms', 'delay_min_ms', 'delay_max_ms'].forEach((k) => { if (v[k] !== undefined) num(e, v, k, 0); }); },
    end: () => {},
    error: (e, v) => { oneOf(e, v, 'code', PLAYER_ERROR_CODES); str(e, v, 'message'); },
};

function validatePlayerEvent(v) {
    const errs = [];
    if (!need(errs, isObj(v), 'an event is a JSON object')) return errs;
    if (!oneOf(errs, v, 'ev', PLAYER_EVENTS)) return errs;
    EVENT_FIELDS[v.ev](errs, v);
    return errs;
}

/** one line of the player's stdout: the event after "MGU ", or null for anything else (log lines) */
function parsePlayerLine(line) {
    if (line.slice(0, 4) !== 'MGU ') return null;
    try { const v = JSON.parse(line.slice(4)); return isObj(v) ? v : null; } catch (e) { return null; }
}

/* ---------- state files ---------- */
const STATE_FIELDS = {
    session: (e, s) => {
        nestr(e, s, 'accessToken'); nestr(e, s, 'refreshToken'); oneOf(e, s, 'tokenType', ['Bearer']);
        int(e, s, 'expiresAt', 0); int(e, s, 'userId', 1); if (str(e, s, 'countryCode')) need(e, /^[A-Z]{2}$/.test(s.countryCode), 'countryCode must be two capital letters');
        // names (contract 9): optional
        if (s.names !== undefined) need(e, isObj(s.names) && Object.keys(s.names).length > 0 && Object.keys(s.names).every((k) => typeof s.names[k] === 'string' && s.names[k].length > 0), 'names must be texts by their names');
    },
    // videoHeight: optional (a file written before videos has none: 720 then)
    // normalize, shuffle, repeat (contract 5): optional (absent: off, off, off)
    prefs: (e, s) => { oneOf(e, s, 'quality', QUALITIES); oneOf(e, s, 'videoHeight', VIDEO_HEIGHTS, true); bool(e, s, 'normalize', true); bool(e, s, 'keepSongs', true); bool(e, s, 'debugLog', true); eqLevels(e, s); bool(e, s, 'shuffle', true); oneOf(e, s, 'repeat', REPEAT_MODES, true); },
    queue: (e, s) => {
        need(e, Array.isArray(s.tracks) && s.tracks.every((t) => isInt(t) && t > 0), 'tracks must be a list of track ids');
        int(e, s, 'index', -1, Array.isArray(s.tracks) ? s.tracks.length - 1 : undefined); num(e, s, 'position', 0);
        // kinds: optional (without it every id is a track), else one per id in tracks
        if (s.kinds !== undefined) need(e, Array.isArray(s.kinds) && Array.isArray(s.tracks) && s.kinds.length === s.tracks.length && s.kinds.every((k) => ITEM_KINDS.indexOf(k) >= 0), 'kinds must name track or video for every id in tracks');
    },
};

function validateState(name, s) {
    const errs = [];
    if (!need(errs, STATE_FILES.indexOf(name) >= 0, 'unknown state file ' + name)) return errs;
    if (!need(errs, isObj(s), 'a state file is a JSON object')) return errs;
    if (!need(errs, s.version === 1, 'version must be 1')) return errs;
    STATE_FIELDS[name](errs, s);
    return errs;
}

/** valid parameters for each command, for tests that send every command */
function sampleParams(cmd) {
    return ({
        favorites: { kind: 'tracks', offset: 0, limit: 50 }, playlists: { offset: 0, limit: 50 },
        playlist: { uuid: '36ea71a8-445e-41a4-82ab-6628c581535d' }, album: { albumId: 17927863 }, mix: { mixId: '0123456789abcdef0123456789abcd' },
        search: { query: 'daft punk' }, artist: { artistId: 8847 }, cover: { coverId: '24f52ab0-e7d6-414d-a650-20a4c686aa57' },
        play: { tracks: [17927864, 17927865], index: 0 }, prefs: { quality: 'HIGH' }, seek: { position: 42 }, log: { lines: 50 },
        favorite: { kind: 'track', itemId: 17927864, on: true }, mode: { shuffle: false, repeat: 'off' }, queue: { offset: 0, limit: 50 },
        jump: { index: 0 }, playNext: { itemId: 17927864, kind: 'track' }, playLast: { itemId: 17927864, kind: 'track' }, radio: { trackId: 17927864 }, lyrics: { trackId: 17927864 },
        artistAlbums: { artistId: 8847 }, artistVideos: { artistId: 8847 }, similar: { kind: 'album', itemId: 17927863 },
        playlistAdd: { uuid: '36ea71a8-445e-41a4-82ab-6628c581535d', trackId: 17927864 }, folder: { folderId: 'f1' }, debug: { app: '0.1.8', lines: [{ level: 'info', text: 'car audio: source available' }] },
    })[cmd] || {};
}

module.exports = {
    COMMANDS: COMMANDS, ERROR_CODES: ERROR_CODES, PLAYER_EVENTS: PLAYER_EVENTS, PLAYER_ERROR_CODES: PLAYER_ERROR_CODES,
    STATE_FILES: STATE_FILES, PLAYER_STATES: PLAYER_STATES, QUALITIES: QUALITIES, MAX_LIMIT: MAX_LIMIT,
    ITEM_KINDS: ITEM_KINDS, FAVORITE_KINDS: FAVORITE_KINDS, FAVORITE_ORDERS: FAVORITE_ORDERS, SEARCH_KINDS: SEARCH_KINDS, VIDEO_HEIGHTS: VIDEO_HEIGHTS, DEFAULT_VIDEO_HEIGHT: DEFAULT_VIDEO_HEIGHT, LOGIN_ERRORS: LOGIN_ERRORS, DEFAULT_QUALITY: DEFAULT_QUALITY, MAX_LOG_LINES: MAX_LOG_LINES, MAX_LOG_START: MAX_LOG_START,
    REPEAT_MODES: REPEAT_MODES, MAX_QUEUE: MAX_QUEUE, MAX_LYRICS_LINES: MAX_LYRICS_LINES, MAX_LYRICS_TEXT: MAX_LYRICS_TEXT, MAX_LYRICS_PLAIN: MAX_LYRICS_PLAIN,
    validateRequest: validateRequest, validateAnswer: validateAnswer, validatePlayerEvent: validatePlayerEvent,
    validateState: validateState, parsePlayerLine: parsePlayerLine, sampleParams: sampleParams,
};

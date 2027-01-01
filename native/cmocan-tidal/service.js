'use strict';
/**
 * service.js - cmocan-tidal, the background service for the app cmocan_tidal. Root, the unit's /usr/bin/node.
 *
 * Started by the app's first connection to /run/cmocan-tidal.sock (systemd socket activation), never at boot.
 * The control socket is docs/PROTOCOL.md section 1: one JSON request a line, one JSON answer a line, by id.
 *
 *   service.js (root)   the control socket, the state (state.js), the TIDAL module (lib/tidal.js) and the queue
 *                       (playback.js); TIDAL's requests go through
 *   client.js           a child as the tool's internet uid (13150): lib/netx.js, the only process with internet
 *   tidal-player        one per track (player.js), started as root with MGU_RUN_AS=nobody, MGU_GROUPS=mgu_alsa,audio
 *   tidal-video         one per video instead (contract 4), the same way, with MGU_VIDEO=shm:cmocan-tidal,
 *                       MGU_VIDEO_DECODER=auto, MGU_GROUPS=mgu_alsa,audio,video; its stdin: the HLS segments in order
 *
 * The log (log.js): every line goes to the journal and into the newest 200 the `log` command returns, with no token
 * and no address's query in it.
 *
 * The app's watch: 90 s without a request while a track plays (or is paused) stops it (rule R8); 10 minutes without
 * a request while nothing plays ends the service (exit 0). README.md has the rest.
 *
 *   const svc = createService({ stateDir, leasePath, uid, now, log, exit(code), createTidal, netx (no client child),
 *       forkClient, clientPath, clientEnv, restarts: { max, windowMs, delayMs }, spawn, playerBin, playerArgs,
 *       videoBin, videoArgs, videoName ('cmocan-tidal': the frame file /dev/shm/mgu-video-<name>), videoDecoder ('auto'),
 *       playerEnv (object, or (id, kind) -> object), audio, retryWaits, outageMs, segmentTries, cacheMs, watchMs, idleMs, tickMs,
 *       random (shuffle's random source, F2), savedSpace (saved.js's space), aheadTracks, maxTrack, aheadBudget, localSkipMs (playback.js),
 *       debugDest ({ url, key }; none: no debug log), debugTimes (debuglog.js's options), perfMs (measures.js: how often they are told), debugClocks (debugsound.js's) });
 *   svc.listen(path | fd) -> Promise   svc.start()   svc.stop(code) -> Promise (children ended, then exit(code))
 *   svc.tick()   (the watch, every tickMs)   svc.status()   svc.netx
 *
 * Node 8.9.4 syntax. Every path, uid, clock and spawn is an option, so the tests run it unprivileged in a temp folder.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { createState, rmrf, isEq } = require('./state');
const { createClientLink } = require('./client');
const { createPlayback } = require('./playback');
const QI = require('./queueitems');
const { createPlayerProcess } = require('./player');
const { createLog } = require('./log');
const { startRadio } = require('./radio');
const { createFavorite, validFavorite } = require('./favorite');
const { UUID } = require('./lib/tidal/playlist');
const gain = require('./gain');
const { createMeasures } = require('./measures');
const { createSaved } = require('./saved');
const storage = require('./storage_probe');
const { createDebugLog, APP_LINES } = require('./debuglog');
const { createCar } = require('./debugcar');
const { createSound, createWake } = require('./debugsound');
const DEST = require('./debugdest');

const VERSION = '0.1.10';
const MAX_LINE = 64 * 1024;
const LEASE = '/run/mgu-uplink/lease.json';
const STATE_DIR = '/var/opt/cmocan-tidal/state';
const SOCK = '/run/cmocan-tidal.sock';
const CACHE_MS = 5 * 60000;      // a list is asked again after this
const CACHE_LISTS = 200;
const CACHE_TRACKS = 5000;
const LOOKUP_RETRY_MS = 60000;   // a track TIDAL could not give (offline, not-found) is asked again after this
const EQ_KEEP_MS = 1000;           // the equalizer is written down when it was not changed for so long
const LAG_MS = 1000, PERF_MS = 5 * 60000;     // the debug log: how late we get to run is looked at so often, and what was measured told so often
const WATCH_MS = 90 * 1000;        // playing and no request from the app for this long: stopped (rule R8)
const IDLE_MS = 10 * 60 * 1000;    // nothing playing and no request for this long: the service ends (exit 0)
const TICK_MS = 5000;
const NET_UID = 13150;    // component.json "uids": the only uid of this tool mgu-uplink routes

const COMMANDS = ['status', 'login-start', 'login-cancel', 'logout', 'favorites', 'playlists', 'playlist', 'album',
    'mixes', 'mix', 'search', 'artist', 'cover', 'play', 'pause', 'resume', 'next', 'prev', 'stop', 'seek', 'prefs', 'mode', 'log', 'exit',
    'queue', 'jump', 'playNext', 'playLast', 'radio',
    'favorite', 'lyrics',
    // contract 7
    'artistAlbums', 'artistVideos', 'similar', 'playlistAdd', 'browse', 'folders', 'folder',
    // contract 8
    'saved',
    // contract 9
    'debug'];
const ERROR_CODES = ['offline', 'not-logged-in', 'login-expired', 'not-found', 'not-available', 'rate-limited',
    'tidal-error', 'bad-request', 'busy'];
const QUALITIES = ['HIGH'];   // AAC 320 only: FLAC was dropped (WORKPLAN.md F0); prefs keeps the field for old apps
const LEVELS = ['info', 'warn', 'error'];
const KINDS = ['track', 'video'];
const FAVORITE_KINDS = ['tracks', 'albums', 'artists', 'videos'];
const FAVORITE_ORDERS = require('./lib/tidal/library').ORDERS;   // contract 7
const SEARCH_KINDS = ['tracks', 'albums', 'artists', 'playlists', 'videos'];
const PAGE_ID = require('./lib/tidal/browse').ID;                // contract 7
const VIDEO_HEIGHTS = [480, 720, 1080];
const { REPEATS } = require('./playback');
const VIDEO_HEIGHT = 720;           // the default: 3.1 Mbit/s on LTE (WORKPLAN.md, V1)
const VIDEO_NAME = 'cmocan-tidal';  // the frame file /dev/shm/mgu-video-cmocan-tidal (docs/PROTOCOL.md section 2)
const VIDEO_GROUPS = 'mgu_alsa,audio,video';

/* ---------- the requests (docs/PROTOCOL.md, "Requests") ---------- */
const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// ids TIDAL gives: UUIDs and hex strings; anything else never reaches a path or an address
const ID_TEXT = /^[A-Za-z0-9_-]{1,64}$/;
function paging(r) {
    return (r.offset === undefined || (isInt(r.offset) && r.offset >= 0)) && (r.limit === undefined || (isInt(r.limit) && r.limit >= 1 && r.limit <= 100));
}
/** an item for the queue (playNext, playLast) */
function queueItem(r) { return isInt(r.itemId) && r.itemId >= 1 && (r.kind === undefined || KINDS.indexOf(r.kind) >= 0); }
const PARAMS = {
    favorites: (r) => FAVORITE_KINDS.indexOf(r.kind) >= 0 && (r.order === undefined || FAVORITE_ORDERS[r.kind].indexOf(r.order) >= 0) && paging(r),
    playlists: (r) => (r.own === undefined || typeof r.own === 'boolean') && paging(r),
    playlist: (r) => typeof r.uuid === 'string' && ID_TEXT.test(r.uuid) && paging(r),
    album: (r) => isInt(r.albumId) && r.albumId >= 1 && paging(r),
    mixes: paging,
    mix: (r) => typeof r.mixId === 'string' && ID_TEXT.test(r.mixId) && paging(r),
    search: (r) => typeof r.query === 'string' && r.query.length >= 1 && r.query.length <= 200 && (r.kind === undefined || SEARCH_KINDS.indexOf(r.kind) >= 0) && paging(r),
    artist: (r) => isInt(r.artistId) && r.artistId >= 1 && paging(r),
    cover: (r) => typeof r.coverId === 'string' && ID_TEXT.test(r.coverId),
    play: (r) => Array.isArray(r.tracks) && r.tracks.length >= 1 && r.tracks.length <= 1000 && r.tracks.every((t) => isInt(t) && t > 0) &&
        isInt(r.index) && r.index >= 0 && r.index < r.tracks.length &&
        (r.kinds === undefined || (Array.isArray(r.kinds) && r.kinds.length === r.tracks.length && r.kinds.every((k) => KINDS.indexOf(k) >= 0))),
    prefs: (r) => (r.quality === undefined || QUALITIES.indexOf(r.quality) >= 0) && (r.videoHeight === undefined || VIDEO_HEIGHTS.indexOf(r.videoHeight) >= 0) &&
        (r.normalize === undefined || typeof r.normalize === 'boolean') && (r.keepSongs === undefined || typeof r.keepSongs === 'boolean') &&
        (r.debugLog === undefined || typeof r.debugLog === 'boolean') && (r.eq === undefined || isEq(r.eq)),
    mode: (r) => (r.shuffle === undefined || typeof r.shuffle === 'boolean') && (r.repeat === undefined || REPEATS.indexOf(r.repeat) >= 0),
    // a track's, or (contract 7) an artist's: one of the two
    radio: (r) => (r.artistId === undefined ? isInt(r.trackId) && r.trackId >= 1 : r.trackId === undefined && isInt(r.artistId) && r.artistId >= 1),
    seek: (r) => typeof r.position === 'number' && isFinite(r.position) && r.position >= 0,
    log: (r) => r.lines === undefined || (isInt(r.lines) && r.lines >= 1 && r.lines <= 200),
    // contract 5 (F3): the queue
    queue: paging,
    jump: (r) => isInt(r.index) && r.index >= 0 && r.index < 1000,
    playNext: queueItem,
    playLast: queueItem,   // contract 6
    favorite: validFavorite,
    // contract 7
    artistAlbums: (r) => isInt(r.artistId) && r.artistId >= 1 && (r.filter === undefined || r.filter === 'EPSANDSINGLES') && paging(r),
    artistVideos: (r) => isInt(r.artistId) && r.artistId >= 1 && paging(r),
    playlistAdd: (r) => typeof r.uuid === 'string' && UUID.test(r.uuid) && isInt(r.trackId) && r.trackId >= 1,
    folders: paging,
    saved: paging,   // contract 8
    debug: (r) => (r.app === undefined || (typeof r.app === 'string' && r.app.length <= 32)) && Array.isArray(r.lines) && r.lines.length <= APP_LINES &&
        r.lines.every((l) => isObj(l) && LEVELS.indexOf(l.level) >= 0 && typeof l.text === 'string' && (l.data === undefined || isObj(l.data))),   // contract 9
    folder: (r) => typeof r.folderId === 'string' && ID_TEXT.test(r.folderId) && paging(r),
    browse: (r) => (r.page === undefined || (typeof r.page === 'string' && PAGE_ID.test(r.page))) && paging(r),
    similar: (r) => ['album', 'artist'].indexOf(r.kind) >= 0 && isInt(r.itemId) && r.itemId >= 1 && paging(r),
};
/** the request's id (or null), and whether it is a valid request */
function check(r) {
    const id = isObj(r) && isInt(r.id) && r.id >= 1 ? r.id : null;
    if (id === null || COMMANDS.indexOf(r.cmd) < 0) return { id: id, ok: false };
    return { id: id, ok: !PARAMS[r.cmd] || PARAMS[r.cmd](r) };
}

function codeError(code, message) { const e = new Error(message || code); e.code = code; return e; }
/** an error as the contract's answer: its code passed on when it is one of the contract's, else tidal-error */
function errorAnswer(id, e) {
    const a = { id: id, ok: false, error: e && ERROR_CODES.indexOf(e.code) >= 0 ? e.code : 'tidal-error' };
    if (e && e.message && e.message !== a.error) a.message = String(e.message).slice(0, 300);
    if (a.error === 'rate-limited' && e.retryAfter) a.retryAfter = Math.max(1, Math.ceil(Number(e.retryAfter)) || 1);
    return a;
}

/** the uplink's lease: there, and lists a DNS server (the rule of lib/netx.js online()) */
function leaseOnline(p) {
    try { const l = JSON.parse(fs.readFileSync(p, 'utf8')); return !!(l && Array.isArray(l.dns) && l.dns.length); } catch (e) { return false; }
}

function createService(opts) {
    const o = Object.assign({
        stateDir: process.env.CMOCAN_STATE || STATE_DIR,
        leasePath: process.env.CMOCAN_LEASE || LEASE,
        now: Date.now,
        log: (l) => console.log(l),
        exit: (code) => process.exit(code),
        createTidal: null,
        uid: NET_UID,
        clientEnv: {},
    }, opts || {});
    const now = o.now;             // the time of day: the log, a login's end
    // how long something took or waits (mono.js); a test's clock is both
    const mono = o.mono || (opts && opts.now) || require('./mono');
    // every line: scrubbed (no token, no address's query), kept for the `log` command, then to the journal
    let dbg = null;                // the debug log (debuglog.js), which makes its own, cleaner lines of them
    const lg = createLog({ now: now, out: (l) => { o.log(l); if (dbg) dbg.line(l); }, sessionFile: path.join(o.stateDir, 'session.json') });
    const log = lg.log;

    /* ---------- state ---------- */
    const st = createState(o.stateDir);
    // HIGH by default: TIDAL's device (QR) login gets AAC 320 at most (docs/PROTOCOL.md, prefs)
    let prefs = st.load('prefs', { quality: 'HIGH' });
    // the picture size asked for a video: 720 unless prefs.json says otherwise (docs/PROTOCOL.md, prefs)
    const videoHeight = () => (VIDEO_HEIGHTS.indexOf(prefs.videoHeight) >= 0 ? prefs.videoHeight : VIDEO_HEIGHT);
    // even volume (contract 5, F4): off unless prefs.json says on
    const normalize = () => prefs.normalize === true;
    // the equalizer (contract 10): ten bands in dB; all 0, the sound untouched, unless prefs.json says otherwise
    const eq = () => (prefs.eq || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).slice();
    let eqTimer = null;
    /** the equalizer's last change, written down (also when the service ends) */
    function keepEq() {
        if (eqTimer === null) return;
        clearTimeout(eqTimer); eqTimer = null;
        try { st.write('prefs', prefs); } catch (e) { log('prefs: ' + e.message); }
        log('prefs: equalizer ' + eq().join(' ') + ' dB');
    }
    const prefsOut = () => Object.assign({ quality: prefs.quality, videoHeight: videoHeight(), normalize: normalize(), keepSongs: prefs.keepSongs === true, eq: eq() },
        dbg.available ? { debugLog: dbg.on() } : {});

    /* ---------- the client (internet uid): every request goes through it; tests may give a netx instead ---------- */
    const link = o.netx ? null : createClientLink({ fork: o.forkClient, file: o.clientPath || path.join(__dirname, 'client.js'),
        env: o.clientEnv, uid: o.uid, leasePath: o.leasePath, log: log, restarts: o.restarts, now: mono });
    const rawNetx = o.netx || link.netx;

    /* ---------- the debug log (contract 9): off by default ---------- */
    let playerPid = null;
    const car = createCar({ iface: () => uplink(), pids: () => ({ service: process.pid, client: link ? link.pid() : null, player: playerPid }) });
    const CONFIG = require('./lib/tidal/config');
    dbg = createDebugLog(Object.assign({ dir: path.join(o.stateDir, 'debug'), dest: o.debugDest || null, on: prefs.debugLog === true, version: VERSION,
        now: now, mono: mono, netx: { online: () => leaseOnline(o.leasePath), request: rawNetx.request },
        // the music first: nothing is sent while the player waits for its bytes
        busy: () => pb.active() && ['playing', 'paused'].indexOf(pb.status().state) < 0,
        playing: () => pb.active(), space: o.savedSpace || (() => storage.space(o.stateDir)),
        snapshot: () => [['car', Object.assign(car.snapshot(), { started_ms: startedMs, iface: uplink(), slept_min: Math.round((wake.slept() || 0) / 60000) })], ['settings', debugSettings()]],
        sample: () => {
            const p = pb.status(), ahead = pb.ahead();
            return Object.assign(car.sample(), { state: p.state, queue: p.queueLength, ahead: ahead.length, ahead_mb: ahead.reduce((n, d) => n + d.bytes, 0) / 1048576,
                kept_mb: saved.bytes() / 1048576, kept_songs: saved.items().length, online: leaseOnline(o.leasePath), up_min: Math.round(process.uptime() / 60) });
        },
        sessionFile: path.join(o.stateDir, 'session.json'), secrets: [CONFIG.CLIENT_ID, CONFIG.CLIENT_SECRET], secretFiles: [path.join(o.stateDir, 'saved', 'key')] }, o.debugTimes || {}));
    const netx = dbg.watch(rawNetx);
    // how long things take, a line each every PERF_MS (measures.js): what the app asks for all the time, and how late this process gets to run
    const perf = createMeasures();
    let startedMs, perfAt = null, lagAt = null, lagTimer = null;
    function measured() {
        const t = mono();
        if (!dbg.on()) { perf.take(); perfAt = lagAt = null; return; }
        // (longer than a minute: the unit slept, told elsewhere)
        if (lagAt !== null && t - lagAt < 60000) perf.add('service late', Math.max(0, t - lagAt - LAG_MS));
        lagAt = t;
        if (perfAt === null) perfAt = t;
        if (t - perfAt >= (o.perfMs || PERF_MS)) { perfAt = t; tellPerf(); }
    }
    function tellPerf() { if (dbg.on()) perf.take().forEach((x) => dbg.event('perf', x)); }
    // the sound device and the unit's sleep (debugsound.js): looked at only
    const soundCar = createCar({ pids: () => ({ service: process.pid, player: playerPid }) });
    const sound = createSound({ mono: mono, event: (name, f) => dbg.event(name, Object.assign(f, wake.fields())), load: () => {
        const l = soundCar.sample();
        return { load1: l.load1, cpu_pct: l.cpu_pct, cpu_player_pct: l.cpu_player_pct, freq_mhz: l.freq_mhz, temp_c: l.temp_c, mem_free_mb: l.mem_free_mb };
    } });
    const wake = createWake(Object.assign({ mono: mono, now: now, log: log, event: dbg.event,
        boot: () => { try { return Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]) * 1000; } catch (e) { return null; } } }, o.debugClocks || {}));
    /** the uplink's interface, by name (its address is not told) */
    function uplink() { try { return JSON.parse(fs.readFileSync(o.leasePath, 'utf8')).interface; } catch (e) { return undefined; } }
    function debugSettings() {
        return { quality: prefs.quality, video_height: videoHeight(), even_volume: normalize(), keep_songs: prefs.keepSongs === true, equalizer: eq().some((x) => x !== 0) ? eq().join(' ') : 'off', shuffle: prefs.shuffle === true, repeat: prefs.repeat || 'off' };
    }
    /** a measurement of playback.js; song: [id, kind] is told with what is known of it */
    function debugPlay(name, f) {
        if (!dbg.on()) return;
        wake.check();
        const x = Object.assign({}, f), id = x.song && x.song[0], kind = (x.song && x.song[1]) || 'track';
        delete x.song;
        const t = id ? tracks.get(keyOf(kind, id)) : null;
        if (t && name === 'download' && t.duration) x.kbit_s = Math.round(x.mb * 8192 * 1.024 / t.duration);
        const of = Object.assign(id ? { song_id: id, kind: kind } : {}, t ? { title: t.title, artist: (t.artists || []).join(', '), album: t.album ? t.album.title : undefined, album_id: t.album ? t.album.id : undefined, duration_s: t.duration } : {}, wake.fields());
        dbg.event(name, Object.assign({}, of, x));
        if (name === 'played') { const sum = sound.end(); if (sum) dbg.event('sound of a song', Object.assign(of, sum)); }
    }
    /** what the app asked for, and how that went; what it asks for all the time is left out, and of a login all but that it was asked */
    const SILENT = ['status', 'log', 'debug', 'cover'];
    function debugCommand(r, at, a) {
        if (!dbg.on()) return;
        if (SILENT.indexOf(r.cmd) >= 0) { perf.add('answer ' + r.cmd, mono() - at); return; }
        const f = { cmd: r.cmd, ok: a.ok, ms: Math.round(mono() - at), error: a.error };
        if (['login-start', 'login-cancel', 'logout'].indexOf(r.cmd) < 0) {
            Object.assign(f, { message: a.message, query: r.query, kind: r.kind, order: r.order, offset: r.offset, index: r.index, position: r.position, on: r.on, shuffle: r.shuffle, repeat: r.repeat,
                item_id: r.itemId || r.trackId || r.albumId || r.artistId, list_id: r.uuid || r.mixId || r.folderId || r.page, count: Array.isArray(r.tracks) ? r.tracks.length : Array.isArray(a.items) ? a.items.length : undefined, total: a.total, stale: a.stale });
            if (r.cmd === 'prefs') Object.assign(f, debugSettings());
        }
        dbg.event('command', f);
    }

    /* ---------- TIDAL ---------- */
    const createTidal = o.createTidal || require('./lib/tidal').createTidal;
    const tidal = createTidal({ netx: netx, sessionFile: path.join(o.stateDir, 'session.json'), coverDir: path.join(o.stateDir, 'covers'),
        now: now, mono: mono, log: log });

    /* ---------- the songs kept in the car (C1, saved.js) ---------- */
    /** whose they are: the account logged in, or null */
    function accountId() { const s = tidal.loggedIn() ? st.read('session') : null; return s && s.userId !== undefined && s.userId !== null ? s.userId : null; }
    const saved = createSaved({ dir: path.join(o.stateDir, 'saved'), on: prefs.keepSongs === true, owner: accountId(), log: log, now: now,
        space: o.savedSpace || (() => storage.space(o.stateDir)) });
    /** the kept ones among a list's tracks are marked */
    function markSaved(a) {
        const isKept = (t) => isObj(t) && isInt(t.id) && t.kind !== 'video' && typeof t.duration === 'number' && t.numberOfTracks === undefined && typeof t.title === 'string' && saved.has(t.id);
        return a && Array.isArray(a.items) && a.items.some(isKept) ? Object.assign({}, a, { items: a.items.map((t) => (isKept(t) ? Object.assign({}, t, { saved: true }) : t)) }) : a;
    }

    /* ---------- login ---------- */
    let login = null;        // a pending device login: { timer, until (ms since 1970), ms, url, userCode }
    let starting = null;     // the loginStart() in flight: a login-start meanwhile waits for the same one
    let loginError = null;   // why the last login ended without one (login-expired, login-denied), for the app's screen
    function loginState() { return login ? 'login-pending' : (tidal.loggedIn() ? 'logged-in' : 'logged-out'); }
    /** the login ends: why (a contract loginError, or null); tell, to stop the TIDAL module's pending login too */
    function endLogin(why, tell) {
        if (!login) return;
        clearTimeout(login.timer);
        login = null;
        loginError = why || null;
        if (tell && tidal.loginCancel) { try { tidal.loginCancel(); } catch (e) { log('login cancel: ' + e.message); } }
    }
    /** the pending login as login-start answers it: the same link and code, the seconds left */
    function pendingAnswer(l) {
        return { url: l.url, userCode: l.userCode, expiresIn: Math.max(1, Math.ceil((l.until - now()) / 1000)) };
    }
    /** polls TIDAL every `interval` seconds until the code is approved, refused or past its time */
    function startLogin(v) {
        const l = { timer: null, until: Math.round(now() + Math.max(1, Number(v.expiresIn) || 300) * 1000), ms: Math.max(10, (Number(v.interval) || 5) * 1000),
            url: v.url, userCode: v.userCode };
        login = l;
        loginError = null;
        dbg.learn({ url: v.url, code: v.userCode });
        log('login: started (the code is good for ' + Math.round((l.until - now()) / 1000) + ' s)');
        const poll = () => {
            if (login !== l) return;
            if (now() >= l.until) { log('login: the code expired'); return endLogin('login-expired', true); }
            Promise.resolve().then(() => tidal.loginPoll()).then((r) => {
                // (also when it was cancelled a moment ago: another account may be in)
                if (r && r.state === 'authorized') { cache.clear(); saved.setOwner(accountId()); }
                if (login !== l) return;
                const state = r && r.state;
                if (state === 'authorized') { log('login: done'); endLogin(null); return; }
                if (state === 'expired') { log('login: the code expired'); return endLogin('login-expired'); }
                if (state === 'denied') { log('login: refused'); return endLogin('login-denied'); }
                l.timer = setTimeout(poll, l.ms);
            }, (e) => {
                // a network error while polling is "pending": try again at the next interval
                if (login !== l) return;
                log('login poll: ' + e.message);
                l.timer = setTimeout(poll, l.ms);
            });
        };
        l.timer = setTimeout(poll, l.ms);
    }

    /* ---------- the lists' cache, and the tracks seen in them (status shows the track playing) ---------- */
    const cacheMs = o.cacheMs || CACHE_MS;
    const cache = new Map();
    // videos and tracks have separate id spaces at TIDAL: kept by kind and id
    const tracks = new Map();   // 'track:<id>' | 'video:<id>' -> track or video object
    const keyOf = (kind, id) => (kind === 'video' ? 'video:' : 'track:') + id;
    function remember(t) {
        if (!t || !isInt(t.id) || typeof t.title !== 'string' || t.numberOfTracks !== undefined) return;
        const k = keyOf(t.kind, t.id);
        tracks.delete(k);
        tracks.set(k, t);
        while (tracks.size > CACHE_TRACKS) tracks.delete(tracks.keys().next().value);
    }

    /**
     * The track (or video) for status: from the lists seen; else looked up with tidal.track(id) (tidal.video(id)) in
     * the background (a queue from before a restart, ids the app had from elsewhere). Never waits: null until TIDAL
     * answers.
     */
    const lookups = new Map();   // key -> { pending, at }
    function trackInfo(id, kind) {
        const t = tracks.get(keyOf(kind, id));
        if (t) return t;
        lookUp(id, kind === 'video' ? 'video' : 'track');
        return null;
    }
    function lookUp(id, kind) {
        if (typeof tidal[kind] !== 'function' || !tidal.loggedIn()) return;
        const key = keyOf(kind, id);
        const was = lookups.get(key);
        if (was && (was.pending || mono() - was.at < LOOKUP_RETRY_MS)) return;
        const e = { pending: true, at: mono() };
        lookups.delete(key);
        lookups.set(key, e);
        while (lookups.size > CACHE_LISTS) lookups.delete(lookups.keys().next().value);
        Promise.resolve().then(() => tidal[kind](id)).then((t) => {
            e.pending = false; e.at = mono();
            if (t && t.id === id) remember(kind === 'video' ? Object.assign({}, t, { kind: 'video' }) : t);
        }, (err) => {
            e.pending = false; e.at = mono();
            log(kind + ' ' + id + ': not looked up (' + ((err && (err.code || err.message)) || 'error') + ')');
        });
    }

    /* ---------- playback: one player per track (as root; it drops to nobody itself) ---------- */
    /**
     * A track: tidal-player. A video: tidal-video, its pictures to the frame file (MGU_VIDEO), the car's hardware
     * decoder when it loads (MGU_VIDEO_DECODER=auto), the GPU's group too, and MGU_BASE_MS: where in the video its
     * input starts (a seek starts at a later segment). startMs (a seek): where it starts playing, MGU_START_MS.
     * The equalizer, when it is set: MGU_EQ.
     * extra.gain: TIDAL's replay gain for it (tidal.streamUrl), given as MGU_GAIN_DB while even volume is on (F4).
     */
    function startPlayer(id, onEvent, startMs, extra) {
        const video = extra && extra.kind === 'video';
        const base = typeof o.playerEnv === 'function' ? o.playerEnv(id, video ? 'video' : 'track') : o.playerEnv;
        const gainDb = normalize() && extra ? gain.envValue(gain.gainDb(extra.gain)) : null;
        if (gainDb) log('even volume: ' + (video ? 'video ' : 'track ') + id + ' at ' + gainDb + ' dB');
        const env = Object.assign({}, video ? { MGU_VIDEO: 'shm:' + (o.videoName || VIDEO_NAME), MGU_VIDEO_DECODER: o.videoDecoder || 'auto' } : {},
            base, startMs > 0 ? { MGU_START_MS: String(startMs) } : {}, video && extra.baseMs > 0 ? { MGU_BASE_MS: String(extra.baseMs) } : {},
            gainDb ? { MGU_GAIN_DB: gainDb } : {}, eq().some((x) => x !== 0) ? { MGU_EQ: eq().join(' ') } : {});
        const p = createPlayerProcess({
            spawn: o.spawn || require('child_process').spawn,
            bin: video ? (o.videoBin || path.join(__dirname, 'tidal-video')) : (o.playerBin || path.join(__dirname, 'tidal-player')),
            args: (video ? o.videoArgs : o.playerArgs) || [],
            env: env, groups: video ? VIDEO_GROUPS : undefined,
            audio: o.audio, log: log, onEvent: onEvent });
        playerPid = p.pid;
        if (p.exited) p.exited.then(() => { if (playerPid === p.pid) playerPid = null; });
        return p;
    }
    saved.items().slice().reverse().forEach(remember);   // (their titles, with no internet to ask)
    const pb = createPlayback({
        // an address given is TIDAL's word that the account is good
        tidal: Object.assign({}, tidal, { streamUrl: (id, q) => tidal.streamUrl(id, q).then((r) => { saved.confirmed(); return r; }) }),
        debug: debugPlay, debugTick: (ev) => { if (dbg.on()) sound.tick(ev); }, saved: saved, aheadTracks: o.aheadTracks, maxTrack: o.maxTrack, aheadBudget: o.aheadBudget, localSkipMs: o.localSkipMs, netx: netx, log: log, now: mono, retryWaits: o.retryWaits, outageMs: o.outageMs, segmentTries: o.segmentTries,
        quality: () => prefs.quality,
        videoHeight: videoHeight,
        trackInfo: trackInfo,
        onQueue: (q) => { try { st.write('queue', q); } catch (e) { log('queue.json: ' + e.message); } },
        startPlayer: startPlayer,
        // shuffle and repeat (F2): kept in prefs.json with the rest
        mode: prefs, random: o.random,
        onMode: (m) => { prefs = Object.assign({}, prefs, m); try { st.write('prefs', prefs); } catch (e) { log('prefs: ' + e.message); } },
    });
    pb.restore(st.load('queue', { tracks: [], index: -1, position: 0 }));

    /* ---------- the heart (F1, favorite.js): the command, status.player.favorite; a change: that list asked again ---------- */
    const fav = createFavorite({ tidal: tidal, log: log, now: mono, forget: (kind) => (kind === 'playlists' ? forgetPlaylists() : kind === 'mixes' ? forgetLists(kind) : forgetLists('favorites', kind)) });

    /* ---------- status ---------- */
    function player() { return fav.player(pb.status()); }
    /** the uplink's lease; its coming and going is logged (looked at by every status and every tick) */
    let wasOnline = null, offAt = null;
    function online() {
        const on = leaseOnline(o.leasePath);
        if (on !== wasOnline) { wasOnline = on; log('internet: ' + (on ? 'online' : 'offline')); if (on && offAt !== null) dbg.event('internet back', { offline_s: Math.round((mono() - offAt) / 1000) }); offAt = on ? null : mono(); }
        return on;
    }
    function status() {
        return { login: loginState(), loginPending: login ? { url: login.url, userCode: login.userCode, expiresAt: login.until } : null,
            loginError: loginError, online: online(), version: VERSION, prefs: prefsOut(), player: player(),
            cache: { ahead: pb.ahead(), keptBytes: saved.bytes(), keptLimit: saved.limit() },
            // optional in the contract (the log, the Status page): how the service's children are
            children: { client: link ? link.state() : { running: false, inProcess: true }, player: pb.players() } };
    }

    /* ---------- the commands ---------- */
    function needLogin() { if (!tidal.loggedIn()) throw codeError('not-logged-in'); }
    const lists = {
        favorites: (r) => tidal.favorites(r.kind, r.offset || 0, r.limit || 50, r.order),
        playlists: (r) => tidal.playlists(r.offset || 0, r.limit || 50, r.own === true),
        playlist: (r) => tidal.playlist(r.uuid, r.offset || 0, r.limit || 50),
        album: (r) => tidal.album(r.albumId, r.offset || 0, r.limit || 50),
        mixes: (r) => tidal.mixes(r.offset || 0, r.limit || 50),
        mix: (r) => tidal.mix(r.mixId, r.offset || 0, r.limit || 50),
        search: (r) => tidal.search(r.query, r.offset || 0, r.limit || 50, r.kind || 'tracks'),
        artist: (r) => tidal.artist(r.artistId, r.offset || 0, r.limit || 50),
        artistAlbums: (r) => tidal.artistAlbums(r.artistId, r.offset || 0, r.limit || 50, r.filter),
        artistVideos: (r) => tidal.artistVideos(r.artistId, r.offset || 0, r.limit || 50),
        browse: (r) => tidal.browse(r.page, r.offset || 0, r.limit || 50),
        folders: (r) => tidal.folders(r.offset || 0, r.limit || 50),
        folder: (r) => tidal.folder(r.folderId, r.offset || 0, r.limit || 50),
        similar: (r) => tidal.similar(r.kind, r.itemId, r.offset || 0, r.limit || 50),
    };
    // what a list is asked with, besides its command and kind: each is part of the cache's key (cmd and kind first: forgetLists)
    const LIST_PARAMS = ['uuid', 'albumId', 'mixId', 'artistId', 'query', 'order', 'filter', 'itemId', 'own', 'page', 'folderId'];
    /**
     * A list: from the cache inside cacheMs; else from TIDAL (one request for calls at once). With no lease, or TIDAL
     * unreachable, the last one fetched comes back marked stale; with none, offline.
     */
    function list(r) {
        needLogin();
        const key = JSON.stringify([r.cmd, r.kind].concat(LIST_PARAMS.map((k) => r[k]), [r.offset || 0, r.limit || 50]));
        const kept = cache.get(key);
        const stale = () => {
            if (kept && kept.value) return Object.assign({ stale: true }, kept.value);
            throw codeError('offline');
        };
        if (!leaseOnline(o.leasePath)) return stale();
        if (kept && kept.value && mono() - kept.at < cacheMs) return kept.value;
        if (kept && kept.pending) return kept.pending;
        const entry = kept || {};
        entry.pending = Promise.resolve().then(() => lists[r.cmd](r)).then((v) => {
            const a = { items: (v && Array.isArray(v.items)) ? v.items : [] };
            if (v && isInt(v.total)) a.total = v.total;
            if (v && v.kind) a.kind = v.kind;   // (browse: what the page lists)
            if (r.order) a.order = r.order;   // (a service from before contract 7 ignores it: the app sees that here)
            a.items.forEach(remember);
            entry.pending = null;
            // (short: TIDAL gives no more of it; it is kept as any other)
            if (v && (v.partial || v.short)) a.partial = true;
            // a part (the saved mixes, a page of moods and genres did not all come): asked again the next time, and a whole one from before stays for no internet
            if (v && v.partial) { if (!entry.value) entry.value = a; entry.at = -Infinity; return a; }
            entry.value = a; entry.at = mono();
            return a;
        }, (e) => {
            entry.pending = null;
            if (e && e.code === 'offline') return stale();
            throw e;
        });
        cache.delete(key);
        cache.set(key, entry);
        while (cache.size > CACHE_LISTS) cache.delete(cache.keys().next().value);
        return entry.pending;
    }
    /** the cached lists of a command (and kind): asked from TIDAL again; the last one stays for no internet (stale) */
    function forgetLists(cmd, kind) {
        const head = JSON.stringify([cmd, kind]).slice(0, -1) + ',';
        cache.forEach((e, key) => {
            if (key.indexOf(head) !== 0) return;
            if (e.pending) cache.delete(key); else e.at = -Infinity;
        });
    }
    /** a playlist saved, taken out or grown: every list that has or counts playlists */
    function forgetPlaylists() { ['playlists', 'folders', 'folder'].forEach((cmd) => forgetLists(cmd)); }
    /** playNext and playLast: the item is there (TIDAL asked once for one not seen), then put(id, kind) */
    function enqueue(r, put) {
        needLogin();
        const kind = r.kind || 'track';
        return QI.confirm(r.itemId, kind, { known: (id, k) => tracks.get(keyOf(k, id)), lookUp: (id, k) => tidal[k](id), remember: remember })
            .then(() => ({ queueLength: put(r.itemId, kind) }));
    }
    const handlers = {
        status: () => ({ state: status() }),
        // a login-start while one is pending (or being started) answers that one
        'login-start': () => {
            if (login) return pendingAnswer(login);
            if (!starting) {
                starting = Promise.resolve().then(() => tidal.loginStart()).then((v) => {
                    starting = null;
                    if (login) return pendingAnswer(login);
                    startLogin(v);
                    return { url: v.url, userCode: v.userCode, expiresIn: v.expiresIn };
                }, (e) => { starting = null; throw e; });
            }
            return starting;
        },
        'login-cancel': () => { if (login) log('login: cancelled'); endLogin(null, true); return {}; },
        logout: () => {
            log('logout');
            endLogin(null);
            pb.stop();
            return Promise.resolve().then(() => tidal.logout()).catch((e) => log('logout: ' + e.message)).then(() => {
                // the TIDAL module removes them; so does the service, whatever it left
                st.remove('session');
                saved.logout();
                rmrf(path.join(o.stateDir, 'covers'));
                cache.clear();
                dbg.wipe();
                return {};
            });
        },
        cover: (r) => { needLogin(); return tidal.cover(r.coverId).then((b) => ({ mime: 'image/jpeg', data: b.toString('base64') })); },
        // kinds (contract 4): which ids are videos; without it every id is a track
        play: (r) => { needLogin(); pb.play(r.tracks, r.index, r.kinds); return {}; },
        pause: () => { pb.pause(); return {}; },
        resume: () => { if (!pb.active()) needLogin(); pb.resume(); return {}; },
        next: () => { pb.next(); return {}; },
        prev: () => { pb.prev(); return {}; },
        stop: () => { pb.stop(); return {}; },
        // contract 5 (F6), 7: TIDAL's radio of a track or an artist as the queue (radio.js)
        radio: (r) => { needLogin(); return startRadio({ tidal: tidal, pb: pb, remember: remember, log: log }, r); },
        // contract 7: a track into one of the account's own playlists; the lists that count it are asked again (also after an
        // error: TIDAL may have taken it)
        playlistAdd: (r) => {
            needLogin();
            const forget = () => { forgetPlaylists(); forgetLists('playlist'); };
            return tidal.playlistAdd(r.uuid, r.trackId).then((added) => {
                if (added) forget();
                log('playlist: track ' + r.trackId + (added ? ' added' : ' was in it'));
                return { added: added };
            }, (e) => {
                forget();
                log('playlist: track ' + r.trackId + ' not added (' + ((e && e.code) || 'error') + ': ' + (e && e.message) + ')');
                throw e;
            });
        },
        // with nothing playing (idle, stopped, an error) there is nothing to move: bad-request
        seek: (r) => { if (!pb.seek(r.position)) throw codeError('bad-request'); return {}; },
        // a new videoHeight applies from the next video, normalize (even volume) from the next track; quality is HIGH
        // only (F0), accepted so old apps keep working. What prefs.json holds besides these is kept
        prefs: (r) => {
            const quality = r.quality || prefs.quality;
            const height = r.videoHeight || videoHeight();
            if (r.keepSongs !== undefined && r.keepSongs !== prefs.keepSongs) {
                prefs = Object.assign({}, prefs, { keepSongs: r.keepSongs });
                try { st.write('prefs', prefs); } catch (e) { log('prefs: ' + e.message); }
                log('prefs: keep songs ' + (r.keepSongs ? 'on' : 'off'));
                saved.setOn(r.keepSongs);
            }
            // the item playing takes it at once, the next ones from their start (startPlayer)
            if (r.eq !== undefined && r.eq.join() !== eq().join()) {
                prefs = Object.assign({}, prefs, { eq: r.eq });
                // (a slider moving gives four a second: written once it is still)
                clearTimeout(eqTimer);
                eqTimer = setTimeout(keepEq, EQ_KEEP_MS);
                pb.tell('eq ' + eq().join(' '));
            }
            // (with nowhere to send it to there is no such setting)
            if (dbg.available && r.debugLog !== undefined && r.debugLog !== dbg.on()) {
                prefs = Object.assign({}, prefs, { debugLog: r.debugLog });
                try { st.write('prefs', prefs); } catch (e) { log('prefs: ' + e.message); }
                dbg.setOn(r.debugLog);
                if (login) dbg.learn({ url: login.url, code: login.userCode });
                log('prefs: debug log ' + (r.debugLog ? 'on' : 'off'));
            }
            const norm = typeof r.normalize === 'boolean' ? r.normalize : normalize();
            if (quality !== prefs.quality || height !== videoHeight() || (r.videoHeight && prefs.videoHeight === undefined) ||
                norm !== normalize() || (r.normalize !== undefined && prefs.normalize === undefined)) {
                // normalize is written once it was set (a file without it is off, docs/PROTOCOL.md prefs.json)
                prefs = Object.assign({}, prefs, { quality: quality, videoHeight: height }, typeof r.normalize === 'boolean' ? { normalize: norm } : {});
                try { st.write('prefs', prefs); } catch (e) { log('prefs: ' + e.message); }
                if (r.videoHeight) log('prefs: videos at ' + height + 'p');
                if (r.normalize !== undefined) log('prefs: even volume ' + (norm ? 'on' : 'off'));
            }
            return { prefs: prefsOut() };
        },
        mode: (r) => pb.mode(r),
        log: (r) => ({ lines: lg.lines(r.lines), start: lg.start() }),
        // contract 5 (F3): the queue in play order (queueitems.js describes its items; TIDAL is not asked), a jump in
        // it, an item put right after the one playing (looked up once when the service has not seen it: not-found)
        queue: (r) => markSaved(QI.answer(pb.page(r.offset || 0, r.limit || 50), (id, kind) => tracks.get(keyOf(kind, id)) || null)),
        // contract 8: the songs kept in the car, the last played first; no internet needed
        saved: (r) => { needLogin(); const all = saved.items(), at = r.offset || 0; return markSaved({ total: all.length, items: all.slice(at, at + (r.limit || 50)) }); },
        // contract 9: the app's own log lines, for the debug log; off: nothing is done with them
        debug: (r) => {
            if (dbg.on()) wake.check();
            if (r.lines.some((l) => l.text === 'route' && l.data && l.data.act === 'connect' && l.data.ok === true)) wake.routed();
            dbg.app({ version: r.app, lines: r.lines });
            return {};
        },
        jump: (r) => { needLogin(); if (!pb.jump(r.index)) throw codeError('bad-request', 'no item ' + r.index + ' in the queue'); return {}; },
        playNext: (r) => enqueue(r, pb.playNext),
        // contract 6: the same at the queue's end
        playLast: (r) => enqueue(r, pb.playLast),
        lyrics: require('./lyrics').createLyricsCommand({ tidal: tidal, needLogin: needLogin }),   // F5: lyrics.js, its own cache
        exit: () => { log('exit: asked by the app'); setTimeout(() => stop(0), 50); return {}; },
        favorite: (r) => fav.command(r),
    };
    Object.keys(lists).forEach((k) => { handlers[k] = (r) => Promise.resolve(list(r)).then(markSaved); });

    /** one request line -> Promise<answer> */
    function handleLine(line) {
        lastReq = mono();   // any line from the app: it is alive
        let r;
        try { r = JSON.parse(line); } catch (e) { r = undefined; }
        const c = check(r);
        if (!c.ok) return Promise.resolve({ id: c.id, ok: false, error: 'bad-request' });
        const at = mono();
        return Promise.resolve().then(() => handlers[r.cmd](r))
            .then((fields) => Object.assign({ id: c.id, ok: true }, fields || {}), (e) => errorAnswer(c.id, e))
            .catch((e) => errorAnswer(c.id, e))
            .then((a) => { try { debugCommand(r, at, a); } catch (e) { /* the answer goes out all the same */ } return a; });
    }

    /* ---------- the socket ---------- */
    let server = null;
    const conns = [];
    function onConnection(c) {
        conns.push(c);
        let buf = '';
        let dropping = false;
        let open = true;
        c.setEncoding('utf8');
        const send = (a) => {
            if (!open) return;
            try { c.write(JSON.stringify(a) + '\n'); } catch (e) { /* gone */ }
        };
        c.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                if (dropping) { dropping = false; continue; }   // the rest of an over-long line
                handleLine(line).then(send);
            }
            if (buf.length > MAX_LINE) {
                buf = '';
                if (!dropping) { dropping = true; send({ id: null, ok: false, error: 'bad-request', message: 'line too long' }); }
            }
        });
        c.on('error', () => { open = false; });
        c.on('close', () => { open = false; const k = conns.indexOf(c); if (k >= 0) conns.splice(k, 1); });
    }
    function listen(where) {
        server = net.createServer(onConnection);
        server.on('error', (e) => log('control socket: ' + e.message));
        return new Promise((resolve) => {
            if (typeof where === 'number') server.listen({ fd: where }, resolve);
            else {
                try { fs.unlinkSync(where); } catch (e) { /* none */ }
                server.listen(where, resolve);
            }
        });
    }

    /* ---------- start and end ---------- */
    let stopping = null;
    let lastReq = mono();
    let ticker = null;
    const watchMs = o.watchMs || WATCH_MS, idleMs = o.idleMs || IDLE_MS;
    /** the app's watch and the idle end; every tickMs */
    function tick() {
        if (stopping) return;
        if (dbg.on()) wake.check(); else wake.reset();
        online();
        const quiet = mono() - lastReq;
        if (pb.active()) {
            if (quiet > watchMs) { log('the app has not asked for ' + Math.round(quiet / 1000) + ' s: stopping playback'); pb.stop(); }
            return;
        }
        if (!login && quiet > idleMs) { log('idle for ' + Math.round(quiet / 60000) + ' minutes: ending'); stop(0); }
    }
    function start() {
        log('cmocan-tidal ' + VERSION);
        log('login: ' + (tidal.loggedIn() ? 'logged in' : 'logged out'));
        online();
        if (link) link.start();
        saved.check();
        startedMs = Math.round(process.uptime() * 1000);
        dbg.start();
        lagTimer = setInterval(measured, LAG_MS);
        ticker = setInterval(tick, o.tickMs || TICK_MS);
        // C0: where a cache could live, a few lines in the log once, a few seconds after the start (storage_probe.js)
        try { (o.storageProbe || storage.schedule)({ log: log, stateDir: o.stateDir }); } catch (e) { log('storage: ? (' + e.message + ')'); }
    }
    function stop(code) {
        if (stopping) return stopping;
        stopping = new Promise((resolve) => {
            endLogin(null);
            clearInterval(ticker); clearInterval(lagTimer);
            keepEq();
            tellPerf();
            conns.slice().forEach((c) => c.destroy());
            if (server) { try { server.close(); } catch (e) { /* closed */ } }
            resolve();
        }).then(() => pb.close()).then(() => saved.close()).then(() => (link ? link.stop() : null)).then(() => { dbg.close(); o.exit(code || 0); });
        return stopping;
    }

    return { listen: listen, start: start, stop: stop, tick: tick, status: status, handleLine: handleLine, netx: netx };
}

if (require.main === module) {
    // systemd passes the socket as fd 3 (LISTEN_FDS); outside it, CMOCAN_SOCK
    const fd = process.env.LISTEN_FDS && Number(process.env.LISTEN_FDS) >= 1 ? 3 : null;
    // the debug log's address: only here, as the car's service; run in any other way it sends nothing
    const svc = createService({ debugDest: fd !== null ? DEST.parse(DEST.DSN) : null });
    const where = fd !== null ? fd : (process.env.CMOCAN_SOCK || SOCK);
    svc.listen(where).then(() => {
        // the app installed after the socket was made: its group now (sockgroup.js, as the socket unit does)
        try { const g = require('./sockgroup').apply(process.env.CMOCAN_SOCK || SOCK); console.log('control socket: ' + (g === null ? 'root only' : 'group ' + g)); }
        catch (e) { console.log('control socket mode: ' + e.message); }
        svc.start();
    });
    process.on('SIGTERM', () => svc.stop(0));
    process.on('SIGINT', () => svc.stop(0));
}

module.exports = { createService: createService, VERSION: VERSION, NET_UID: NET_UID, check: check, leaseOnline: leaseOnline };

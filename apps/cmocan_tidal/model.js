'use strict';
/**
 * model.js - the app's state machine: reduce(state, event) -> state. Pure: no drawing, no I/O; the
 * state it is given is never changed (a new one is returned; the same object when nothing changes). Messages with a
 * title or a number in them are made in the language in use (i18n.js; sort.js is the other it requires).
 *
 * Screens: NO_SERVICE (the tool is missing or not answering), OFFLINE (no internet), LOGIN (the QR code), LIBRARY
 * (favourites, playlists, mixes, search), LIST (a stack of lists: tracks, albums, playlists, mixes, results),
 * NOW_PLAYING, ERROR (a message, back to where it came from).
 *
 * Events (event.type):
 *   status {state, id}        a `status` answer's state (id: its request id; an older one than applied is ignored);
 *                             its loginPending gives the code of a pending login, its loginError how one ended
 *   no-service                the client has no socket to talk to
 *   error {code, cmd, trackId} an error answer (contract codes) or the client's own (no-service, timeout, ...)
 *   login-requested           a login-start was sent;  login-started {url, userCode, expiresIn, now}: its answer
 *   tick {now}                the clock: a login code's expiry
 *   open-library, open-list {key, title, kind, source: {cmd, params}}, list-loaded {key, offset, total, items, stale, order, partial},
 *   list-failed {key, code}   (both may carry params, the ones asked with: an answer for others than the list has now, a page
 *                             that does not follow its rows, changes nothing; a failure of a list not on the screen is
 *                             kept with it and leads nowhere: the list, or its next page, is asked for again when the user comes
 *                             back to it; order: how a sorted list came, none from a service that cannot sort), open-now-playing, played {queue}, back, dismiss, cursor {sel, top}
 *   open-search               the search page (task S3): what was typed, a keyboard, the kinds, the results
 *   key {key, at}             a key of its keyboard: a character, 'DEL' or 'CLEAR' (at: the key's index, where the
 *                             controller then is)
 *   search-submit             the typing rested (search.js): the page's list becomes the text's (from MIN_QUERY
 *                             letters on it loads; the last results stay on the screen meanwhile)
 *   search-kind {kind}        tracks, albums, artists, playlists or videos: searched at once
 *   search-zone {zone, chip}  where the controller is on the search page: 'keys', 'results' (when there are any) or
 *                             'kinds' (chip: which one)
 *   driving {moving}          the car's speed (kept; search works while moving too: the owner, 2026-11-28)
 *   focus {area, bar, tab, row, key, cap}   where the controller is (U1): area 'page' (a list's row, a message's choice,
 *                             search's keys), 'caption' (the list's buttons in its caption, captionbar.js; cap: which one), 'bar' (bar: 0 BACK, 1 PLAY / PAUSE, 2 HOME), 'tabs' (tab: 0 LIBRARY,
 *                             1 NOW PLAYING, then SETTINGS), 'progress' (now playing's progress line), 'scale' (a video's
 *                             scale button over its picture, V2); row: a message page's choice; key: the search key's
 *                             index (keyboard.js)
 *   show-library              the LIBRARY tab: where the library was left (the list open, its row)
 *   show-queue                the list that plays (played's queue), on the playing track
 *   np-view {view}            now playing's view (Q5): 'lyrics' or 'queue' in place of the title and progress line,
 *                             null: the track's page again. Only on now playing with a track on; push left (back)
 *                             closes it first; leaving now playing closes it
 *   focus {area: 'buttons', btn}   now playing's button row (Q5, npbuttons.js): btn 0 to 5
 *   (F3) the queue view: np-view 'queue' opens it with npQueue { offset, want, total, index, items, loading, error, sel,
 *   top, sig } (items: the service's queue from `offset` on, in play order; want: where the next `queue` request starts:
 *   the playing item's place; sel / top: rows of items) and puts the controller on its rows (focus area 'queue', on
 *   the item after the playing one); closing it puts the controller on the Queue button.
 *   queue-loaded {offset, total, index, items}   an answer to `queue`: from `want` it replaces the rows (the controller on
 *                             the item after the playing one), right after them it adds a page; else ignored
 *   queue-failed {code}       queue-cursor {sel, top}   (the knob, a finger)
 *   favorite-known {kind, itemId, favorite}   whether an item is a favourite (asked when its row's menu opens): favKnown
 *   (contract 7) "Save to...": a list of kind 'picker' (open-list with track: { id, title, favorite }) over the list the track is in:
 *   the account's own playlists, under a first row for the favourites that needs no list (listview.js); it stays on the screen
 *   when they do not load
 *   picker-done {key}         something was chosen in it: that list closes, if it is still the one on the screen
 *   playlist-added {uuid, title, answer}   the answer to playlistAdd: a note, on whatever screen is on; the playlists load again
 *   (contract 7) moods and genres: lists with source.cmd 'browse', opened as kind 'pages' (rows that open the next page); list-loaded
 *   {kind} says what the page turned out to list, and the list is of that kind from then on
 *   (contract 7) folders-known {count}   how many playlist folders the account has (asked when Playlists opens): folders; only with
 *   some does that list's caption have the button to them. 0 again once logged out
 *   A status naming another item playing, another length or shuffle while the view is open asks for it again (the
 *   rows on the screen stay until the answer)
 *   notice {text}             a short line in the caption (Play next: what plays next)
 *   (wave A) a row's menu (rowmenu.js), opened by a finger held on the row or the
 *   knob's long press: rowMenu { key, row, top, items, sel } over the list; the controller is in it (area 'menu')
 *   row-menu {row, items}     opens it on row `row` of the list shown (items: ROW_MENU_ITEMS, the ones that row offers)
 *   caption-menu {btn, items, sel}   the same slot for the menu of a button in the caption (captionbar.js): rowMenu { key, btn,
 *                             top, items, sel }, sel: the item the controller starts on
 *   sort {order}              the favourites list shown sorted so (sort.js): asked for again from its first row, its key stays;
 *                             sort { <kind>: order } keeps it for the next time the list is opened, once it came so. When it
 *                             does not come, the rows that were there (the frame's prev) are shown again, with a note
 *   sort-known {orders}       the choices kept from before (sort.js load)
 *   row-menu-cursor {sel}     row-menu-close    (back closes it too, and so does anything that moves the list or
 *                             leaves it: another row, a scroll, another list or screen)
 *   favorite-set {kind, itemId, on}   the heart pressed (F1): the item playing's heart is `on` at once (optimistic)
 *                             and stays so over statuses until the answer comes (favPending: {kind, itemId, on, was})
 *   favorite-done {params, answer}    the favorite command's answer: ok, the heart is what it says and the favourites
 *                             list of that kind in the stack is loaded again when shown; an error puts the heart back
 *                             with a short note (FAV_NOTE; offline, busy, no answer: their own words; an old service's
 *                             bad-request: nothing), the screen staying (no-service and the login still lead away)
 *                             title: the playlist's, for the note when no answer came
 *                             say (a row's menu): a note says what was done, or that an old service cannot
 * open-list on now playing (a tap on the artist or the album): back from that list goes to now playing again.
 * A new screen or another list puts the controller on the page (now playing: on PLAY / PAUSE in the bar).
 * played {queue: {key, title, tracks}}: a track was started from a list; the screen stays (the owner's decision);
 * a video (contract 4) goes to now playing (open-now-playing, sent by tidal.js): videos are watched.
 * status.player.video (the picture's frame file, contract 4) is kept as player.video, or null.
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const SO = require('./sort');

const SCREENS = ['NO_SERVICE', 'OFFLINE', 'LOGIN', 'LIBRARY', 'LIST', 'NOW_PLAYING', 'ERROR'];
const LOGINS = ['logged-out', 'login-pending', 'logged-in'];
const LOGIN_ERRORS = ['login-expired', 'login-denied'];
const PLAYER_STATES = ['idle', 'loading', 'playing', 'paused', 'buffering', 'error'];
const NO_SERVICE_TEXT = 'The TIDAL service is not installed or not running';
const MAX_QUERY = 32;       // what the page's text line shows (the contract allows 200)
const MIN_QUERY = 2;        // a single letter is not searched
const SEARCH_KINDS = ['tracks', 'albums', 'artists', 'playlists', 'videos'];
const SEARCH_ZONES = ['keys', 'results', 'kinds'];
const KEY_START = 10;       // Q (keyboard.js START)
const MAX_KEYS = 64;
const AREAS = ['page', 'bar', 'tabs', 'progress', 'scale', 'buttons', 'queue', 'caption'];
// what a page of `browse` can list (listview.js has rows for them)
const PAGE_KINDS = ['pages', 'tracks', 'albums', 'artists', 'playlists', 'mixes'];
const NP_VIEWS = ['lyrics', 'queue'];
const NP_BUTTONS = 6;       // npbuttons.js IDS
const QUEUE_BTN = 5;        // npbuttons.js IDS.indexOf('queue')
// a caption button's menu (captionbar.js): the ids of its items
const CAPTION_MENUS = { sort: Object.keys(SO.LABELS), more: ['radio', 'albums', 'singles', 'similar', 'videos'] };
const ROW_MENU_ITEMS = ['play', 'shuffle', 'next', 'last', 'radio', 'album', 'artist', 'albums', 'similar', 'save', 'favorite'];   // rowmenu.js ITEMS
const BAR_BUTTONS = 3;

const NO_SORT_TEXT = 'TIDAL could not sort this list';
const NO_RADIO_TEXT = 'No radio for this track', NO_ARTIST_RADIO_TEXT = 'No radio for this artist';
/** what each error code does: the screen it leads to (null: the screen stays) and the message shown */
const ERRORS = {
    // the contract's codes (docs/PROTOCOL.md section 1)
    'offline': { screen: 'OFFLINE', message: 'No internet' },
    'not-logged-in': { screen: 'LOGIN', message: 'Please log in' },
    'login-expired': { screen: 'LOGIN', message: 'Please log in again' },
    'not-found': { screen: 'ERROR', message: 'Not found' },
    'not-available': { screen: null, message: 'This track cannot be played here' },
    'rate-limited': { screen: 'ERROR', message: 'Busy, try again shortly' },
    'tidal-error': { screen: 'ERROR', message: 'TIDAL error' },
    'bad-request': { screen: null, message: '' },
    'busy': { screen: null, message: 'The service is busy, trying again' },
    // the client's own (client.js)
    'no-service': { screen: 'NO_SERVICE', message: NO_SERVICE_TEXT },
    'timeout': { screen: null, message: 'The service did not answer' },
    'disconnected': { screen: null, message: 'The connection to the service was lost' },
    'bad-answer': { screen: null, message: 'The service sent something unexpected' },
    'closed': { screen: null, message: '' },
};
const UNKNOWN_ERROR = { screen: null, message: 'Something went wrong' };
// F1: the heart's change failed (TIDAL refused it: the QR login may not be allowed to write)
const FAV_NOTE = 'Can\'t change favourites';
const OLD_SERVICE_TEXT = 'The TIDAL service needs an update';
// the service is from before this app: an update that did not reach it (the old one still runs), or one of the app alone
const TOO_OLD_TEXT = 'The TIDAL service is too old: update it in the Store or restart the head unit';
/** version a (x.y.z) is from before b; false when one of them is no version */
function older(a, b) {
    const n = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null), x = n(a), y = n(b);
    if (!x || !y) return false;
    const i = x.findIndex((v, k) => v !== y[k]);
    return i >= 0 && x[i] < y[i];
}
const WAIT_TEXT = 'TIDAL asked to wait a moment. Try again shortly.';   // rate-limited: a list, the queue, the error page
// the list of the songs kept in the car, empty
const SAVED_TEXT = 'No songs are kept in the car yet.';
const SAVED_HOW = 'With "Keep songs" on in Settings, songs you listen to are kept in the car. The ones you play most stay.';
const FAV_OWN_WORDS = ['offline', 'rate-limited', 'busy', 'timeout', 'disconnected'];
/** goes with a message that reports something done; a new one each time, so that reduce() knows it from the last note's */
const DONE = () => ({});
const NO_ANSWER = ['timeout', 'disconnected', 'bad-answer', 'closed'];
const FAV_LEAVE = ['no-service', 'not-logged-in', 'login-expired'];

function initial() {
    return {
        screen: 'NO_SERVICE', starting: true, message: null, back: null,
        noteDone: null,   // message says that something is done (DONE()): a tick; null: a warning
        service: { login: null, online: null, version: null, prefs: null },
        player: null, statusId: 0,
        login: null,
        folders: 0,
        stack: [],
        library: { sel: 0, top: 0 },
        search: { query: '', zone: 'keys', key: KEY_START, kind: 'tracks', chip: 0 },
        moving: false,
        offlineBrowse: false,
        unavailable: {},
        focus: { area: 'page', bar: 1, tab: 0, row: 0, btn: 0, cap: null },
        npView: null,
        npQueue: null,
        rowMenu: null,
        favPending: null,
        favKnown: {},
        queue: null,
        sort: {},
        errorCode: null,
        account: 0,
    };
}
/** what belongs to the account that was logged in goes (the sort order is the driver's); account: another number, so that
 *  tidal.js drops the answers still on their way */
function forgetAccount(s) {
    const o = initial(), n = assign(s, { account: s.account + 1, back: null });
    ['stack', 'library', 'search', 'unavailable', 'npView', 'npQueue', 'rowMenu', 'favPending', 'favKnown', 'queue', 'offlineBrowse', 'folders'].forEach((k) => { n[k] = o[k]; });
    return n;
}

/* ---------- small helpers ---------- */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && isFinite(v);
const isIndex = (v) => typeof v === 'number' && isFinite(v) && v >= 0 && Math.floor(v) === v;
function assign(a, b) { const o = {}; Object.keys(a).forEach((k) => { o[k] = a[k]; }); Object.keys(b).forEach((k) => { o[k] = b[k]; }); return o; }
function top(s) { return s.stack.length ? s.stack[s.stack.length - 1] : null; }
function withFrame(s, i, f) { const st = s.stack.slice(); st[i] = f; return assign(s, { stack: st }); }
function withTop(s, f) { const st = s.stack.slice(); st[st.length - 1] = f; return assign(s, { stack: st }); }

/** a track (or a video: kind 'video') from the service, or null when it is not one (rule R1: what comes may be anything) */
function cleanTrack(t) {
    if (!isObj(t) || typeof t.title !== 'string') return null;
    const o = {
        id: t.id, title: t.title,
        artists: Array.isArray(t.artists) ? t.artists.filter((a) => typeof a === 'string') : [],
        album: isObj(t.album) && typeof t.album.title === 'string' ? { id: t.album.id, title: t.album.title } : null,
        coverId: typeof t.coverId === 'string' ? t.coverId : null,
        duration: isNum(t.duration) ? t.duration : null,
        streamReady: t.streamReady !== false, explicit: t.explicit === true,
    };
    if (t.kind === 'video') o.kind = 'video';
    if (isNum(t.artistId)) o.artistId = t.artistId;
    return o;
}
// the frame file a video's picture is in, as mgu-render takes it: /dev/shm/mgu-video-<name>, letters, digits, - _ .
const VIDEO_FILE = /^\/dev\/shm\/mgu-video-[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;
const videoSide = (v) => isIndex(v) && v >= 16 && v <= 2048;
/** status.player.video: { file, width, height } while a video's picture is there, else null (also for garbage: R1) */
function cleanVideo(v) {
    if (!isObj(v) || typeof v.file !== 'string' || !VIDEO_FILE.test(v.file) || !videoSide(v.width) || !videoSide(v.height)) return null;
    return { file: v.file, width: v.width, height: v.height };
}
function cleanPlayer(p) {
    if (!isObj(p)) return null;
    return {
        state: PLAYER_STATES.indexOf(p.state) >= 0 ? p.state : 'idle',
        track: cleanTrack(p.track),
        position: isNum(p.position) && p.position >= 0 ? p.position : 0,
        duration: isNum(p.duration) && p.duration > 0 ? p.duration : null,
        queueIndex: isNum(p.queueIndex) ? p.queueIndex : -1,
        queueLength: isNum(p.queueLength) ? p.queueLength : 0,
        quality: typeof p.quality === 'string' ? p.quality : null,
        error: typeof p.error === 'string' ? p.error : null,
        video: cleanVideo(p.video),
        // contract 5 (optional: a service before it sends none): the heart (null: not known), the play modes
        favorite: typeof p.favorite === 'boolean' ? p.favorite : null,
        shuffle: p.shuffle === true,
        repeat: ['off', 'all', 'one'].indexOf(p.repeat) >= 0 ? p.repeat : 'off',
        skipped: Array.isArray(p.skipped) ? p.skipped.filter((k) => isObj(k) && isNum(k.id) && k.id > 0).map((k) => ({ id: k.id, error: typeof k.error === 'string' ? k.error : '' })) : [],
    };
}

/** the title of a track in the lists open (or playing), or null */
function titleOf(s, id) {
    for (let i = s.stack.length - 1; i >= 0; i--) {
        const it = s.stack[i].items.filter((x) => isObj(x) && x.id === id && typeof x.title === 'string')[0];
        if (it) return it.title;
    }
    return s.player && s.player.track && s.player.track.id === id ? s.player.track.title : null;
}
const SKIP_REASON = { 'not-available': 'not available', 'not-found': 'not found' };
/** tracks the service passed over that this state has not seen yet: greyed out, and told (not on the first
 *  status: those were there before the app started) */
function onSkipped(before, n) {
    const now = n.player ? n.player.skipped : [];
    const was = before.player ? before.player.skipped : null;
    const seen = {};
    (was || []).forEach((k) => { seen[k.id] = true; });
    const fresh = now.filter((k) => !seen[k.id]);
    if (!fresh.length) return n;
    const u = assign(n.unavailable, {});
    fresh.forEach((k) => { u[k.id] = true; });
    let r = assign(n, { unavailable: u });
    if (!was) return r;
    const k = fresh[0], why = I.t(SKIP_REASON[k.error] || 'could not be played'), title = titleOf(n, k.id);
    let text;
    if (fresh.length > 1) text = I.n(fresh.length, 'Skipped {0} track that could not be played', 'Skipped {0} tracks that could not be played');
    else if (title) text = I.t('Skipped: {0} ({1})', title, why);
    else text = I.t('Skipped 1 track ({0})', why);
    r = assign(r, { message: text });
    return r;
}

/** a pending login's code from status.loginPending: {url, userCode, expiresAt}, or null when it is not one (R1) */
function pendingCode(lp) {
    if (!isObj(lp) || typeof lp.url !== 'string' || !/^https:\/\//.test(lp.url) || typeof lp.userCode !== 'string' || !lp.userCode || !isNum(lp.expiresAt)) return null;
    return { url: lp.url, userCode: lp.userCode, expiresAt: lp.expiresAt };
}

/* ---------- the queue view (F3) ---------- */
/** what the queue view's rows depend on: the item playing, its place, the queue's length, shuffle */
function queueSig(s) {
    const p = s.player;
    return p ? [p.queueIndex, p.queueLength, p.track ? (p.track.kind || 'track') + p.track.id : '', p.shuffle].join('|') : '';
}
function openQueue(s) {
    const i = s.player && s.player.queueIndex >= 0 ? s.player.queueIndex : 0;
    return { offset: i, want: i, total: null, index: i, items: [], loading: true, error: null, sel: 0, top: 0, sig: queueSig(s) };
}
/** an item of the queue as the rows show it: the service's object, or its place kept (rule R1) */
function queueItem(t) { return cleanTrack(t) || { id: isObj(t) ? t.id : null, title: '', artists: [], album: null, coverId: null, duration: null, streamReady: true, explicit: false }; }
function onQueueLoaded(s, ev) {
    const q = s.npQueue;
    if (!q || !isIndex(ev.offset) || !Array.isArray(ev.items)) return s;
    const total = isIndex(ev.total) ? ev.total : null, index = isNum(ev.index) ? ev.index : -1;
    const items = ev.items.map(queueItem);
    if (q.loading && ev.offset === q.want) {
        // rows from the item playing on; an answer whose playing item is elsewhere is asked for again from there
        const again = index >= 0 && index !== ev.offset;
        return assign(s, { npQueue: assign(q, { offset: ev.offset, total: total, index: index, items: items, loading: again, want: again ? index : ev.offset, error: null,
            sel: Math.min(1, Math.max(0, items.length - 1)), top: 0 }) });
    }
    if (!q.loading && ev.offset === q.offset + q.items.length && items.length) {
        return assign(s, { npQueue: assign(q, { items: q.items.concat(items), total: total, index: index }) });
    }
    return s;
}

/** the screen the app's state calls for when it is not in a page of its own */
function baseScreen(s) {
    if (s.service.online === false && !s.offlineBrowse) return 'OFFLINE';
    if (s.service.login !== 'logged-in') return 'LOGIN';
    return s.stack.length ? 'LIST' : 'LIBRARY';
}
function goTo(s, screen, message) {
    if (screen === s.screen && message === undefined) return s;
    return assign(s, { screen: screen, message: message === undefined ? (screen === 'OFFLINE' ? 'No internet' : null) : message });
}

/* ---------- the events ---------- */
function onStatus(s, ev) {
    const raw = ev.state;
    if (!isObj(raw)) return s;
    if (isNum(ev.id) && ev.id < s.statusId) return s;           // a late answer to an older request
    const was = s.service.login;
    if (was === 'logged-in' && LOGINS.indexOf(raw.login) >= 0 && raw.login !== was) s = forgetAccount(s);
    const service = {
        login: LOGINS.indexOf(raw.login) >= 0 ? raw.login : s.service.login,
        online: typeof raw.online === 'boolean' ? raw.online : s.service.online,
        version: typeof raw.version === 'string' ? raw.version : s.service.version,
        prefs: isObj(raw.prefs) ? raw.prefs : s.service.prefs,
    };
    let n = assign(s, { folders: service.login === 'logged-in' ? s.folders : 0, service: service, starting: false, statusId: isNum(ev.id) ? ev.id : s.statusId });
    if (raw.player !== undefined) {
        n.player = cleanPlayer(raw.player);
        // F1: the heart pressed, its answer not here yet: as pressed
        const fp = s.favPending;
        if (fp && n.player && playingIs(n, fp.kind, fp.itemId)) n.player.favorite = fp.on;
        n = onSkipped(s, n);
    }
    // the queue view: what plays changed, so the queue is asked for again from the item playing
    if (n.npQueue && queueSig(n) !== n.npQueue.sig) n.npQueue = assign(n.npQueue, { want: Math.max(0, n.player ? n.player.queueIndex : 0), loading: true, error: null, sig: queueSig(n) });
    if (service.online) n.offlineBrowse = false;
    // the login code: gone once logged in; a pending one's code from the status (the app may have restarted);
    // ended (expired, or refused on the phone) when the service gives up on it
    const lp = pendingCode(raw.loginPending), lerr = LOGIN_ERRORS.indexOf(raw.loginError) >= 0 ? raw.loginError : null;
    if (service.login === 'logged-in') n.login = null;
    else if (service.login === 'login-pending') {
        if (lp && (!n.login || !n.login.url || n.login.url !== lp.url)) n.login = { requesting: false, url: lp.url, userCode: lp.userCode, expiresAt: lp.expiresAt, expired: false };
    } else if (service.login === 'logged-out') {
        const watched = n.login && n.login.url && !n.login.expired && was === 'login-pending';
        if (watched) n.login = assign(n.login, { expired: true, denied: lerr === 'login-denied' });
        else if (!n.login && lerr) n.login = { requesting: false, url: null, userCode: null, expiresAt: null, expired: true, denied: lerr === 'login-denied' };
    }
    // the screen
    const cur = s.screen;
    if (cur === 'ERROR') return n;
    let want = cur;
    if (cur === 'NO_SERVICE' || cur === 'OFFLINE' || cur === 'LOGIN') want = baseScreen(n);
    else if (service.login !== 'logged-in') want = 'LOGIN';
    else if (service.online === false && !n.offlineBrowse && cur !== 'NOW_PLAYING') want = 'OFFLINE';
    if (want !== cur) n = goTo(n, want);
    return n;
}

function onError(s, code, extra) {
    const e = ERRORS[code] || UNKNOWN_ERROR;
    let n = s;
    // a track without a radio (F6): the track itself is fine
    if (extra && extra.cmd === 'radio') {
        if (code === 'not-available') return assign(n, { message: extra.artistId ? NO_ARTIST_RADIO_TEXT : NO_RADIO_TEXT });
        // (an artist's is contract 7's)
        if (code === 'bad-request' && extra.artistId) return assign(n, { message: OLD_SERVICE_TEXT });
        // it can take a while: what the user went on to stays on the screen
        if (e.screen === 'ERROR') return assign(n, { message: e.message });
    }
    if (code === 'not-available' && extra && extra.trackId != null) {
        const u = assign(s.unavailable, {});
        u[extra.trackId] = true;
        n = assign(n, { unavailable: u });
    }
    if (code === 'login-expired' || code === 'not-logged-in') n = assign(forgetAccount(n), { login: null });
    if (code === 'no-service') n = assign(n, { starting: false });
    if (!e.screen) return assign(n, { message: e.message });
    if (e.screen === 'ERROR') return assign(n, { screen: 'ERROR', message: e.message, errorCode: code, back: s.screen === 'ERROR' ? s.back : s.screen });
    if (e.screen === 'OFFLINE') n = assign(n, { offlineBrowse: false });
    return assign(n, { screen: e.screen, message: e.message });
}

/* ---------- the heart (F1) ---------- */
/** the item playing is this one (videos and tracks have separate ids) */
function playingIs(s, kind, id) {
    const t = s.player && s.player.track;
    return !!(t && (kind === 'track' || kind === 'video') && t.id === id && (t.kind === 'video') === (kind === 'video'));
}
function onFavoriteSet(s, ev) {
    if ((ev.kind !== 'track' && ev.kind !== 'video') || typeof ev.on !== 'boolean' || !playingIs(s, ev.kind, ev.itemId)) return s;
    return assign(s, { player: assign(s.player, { favorite: ev.on }), favPending: { kind: ev.kind, itemId: ev.itemId, on: ev.on, was: s.player.favorite } });
}
/** the lists in the stack that stale(source) says yes to: loaded again when shown, their rows kept meanwhile. Not "Save to...":
 *  a choice that is open must not move under the cursor (the next press would save to another playlist) */
function reloadLists(s, stale) {
    let changed = false;
    const st = s.stack.map((f) => {
        if (!f.source || f.kind === 'picker' || !stale(f.source)) return f;
        changed = true;
        return assign(f, { loading: true, total: null, error: null, reload: true, asked: (f.asked || 0) + 1 });
    });
    return changed ? assign(s, { stack: st }) : s;
}
// the lists that have or count playlists
const PLAYLIST_LISTS = ['playlists', 'folders', 'folder'];
/** the list a kind of favourite is in: 'tracks', 'videos', 'albums', 'artists' of the favourites, the playlists, the mixes */
const reloadFavorites = (s, kind) => reloadLists(s, (q) => (kind === 'playlist' ? PLAYLIST_LISTS.indexOf(q.cmd) >= 0 : kind === 'mix' ? q.cmd === 'mixes' : q.cmd === 'favorites' && isObj(q.params) && q.params.kind === kind + 's'));
/** a change TIDAL has not confirmed: it may have been made all the same */
const noAnswer = (title) => I.t('No answer from TIDAL yet. Check {0}.', title || I.t('Playlists'));
function onPlaylistAdded(s, ev) {
    const a = isObj(ev.answer) ? ev.answer : { ok: false, error: 'bad-answer' }, title = typeof ev.title === 'string' ? ev.title : '';
    const say = (n, text) => assign(n, { message: text });
    const done = (n, text) => assign(n, { message: text, noteDone: DONE() });
    if (a.ok && a.added === false) return done(s, I.t('Already in {0}', title));
    if (!a.ok && FAV_LEAVE.indexOf(a.error) >= 0) return onError(s, a.error, {});
    if (!a.ok && a.error === 'bad-request') return say(s, OLD_SERVICE_TEXT);
    // (without an answer it may be there all the same)
    const n = reloadLists(s, (q) => PLAYLIST_LISTS.indexOf(q.cmd) >= 0 || (q.cmd === 'playlist' && isObj(q.params) && q.params.uuid === ev.uuid));
    if (a.ok) return done(n, I.t('Added to {0}', title));
    if (NO_ANSWER.indexOf(a.error) >= 0) return say(n, noAnswer(title));
    return say(n, FAV_OWN_WORDS.indexOf(a.error) >= 0 ? ERRORS[a.error].message : I.t('Can\'t add to {0}', title));
}
function onFavoriteDone(s, ev) {
    const q = isObj(ev.params) ? ev.params : {};
    const a = isObj(ev.answer) ? ev.answer : { ok: false, error: 'bad-answer' };
    const fp = s.favPending;
    const mine = !!(fp && fp.kind === q.kind && fp.itemId === q.itemId && fp.on === q.on);
    let n = mine ? assign(s, { favPending: null }) : s;
    const here = mine && playingIs(n, q.kind, q.itemId);
    if (a.ok) {
        const v = typeof a.favorite === 'boolean' ? a.favorite : q.on === true;
        // (from a row's menu: the item playing's heart follows, unless a press on the heart itself is on its way)
        if (here || (ev.say && !n.favPending && playingIs(n, q.kind, q.itemId))) n = assign(n, { player: assign(n.player, { favorite: v }) });
        n = onFavoriteKnown(n, { kind: q.kind, itemId: q.itemId, favorite: v });
        if (ev.say) n = assign(n, { message: v ? 'Added to favourites' : 'Removed from favourites', noteDone: DONE() });
        return reloadFavorites(n, q.kind);
    }
    if (here) n = assign(n, { player: assign(n.player, { favorite: fp.was }) });
    const code = typeof a.error === 'string' ? a.error : 'bad-answer';
    if (FAV_LEAVE.indexOf(code) >= 0) return onError(n, code, {});
    if (code === 'bad-request') return ev.say ? assign(n, { message: OLD_SERVICE_TEXT }) : n;   // an older service
    // (a playlist: the service goes on, it may still come true)
    if (q.kind === 'playlist' && ev.say && NO_ANSWER.indexOf(code) >= 0) return assign(reloadFavorites(n, q.kind), { message: noAnswer(ev.title) });
    return assign(n, { message: FAV_OWN_WORDS.indexOf(code) >= 0 ? ERRORS[code].message : FAV_NOTE });
}

function onFavoriteKnown(s, ev) {
    if (typeof ev.kind !== 'string' || !(isNum(ev.itemId) || (typeof ev.itemId === 'string' && ev.itemId)) || typeof ev.favorite !== 'boolean') return s;
    const o = {};
    o[ev.kind + ':' + ev.itemId] = ev.favorite;
    return assign(s, { favKnown: assign(s.favKnown, o) });
}

function onBack(s) {
    switch (s.screen) {
        case 'ERROR': {
            const to = s.back && s.back !== 'ERROR' ? s.back : baseScreen(s);
            return assign(s, { screen: to === 'LIST' && !s.stack.length ? 'LIBRARY' : to, message: null, back: null });
        }
        case 'NOW_PLAYING': {
            if (s.npView) return assign(s, { npView: null });
            const to = s.back === 'LIST' && s.stack.length ? 'LIST' : 'LIBRARY';
            return assign(s, { screen: to, back: null });
        }
        case 'LIST': {
            const st = s.stack.slice(0, -1);
            if (top(s) && top(s).fromPlaying && trackOn(s)) return assign(s, { stack: st, screen: 'NOW_PLAYING', back: st.length ? 'LIST' : 'LIBRARY' });
            return assign(s, { stack: st, screen: st.length ? 'LIST' : 'LIBRARY' });
        }
        default: return s;
    }
}

/** a favourites list's parameters, in the order chosen for it (TIDAL's own order goes without) */
function sorted(params, orders) {
    const o = orders[params.kind];
    return SO.has(params.kind, o) && o !== SO.ORDERS[params.kind][0] ? { kind: params.kind, order: o } : { kind: params.kind };
}
function onSort(s, ev) {
    const f = top(s), was = s.screen === 'LIST' ? SO.orderOf(f) : null;
    if (!was || !SO.has(f.source.params.kind, ev.order)) return s;
    const n = assign(s, { focus: assign(s.focus, { area: 'page', cap: null }) });
    if (ev.order === was) return n;
    const o = {};
    o[f.source.params.kind] = ev.order;
    // (what can be read now, should the new order not come; sorted twice before an answer: the rows before the first)
    return withTop(n, assign(reloaded(f, sorted(f.source.params, o)), { prev: f.prev || (f.items.length ? f : null), sorting: ev.order }));
}
/** a list in an order of its own did not come: the rows there were before, else the list as TIDAL has it, and why */
function onSortFailed(s, i, code) {
    const f = s.stack[i], st = s.stack.slice();
    const own = FAV_OWN_WORDS.indexOf(code) >= 0 ? ERRORS[code].message : NO_SORT_TEXT;
    st[i] = f.prev || reloaded(f, sorted(f.source.params, {}));
    const n = assign(s, { stack: st });
    if (FAV_LEAVE.indexOf(code) >= 0) return onError(n, code, {});
    return s.screen === 'LIST' && i === s.stack.length - 1 ? assign(n, { message: own }) : n;
}
/** list f asked for again from its first row, with other parameters */
function reloaded(f, params) {
    return assign(f, { source: { cmd: f.source.cmd, params: params }, items: [], total: null, loading: true, error: null, stale: false, reload: false, prev: null, sorting: null, sel: 0, top: 0 });
}

function newFrame(ev, s) {
    const params = isObj(ev.source.params) ? ev.source.params : {}, t = ev.kind === 'picker' && isObj(ev.track) ? ev.track : null;
    return assign(t ? { track: { id: t.id, title: t.title, favorite: t.favorite === true } } : {}, {
        key: ev.key, title: typeof ev.title === 'string' ? ev.title : '', kind: ev.kind || 'tracks',
        source: { cmd: ev.source.cmd, params: ev.source.cmd === 'favorites' ? sorted(params, s.sort) : params },
        items: [], total: null, loading: true, error: null, stale: false, sel: 0, top: 0,
    });
}
/**
 * the search page's list: the results of `query` for `kind` (kind 'search', of: the kind its items are). It loads from
 * MIN_QUERY letters on; while it does, the results on the screen before (prev, of the same kind) stay
 */
function searchFrame(query, kind, prev) {
    const loads = query.length >= MIN_QUERY;
    const keep = loads && prev && prev.kind === 'search' && prev.of === kind ? prev.items : [];
    return {
        key: 'search:' + kind + ':' + query, title: query ? I.t('Search: {0}', query) : I.t('Search'), kind: 'search', of: kind,
        source: { cmd: 'search', params: { query: query, kind: kind } },
        items: keep, total: null, loading: loads, error: null, stale: false, sel: 0, top: 0,
    };
}
const onSearch = (s) => { const f = top(s); return s.screen === 'LIST' && !!f && f.kind === 'search'; };
/** the search page's list made the one of the text typed and the kind chosen (nothing changes when it is that already) */
function submitSearch(s) {
    if (!onSearch(s)) return s;
    const f = top(s), q = s.search.query.trim();
    if (f.source.params.query === q && f.source.params.kind === s.search.kind) return s;
    const n = withTop(s, searchFrame(q, s.search.kind, f));
    // the controller was on results that are gone: back to the keys
    return s.search.zone === 'results' && !top(n).items.length ? assign(n, { search: assign(n.search, { zone: 'keys' }) }) : n;
}
/** a list answer (its params, when it carries them) is for what list f asks for now */
function sameParams(f, ev) { return ev.params === undefined || JSON.stringify(ev.params) === JSON.stringify(f.source.params); }
function frameIndex(s, key) { for (let i = s.stack.length - 1; i >= 0; i--) if (s.stack[i].key === key) return i; return -1; }

/** where the controller goes on a screen it comes to: the page (now playing with a track: PLAY / PAUSE in the bar) */
function arrive(n, s) {
    const np = n.screen === 'NOW_PLAYING';
    return { area: np && trackOn(n) ? 'bar' : 'page', bar: np ? 1 : s.focus.bar, tab: np ? 1 : 0, row: 0, btn: s.focus.btn || 0, cap: null };
}
/** which item of TIDAL's a list row is */
function itemKey(it) { return isObj(it) ? JSON.stringify([it.kind, it.uuid || it.id]) : null; }
function reduce(s, ev) {
    let n = step(s, ev);
    if (n === s) return n;
    // the note went, or another took its place: its kind goes with it
    if (n.noteDone && (!n.message || (n.noteDone === s.noteDone && n.message !== s.message))) n = assign(n, { noteDone: null });
    // now playing's view (lyrics, queue) ends with the screen, or when nothing is on any more
    if (n.npView && (n.screen !== 'NOW_PLAYING' || !trackOn(n))) n = assign(n, { npView: null });
    // the queue view closed: its rows go, the controller on its rows goes to the Queue button
    if (n.npQueue && n.npView !== 'queue') n = assign(n, { npQueue: null, focus: n.focus.area === 'queue' ? assign(n.focus, { area: 'buttons', btn: QUEUE_BTN }) : n.focus });
    // a row's menu (wave A) belongs to its row where it was opened: anything that moves or leaves the list closes it
    if (n.rowMenu) {
        const f = top(n), m = n.rowMenu;
        const gone = !f || (m.btn ? captionButtons(n).indexOf(m.btn) < 0 : f.sel !== m.row || !(m.row < f.items.length));
        // (loaded again: another item may be at that row, and what is chosen is done to that one)
        const other = !m.btn && s.rowMenu === m && !gone && itemKey(top(s).items[m.row]) !== itemKey(f.items[m.row]);
        if (n.screen !== 'LIST' || gone || other || f.key !== m.key || f.top !== m.top) n = assign(n, { rowMenu: null });
    }
    const a = top(s), b = top(n);
    // (the search page's list changes with the text typed: the same page, the controller stays where it is)
    const typed = a && b && a.kind === 'search' && b.kind === 'search';
    if (n.screen !== s.screen || n.stack.length !== s.stack.length || (a && b && a.key !== b.key && !typed)) {
        // come back to a list that failed while another screen was on: asked for again (not from the page its own failure
        // led to: that would go in a circle)
        // (with rows: only a later page failed; without its error it is asked for again, listview.js needMore)
        const again = n.screen === 'LIST' && ['LIST', 'LIBRARY', 'NOW_PLAYING'].indexOf(s.screen) >= 0 && b.error;
        if (again && (b.items.length || b.kind !== 'search')) n = withTop(n, assign(b, { loading: !b.items.length, error: null }));
        return assign(n, { focus: arrive(n, s) });
    }
    return n;
}

function onFocus(s, ev) {
    const o = {};
    if (ev.area !== undefined) { if (AREAS.indexOf(ev.area) < 0) return s; o.area = ev.area; }
    if (ev.bar !== undefined) { if (!isIndex(ev.bar) || ev.bar >= BAR_BUTTONS) return s; o.bar = ev.bar; }
    if (ev.tab !== undefined) { if (!isIndex(ev.tab) || ev.tab > 9) return s; o.tab = ev.tab; }
    if (ev.row !== undefined) { if (!isIndex(ev.row) || ev.row > 9) return s; o.row = ev.row; }
    if (ev.btn !== undefined) { if (!isIndex(ev.btn) || ev.btn >= NP_BUTTONS) return s; o.btn = ev.btn; }
    if (ev.cap !== undefined) { if (captionButtons(s).indexOf(ev.cap) < 0) return s; o.cap = ev.cap; }
    let n = s;
    if (ev.key !== undefined) {
        if (!isIndex(ev.key) || ev.key >= MAX_KEYS) return s;
        if (ev.key !== s.search.key) n = assign(n, { search: assign(s.search, { key: ev.key }) });
    }
    const changed = Object.keys(o).filter((k) => o[k] !== s.focus[k]);
    return changed.length ? assign(n, { focus: assign(s.focus, o) }) : n;
}

/** the list that plays, on the playing track (push right on now playing); one that is gone or sorted anew since: nothing */
function showQueue(s) {
    const q = s.queue, i = q ? frameIndex(s, q.key) : -1;
    if (i < 0) return s;
    const f = s.stack[i], id = s.player && s.player.track ? s.player.track.id : null;
    // sorted another way since: not the order that plays any more
    if (q.order && q.order !== SO.orderOf(f)) return s;
    let j = -1;
    if (id != null) for (let k = 0; k < f.items.length; k++) if (isObj(f.items[k]) && f.items[k].id === id) { j = k; break; }
    const st = s.stack.slice(0, i + 1);
    if (j >= 0) st[i] = assign(f, { sel: j, top: Math.max(0, j - 2) });
    return assign(s, { screen: 'LIST', stack: st, back: null, message: null });
}

/** a menu's items: some of `all`, each once */
function someOf(items, all) { return Array.isArray(items) && !!items.length && Array.isArray(all) && items.every((x, i) => all.indexOf(x) >= 0 && items.indexOf(x) === i); }

/** row j of frame f can be played (or opened): not a track the service cannot stream */
function playable(s, f, j) {
    if (f.kind !== 'tracks' && f.kind !== 'search') return true;
    const it = f.items[j];
    return !isObj(it) || (it.streamReady !== false && !(s.unavailable && s.unavailable[it.id]));
}

function step(s, ev) {
    if (!isObj(ev) || typeof ev.type !== 'string') return s;
    switch (ev.type) {
        case 'status': return onStatus(s, ev);
        case 'no-service': return assign(s, { screen: 'NO_SERVICE', starting: false, message: NO_SERVICE_TEXT });
        case 'error': return typeof ev.code === 'string' ? onError(s, ev.code, ev) : s;
        case 'login-requested': return assign(s, { login: { requesting: true, url: null, userCode: null, expiresAt: null, expired: false } });
        case 'login-started': {
            if (typeof ev.url !== 'string' || !ev.url) return s;
            const now = isNum(ev.now) ? ev.now : 0, secs = isNum(ev.expiresIn) && ev.expiresIn > 0 ? ev.expiresIn : 300;
            return assign(s, { login: { requesting: false, url: ev.url, userCode: typeof ev.userCode === 'string' ? ev.userCode : '', expiresAt: now + secs * 1000, expired: false } });
        }
        case 'login-failed': {
            const e = ERRORS[ev.code] || UNKNOWN_ERROR;
            return assign(s, { login: { requesting: false, url: null, userCode: null, expiresAt: null, expired: false, failed: true }, message: e.message || 'Could not get a login code' });
        }
        case 'tick': {
            if (!isNum(ev.now) || !s.login || !s.login.url || s.login.expired || !(ev.now >= s.login.expiresAt)) return s;
            return assign(s, { login: assign(s.login, { expired: true }) });
        }
        case 'open-library':
            if (s.service.login !== 'logged-in') return s;
            return assign(s, { screen: 'LIBRARY', stack: [], message: null, back: null, offlineBrowse: s.service.online === false,
                library: { sel: 0, top: 0 }, focus: assign(s.focus, { area: 'page' }) });
        case 'folders-known': return s.service.login === 'logged-in' && isNum(ev.count) ? assign(s, { folders: ev.count }) : s;
        case 'open-list':
            if (typeof ev.key !== 'string' || !isObj(ev.source) || typeof ev.source.cmd !== 'string') return s;
            // (from the page that says there is no internet: the lists that work without)
            if (s.screen === 'OFFLINE') s = assign(s, { offlineBrowse: true, back: null });
            if (s.screen === 'NOW_PLAYING') {
                // (the list left there already is this one: shown again, not twice in the stack)
                const f = top(s), here = f && f.key === ev.key;
                return assign(s, { screen: 'LIST', stack: (here ? s.stack.slice(0, -1) : s.stack).concat([assign(here ? f : newFrame(ev, s), { fromPlaying: true })]), message: null, back: null });
            }
            return assign(s, { screen: 'LIST', stack: s.stack.concat([newFrame(ev, s)]), message: null });
        case 'list-loaded': {
            const i = frameIndex(s, ev.key);
            if (i < 0 || !Array.isArray(ev.items)) return s;
            const f = s.stack[i], more = isNum(ev.offset) && ev.offset > 0;
            if (!sameParams(f, ev) || (more && (f.loading || ev.offset !== f.items.length))) return s;
            // the own playlists were asked for: a service from before gives them all, and says of none whose it is
            if (f.kind === 'picker' && ev.items.some((p) => !isObj(p) || p.own !== true)) return withFrame(s, i, assign(f, { loading: false, error: 'bad-request' }));
            const browsed = f.source.cmd === 'browse' && !more;
            if (browsed && PAGE_KINDS.indexOf(ev.kind) < 0) return withFrame(s, i, assign(f, { loading: false, error: 'bad-answer' }));
            const items = more ? f.items.concat(ev.items) : ev.items.slice();
            const st = s.stack.slice();
            // asked for in an order, and the answer names none: a service from before, its list is in TIDAL's own
            const unsorted = !!f.source.params.order && ev.order !== f.source.params.order;
            st[i] = assign(f, { items: items, total: isNum(ev.total) ? ev.total : items.length, loading: false, error: null, stale: ev.stale === true, partial: ev.partial === true, reload: false, prev: null, sorting: null });
            if (browsed) st[i].kind = ev.kind;
            if (unsorted) st[i].source = { cmd: f.source.cmd, params: sorted(f.source.params, {}) };
            // loaded again after a change (F1): the cursor kept, on the list
            if (f.reload && !more) {
                const sel = Math.max(0, Math.min(f.sel, items.length - 1));
                st[i] = assign(st[i], { sel: sel, top: Math.min(f.top, sel) });
            }
            // the knob starts on the first row that can be played
            if (!more && f.sel === 0 && !playable(s, st[i], 0)) {
                for (let j = 1; j < items.length; j++) if (playable(s, st[i], j)) { st[i] = assign(st[i], { sel: j, top: 0 }); break; }
            }
            const n = assign(s, { stack: st });
            if (unsorted) return s.screen === 'LIST' && i === s.stack.length - 1 ? assign(n, { message: OLD_SERVICE_TEXT }) : n;
            if (!f.sorting) return n;
            const kept = {};
            kept[f.source.params.kind] = f.sorting;
            return assign(n, { sort: assign(s.sort, kept) });
        }
        case 'list-failed': {
            const i = frameIndex(s, ev.key);
            if (i < 0 || !sameParams(s.stack[i], ev)) return s;
            const st = s.stack.slice(), was = s.stack[i];
            st[i] = assign(was, { loading: false, error: typeof ev.code === 'string' ? ev.code : 'error' });
            // an order TIDAL does not take, or that was never fetched while there is no internet: another order can be read
            // (one kept from before stays kept: it may work next time)
            if (!was.items.length && (was.prev || (was.source.params.order && ['tidal-error', 'offline'].indexOf(st[i].error) >= 0))) return onSortFailed(s, i, st[i].error);
            const n = assign(s, { stack: st });
            // not the list on the screen: the user went on, the screen stays (the login and a missing service concern every screen)
            if ((s.screen !== 'LIST' || i !== s.stack.length - 1) && FAV_LEAVE.indexOf(st[i].error) < 0) return n;
            // a search that failed while typing says so on its page (the keyboard stays), "Save to..." too (the favourites do); what leads elsewhere
            // everywhere (no internet, the login) still does
            if ((st[i].kind === 'search' || st[i].kind === 'picker') && (ERRORS[st[i].error] || UNKNOWN_ERROR).screen === 'ERROR') return n;
            return onError(n, st[i].error, ev);
        }
        case 'open-now-playing':
            if (s.screen === 'NOW_PLAYING') return s;
            return assign(s, { screen: 'NOW_PLAYING', back: s.screen, message: null });
        case 'played': {
            // the list it was started from: now playing's caption, its next track, push right back to it
            const q = ev.queue;
            if (!isObj(q) || typeof q.key !== 'string' || !Array.isArray(q.tracks)) return s;
            return assign(s, { queue: { key: q.key, title: typeof q.title === 'string' ? q.title : '', tracks: q.tracks.filter(isObj), order: typeof q.order === 'string' ? q.order : null } });
        }
        case 'show-library': {
            if (s.service.login !== 'logged-in') return s;
            const to = s.service.online === false && !s.offlineBrowse ? 'OFFLINE' : s.stack.length ? 'LIST' : 'LIBRARY';
            if (to === s.screen) return s.focus.area === 'page' ? s : assign(s, { focus: assign(s.focus, { area: 'page' }) });
            return assign(s, { screen: to, message: null, back: null });
        }
        case 'show-queue': return showQueue(s);
        case 'np-view': {
            const v = ev.view === null ? null : NP_VIEWS.indexOf(ev.view) >= 0 ? ev.view : undefined;
            if (v === undefined || s.screen !== 'NOW_PLAYING' || !trackOn(s) || v === s.npView) return s;
            // the queue (F3): its rows asked for, the controller on them
            if (v === 'queue') return assign(s, { npView: v, npQueue: openQueue(s), focus: assign(s.focus, { area: 'queue' }) });
            return assign(s, { npView: v });
        }
        case 'queue-loaded': return onQueueLoaded(s, ev);
        case 'queue-failed':
            if (!s.npQueue || !s.npQueue.loading) return s;
            return assign(s, { npQueue: assign(s.npQueue, { loading: false, error: typeof ev.code === 'string' ? ev.code : 'error' }) });
        case 'queue-cursor': {
            const q = s.npQueue;
            if (!q || !isIndex(ev.sel) || !isIndex(ev.top) || (ev.sel === q.sel && ev.top === q.top)) return s;
            return assign(s, { npQueue: assign(q, { sel: ev.sel, top: ev.top }) });
        }
        case 'notice': return typeof ev.text === 'string' && ev.text ? assign(s, { message: ev.text, noteDone: ev.done === true ? DONE() : null }) : s;
        case 'back': return s.rowMenu ? assign(s, { rowMenu: null }) : onBack(s);
        case 'row-menu': {
            const f = top(s);
            if (s.screen !== 'LIST' || !f || !isIndex(ev.row) || ev.row >= f.items.length || !someOf(ev.items, ROW_MENU_ITEMS)) return s;
            return assign(s, { rowMenu: { key: f.key, row: ev.row, top: f.top, items: ev.items.slice(), sel: 0 } });
        }
        case 'sort': return onSort(s, ev);
        case 'sort-known': return assign(s, { sort: SO.clean(ev.orders) });
        case 'caption-menu': {
            const f = top(s);
            if (captionButtons(s).indexOf(ev.btn) < 0 || !someOf(ev.items, CAPTION_MENUS[ev.btn])) return s;
            return assign(s, { rowMenu: { key: f.key, btn: ev.btn, top: f.top, items: ev.items.slice(), sel: isIndex(ev.sel) && ev.sel < ev.items.length ? ev.sel : 0 },
                focus: assign(s.focus, { area: 'caption', cap: ev.btn }) });
        }
        case 'row-menu-cursor': {
            const m = s.rowMenu;
            if (!m || !isIndex(ev.sel) || ev.sel >= m.items.length || ev.sel === m.sel) return s;
            return assign(s, { rowMenu: assign(m, { sel: ev.sel }) });
        }
        case 'row-menu-close': return s.rowMenu ? assign(s, { rowMenu: null }) : s;
        case 'dismiss':
            if (s.screen === 'ERROR') return onBack(s);
            return s.message == null ? s : assign(s, { message: null });
        case 'driving': {
            // kept for whoever asks; search and its keyboard work while the car moves too (the owner, 2026-11-28)
            const moving = ev.moving === true;
            return moving === s.moving ? s : assign(s, { moving: moving });
        }
        case 'open-search': {
            if (s.service.login !== 'logged-in') return s;
            const f = top(s);
            // the text typed before is kept, and its results are asked for again
            const stack = f && f.kind === 'search' ? s.stack : s.stack.concat([searchFrame(s.search.query.trim(), s.search.kind, null)]);
            return assign(s, { screen: 'LIST', stack: stack, message: null, search: assign(s.search, { zone: 'keys' }) });
        }
        case 'key': {
            if (typeof ev.key !== 'string' || !onSearch(s)) return s;
            const q = s.search.query;
            let next;
            if (ev.key === 'DEL') next = q.slice(0, -1);
            else if (ev.key === 'CLEAR') next = '';
            else if (ev.key.length !== 1) return s;
            else next = ev.key === ' ' && !q ? q : (q + ev.key).slice(0, MAX_QUERY);
            // the controller is where the finger typed
            const at = isIndex(ev.at) && ev.at < MAX_KEYS ? ev.at : s.search.key;
            if (next === q && at === s.search.key && s.search.zone === 'keys') return s;
            return assign(s, { search: assign(s.search, { query: next, key: at, zone: 'keys' }) });
        }
        case 'search-submit': return submitSearch(s);
        case 'search-kind': {
            const i = SEARCH_KINDS.indexOf(ev.kind);
            if (i < 0 || !onSearch(s)) return s;
            if (ev.kind === s.search.kind && i === s.search.chip) return s;
            return submitSearch(assign(s, { search: assign(s.search, { kind: ev.kind, chip: i }) }));
        }
        case 'search-zone': {
            if (SEARCH_ZONES.indexOf(ev.zone) < 0 || !onSearch(s)) return s;
            if (ev.zone === 'results' && !top(s).items.length) return s;
            let chip = s.search.chip;
            if (ev.zone === 'kinds') {
                // coming to the kinds: on the one chosen; there: where the knob says
                chip = ev.chip === undefined ? (s.search.zone === 'kinds' ? chip : Math.max(0, SEARCH_KINDS.indexOf(s.search.kind))) : ev.chip;
                if (!isIndex(chip) || chip >= SEARCH_KINDS.length) return s;
            }
            if (ev.zone === s.search.zone && chip === s.search.chip && s.focus.area === 'page') return s;
            return assign(s, { search: assign(s.search, { zone: ev.zone, chip: chip }), focus: assign(s.focus, { area: 'page' }) });
        }
        case 'focus': return onFocus(s, ev);
        case 'favorite-set': return onFavoriteSet(s, ev);
        case 'favorite-done': return onFavoriteDone(s, ev);
        case 'favorite-known': return onFavoriteKnown(s, ev);
        case 'picker-done': {
            const f = top(s);
            return s.screen === 'LIST' && f && f.kind === 'picker' && f.key === ev.key ? assign(s, { stack: s.stack.slice(0, -1), screen: s.stack.length > 1 ? 'LIST' : 'LIBRARY' }) : s;
        }
        case 'playlist-added': return onPlaylistAdded(s, ev);
        case 'cursor': {
            if (!isNum(ev.sel) || !isNum(ev.top)) return s;
            if (s.screen === 'LIST' && s.stack.length) {
                const n = withTop(s, assign(top(s), { sel: ev.sel, top: ev.top }));
                // on the search page a row chosen (the knob, a finger) is where the controller is
                return top(s).kind === 'search' && s.search.zone !== 'results' ? assign(n, { search: assign(s.search, { zone: 'results' }) }) : n;
            }
            if (s.screen === 'LIBRARY') return assign(s, { library: { sel: ev.sel, top: ev.top } });
            return s;
        }
        default: return s;
    }
}

/** the login screen has no code and should ask for one: logged out with none pending (once; after expiry or a
 * refusal only when the user asks) */
function wantsLoginCode(s) { return s.screen === 'LOGIN' && !s.login && s.service.login === 'logged-out'; }
/** a track is on: playing, paused or on its way */
function trackOn(s) { const p = s.player; return !!(p && p.track && ['playing', 'paused', 'buffering', 'loading'].indexOf(p.state) >= 0); }

/** now playing has a progress line to seek in: a track on (not an error) with a known length */
function seekable(s) {
    const p = s.player;
    return !!(p && p.track && p.state !== 'idle' && p.state !== 'error' && ((p.duration && p.duration > 0) || (p.track.duration && p.track.duration > 0)));
}
/** a track list with something to play has a Shuffle button in its caption (search's results have no room for one) */
function canShuffle(s) {
    const f = top(s);
    return !!(s.screen === 'LIST' && f && f.kind === 'tracks' && f.items.some((t, i) => isObj(t) && playable(s, f, i)));
}
/** the buttons in the caption of the list shown, left to right (captionbar.js; search's results have no caption):
 *  'folders' on the playlists of an account with folders, 'sort' on the favourites, 'more' on an artist's tracks, 'shuffle' on any track list with something to play */
function captionButtons(s) {
    const f = top(s);
    if (s.screen !== 'LIST' || !f || f.kind === 'search') return [];
    if (f.source.cmd === 'playlists' && f.kind === 'playlists') return s.folders > 0 ? ['folders'] : [];
    return (SO.orderOf(f) ? ['sort'] : f.source.cmd === 'artist' ? ['more'] : []).concat(canShuffle(s) ? ['shuffle'] : []);
}
/** the caption's button the controller is on (the last one, unless it was turned to another), or null */
function captionOn(s) { const b = captionButtons(s); return b.length ? (b.indexOf(s.focus.cap) >= 0 ? s.focus.cap : b[b.length - 1]) : null; }
/** where the controller is, as it acts: now playing with a track has no other place on its page than the progress line */
function area(s) {
    const a = s.focus.area;
    if (s.screen === 'NOW_PLAYING') {
        // the queue view's rows (F3); its view has no progress line: the rows are there
        const queue = s.npView === 'queue' && !!s.npQueue && trackOn(s);
        if (a === 'queue' || (a === 'progress' && queue)) return queue ? 'queue' : 'bar';
        if (a === 'progress') return seekable(s) ? 'progress' : 'bar';
        // a video's scale button over its picture (V2): only while the status has a picture
        if (a === 'scale') return trackOn(s) && s.player.video ? 'scale' : 'bar';
        // the button row (Q5): only while a track is on
        if (a === 'buttons') return trackOn(s) ? 'buttons' : 'bar';
        if (a === 'page' && trackOn(s)) return 'bar';
        return a === 'caption' ? 'page' : a;
    }
    // a row's menu (wave A): the controller is in it while it is open
    if (s.rowMenu && s.screen === 'LIST') return 'menu';
    if (a === 'caption') return captionOn(s) ? 'caption' : 'page';
    return a === 'progress' || a === 'scale' || a === 'buttons' || a === 'queue' ? 'bar' : a;
}

module.exports = {
    SAVED_TEXT: SAVED_TEXT, SAVED_HOW: SAVED_HOW, noAnswer: noAnswer, SCREENS: SCREENS, ERRORS: ERRORS, initial: initial, reduce: reduce, top: top, wantsLoginCode: wantsLoginCode, trackOn: trackOn, seekable: seekable,
    area: area, playable: playable, canShuffle: canShuffle, captionButtons: captionButtons, captionOn: captionOn, playingIs: playingIs, OLD_SERVICE_TEXT: OLD_SERVICE_TEXT, TOO_OLD_TEXT: TOO_OLD_TEXT, older: older, WAIT_TEXT: WAIT_TEXT, NP_VIEWS: NP_VIEWS, QUEUE_BTN: QUEUE_BTN, ROW_MENU_ITEMS: ROW_MENU_ITEMS, CAPTION_MENUS: CAPTION_MENUS, cleanVideo: cleanVideo, NO_SERVICE_TEXT: NO_SERVICE_TEXT, SEARCH_KINDS: SEARCH_KINDS, MIN_QUERY: MIN_QUERY, MAX_QUERY: MAX_QUERY };

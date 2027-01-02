'use strict';
/**
 * tidal.js - the app, wired: the service client (client.js), the state machine (model.js), the screens
 * (screens.js), the controller and touch (nav.js, ccu.js; a finger on a list: listtouch.js), covers, the speakers and the volume (audio.js,
 * car_volume.js), the steering wheel (wheel.js), seek (seek.js), the service's log for the QR log (svclog.js) and
 * the car's speed (the kit's parked.js). main.js hands it the kit's ctx; the tests hand it a stand-in.
 * Where the kit runs the screen (mgu-render/1, full-screen layout), kitfocus.js gives the controller to the app's rule
 * (nav.js) and keeps the kit's focus where the app's is; the header's tabs (pages.js) go into each frame, the bar's
 * PLAY / PAUSE word follows the player (ctx.ui.text).
 * A music video (contract 4) shows its picture on now playing where the GPU renderer speaks mgu-render/1 with video:
 * status.player.video's frame file is named to the renderer and drawn with op 19 (kit.video: the kit's renderd.js
 * setVideo, videoOp; video.js decides). While the car moves only when the setting "Picture only while parked" is
 * off: it is on by default (P0, the owner 2026-11-28); only a stored false counts as off (no value: on).
 * While it plays the picture has the whole screen (V2): header, bar, title and seek bar go after 4 s (video.js
 * createControls; kitvideo.js takes the kit's header and bar out of the frame) and come back on a touch or a
 * controller step, which then does nothing else. The overlay's scale button steps Best fit / Fill / Zoom (video.js
 * rect), kept as the setting "videoScale". "Video size" goes to the service as prefs {videoHeight}, "Even volume"
 * (F4) as prefs {normalize}.
 *
 * Search (task S3): the page's list follows the text typed once the typing rests (search.js: 700 ms; kit.searchMs).
 *
 * The queue view (F3, queueview.js): its rows are asked from the service (`queue`) when the model says so, scroll by
 * the knob and by a finger (a listtouch.js of their own), and a press or a tap sends `jump`. Play next: a finger held
 * on a track or video row of a list (listtouch.js hold) or the knob's long press opens the row's menu (rowmenu.js):
 * "Play next" and "Add to queue" send `playNext` and `playLast` (the caption then says so), "Radio" the track's radio (F6).
 * A whole list (Shuffle over a track list, Play and Shuffle in an album's, playlist's, mix's or artist's menu) is loaded in
 * pages of 100, up to 1000 items, then `mode` {shuffle} and `play` are sent; anything else played meanwhile ends it.
 *
 *   const app = createApp(ctx, { socketPath, parked, setImage, decodeJpeg, pollMs, video, statIno, searchMs });
 *   app.state() / app.info()     the model's state, the last frame's hit areas
 *   app.input(ev) / app.act(a)   controller steps (nav.js) / acts (screens.js, nav.js)
 *   app.stop()
 *
 * The status is asked for every 1.5 s while the app runs (the service also takes it as a sign of life: rule R8).
 * Node 8.9.4 syntax.
 */
const path = require('path');
const I = require('./i18n');
const { createClient } = require('./client');
const M = require('./model');
const S = require('./screens');
const N = require('./nav');
const L = require('./listview');
const NP = require('./nowplaying');
const { createProgress } = require('./progress');
const { createCovers } = require('./covers');
const { createAudio, WANT } = require('./audio');
const { createCarVolume } = require('./car_volume');
const { createWheel, IFACE: WHEEL_IFACE } = require('./wheel');
const { createSeeker, barTouch } = require('./seek');
const { createListTouch, firstTaker } = require('./listtouch');
const { createSvcLog } = require('./svclog');
const { createCcu } = require('./ccu');
const P = require('./pages');
const { hookDisplay } = require('./kitfocus');
const { hookVideoView } = require('./kitvideo');
const V = require('./video');
const { createDebounce } = require('./search');
const NPB = require('./npbuttons');
const QV = require('./queueview');
const RM = require('./rowmenu');
const CB = require('./captionbar');
const LV = require('./lyricsview');
const { createDebugLog } = require('./debuglog');
const { createRouteLog } = require('./routelog');
const { createEqualizer } = require('./equalizer');
const fs = require('fs');

const HMI_IFACE = 'de.bmw.infotainment.hmi.hmicontext.HMIContext';
const W = 1600, H = 520;
const POLL_MS = 1500, EQ_AGAIN_MS = 2000, LATE_MS = 1000, PRESS_MAX_MS = 10000;
const TOAST_MS = 5000;
const SAVE_MS = 60000;          // playlistAdd: several requests to TIDAL, one after the other; nobody waits for it on the screen
const FIRST_WORD_MS = 15000;    // a playlist taken out without an answer yet: said so, and waited for on (SAVE_MS)
const SLOW_MS = 15000;          // login-start, search, lists: TIDAL is behind them
const GAP_MS = 60000;           // no answer polled for this long: the head unit slept, or the service was away
const VIDEO_HEIGHTS = [480, 720, 1080];
const VID = 1;                  // the video's id at the renderer (its own id space)

function createApp(ctx, kit) {
    const now = kit.now || Date.now;
    const debugLog = createDebugLog({ log: ctx.log, settings: ctx.settings, version: ctx.spec && ctx.spec.version, now: now, perfMs: kit.perfMs,
        about: () => { const g = (disp && disp.gpu && disp.gpu.info) || {}; return { node_version: process.version, started_ms: startedMs, first_status_ms: firstStatusMs, first_draw_ms: firstDrawMs, language: I.language(), renderer: renderer(), renderer_video: !!g.video, renderer_touch: !!g.touch, renderer_controller: !!g.controller, screen_size: W + 'x' + H }; },
        how: () => ({ screen: s.screen, visible: !ctx.ui.isVisible || !!ctx.ui.isVisible('MAIN'), moving: s.moving === true, renderer: renderer() }) });
    const log = debugLog.log;
    const client = createClient({ socketPath: kit.socketPath || '/run/cmocan-tidal.sock', log: log, timeoutMs: 6000 });
    const startedMs = Math.round(process.uptime() * 1000);
    let firstStatusMs, firstDrawMs, pressedAt = null;      // for the debug log
    const ms = (from) => { const d = process.hrtime(from); return d[0] * 1000 + d[1] / 1e6; };
    let s = M.initial(), info = null, toastUntil = 0, stopped = false, loopHandle = null;
    const disp = ctx.display;
    let kf = null;                      // kitfocus.js, where the kit runs the screen
    const progress = createProgress();
    const loading = {};                 // list requests on their way, by frame key + params
    const timers = [];

    /* ---------- a video's picture (video.js) ---------- */
    let picShown = false, named = null, ino = null;
    const controls = V.createControls(now);     // over a playing picture: shown for 4 s after a touch or a step
    let kv = null;                              // kitvideo.js, where the kit runs the screen
    let scaleKept = null;                       // (a kit whose settings cannot be set: the choice until the app ends)
    const scaleMode = () => V.mode(scaleKept || ctx.settings.get('videoScale'));
    /** what draws here: 'video' (mgu-render/1 with video, on screen), 'old' (mgu-render/1 without), 'none' (software) */
    function renderer() {
        const g = disp && disp.gpu;
        try {
            if (!kit.video || !g || !g.ready || !g.native || (typeof disp.active === 'function' && !disp.active())) return 'none';
        } catch (e) { return 'none'; }
        return g.info && g.info.video ? 'video' : 'old';
    }
    /** the picture for this frame: { show, note }; the renderer is told the frame file when it changes, or that it is gone */
    function picture() {
        const p = s.player, v = p && p.video;
        let d = { show: false, note: null };
        if (s.screen === 'NOW_PLAYING' && v && p.track && !P.message(s)) {
            // "Picture only while parked": on unless stored off (the kit gives app.json's default, true; a ctx
            // without it, undefined, still counts as on)
            d = V.decide({ video: v, renderer: renderer(), parkedOnly: ctx.settings.get('videoParkedOnly') !== false, moving: !!(kit.parked && kit.parked.moving()) });
        }
        // named again for another video (a new player writes the file anew)
        const key = d.show ? v.file + '|' + p.track.id + '|' + p.queueIndex : null;
        if (key !== named) {
            named = key;
            ino = null;
            try { kit.video.setVideo(VID, key ? v.file : null); } catch (e) { log.warn('video: ' + e); }
        }
        picShown = d.show;
        return d;
    }
    /** the picture for screens.js: its scale mode, the controls shown or not, and where the kit runs the screen the
     *  whole surface as its view (with the controls: but for the HMI's back column, which the kit keeps see-through) */
    function videoView(cv, v, shown) {
        const whole = !!(kv && kv.can() && cv.place);
        return { w: v.width, h: v.height, mode: scaleMode(), overlay: shown, draw: drawPicture, view: whole ? V.viewBox(cv.place) : null, clip: whole ? kv.clip() : null };
    }
    function nextScale() {
        const m = V.nextMode(scaleMode());
        if (typeof ctx.settings.set === 'function') { try { ctx.settings.set('videoScale', m, 'user'); } catch (e) { log.warn('video scale: ' + e); scaleKept = m; } } else scaleKept = m;
        controls.wake();
        render();
    }
    /** the player made the frame file anew (a seek: a new player): named again at the next frame */
    const statIno = kit.statIno || ((f) => { try { return fs.statSync(f).ino; } catch (e) { return null; } });
    function checkFile() {
        const v = s.player && s.player.video;
        if (!picShown || !named || !v) return;
        const i = statIno(v.file);
        if (i != null && ino != null && i !== ino) named = 'again';
        if (i != null) ino = i;
    }
    const drawPicture = (cv, x, y, w, h) => kit.video.videoOp(cv, VID, x, y, w, h);

    /* ---------- drawing ---------- */
    function render() { if (loopHandle && loopHandle.kick) loopHandle.kick(); }
    function draw() {
        const began = process.hrtime();
        const t = ctx.theme();
        const cv = ctx.canvas(W, H).clear(t.bg);
        const p = progress.at(now()), tg = seeker.target();
        let vol;
        try { vol = volume.popup(); } catch (e) { vol = null; }
        try {
            const tb = P.tabs(s);
            if (cv.chrome) cv.chrome.tabs = { tabs: tb.tabs, sel: tb.sel, badges: [] };
            const pic = picture(), v = s.player && s.player.video;
            // the controls over the picture: they go while it plays untouched (never under one of the kit's sheets)
            const shown = controls.update({ picture: pic.show && !(kv && kv.sheet()), playing: !!(s.player && s.player.state === 'playing'), seeking: tg != null });
            // the controller was on the picture's scale button and the picture went: the progress line under it
            if (!pic.show && s.focus.area === 'scale') s = M.reduce(s, { type: 'focus', area: 'progress' });
            // the button row is not drawn over a picture: the controller there goes to the progress line
            if (pic.show && s.focus.area === 'buttons') s = M.reduce(s, { type: 'focus', area: 'progress' });
            if (kf) kf.sync();
            info = S.draw(cv, t, s, { now: now(), act: act, cover: covers.get, thumb: thumbs.get, position: tg != null ? tg : p.pos, seeking: tg != null, duration: p.dur, volume: vol, toastUntil: toastUntil,
                video: pic.show ? videoView(cv, v, shown) : null, videoNote: pic.note, listShift: lists.shift(), queueShift: queueRows.shift(), lyrics: lyrics.view() });
        } catch (e) { log.warn('draw: ' + (e && e.stack || e)); }
        const out = ctx.ui.image('MAIN_GFX', cv), took = ms(began);
        if (firstDrawMs === undefined) firstDrawMs = Math.round(took);
        debugLog.measure('draw', took);
        // (longer: no picture was drawn then, the screen was away)
        const waited = pressedAt ? ms(pressedAt) : Infinity;
        if (waited < PRESS_MAX_MS) debugLog.measure('press to picture', waited);
        pressedAt = null;
        return out;
    }

    /* ---------- the model ---------- */
    // how the favourites lists are sorted (sort.js), kept over a restart
    const sortFile = ctx.dataDir ? path.join(ctx.dataDir, 'sort.json') : null;
    if (sortFile) {
        try { s = M.reduce(s, { type: 'sort-known', orders: JSON.parse(fs.readFileSync(sortFile, 'utf8')) }); } catch (e) { /* none yet, or broken: TIDAL's own order */ }
    }
    function saveSort() {
        if (!sortFile) return;
        try { fs.writeFileSync(sortFile, JSON.stringify(s.sort)); } catch (e) { log.warn('sort: not kept: ' + e.message); }
    }
    function dispatch(ev) {
        const before = s;
        s = M.reduce(s, ev);
        if (s === before) return;
        if (s.sort !== before.sort) saveSort();
        // the login ended: nothing it asked for is waited for, no list of its is played any more
        if (s.account !== before.account) { Object.keys(loading).forEach((k) => { delete loading[k]; }); gathering++; }
        if (s.message && s.message !== before.message) toastUntil = now() + TOAST_MS;
        barWords();
        if (kf) kf.sync();
        debugLog.screen(s);
        if (s.message && s.message !== before.message) debugLog.event('message', { message: s.message });
        after();
        render();
    }
    // search: the text typed becomes the page's list once the typing rests (search.js)
    const typing = createDebounce({ delayMs: kit.searchMs, submit: () => {
        // the hidden setting's word (debuglog.js): not a search
        if (!debugLog.word(s.search.query, s.service.prefs)) return dispatch({ type: 'search-submit' });
        dispatch({ type: 'key', key: 'CLEAR' });
        dispatch({ type: 'notice', text: I.t('Debug log is now in Settings'), done: true });
    } });
    function after() {
        if (M.wantsLoginCode(s)) login();
        typing.update(s);
        lyrics.update(s);
        const f = M.top(s);
        if (s.screen === 'LIST' && f) {
            // (total null: not loaded yet; the search page keeps the last results on the screen meanwhile)
            if (f.loading && (!f.items.length || f.total === null)) load(f, 0);
            const more = L.needMore(f);
            if (more) load(f, more.params.offset);
        }
        // the queue view's rows (F3)
        const qr = QV.request(s.npQueue);
        if (qr) loadQueue(qr);
    }

    /* ---------- requests ---------- */
    // what is no account's: answered whoever is logged in (seek.js waits for its answer before it sends the next)
    const ANYONES = ['status', 'login-start', 'login-cancel', 'log', 'prefs', 'cover', 'lyrics', 'seek', 'debug'];
    /** a request; its answer never comes when the login it was asked for has ended meanwhile (model.js forgetAccount) */
    const ask = (cmd, params, ms) => {
        const who = s.account;
        return client.request(cmd, params || {}, ms ? { timeoutMs: ms } : undefined).then((a) => (who === s.account || ANYONES.indexOf(cmd) >= 0 ? a : new Promise(() => {})));
    };
    /** own: the act that sent it handles its answer's errors itself (an act's `then`) */
    function command(cmd, params, own, ms) {
        return ask(cmd, params, ms).then((a) => {
            if (!a.ok && !own) dispatch({ type: 'error', code: a.error, cmd: cmd, trackId: params && params.tracks ? params.tracks[params.index] : undefined });
            setTimeout(poll, 300);
            return a;
        });
    }
    /**
     * A track's radio (F6, contract 5) or an artist's (contract 7): the service makes it the queue and plays it; then the radio is the list now
     * playing shows (its caption "Radio: <title>", its next track): its items from `queue` (the first 100), or only
     * the track itself from a service without `queue`. No radio: the model's message, the queue as it was.
     */
    function radio(a) {
        const artist = typeof a.artistId === 'number', id = artist ? a.artistId : a.trackId;
        if (typeof id !== 'number') return;
        audio.userPlay();
        command('radio', artist ? { artistId: id } : { trackId: id }, true, SLOW_MS).then((r) => {
            if (!r.ok) { dispatch({ type: 'error', code: r.error, cmd: 'radio', artistId: artist ? id : undefined }); return undefined; }
            return ask('queue', { offset: 0, limit: 100 }).then((q) => {
                const items = q.ok && Array.isArray(q.items) && !(q.offset > 0) ? q.items : (a.track ? [a.track] : []);
                dispatch({ type: 'played', queue: { key: 'radio:' + (artist ? 'artist:' : '') + id, title: I.t('Radio: {0}', a.title || (artist ? I.t('Artist') : I.t('Track {0}', id))), tracks: items } });
            });
        });
    }
    /**
     * A whole list as the queue ({ type: 'play-list', key, title, source, shuffle }): the items on the screen when they are
     * all there, else asked for. The mode first, so that the service makes the new queue in that order; "Play" turns a
     * shuffle left on off. An older service without `mode` plays all the same.
     */
    const ALL_PAGE = 100;
    let gathering = 0;
    function gather(source, token) {
        const items = [];
        const page = (offset) => ask(source.cmd, Object.assign({}, source.params, { offset: offset, limit: ALL_PAGE }), SLOW_MS).then((a) => {
            if (token !== gathering) return items;
            if (!a.ok || !Array.isArray(a.items)) {
                // what came before the page that failed is played
                if (!items.length) dispatch({ type: 'error', code: a.ok ? 'bad-answer' : a.error, cmd: source.cmd });
                return items.length ? items : null;
            }
            a.items.forEach((t) => items.push(t));
            const next = offset + ALL_PAGE, more = typeof a.total === 'number' ? next < a.total : a.items.length >= ALL_PAGE;
            return a.items.length && more && next < L.MAX_PLAY ? page(next) : items;
        });
        return page(0);
    }
    function playList(a) {
        const token = ++gathering, wait = I.t('Loading...');
        const f = s.stack.filter((x) => x.key === a.key)[0];
        const whole = f && !f.loading && !f.error && f.items.length && typeof f.total === 'number' && f.items.length >= f.total;
        if (!whole) dispatch({ type: 'notice', text: wait });
        (whole ? Promise.resolve(f.items) : gather(a.source, token)).then((items) => {
            if (token !== gathering || stopped) return undefined;
            if (s.message === wait) dispatch({ type: 'dismiss' });
            if (!items) return undefined;
            const play = L.playAll(s, a, items, a.shuffle, kit.random);
            if (!play) { dispatch({ type: 'notice', text: I.t('Nothing here can be played') }); return undefined; }
            const same = !!(s.player && s.player.shuffle) === a.shuffle;
            return (same ? Promise.resolve() : ask('mode', { shuffle: a.shuffle })).then(() => { if (token === gathering && !stopped) act(play); });
        });
    }
    /** an item into the queue (`playNext`, `playLast`); with nothing on it plays (and has the speakers) */
    function enqueue(cmd, a, done) {
        const idle = !M.trackOn(s);
        if (idle) audio.userPlay();
        command(cmd, { itemId: a.itemId, kind: a.kind }).then((r) => {
            if (r.ok) { if (!idle) dispatch({ type: 'notice', text: done, done: true }); } else if (r.error === 'bad-request') {
                dispatch({ type: 'notice', text: s.player && s.player.queueLength >= L.MAX_PLAY ? I.t('The queue is full') : I.t(M.OLD_SERVICE_TEXT) });
            }
        });
    }
    /** a track into one of the account's own playlists (contract 7): the note says so when TIDAL has answered */
    function saveTo(a) {
        dispatch({ type: 'notice', text: I.t('Saving...') });
        ask('playlistAdd', { uuid: a.uuid, trackId: a.trackId }, SAVE_MS).then((r) => dispatch({ type: 'playlist-added', uuid: a.uuid, title: a.title, answer: r }));
    }
    /** a row's menu opened, or "Save to...": whether that row is a favourite, when not known (its item then says Add or Remove) */
    function askFavorite(row) {
        const q = L.isFavorite(s, row) === null ? L.favItem(s, row) : null;
        if (q) ask('favorite', q, SLOW_MS).then((r) => { if (r.ok) dispatch({ type: 'favorite-known', kind: q.kind, itemId: q.itemId, favorite: r.favorite }); });
    }
    /** the account's playlists opened: whether it has folders. No answer: as it was known; a service from before knows none */
    function askFolders() {
        ask('folders', { limit: 1 }, SLOW_MS).then((r) => {
            if (r.ok || r.error === 'bad-request') dispatch({ type: 'folders-known', count: !r.ok ? 0 : typeof r.total === 'number' ? r.total : Array.isArray(r.items) ? r.items.length : 0 });
        });
    }
    function load(f, offset) {
        const params = {};
        Object.keys(f.source.params || {}).forEach((k) => { params[k] = f.source.params[k]; });
        if (L.PAGED[f.source.cmd]) { params.offset = offset; params.limit = L.PAGE; }
        const token = f.key + '|' + JSON.stringify(params);
        if (loading[token]) return;
        loading[token] = true;
        ask(f.source.cmd, params, SLOW_MS).then((a) => {
            delete loading[token];
            // a change meanwhile: this answer may be from before it, the list is asked for again (model.js reloadLists)
            const now = s.stack.filter((x) => x.key === f.key).pop();
            if (now && now.asked !== f.asked) { after(); return; }
            if (a.ok && Array.isArray(a.items)) dispatch({ type: 'list-loaded', key: f.key, params: f.source.params, offset: offset, total: a.total, items: a.items, stale: a.stale === true, order: a.order, partial: a.partial, kind: a.kind });
            else if (!a.ok) dispatch({ type: 'list-failed', key: f.key, params: f.source.params, code: a.error });
            else dispatch({ type: 'list-failed', key: f.key, params: f.source.params, code: 'bad-answer' });
        });
    }
    /** the queue view's rows: one request for each place at a time (queueview.js says which) */
    function loadQueue(r) {
        const token = 'queue|' + r.offset;
        if (loading[token]) return;
        loading[token] = true;
        ask('queue', r).then((a) => {
            delete loading[token];
            if (a.ok && Array.isArray(a.items)) dispatch({ type: 'queue-loaded', offset: a.offset, total: a.total, index: a.index, items: a.items });
            else dispatch({ type: 'queue-failed', code: a.ok ? 'bad-answer' : a.error });
        });
    }
    let loggingIn = false;
    /** a login code: by itself only when logged out with none pending (a pending one's code comes in the status);
     *  a new code the user asked for while the service still holds the old one (its time ran out on our clock
     *  first) cancels that one first, as login-start would answer it again */
    function login(fresh) {
        if (loggingIn) return;
        loggingIn = true;
        const cancel = fresh && s.service.login === 'login-pending';
        dispatch({ type: 'login-requested' });
        (cancel ? ask('login-cancel') : Promise.resolve()).then(() => ask('login-start', {}, SLOW_MS)).then((a) => {
            loggingIn = false;
            if (a.ok && typeof a.url === 'string') dispatch({ type: 'login-started', url: a.url, userCode: a.userCode, expiresIn: a.expiresIn, now: now() });
            else {
                dispatch({ type: 'login-failed', code: a.error });
                if (a.error === 'offline' || a.error === 'no-service') dispatch({ type: 'error', code: a.error, cmd: 'login-start' });
            }
        });
    }

    /* ---------- seek: the finger on the bar, the controller on it, the wheel held (seek.js) ---------- */
    const seeker = createSeeker({
        now: now, onChange: render,
        where: () => { const p = progress.at(now()), pl = s.player; return { pos: p.pos, dur: p.dur, key: M.trackOn(s) ? pl.track.id + '/' + pl.queueIndex : null }; },
        send: (position) => command('seek', { position: position }),
        onDone: (position, a) => progress.jump(position, now(), a.id),
    });
    const onBar = (x, y) => { const h = s.screen === 'NOW_PLAYING' ? N.hitAt(info, { x: x, y: y }) : null; return h && h.bar ? h.bar : null; };
    // a finger on a list: it follows, a tap acts on the row (listtouch.js, task U2)
    const lists = createListTouch({
        now: now, where: () => (info && info.list) || null, cursor: () => L.cursor(s), skip: () => L.skips(s),
        move: (c) => dispatch({ type: 'cursor', sel: c.sel, top: c.top }), changed: render, tap: (x, y) => input({ tap: { x: x, y: y } }),
        // a finger held still on a row: its menu (rowmenu.js)
        hold: (x, y) => { const acts = N.input(s, info, { hold: { x: x, y: y } }); acts.forEach(act); return acts.length > 0; },
    });
    // the queue view's rows (F3): a finger scrolls them as a list; a tap jumps there
    const queueRows = createListTouch({
        now: now, where: () => (info && info.queueList) || null, cursor: () => QV.cursor(s),
        move: (c) => dispatch({ type: 'queue-cursor', sel: c.sel, top: c.top }), changed: render, tap: (x, y) => input({ tap: { x: x, y: y } }),
    });
    // now playing's lyrics (F5, lyricsview.js): asked when the view opens and for each track while it is open
    const lyrics = LV.createLyrics({ ask: (cmd, p) => ask(cmd, p, SLOW_MS), changed: render, where: () => (info && info.npView) || null });

    /* ---------- polling ---------- */
    let polledAt = null, playedKey = null;
    /** the debug log: the connections told anew with each song, and when this app was not run for a while (the unit slept) */
    function watchRoute() {
        const t = now(), p = s.player, key = p && p.track ? p.track.id + '|' + p.queueIndex : null;
        if (polledAt !== null && t - polledAt > GAP_MS) { debugLog.event('app stood still', { gap_s: (t - polledAt) / 1000 }); routes.next('wake'); } else if (key && key !== playedKey) routes.next('play');
        polledAt = t; playedKey = key;
        routes.update(audio.state());
    }
    /** the service is older than this app: said each time the app is opened, at the first page that shows messages
     *  (not offline, an error, the login: P.message(); an error's page has the message as its title) */
    const tooOld = () => M.older(s.service.version, ctx.spec && ctx.spec.version);
    let oldSaid = false;
    function warnOld() {
        if (!tooOld() || (ctx.ui.isVisible && !ctx.ui.isVisible('MAIN'))) { oldSaid = false; return; }
        if (oldSaid || P.message(s)) return;
        oldSaid = true;
        // (the same words from the last time would not be shown anew)
        if (s.message === M.TOO_OLD_TEXT) dispatch({ type: 'dismiss' });
        dispatch({ type: 'notice', text: M.TOO_OLD_TEXT });
    }
    let polling = false, heightSent = false, normalizeSent = false, keepSent = false, eqSentAt = -Infinity;
    function poll() {
        if (polling || stopped) return;
        polling = true;
        const asked = process.hrtime();
        ask('status').then((a) => {
            polling = false;
            if (a.ok) { debugLog.measure('ask status', ms(asked)); if (firstStatusMs === undefined) firstStatusMs = Math.round(process.uptime() * 1000); }
            if (a.ok && a.state && typeof a.state === 'object') {
                dispatch({ type: 'status', state: a.state, id: a.id });
                progress.update(s.player, a.id, now());
                // the app's setting is the one that counts: sent once when the service has another
                const hv = videoHeight(), hasV = s.service.prefs && s.service.prefs.videoHeight;
                if (!heightSent && hv && typeof hasV === 'number' && hv !== hasV) { heightSent = true; sendVideoHeight(); }
                // "Even volume" (F4) the same way, to a service that has it (its prefs carry normalize)
                const hasN = s.service.prefs && s.service.prefs.normalize;
                if (!normalizeSent && typeof hasN === 'boolean' && normalizeSetting() !== hasN) { normalizeSent = true; sendNormalize(); }
                // "Keep songs" (contract 8) too
                const hasK = s.service.prefs && s.service.prefs.keepSongs;
                if (!keepSent && typeof hasK === 'boolean' && keepSetting() !== hasK) { keepSent = true; sendKeep(); }
                // the equalizer (contract 10) whenever the service has another: one it did not get (it was ending, say) goes again
                const hasE = s.service.prefs && s.service.prefs.eq;
                if (Array.isArray(hasE) && Math.abs(now() - eqSentAt) >= EQ_AGAIN_MS && eq.levels().join() !== hasE.join()) sendEq(eq.levels());
                debugLog.poll(s.service.prefs, ask);
                checkFile();
                warnOld();
            } else if (a.error === 'no-service') dispatch({ type: 'no-service' });
            audio.update(s.player);
            watchRoute();
            dispatch({ type: 'tick', now: now() });
            if (kit.parked) dispatch({ type: 'driving', moving: !!kit.parked.moving() });
            render();
        });
    }
    client.onState((st) => { if (st === 'no-service') dispatch({ type: 'no-service' }); });

    /* ---------- acts: from screens (targets), nav (controller, taps), bar buttons, the wheel ---------- */
    function act(a) {
        if (!a || typeof a !== 'object') return;
        if (['key', 'cursor', 'queue-cursor', 'focus', 'search-zone'].indexOf(a.type) < 0) debugLog.event('act', { act: a.type, cmd: a.cmd, index: a.index, title: a.title, kind: a.kind });
        if (['play', 'radio', 'jump', 'control'].indexOf(a.type) >= 0) gathering++;    // a list still loading to be played gives way
        switch (a.type) {
            case 'play-list': playList(a); return;
            case 'row-menu': dispatch(a); if (s.rowMenu) askFavorite(s.rowMenu.row); return;
            case 'open-list': dispatch(a); if (a.kind === 'picker') askFavorite(0); else if (a.key === 'playlists') askFolders(); return;
            case 'playlist-add': saveTo(a); return;
            case 'caption-press': CB.press(s, a.id).forEach(act); return;
            case 'play': {
                audio.userPlay();
                // the screen stays (U1): the playing mark moves to the track; the list it came from is kept. A video
                // goes to now playing (it is watched); `kinds` says which ids are videos (contract 4)
                const req = { tracks: a.tracks, index: a.index };
                if (Array.isArray(a.kinds)) req.kinds = a.kinds;
                command('play', req).then((r) => {
                    if (!r.ok) return;
                    dispatch({ type: 'played', queue: a.queue });
                    if (a.watch) dispatch({ type: 'open-now-playing' });
                });
                return;
            }
            case 'radio': radio(a); return;
            // a row's menu (rowmenu.js): an item tapped where the kit runs the screen
            case 'row-menu-pick': RM.pick(s, a.index).forEach(act); return;
            case 'video-overlay': controls.wake(); render(); return;
            case 'video-scale': nextScale(); return;
            // now playing's button row (Q5): its acts are contract-5 commands (through command(), as the bar's) and
            // model events (np-view); what each button does is npbuttons.js'
            case 'np-button': NPB.press(s, a.id).forEach(act); return;
            // `then` (F1's heart): the answer goes back to the model as that event, errors and all
            case 'command': {
                // a playlist taken out: the service reads all of the account's playlists first
                const long = a.cmd === 'favorite' && a.params.kind === 'playlist', who = s.account;
                const sent = command(a.cmd, a.params, !!a.then, long ? SAVE_MS : undefined);
                const word = long ? setTimeout(() => { if (!stopped && who === s.account) dispatch({ type: 'notice', text: M.noAnswer(a.title) }); }, kit.slowMs || FIRST_WORD_MS) : null;
                if (a.then) sent.then((r) => { clearTimeout(word); dispatch({ type: a.then, cmd: a.cmd, params: a.params, answer: r, say: a.say === true, title: a.title }); });
                return;
            }
            // the queue view (F3): play the item at that place of the queue; a row's own target (the kit's tap)
            case 'jump': audio.userPlay(); command('jump', { index: a.index }); return;
            case 'queue-row': {
                const q = s.npQueue;
                if (!q || !(a.index < q.items.length)) return;
                dispatch({ type: 'queue-cursor', sel: a.index, top: QV.cursor(s).top });
                act({ type: 'jump', index: q.offset + a.index });
                return;
            }
            // Play next (F3): the item right after the one playing; Add to queue: at the queue's end
            case 'play-next': enqueue('playNext', a, I.t('Plays next: {0}', a.title)); return;
            case 'play-last': enqueue('playLast', a, I.t('Added to the queue: {0}', a.title)); return;
            case 'control':
                if (a.cmd !== 'pause' && a.cmd !== 'stop') audio.userPlay();
                command(a.cmd);
                return;
            case 'login-new': loggingIn = false; login(true); return;
            // the bar's buttons: where the kit runs the screen pressed as the HMI presses them (the kit flashes them)
            case 'bar': if (kf && kf.own() && typeof disp._click === 'function') disp._click(a.id); else barPress(a.id); return;
            case 'tab':
                dispatch({ type: 'focus', area: 'page' });
                if (kf && kf.own() && typeof disp._openTab === 'function') disp._openTab(a.index); else openTab(a.index);
                return;
            case 'retry': poll(); return;
            case 'seek-step': if (seeker.nudge(a.steps)) seeker.commit(500); return;
            case 'seek-to': if (seeker.set(a.position)) seeker.commit(0); return;
            case 'lyrics-scroll': lyrics.scroll(a.steps); return;
            // (the row first, then what it does: a row that opens a list must not move that list's row)
            case 'row': { const acts = L.rowActs(s, a.index); dispatch({ type: 'cursor', sel: a.index, top: L.cursor(s).top }); acts.forEach(act); return; }
            case 'leave': if (ctx.ui.close) Promise.resolve(ctx.ui.close('MAIN')).catch(() => {}); return;
            default: dispatch(a);
        }
    }
    function input(ev) {
        debugLog.input(ev);
        if (debugLog.on() && (!pressedAt || ms(pressedAt) >= PRESS_MAX_MS)) pressedAt = process.hrtime();
        // over a video's picture a step of the controller or a tap brings the controls back for 4 s; with none on the
        // screen it does only that (it must not press what nobody saw)
        if (picShown && controls.input()) { render(); return; }
        N.input(s, info, ev).forEach(act);
        if (picShown) render();
    }
    function playPause() { const cmd = NP.playPause(s.player); if (cmd) act({ type: 'control', cmd: cmd }); }
    function barPress(id) {
        debugLog.event('button', { id: id });
        if (id === 'BTN_PLAY') playPause();
        else if (id === 'BTN_BACK') N.back(s).forEach(act);
        else if (id === 'BTN_LIBRARY') act({ type: 'open-library' });
    }
    /** the app's header tabs: 0 LIBRARY (where the library was left), 1 NOW PLAYING (SETTINGS is the kit's) */
    function openTab(i) {
        if (i >= P.tabs(s).tabs.length) return;
        dispatch(i === 0 ? { type: 'show-library' } : { type: 'open-now-playing' });
    }
    // the bar's middle word says what a press does (PAUSE while playing, else PLAY); the kit's bar mirrors ui.text
    let playWord = 'Play';
    function barWords() {
        const w = P.bar(s)[1];
        if (w === playWord || !ctx.ui.text) return;
        playWord = w;
        Promise.resolve().then(() => ctx.ui.text('BTN_PLAY', w)).catch((e) => log.warn('bar: ' + e));
    }

    ctx.ui.onClick('BTN_PLAY', playPause);
    ctx.ui.onClick('BTN_BACK', () => barPress('BTN_BACK'));
    ctx.ui.onClick('BTN_LIBRARY', () => act({ type: 'open-library' }));
    // the HMI's own bar (no GPU renderer: the knob goes along the bar's buttons, the picture takes no touch): Up,
    // Down and Select stand in for the knob on the page; where the kit runs the screen they are left out (its bar:
    // BACK, PLAY / PAUSE, HOME; the LIBRARY tab goes back to where the library was left)
    ctx.ui.onClick('BTN_UP', () => input({ knob: -1 }));
    ctx.ui.onClick('BTN_DOWN', () => input({ knob: 1 }));
    ctx.ui.onClick('BTN_OK', () => input({ press: true }));
    if (ctx.hideButton) ['BTN_UP', 'BTN_DOWN', 'BTN_OK'].forEach((id) => ctx.hideButton(id));

    /* ---------- the car: speakers, volume, wheel, controller, touch ---------- */
    // one proxy per interface for the speakers and the volume (both use the audio manager)
    const proxies = {};
    const sig = ctx.signals && ctx.signals.proxy ? Object.assign({}, ctx.signals, {
        proxy: (iface, inst) => {
            const k = iface + '/' + inst;
            if (!proxies[k]) proxies[k] = ctx.signals.proxy(iface, inst).catch((e) => { delete proxies[k]; throw e; });
            return proxies[k];
        },
    }) : ctx.signals;
    const routes = createRouteLog({ event: debugLog.event, now: now });     // what becomes of our sound's connection, for the debug log
    const audio = createAudio({ signals: routes.wrap(sig), log: log, file: ctx.dataDir ? path.join(ctx.dataDir, 'car-audio.json') : null, send: (cmd) => command(cmd) });
    const volume = createCarVolume(sig, log, { onChange: render });
    const covers = createCovers({ request: (cmd, p) => ask(cmd, p, SLOW_MS), decode: kit.decodeJpeg, setImage: kit.setImage, size: 400, log: log });
    covers.onChange(render);
    // the list rows' small covers: their own pictures (the 400 px ones stay for now playing), a few asked for at a time
    const thumbs = createCovers({ request: (cmd, p) => ask(cmd, p, SLOW_MS), decode: kit.decodeJpeg, setImage: kit.setImage, size: 104, slots: 30, baseId: 300, maxLoading: 3, log: log });
    thumbs.onChange(render);
    const wheel = createWheel({
        skip: (d) => act({ type: 'control', cmd: NP.skipCmd(d) }),
        seek: { step: (d) => seeker.nudge(d), end: () => seeker.commit(0) },
        active: () => ctx.settings.get('wheel') !== false && !!(s.player && s.player.track && WANT[s.player.state]),
    });
    if (ctx.signals && ctx.signals.watch) {
        Promise.resolve().then(() => ctx.signals.watch(WHEEL_IFACE, '1', { statusSearchSwitch1: wheel.onSwitch }, log))
            .catch((e) => log.warn('steering wheel: ' + e));
    }
    // the words follow the car's display language; English until it says one
    if (ctx.signals && ctx.signals.watch) {
        Promise.resolve().then(() => ctx.signals.watch(HMI_IFACE, 'HMI_CID', { currentDisplayLanguage: (v) => {
            if (!I.setHmiLanguage(v)) return;
            log.info('language: ' + I.language());
            if (kit.useWords) kit.useWords(I.language(), I.words());
            render();
        } }, log)).catch((e) => log.warn('display language: ' + e));
    }
    if (ctx.controller) {
        ctx.controller.onInput(createCcu(input));
        if (ctx.ui.onVisible) ctx.ui.onVisible((name, v) => { if (name === 'MAIN') ctx.controller.grab(!!v); });
        if (!ctx.ui.isVisible || ctx.ui.isVisible('MAIN')) ctx.controller.grab(true);
    }
    if (ctx.ui.onVisible) ctx.ui.onVisible((name, v) => { if (name === 'MAIN' && !v) pressedAt = null; });
    if (ctx.onTap) ctx.onTap((x, y) => input({ tap: { x: x, y: y } }));
    if (ctx.onTouch) ctx.onTouch(firstTaker(barTouch(seeker, onBar), lists.touch, queueRows.touch, lyrics.touch));
    // where the kit runs the screen: the controller to the app's rule, the kit's focus where the app's is (kitfocus.js)
    kf = hookDisplay(disp, { input: input, place: () => P.kitPlace(s) });
    // a video's picture alone on the screen: the kit's header and bar out of the frame, the first touch only wakes (kitvideo.js)
    kv = hookVideoView(disp, { hidden: () => picShown && !controls.shown(), wake: () => { controls.wake(); render(); }, left: kit.video && kit.video.left });
    if (ctx.onTab) ctx.onTab((i) => { dispatch({ type: 'focus', area: 'page' }); openTab(i); });
    // (the HMI's own left arrow closes the screen: the app is only put away, the music and the place in it stay)

    // Settings > QR log: the service's newest log lines go into the app's log first (svclog.js)
    createSvcLog({ ask: ask, log: log }).watch(ctx.display);

    /* ---------- settings ---------- */
    /** the "Video size" setting as a number (480, 720, 1080), null when it is none of them */
    function videoHeight() { const n = Number(ctx.settings.get('videoHeight')); return VIDEO_HEIGHTS.indexOf(n) >= 0 ? n : null; }
    /** sent only to a service that has video (its prefs carry videoHeight) */
    function sendVideoHeight() {
        const n = videoHeight();
        if (n && s.service.prefs && typeof s.service.prefs.videoHeight === 'number') ask('prefs', { videoHeight: n });
    }
    /** the "Even volume" setting (F4): on only when ticked */
    function normalizeSetting() { return ctx.settings.get('normalize') === true; }
    /** sent only to a service that has even volume (its prefs carry normalize, contract 5) */
    function sendNormalize() {
        if (s.service.prefs && typeof s.service.prefs.normalize === 'boolean') ask('prefs', { normalize: normalizeSetting() });
    }
    /** the "Keep songs" setting (contract 8): on only when ticked */
    function keepSetting() { return ctx.settings.get('keepSongs') === true; }
    function sendKeep() { if (s.service.prefs && typeof s.service.prefs.keepSongs === 'boolean') ask('prefs', { keepSongs: keepSetting() }); }
    /** the equalizer (contract 10), sent only to a service that has it; the song playing takes it at once */
    function sendEq(levels) { if (s.service.prefs && Array.isArray(s.service.prefs.eq)) { eqSentAt = now(); ask('prefs', { eq: levels }); } }
    const eq = createEqualizer({ settings: ctx.settings, send: sendEq, event: debugLog.event, note: () => (tooOld() ? M.TOO_OLD_TEXT : null) });
    if (ctx.settingsRow) ctx.settingsRow(eq.row);
    if (ctx.settings.onChange) ctx.settings.onChange((k) => { if (k === 'videoHeight') sendVideoHeight(); else if (k === 'normalize') sendNormalize(); else if (k === 'keepSongs') sendKeep(); else if (!eq.changed(k)) debugLog.changed(k, s.service.prefs, ask); });

    // the playing track on the instrument cluster, where cluster-render is installed (it runs itself and ends with the app)
    require('./cluster').forApp(ctx, kit, { request: (cmd, p) => ask(cmd, p, SLOW_MS), player: () => s.player, speakers: () => audio.state(), stopped: () => stopped, where: () => progress.at(now()) });
    // the home screen's widget, where one is placed
    require('./widget').forApp(ctx, kit, { request: (cmd, p) => ask(cmd, p, SLOW_MS), player: () => s.player, stopped: () => stopped, where: () => progress.at(now()) });

    /* ---------- start ---------- */
    loopHandle = ctx.loop('MAIN', 2, draw);
    timers.push(setInterval(poll, kit.pollMs || POLL_MS));
    timers.push(setInterval(() => debugLog.beat('app late', ms([0, 0]), LATE_MS), LATE_MS));   // how late this process gets to run
    poll();
    if (ctx.app && ctx.app.on) ctx.app.on('shutdown', () => { audio.stop(); client.close(); });

    return {
        state: () => s, info: () => info, input: input, act: act, draw: draw,
        stop() { stopped = true; eq.stop(); typing.cancel(); timers.forEach(clearInterval); lists.stop(); queueRows.stop(); client.close(); audio.stop(); },
    };
}

module.exports = { createApp: createApp };

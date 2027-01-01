'use strict';
/**
 * playback.js - what plays: the queue, one player per track, the track's bytes from TIDAL to the player's stdin.
 * Runs in the root service; the bytes come through netx (in the car: the client child, the internet uid).
 * Model: aurelm-emby's and aurelm-tvhplayer's playback.js (aurelmarius, GPL-3.0-or-later): a new stream and a new
 * player per item, a broken stream opened again with growing waits. Unlike theirs, a track is a file: it is loaded
 * whole into memory (trackdata.js), a break continued from the byte it stopped at, and then the next two (AHEAD),
 * so a stretch without internet is not heard. A track kept in the car (saved.js, o.saved) plays from there. With
 * no internet, once the player has run dry, the queue goes on with the next track that is here; with none, it waits
 * outageMs and ends in `offline`.
 *
 *   const pb = createPlayback({ tidal, netx, startPlayer(id, onEvent, startMs, { kind, baseMs, gain }) -> player.js process,
 *                               quality() -> 'HIGH', videoHeight() -> 480|720|1080,
 *                               trackInfo(id, kind) -> track | video | null (asked again by status() until known),
 *                               onQueue({ tracks, index, position, kinds? }), log, now, retryWaits, outageMs,
 *                               streamTimeoutMs, segmentTries,
 *                               mode: { shuffle, repeat } (at start: prefs.json's), onMode({ shuffle, repeat }) (each change),
 *                               random() -> [0, 1) (Math.random; the tests give their own),
 *                               debug(name, fields) (debuglog.js: how long until sound, each silence, each download),
 *                               debugTick(ev) (debugsound.js: every tick) });
 *   pb.play(ids, index, kinds, { keep })  pb.pause()  pb.resume()  pb.next()  pb.prev()  pb.stop()
 *                           kinds: 'track' or 'video' for each id (none: every id is a track); keep (the radio, F6):
 *                           the item at index, when it is the one on, plays on in the new queue (-> true); with
 *                           shuffle on (F2) the new queue is shuffled with that item first, kept or started
                           next/prev: status shows the new item at once (loading); it is fetched and played once no
                           further next/prev came for SKIP_WAIT_MS (the skip wait, O1; see skipTo)
 *   pb.seek(seconds) -> false when nothing plays. A new player for the same track, started at the position
 *                           (startMs -> MGU_START_MS): it gets the file again from its first byte (from memory) and the
 *                           player throws away the sound before the position (docs/PROTOCOL.md, seek). Paused stays
 *                           paused. At the track's end or past it: the next track. A video starts again at the HLS
 *                           segment holding the position (baseMs -> MGU_BASE_MS: that segment's start).
 *   pb.tell(line)           a command for the player of the item playing (its fd 3), when there is one
 *   pb.mode({ shuffle?, repeat? }) -> { shuffle, repeat }   (F2, contract 5's `mode`; nothing given: only reads)
 *   pb.playOrder()          { tracks, kinds, index }: the queue in play order (what `queue` lists, F3) and the place of
 *                           the item playing in it (-1: no queue)
 *   pb.restore(queue)       a queue from queue.json: idle, ready for resume
 *   pb.page(offset, limit)  the queue in play order (playOrder()): { total, index, offset, items: [{ id, kind }] }
 *                           (contract 5, `queue`; the service describes each item)
 *   pb.jump(i) -> false     past the end or an empty queue. Plays the play order's item i at once, from its start (no
 *                           skip wait: one deliberate choice, not a run of presses); the item left goes into the
 *                           history, as for next (prev comes back to it)
 *   pb.playNext(id, kind) -> the queue's new length; the item right after the one playing (the newest first), through
 *                           insertAt (shuffle off later puts it after the item playing in the made order too); an
 *                           empty queue, or one played to its end: [item], played. A full queue (MAX_QUEUE): bad-request
 *   pb.playLast(id, kind) -> the same at the queue's end: last in the play order and in the made order
 *   pb.status()             the contract's status.player (plus `skipped`: the tracks passed over, and why; `video`:
 *                           the picture { file, width, height } once the video player says it is open, else null)
 *   pb.ahead()              status.cache.ahead: [{ id, kind, bytes, complete }]
 *   pb.active()             loading, playing, buffering or paused
 *   pb.players()            { running, exits, lastExit }
 *   pb.close() -> Promise   ends the player and the download
 *
 * A video (contract 4): tidal.videoUrl() gives TIDAL's HLS master playlist; the variant closest to videoHeight() (not
 * above it when a lower one exists, lib/tidal/hls.js) is fetched, then its MPEG-TS segments one after another into the
 * one player's stdin, with the pipes' backpressure. A break inside a segment continues with Range, as a track's; a
 * segment the server refuses (an HTTP error) is tried again, and skipped after segmentTries (logged); an expired
 * address (401, 403, 410) asks TIDAL for a new master once and continues at the same segment.
 *
 * Shuffle and repeat (F2). `tracks`, `kinds` and `slots` are the queue in PLAY order: `index` is a place in it, as are
 * queueIndex, next and (F3) jump. Each place has a slot (a number, unique in the queue) so an item is known after the
 * order changes: `made` is the slots in the order the queue was made in (play, radio), `history` the slots played
 * before, newest last. Shuffle on: the item playing first, the rest in a random order after it (reorder: nothing
 * restarts); shuffle off: the made order, at the item playing. A new play with shuffle on: the chosen item first.
 * prev goes back through history (an empty history: the place before with shuffle off, the item again with it on).
 * Repeat one: an item that ends starts again (next and prev still move); all: after the last place the first, also
 * for next; off: the end of the queue is the end. The made order is not saved: after a restart it is the play order
 * (docs/PROTOCOL.md, prefs.json). F3's jump: history as moveTo, but at once (no skip wait); playNext = insertAt(index + 1, id, kind).
 *
 * Node 8.9.4.
 */
const hls = require('./lib/tidal/hls');
const { createTrackData } = require('./trackdata');

const WAITS = [1000, 2000, 4000, 8000, 10000];
const OUTAGE_MS = 120000;
const STREAM_TIMEOUT_MS = 15000;
const PREV_RESTART_S = 3;
const SKIP_WAIT_MS = 400;                // next/prev: the new item starts once no further next/prev came for this long
const SKIPPED_KEPT = 10;
const AHEAD = 2;                         // tracks loaded ahead of the one playing
const MAX_TRACK = 24 * 1024 * 1024;      // a longer one (10 minutes at 320 kbit/s) is not held whole
const BUDGET = 48 * 1024 * 1024;         // for all of them; the unit's MemoryLimit is 256M
const LOCAL_SKIP_MS = 5000;              // the player has run dry and nothing comes for this long: a track that is here
const FLOWS = 64 * 1024;                 // less than this since the player ran dry is a trickle, not a stream (1.6 s of AAC 320: the player's 1.5 s before it sounds)
const MAX_START_MS = 24 * 3600 * 1000;   // the player's limit for MGU_START_MS; no track is that long
const SEGMENT_TRIES = 2;                 // a video segment the server refuses this many times is skipped
const PLAYLIST_TRIES = 3;
const PLAYLIST_MAX_BYTES = 1024 * 1024;
const DEFAULT_VIDEO_HEIGHT = 720;
const ACTIVE = ['loading', 'playing', 'buffering', 'paused'];
const REPEATS = ['off', 'all', 'one'];
const MAX_QUEUE = 1000;                  // play's limit; playNext and playLast past it are refused
const HISTORY_KEPT = MAX_QUEUE;          // the queue's own limit

function codeError(code, message) { const e = new Error(message || code); e.code = code; return e; }
/** seconds for the log: at most one decimal */
function secs(s) { return String(Math.round(Number(s) * 10) / 10); }
const isSize = (v) => typeof v === 'number' && Math.floor(v) === v && v >= 16 && v <= 2048;
const destroy = (s) => { try { s.destroy(); } catch (e) { /* gone */ } };

function createPlayback(opts) {
    const o = opts || {};
    const log = o.log || (() => {});
    const now = o.now || require('./mono');
    const waits = o.retryWaits || WAITS;
    const outageMs = o.outageMs || OUTAGE_MS;
    const streamTimeoutMs = o.streamTimeoutMs || STREAM_TIMEOUT_MS;
    const segmentTries = o.segmentTries || SEGMENT_TRIES;
    const debug = o.debug || (() => {});
    const tidal = o.tidal, netx = o.netx, saved = o.saved || null;
    const aheadTracks = o.aheadTracks === undefined ? AHEAD : o.aheadTracks;
    const maxTrack = o.maxTrack || MAX_TRACK, budget = o.aheadBudget || BUDGET, skipMs = o.localSkipMs || LOCAL_SKIP_MS;
    const held = new Map();               // track id -> its data in memory: the track on and the next ones

    let tracks = [], kinds = [], index = -1;
    let slots = [], made = [], history = [], nextSlot = 0;   // the play order's bookkeeping (F2): see the header
    const m0 = o.mode || {};
    const md = { shuffle: m0.shuffle === true, repeat: REPEATS.indexOf(m0.repeat) >= 0 ? m0.repeat : 'off' };
    const random = o.random || Math.random;
    let skipRun = 0;                      // items skipped (not available) one after another: a whole round ends it
    let gen = 0;
    let cur = null;                       // the track being played: see startTrack
    let idle = { state: 'idle', error: null };   // what status says when nothing plays
    let skipped = [];
    let ended = false;                    // the queue was played to its end (playNext then starts a new one)
    let killChain = Promise.resolve();   // a new player starts once every one before it has ended (the sound device)
    const pl = { running: 0, exits: 0, lastExit: null };

    const kindAt = (i) => (kinds[i] === 'video' ? 'video' : 'track');
    const what = (c) => c.kind + ' ' + c.id;
    const live = (c) => cur === c && c.gen === gen;
    function saveQueue() {
        if (!o.onQueue) return;
        const q = { tracks: tracks.slice(), index: index, position: cur ? Math.max(0, cur.position) : 0 };
        // the kinds only when a video is in it: a queue of tracks is written as before
        if (kinds.indexOf('video') >= 0) q.kinds = tracks.map((t, i) => kindAt(i));
        try { o.onQueue(q); } catch (e) { log('queue: ' + e.message); }
    }

    /* ---------- one track ---------- */
    /** the player had run dry in the middle of c: for how long, and how that ended */
    function silence(c, end) { debug('silence', { song: [c.id, c.kind], ms: Math.round(now() - c.dry), end: end, at_s: Math.round(c.position) }); c.dry = null; }
    /** c is over; on: the same listen goes on (a seek), in another player */
    function endTrack(c, on) {
        if (!c) return;
        if (!c.over) {
            // (at its end the last tick is a little behind)
            if (c.said) c.heardS += Math.max(0, (c.ended && c.duration ? c.duration : c.position) - c.startMs / 1000);
            if (!on) heard(c);
            if (c.dry !== null) silence(c, 'left');
            if (c.said) debug('played', { song: [c.id, c.kind], end: c.ended ? 'end' : c.error ? 'error' : 'left', at_s: Math.round(c.position), heard_s: Math.round(c.heardS), state: c.state, error: c.error || undefined });
            if (!c.said && c.begun && !c.paused) debug('no sound', { song: [c.id, c.kind], why: c.why, ms: Math.round(now() - c.since), from: c.from, error: c.error || undefined });
        }
        c.over = true;
        clearTimeout(c.timer);
        if (c.stream) { const s = c.stream; c.stream = null; destroy(s); }
        if (c.player) { const p = c.player; killChain = killChain.then(() => p.kill()).then(() => {}, () => {}); }
    }
    /**
     * The queue's track i, in a new player (the one before is ended first). `from` (a seek, or the track after one):
     * { position (s), paused, and of the same track: url, quality, duration, hls (a video's playlists) }. `why`, for
     * the log: play, next, prev, resume, queue (the track before ended or was skipped), seek.
     */
    function startTrack(i, why, from) { begin(newTrack(i, why, from), from); }
    /** the queue's track i as `cur` (the one before ended), shown by status at once; nothing fetched yet */
    function newTrack(i, why, from) {
        const f = from || {};
        const old = cur;
        endTrack(old, why === 'seek');
        index = i;
        const id = tracks[i];
        const kind = kindAt(i);
        const position = f.position > 0 ? f.position : 0;
        if (why === 'seek') log('seek: ' + kind + ' ' + id + ' to ' + secs(f.position) + ' s' + (f.hls ? seekWhere(f.hls, position) : ''));
        else log(why + ': ' + kind + ' ' + id + ' (' + (i + 1) + ' of ' + tracks.length + ')');
        const info = (o.trackInfo && o.trackInfo(id, kind)) || null;
        const c = { gen: ++gen, id: id, kind: kind, index: i, why: why, data: null, quiet: now(),   // quiet: since when nothing is heard, null while it plays
            info: info, state: f.paused ? 'paused' : 'loading', position: position,
            startMs: Math.min(Math.round(position * 1000), MAX_START_MS), baseMs: 0,
            duration: typeof f.duration === 'number' ? f.duration : (info && info.duration ? info.duration : null),
            quality: f.quality || null, url: null, codec: null, said: false, error: null, player: null, stream: null, timer: null, paused: !!f.paused, over: false, ended: false, playerError: null,
            heardS: why === 'seek' && old ? old.heardS : 0,   // seconds listened to before this player (endTrack)
            hls: null, video: null, decoder: null, begun: false,
            since: now(), dry: null, from: 'tidal' };   // (for the debug log: asked for at, silent since, where its bytes are from)
        cur = c;
        ended = false;
        idle = { state: 'idle', error: null };
        saveQueue();
        plan();
        return c;
    }
    /** the fetching and the player for c */
    function begin(c, from) {
        const f = from || {};
        c.begun = true;
        if (c.kind === 'video') return startVideo(c, f);
        const quality = f.quality || (o.quality ? o.quality() : 'HIGH');
        // a seek plays the address the track has, and its gain (F4); one that expired meanwhile is asked for again by the download
        // an address that does not come: as with no internet
        const stuck = () => {
            if (!live(c) || c.over || (!c.paused && now() - c.quiet > patience(c, 0) && goLocal(c, 'no internet'))) return;
            c.timer = setTimeout(stuck, Math.min(1000, skipMs));
        };
        if (byItself(c)) stuck();
        const data = obtain(c, f, quality).then((d) => { if (live(c)) clearTimeout(c.timer); return d; }, (e) => { if (live(c)) clearTimeout(c.timer); throw e; });
        Promise.all([data, killChain]).then((r) => {
            if (!live(c)) return;
            const d = r[0];
            c.quality = d.quality || quality;
            c.url = d.url;
            c.gain = d.gain || null;   // TIDAL's replay gain (tidal.streamUrl), for the player's MGU_GAIN_DB
            spawn(c);
            if (c.player) feed(c, d);
            plan();
        }, (e) => notStarted(c, e));
    }
    /** the stream address (or a video's playlists) could not be had: not available is skipped, the rest is an error */
    function notStarted(c, e) {
        if (!live(c)) return;
        if (e && e.code === 'not-available') {
            log(what(c) + ': not available, skipped');
            skipped.push({ id: c.id, error: 'not-available' });
            if (skipped.length > SKIPPED_KEPT) skipped.shift();
            return advance(c, null, 'skip');
        }
        // chosen by the user: said; come to by itself: the next one that is here
        if (e && e.code === 'offline' && byItself(c) && goLocal(c, 'no internet')) return;
        fail(c, (e && e.code) || 'tidal-error', e && e.message);
    }
    function spawn(c) {
        let p;
        try { p = o.startPlayer(c.id, (ev) => onEvent(c, ev), c.startMs, { kind: c.kind, baseMs: c.baseMs, gain: c.gain || null }); } catch (e) { return fail(c, 'internal', e.message); }
        c.player = p;
        pl.running++;
        if (c.paused) p.ctl('pause');
        p.exited.then((x) => {
            pl.running--; pl.exits++;
            pl.lastExit = x.error ? x.error : (x.signal ? x.signal : 'code ' + x.code);
            if (live(c)) c.video = null;
            if (!live(c) || c.over) return;
            if (c.ended) return advance(c);
            if (c.playerError) return fail(c, c.playerError, 'the player said ' + c.playerError);
            fail(c, 'internal', 'the player ended (' + pl.lastExit + ')');
        });
    }
    /** how long a track was listened to, wherever in it (saved.js: what that is worth, and whether it is kept) */
    function heard(c) {
        if (!saved || c.kind !== 'track' || !c.heardS) return;
        saved.heard(c.id, { seconds: c.heardS, duration: c.duration }, c.data || held.get(c.id) || null, c.info || (o.trackInfo && o.trackInfo(c.id, c.kind)) || null);
    }
    function onEvent(c, ev) {
        if (!live(c)) return;
        // a video's length is its playlist's (an MPEG-TS input does not say it)
        if (ev.ev === 'open') { if (typeof ev.duration === 'number' && !c.hls) c.duration = ev.duration; if (typeof ev.codec === 'string') c.codec = ev.codec; c.rate = ev.rate; c.channels = ev.channels; }
        else if (ev.ev === 'video') {
            // the picture: there once the player says where it goes; an error: the sound plays alone
            const ok = ev.state === 'open' && typeof ev.file === 'string' && ev.file[0] === '/' && isSize(ev.width) && isSize(ev.height);
            c.video = ok ? { file: ev.file, width: ev.width, height: ev.height } : null;
            if (typeof ev.decoder === 'string') c.decoder = ev.decoder;
            if (!ok) log(what(c) + ': no picture (' + String(ev.message || ev.state).slice(0, 100) + '), the sound plays alone');
        } else if (ev.ev === 'tick') {
            if (typeof ev.pos === 'number' && ev.pos >= 0) c.position = ev.pos;
            if (o.debugTick) o.debugTick(ev);
            if (ev.state === 'playing') c.quiet = null; else if (c.quiet === null) c.quiet = now();
            if (ev.state === 'buffering' && c.said && !c.paused) { if (c.dry === null) c.dry = now(); } else if (c.dry !== null) silence(c, c.paused ? 'paused' : 'playing');
            if (c.paused) c.state = 'paused';
            // a player started by a seek says buffering while it throws away the sound before the position: still loading
            else if (ev.state === 'buffering' && c.startMs && !c.said) c.state = 'loading';
            else if (ev.state === 'buffering' || ev.state === 'playing') c.state = ev.state;
            // once for each player, when its sound starts: what plays, and how
            if (ev.state === 'playing' && !c.said) {
                c.said = true;
                skipRun = 0;
                debug('start', { song: [c.id, c.kind], why: c.why, ms: Math.round(now() - c.since), from: c.from, codec: c.codec, quality: c.quality, rate: c.rate, channels: c.channels, gain_db: c.gain ? c.gain.trackReplayGain : undefined, position: c.startMs / 1000, index: c.index, total: tracks.length, method: c.decoder });
                const from = c.startMs ? ' from ' + secs(c.startMs / 1000) + ' s' : '';
                if (c.kind === 'video') log('playing video ' + c.id + ' (' + (c.hls && c.hls.height ? c.hls.height + 'p' : '?p') + (c.decoder ? ', ' + c.decoder : '') + (c.video ? '' : ', no picture') + ')' + from);
                else log('playing track ' + c.id + ' (' + c.quality + (c.codec ? ', ' + c.codec : '') + ')' + from);
            }
        } else if (ev.ev === 'end') c.ended = true;
        else if (ev.ev === 'error') c.playerError = ev.code || 'internal';
    }
    function fail(c, code, message) {
        if (!live(c)) return;
        log(what(c) + ': ' + code + (message && message !== code ? ' (' + message + ')' : ''));
        c.state = 'error'; c.error = code; c.video = null;
        endTrack(c);
        if (!(c.data && c.data.complete)) letGo(c.id);
    }
    /** c ended (or was skipped: why 'skip'): repeat one plays it again, else the next place (repeat all: after the last, the first) */
    function advance(c, from, why) {
        if (!live(c)) return;
        if (why === 'skip' && ++skipRun >= tracks.length) log('queue: nothing in it could be played');
        else if (md.repeat === 'one' && why !== 'skip') return startTrack(c.index, 'repeat', from);
        else {
            const to = c.index + 1 < tracks.length ? c.index + 1 : (md.repeat === 'all' ? 0 : -1);
            if (to >= 0) { played(c.index); return startTrack(to, 'queue', from); }
        }
        log('queue: the last track is over');
        endTrack(c);
        ended = true;
        cur = null;
        idle = { state: 'idle', error: null };
        saveQueue();
        plan();
    }

    /* ---------- the bytes: a track's data (trackdata.js) -> the player's stdin ---------- */
    /** the track's data: held already (loaded ahead, or a seek), kept in the car (saved.js), else from TIDAL (f: an address known) */
    function obtain(c, f, quality) {
        const h = held.get(c.id);
        if (h && !h.error && h.url !== null && h.whole()) { h.adopt(); c.from = 'memory'; return Promise.resolve(h); }
        if (h && !h.error && h.complete && h.whole()) { c.from = 'memory'; return Promise.resolve(h); }
        if (h) letGo(c.id);
        const net = () => {
            const d = hold(c.id, { quality: quality, url: f.url || null, gain: f.gain || null });
            return d.address.then(() => d);
        };
        if (!saved || !saved.has(c.id)) return net();
        return saved.load(c.id).then((d) => {
            if (!live(c)) throw codeError('tidal-error', 'not wanted any more');
            if (!d) return net();
            log('track ' + c.id + ': from the car');
            c.from = 'car';
            held.set(c.id, d);
            return d;
        });
    }
    function hold(id, x) {
        const d = createTrackData(Object.assign({ id: id, tidal: tidal, netx: netx, log: log, debug: debug, now: now, waits: waits, streamTimeoutMs: streamTimeoutMs, maxBytes: maxTrack }, x));
        held.set(id, d);
        d.on(() => { if ((d.complete || d.error) && held.get(id) === d) plan(); });
        return d;
    }
    function letGo(id) { const d = held.get(id); held.delete(id); if (d) d.close(); }
    function feed(c, d) {
        let pos = 0, full = false, ended = false, dry = null, dryAt = 0;   // dry: since when there is nothing to give, or only a trickle since byte dryAt
        c.data = d;
        const stop = () => { d.off(go); clearTimeout(c.timer); };
        function go() {
            if (!live(c) || c.over) return stop();
            clearTimeout(c.timer);
            if (d.error) { stop(); return fail(c, d.error.code, d.error.message); }
            while (!full) {
                const b = d.read(pos);
                if (!b) break;
                pos += b.length;
                if (dryAt === 0 || pos - dryAt >= FLOWS) dry = null;   // (the first bytes: the wait begins again)
                d.pin();
                const upTo = pos;
                if (!c.player.stdin.write(b, () => { d.unpin(); d.consumed(upTo); })) { full = true; c.player.stdin.once('drain', () => { full = false; go(); }); }
            }
            if (full) return;
            if (d.complete) {
                if (!ended) { ended = true; stop(); try { c.player.stdin.end(); } catch (e) { /* gone */ } }
                return;
            }
            // the player has all there is, and no more comes, or a trickle (a connection can hang without breaking, so it is looked at again):
            // once its own queue is played too (c.quiet), another track that is here, or in the end an error. Paused, it waits; so does a track chosen by the user
            // that has not begun
            if (dry === null) { dry = now(); dryAt = pos; }
            c.timer = setTimeout(go, Math.min(1000, skipMs));
            if (c.quiet !== null && now() - Math.max(dry, c.quiet) > patience(c, pos) && !c.paused && (pos > 0 || byItself(c)) && goLocal(c, 'no internet')) return stop();
            if (d.brokeAt === null) return;
            const broken = now() - Math.max(dry, d.brokeAt);
            if (broken > outageMs) { stop(); fail(c, 'offline', 'the download broke ' + Math.round(broken / 1000) + ' s ago: ' + d.brokeWhy); }
        }
        d.on(go);
        go();
    }

    /* ---------- ahead of the player: the next AHEAD tracks, in memory (C1) ---------- */
    /** the tracks after the one on, in play order */
    function coming() {
        const ids = [];
        if (!cur || md.repeat === 'one') return ids;
        for (let n = 1; n <= aheadTracks && n < tracks.length; n++) {
            const j = index + n;
            if (j >= tracks.length && md.repeat !== 'all') break;
            if (kindAt(j % tracks.length) === 'track') ids.push(tracks[j % tracks.length]);
        }
        return ids;
    }
    /** what is not wanted any more goes; the next one is fetched once the track on is here whole, one after the other */
    function plan() {
        const ids = coming(), c = cur;
        Array.from(held.keys()).forEach((id) => { if (!(c && c.kind === 'track' && c.id === id) && ids.indexOf(id) < 0) letGo(id); });
        if (!c || !c.begun || c.over || !c.data || !c.data.complete) return;
        for (let i = 0; i < ids.length; i++) {
            const d = held.get(ids[i]);
            if (d ? d.complete || d.error : saved && saved.has(ids[i])) continue;
            if (d) return;
            let used = 0;
            held.forEach((x) => { used += x.size(); });
            const room = Math.min(maxTrack, budget - used);
            if (room <= 0) return;
            hold(ids[i], { quality: c.quality || 'HIGH', ahead: true, maxBytes: room });
            return;
        }
    }
    /** come to by the queue, not chosen by the user */
    /** how long c may stay silent before a kept track plays instead; one come to with next and not begun: longer, the user wants that one */
    const patience = (c, pos) => (c.why === 'next' && pos === 0 ? 3 * skipMs : skipMs);
    const byItself = (c) => ['queue', 'next', 'repeat'].indexOf(c.why) >= 0;
    /** no internet: the next track of the queue that is here (in memory or kept in the car). -> false: there is none */
    function goLocal(c, why) {
        for (let n = 1; n < tracks.length; n++) {
            let j = c.index + n;
            if (j >= tracks.length) { if (md.repeat !== 'all') return false; j %= tracks.length; }
            const id = tracks[j], d = held.get(id);
            if (kindAt(j) !== 'track' || id === c.id || !((d && d.complete && d.whole()) || (saved && saved.has(id)))) continue;
            log(what(c) + ': ' + why + ', on to track ' + id + ', which is here');
            played(c.index);
            startTrack(j, 'queue', { paused: c.paused });
            return true;
        }
        return false;
    }

    /* ---------- a video: its HLS playlists, then its segments -> the player's stdin ---------- */
    /** ' (segment 3 of 5, from 12 s)': where a seek in a video starts, for the log */
    function seekWhere(h, position) {
        const k = hls.segmentAt(h.segments, position);
        return ' (segment ' + (k + 1) + ' of ' + h.segments.length + ', from ' + secs(h.segments[k].start) + ' s)';
    }
    /** a playlist's text, tried again after a network or server failure; a refused address is a tidal-error */
    function fetchText(c, url) {
        let n = 0;
        function attempt() {
            if (!live(c) || c.over) return Promise.reject(codeError('tidal-error', 'not wanted any more'));
            n++;
            return Promise.resolve().then(() => netx.request({ method: 'GET', url: url, headers: {}, timeoutMs: streamTimeoutMs, maxBytes: PLAYLIST_MAX_BYTES })).then((r) => {
                if (r.status === 200) return r.body.toString('utf8');
                const e = codeError(r.status === 404 ? 'not-available' : 'tidal-error', 'the video playlist: HTTP ' + r.status);
                e.retry = r.status === 429 || r.status >= 500;
                throw e;
            }).catch((e) => {
                const again = e && (e.retry || e.code === 'offline');
                if (!again || n >= PLAYLIST_TRIES || !live(c) || c.over) throw e;
                const wait = waits[Math.min(n - 1, waits.length - 1)];
                log(what(c) + ': the playlist failed (' + (e.message || e.code) + '); again in ' + wait + ' ms');
                return new Promise((r) => setTimeout(r, wait)).then(attempt);
            });
        }
        return attempt();
    }
    /**
     * The video's playlists: TIDAL's master address, the variant closest to `height`, its segments.
     * -> { height (wanted), variant, segments, duration, quality }
     */
    function loadHls(c, height) {
        return Promise.resolve().then(() => tidal.videoUrl(c.id, height)).then((u) => fetchText(c, u.url).then((text) => {
            if (!hls.isMaster(text)) return [{ url: u.url, width: null, height: null, bandwidth: 0 }, text];
            const variant = hls.chooseVariant(hls.parseMaster(text, u.url), height);
            return fetchText(c, variant.url).then((t) => [variant, t]);
        }).then((vt) => {
            const variant = vt[0];
            const m = hls.parseMedia(vt[1], variant.url);
            if (m.encrypted) throw codeError('not-available', 'the video is encrypted');
            log(what(c) + ': ' + (variant.width && variant.height ? variant.width + 'x' + variant.height : 'one picture size') + ', ' + m.segments.length + ' segments, ' + secs(m.duration) + ' s' +
                (variant.bandwidth ? ' (' + secs(variant.bandwidth / 1e6) + ' Mbit/s)' : ''));
            return { wanted: height, height: variant.height, variant: variant, segments: m.segments, duration: m.duration, quality: u.quality || null };
        }));
    }
    function startVideo(c, f) {
        const height = o.videoHeight ? o.videoHeight() : DEFAULT_VIDEO_HEIGHT;
        const load = f.hls ? Promise.resolve(f.hls) : loadHls(c, height);
        Promise.all([load, killChain]).then((r) => {
            if (!live(c)) return;
            const h = r[0];
            c.hls = h;
            c.quality = h.quality;
            c.duration = h.duration;
            // a seek (or a restart at a position): the segment holding it; the player is told where its input starts
            const k = c.position > 0 ? hls.segmentAt(h.segments, c.position) : 0;
            c.baseMs = Math.min(Math.round(h.segments[k].start * 1000), MAX_START_MS);
            spawn(c);
            if (c.player) downloadVideo(c, k);
        }, (e) => notStarted(c, e));
    }
    function downloadVideo(c, first) {
        let i = first, offset = 0, fails = 0, refreshed = false, breakAt = null, tries = 0, bytes = 0, skippedSegs = 0;
        let waiting = false, brokeWhileFull = false;
        const segs = () => c.hls.segments;
        const label = (k) => 'segment ' + (k + 1) + ' of ' + segs().length;
        function next() {
            i++; offset = 0; fails = 0;
            if (i < segs().length) return open();
            log(what(c) + ': downloaded, ' + (segs().length - first) + ' segments, ' + bytes + ' bytes' + (skippedSegs ? ', ' + skippedSegs + ' skipped' : ''));
            try { c.player.stdin.end(); } catch (e) { /* gone */ }
        }
        /** the connection broke (or none could be made): the same segment again, with Range, until the outage time */
        function broke(why) {
            if (!live(c) || c.over) return;
            if (breakAt === null) breakAt = now();
            if (now() - breakAt > outageMs) return fail(c, 'offline', 'the download broke ' + Math.round((now() - breakAt) / 1000) + ' s ago: ' + why);
            const wait = waits[Math.min(tries, waits.length - 1)];
            tries++;
            log(what(c) + ': ' + label(i) + ' broke at byte ' + offset + ' (' + why + '); again in ' + wait + ' ms');
            c.timer = setTimeout(open, wait);
        }
        /** the server refused the segment: tried again, then skipped (the player's demuxer finds its way past a gap) */
        function refused(why) {
            if (!live(c) || c.over) return;
            fails++;
            if (fails >= segmentTries) {
                log(what(c) + ': ' + label(i) + ' skipped (' + why + ')');
                skippedSegs++;
                return next();
            }
            const wait = waits[Math.min(fails - 1, waits.length - 1)];
            log(what(c) + ': ' + label(i) + ' failed (' + why + '); again in ' + wait + ' ms');
            c.timer = setTimeout(open, wait);
        }
        function open() {
            if (!live(c) || c.over) return;
            const headers = offset > 0 ? { Range: 'bytes=' + offset + '-' } : {};
            Promise.resolve().then(() => netx.openStream({ url: segs()[i].url, headers: headers, timeoutMs: streamTimeoutMs })).then((r) => {
                if (!live(c) || c.over) { destroy(r.stream); return; }
                const status = r.status;
                if (status === 403 || status === 401 || status === 410) {
                    destroy(r.stream);
                    if (refreshed) return fail(c, 'tidal-error', 'the video address was refused again (' + status + ')');
                    refreshed = true;
                    log(what(c) + ': the stream address expired (' + status + '), asking for a new one');
                    // the same picture size as before, so the stream the player has goes on the same
                    return loadHls(c, c.hls.wanted).then((h) => {
                        if (!live(c) || c.over) return;
                        c.hls = h;
                        if (i >= segs().length) { i = segs().length - 1; return next(); }
                        open();
                    }, (e) => fail(c, (e && e.code) || 'tidal-error', e && e.message));
                }
                if (status === 429) { destroy(r.stream); return broke('HTTP 429'); }
                if (status !== 200 && status !== 206) { destroy(r.stream); return refused('HTTP ' + status); }
                let skip = 0;
                if (offset > 0) {
                    let start = 0;
                    const m = status === 206 ? /^bytes (\d+)-/.exec(r.headers['content-range'] || '') : null;
                    if (m) start = Number(m[1]);
                    if (start > offset) { destroy(r.stream); return refused('the server continued at ' + start + ', not ' + offset); }
                    skip = offset - start;
                }
                const s = r.stream;
                c.stream = s;
                s.on('data', (d) => {
                    if (c.stream !== s) return;
                    if (skip) { if (d.length <= skip) { skip -= d.length; return; } d = d.slice(skip); skip = 0; }
                    offset += d.length; bytes += d.length;
                    breakAt = null; tries = 0;
                    if (!c.player.stdin.write(d)) {
                        s.pause();
                        if (waiting) return;
                        waiting = true;
                        // whichever segment is being read when the player wants more goes on
                        c.player.stdin.once('drain', () => {
                            waiting = false;
                            if (c.stream) c.stream.resume();
                            else if (brokeWhileFull) { brokeWhileFull = false; broke('broken while the player was full'); }
                        });
                    }
                });
                s.on('end', () => {
                    if (c.stream !== s) return;
                    c.stream = null;
                    refreshed = false;   // this address worked: a later expiry may ask again
                    next();
                });
                s.on('error', (e) => {
                    if (c.stream !== s) return;
                    c.stream = null;
                    if (waiting) { brokeWhileFull = true; return; }
                    broke(e && e.message);
                });
            }, (e) => {
                if (!live(c) || c.over) return;
                if (e && (e.code === 'not-logged-in' || e.code === 'login-expired')) return fail(c, e.code, e.message);
                broke(e && e.message);
            });
        }
        open();
    }

    /* ---------- the play order (F2) ---------- */
    /** a new queue in the order it was made in; no history */
    function setQueue(list, k) {
        tracks = list.slice();
        kinds = Array.isArray(k) && k.length === tracks.length ? k.map((x) => (x === 'video' ? 'video' : 'track')) : tracks.map(() => 'track');
        slots = tracks.map(() => nextSlot++);
        made = slots.slice();
        history = [];
        skipRun = 0;
    }
    /** the queue in the play order `order` (slots): the item playing keeps playing, at its new place */
    function reorder(order) {
        const at = {};
        slots.forEach((sl, i) => { at[sl] = i; });
        const was = index >= 0 ? slots[index] : null;
        tracks = order.map((sl) => tracks[at[sl]]);
        kinds = order.map((sl) => kinds[at[sl]]);
        slots = order.slice();
        index = was === null ? -1 : slots.indexOf(was);
        if (cur) cur.index = index;
        saveQueue();
        plan();
    }
    /** the play order with place i first (none: -1) and the rest shuffled (Fisher-Yates over the random source) */
    function shuffled(i) {
        const rest = slots.filter((sl, j) => j !== i);
        for (let j = rest.length - 1; j > 0; j--) {
            const r = Math.min(j, Math.floor(random() * (j + 1)));
            const t = rest[j]; rest[j] = rest[r]; rest[r] = t;
        }
        return i >= 0 ? [slots[i]].concat(rest) : rest;
    }
    /** place i was played (it is left for another): prev comes back to it */
    function played(i) {
        if (i < 0 || i >= slots.length) return;
        history.push(slots[i]);
        if (history.length > HISTORY_KEPT) history.shift();
    }
    /** one item into place i of the play order; in the made order: after the item before it (playNext), or last (playLast) */
    function insertAt(i, id, kind, last) {
        const sl = nextSlot++;
        const after = i > 0 ? made.indexOf(slots[i - 1]) : -1;
        made.splice(last ? made.length : after + 1, 0, sl);
        tracks.splice(i, 0, id); kinds.splice(i, 0, kind === 'video' ? 'video' : 'track'); slots.splice(i, 0, sl);
        if (index >= i) { index++; if (cur) cur.index = index; }
        saveQueue();
        plan();
    }
    /** next and (F3) jump: to place i, through the skip wait; the place left goes into the history */
    function moveTo(i, why) { played(index); skipTo(i, why); }
    function mode(r) {
        const q = r || {};
        const before = md.shuffle + ' ' + md.repeat;
        if (REPEATS.indexOf(q.repeat) >= 0 && q.repeat !== md.repeat) { md.repeat = q.repeat; plan(); }
        if (typeof q.shuffle === 'boolean' && q.shuffle !== md.shuffle) {
            md.shuffle = q.shuffle;
            if (tracks.length) reorder(md.shuffle ? shuffled(index) : made);
        }
        if (md.shuffle + ' ' + md.repeat !== before) {
            log('mode: shuffle ' + (md.shuffle ? 'on' : 'off') + ', repeat ' + md.repeat);
            if (o.onMode) { try { o.onMode({ shuffle: md.shuffle, repeat: md.repeat }); } catch (e) { log('mode: ' + e.message); } }
        }
        return { shuffle: md.shuffle, repeat: md.repeat };
    }

    /* ---------- the commands ---------- */
    /**
     * A new queue, its item i played. With opt.keep (the radio, F6): when item i is the one on (loading, playing,
     * buffering or paused), it goes on as it is, at its new place in the new queue, not started again. -> kept
     * Shuffle on (F2): the new queue is shuffled with item i first, on both paths (a radio with shuffle on too).
     */
    function play(list, i, k, opt) {
        const nk = Array.isArray(k) && k.length === list.length ? k.map((x) => (x === 'video' ? 'video' : 'track')) : list.map(() => 'track');
        const c = cur;
        const keep = !!(opt && opt.keep && c && live(c) && !c.over && ACTIVE.indexOf(c.state) >= 0 && c.id === list[i] && c.kind === nk[i]);
        setQueue(list, nk);
        skipped = [];
        let at = i;
        // shuffle on: the chosen item first, the rest shuffled after it
        if (md.shuffle) { index = i; reorder(shuffled(i)); at = 0; }
        if (!keep) { startTrack(at, 'play'); return false; }
        index = at;
        c.index = at;
        log('play: ' + what(c) + ' plays on (' + (at + 1) + ' of ' + tracks.length + ')');
        saveQueue();
        plan();
        return true;
    }
    function pause() {
        const c = cur;
        if (!c || ACTIVE.indexOf(c.state) < 0 || c.paused) return;
        c.paused = true;
        c.state = 'paused';
        // in the skip wait: held, nothing fetched until resume
        if (!c.begun) clearTimeout(c.timer);
        log('pause: ' + what(c));
        if (c.player) c.player.ctl('pause');
        saveQueue();
    }
    /** a command for the player of the item playing, when there is one */
    function tell(line) { if (cur && cur.player) cur.player.ctl(line); }
    function resume() {
        const c = cur;
        if (c && c.paused && c.state === 'paused') {
            c.paused = false;
            c.quiet = c.since = now();
            c.state = c.player ? 'playing' : 'loading';
            log('resume: ' + what(c));
            if (c.player) c.player.ctl('resume');
            else if (!c.begun) begin(c);   // paused in the skip wait: starts now
            return;
        }
        if (c && ACTIVE.indexOf(c.state) >= 0) return;
        if (tracks.length && index >= 0) startTrack(index, 'resume');   // stopped, ended, or failed: the queue's track again
    }
    /**
     * The skip wait (O1): next and prev move the queue and status to the new item at once (loading), but its fetching
     * and its player start only when no further next or prev came for SKIP_WAIT_MS. A press during the wait starts
     * the wait again; pause holds it (resume begins at once); seek, play and stop end it (endTrack clears the timer).
     */
    function skipTo(i, why) {
        const c = newTrack(i, why);
        c.timer = setTimeout(() => { if (live(c) && !c.over && !c.begun && !c.paused) begin(c); }, SKIP_WAIT_MS);
    }
    function next() {
        if (!tracks.length) return;
        if (index + 1 < tracks.length) moveTo(index + 1, 'next');
        else if (md.repeat === 'all') moveTo(0, 'next');
    }
    /** back through what was played (history); past 3 s the item starts again; an item in the skip wait has played 0 s */
    function prev() {
        if (!tracks.length || index < 0) return;
        const active = cur && ACTIVE.indexOf(cur.state) >= 0;
        if (active && cur.position > PREV_RESTART_S) return skipTo(index, 'prev');
        while (history.length) {
            const i = slots.indexOf(history.pop());
            if (i >= 0 && i !== index) return skipTo(i, 'prev');
        }
        // nothing played before: the place before (shuffle off: the made order's), else the item again
        if (index > 0 && !md.shuffle) return skipTo(index - 1, 'prev');
        if (active) skipTo(index, 'prev');
    }
    function seek(position) {
        const c = cur;
        if (!c || ACTIVE.indexOf(c.state) < 0) return false;
        // at the end or past it: the next track (after the last one playback ends), paused if this one was
        if (c.duration !== null && position >= c.duration) {
            log('seek: ' + what(c) + ' to ' + secs(position) + ' s, its end (' + secs(c.duration) + ' s)');
            advance(c, { paused: c.paused });
            return true;
        }
        // a length not known yet: the player says `end` at once when the position is past it
        startTrack(c.index, 'seek', { position: position, paused: c.paused, url: c.url, gain: c.gain, quality: c.quality, duration: c.duration, hls: c.hls });
        return true;
    }
    function stop() {
        if (!cur) return;
        const c = cur;
        log('stop: ' + what(c));
        endTrack(c);
        gen++;
        cur = null;
        idle = { state: 'idle', error: null };
        saveQueue();
        plan();
    }
    /* ---------- the queue in play order (contract 5: queue, jump, playNext) ---------- */
    /** the queue in play order (F2: tracks, kinds and index are kept in it), a page of it */
    function playOrder() { return { tracks: tracks.slice(), kinds: tracks.map((t, i) => kindAt(i)), index: tracks.length ? index : -1 }; }
    function page(offset, limit) {
        const off = Math.max(0, offset || 0), lim = Math.max(0, limit || 0);
        return { total: tracks.length, index: tracks.length ? index : -1, offset: off,
            items: tracks.slice(off, off + lim).map((id, j) => ({ id: id, kind: kindAt(off + j) })) };
    }
    /** F3: at once (no skip wait); F2: the item left goes into the history, as moveTo does */
    function jump(i) {
        if (!(i >= 0 && i < tracks.length)) return false;
        skipped = [];
        if (i !== index) played(index);
        startTrack(i, 'jump');
        return true;
    }
    function playNext(id, kind) { return enqueue(id, kind, false); }
    function playLast(id, kind) { return enqueue(id, kind, true); }
    function enqueue(id, kind, last) {
        const k = kind === 'video' ? 'video' : 'track', what = last ? 'play last: ' : 'play next: ';
        if (!tracks.length || (ended && !cur)) {
            log(what + k + ' ' + id + ', a new queue');
            play([id], 0, [k]);
            return 1;
        }
        if (tracks.length >= MAX_QUEUE) throw codeError('bad-request', 'the queue is full (' + MAX_QUEUE + ')');
        const at = last ? tracks.length : Math.max(0, index) + 1;
        insertAt(at, id, k, last);
        log(what + k + ' ' + id + ' (' + (at + 1) + ' of ' + tracks.length + ')');
        return tracks.length;
    }

    function restore(q) {
        if (!q || !Array.isArray(q.tracks)) return;
        // in play order; the made order before a shuffle is not kept (docs/PROTOCOL.md, prefs.json)
        setQueue(q.tracks, q.kinds);
        index = tracks.length ? Math.max(0, Math.min(q.index, tracks.length - 1)) : -1;
    }
    function status() {
        const c = cur;
        // a track not known at its start (looked up meanwhile by trackInfo, which never waits)
        if (c && !c.info && o.trackInfo) {
            c.info = o.trackInfo(c.id, c.kind) || null;
            if (c.info && c.duration === null && c.info.duration) c.duration = c.info.duration;
        }
        const info = c ? c.info : null;
        const base = { queueIndex: tracks.length ? index : -1, queueLength: tracks.length, skipped: skipped.slice(),
            shuffle: md.shuffle, repeat: md.repeat };
        if (!c) return Object.assign({ state: idle.state, track: null, position: 0, duration: null, quality: null, error: idle.error, video: null }, base);
        return Object.assign({ state: c.state, track: info, position: Math.max(0, c.position), duration: c.duration, quality: c.quality, error: c.error,
            video: c.video ? { file: c.video.file, width: c.video.width, height: c.video.height } : null }, base);
    }
    function close() {
        if (cur) endTrack(cur);
        gen++;
        cur = null;
        plan();
        return killChain;
    }
    return {
        play: play, pause: pause, resume: resume, tell: tell, next: next, prev: prev, seek: seek, stop: stop, restore: restore, status: status, close: close,
        mode: mode,
        // status.cache.ahead: the next tracks held in memory
        ahead: () => coming().map((id) => held.get(id)).filter((d) => d && !d.error).map((d) => ({ id: d.id, kind: 'track', bytes: d.bytes, complete: d.complete })),
        active: () => !!(cur && ACTIVE.indexOf(cur.state) >= 0),
        players: () => ({ running: pl.running > 0, exits: pl.exits, lastExit: pl.lastExit }),
        queue: () => ({ tracks: tracks.slice(), index: index, position: cur ? cur.position : 0 }),
        // the queue in play order (F2) and F3's queue, jump and playNext over it
        playOrder: playOrder, page: page, jump: jump, playNext: playNext, playLast: playLast,
    };
}

module.exports = { createPlayback: createPlayback, codeError: codeError, SKIP_WAIT_MS: SKIP_WAIT_MS, REPEATS: REPEATS, MAX_QUEUE: MAX_QUEUE };

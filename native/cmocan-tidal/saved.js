'use strict';
/**
 * saved.js - the songs kept in the car (WORKPLAN.md, C1): what is listened to is kept on the car's storage and plays from
 * there, also with no internet. Off unless prefs.json's keepSongs says on.
 *
 * Which ones: each listen gives a song up to 1 point (all of it from half the song on, less for less, none under LISTEN_S
 * seconds: points()), and a point is worth half after HALF_DAYS. So a song played often counts for more than one played once,
 * and last year's favourite for less than this week's. While there is room every song listened to is kept. When it is full, a
 * song comes in only if the ones that have to go for it all have fewer points than it has. (Tried on two years of listening
 * of 147 people: docs/keeping-songs.md.)
 *
 * The room: never more than MAX_BYTES (2 GB), and FREE_BYTES (1 GB) of the storage always stay free. Too little for a
 * song: "not enough storage available" in the log, and it is not kept. When the storage gets short, the songs with the fewest
 * points go first. Never on a memory filesystem.
 *
 * The time the points fade by is the index's own (`clock`): it goes on with the time of day from listen to listen; more than
 * GAP_DAYS between two is no time at all (a holiday, or a wrong date). The unit may have the date
 * wrong at the start of a drive, so no day counts twice: a date before the last one is passed over, and a leap ahead is left
 * when the date comes back behind it (wind()).
 * A song's score is kept as a power of two that grows with that clock (score = clock in half-lives + log2 of the points), so
 * nothing has to be written again as time goes by, and the songs' order changes only with a listen.
 *
 * In <state>/saved/ (0700, root's): <track id>.bin (12 bytes iv, the file encrypted with AES-256-GCM, 16 bytes tag),
 * key (32 random bytes) and index.json. Nothing gives a file out: no command, no address, no export. The key is made
 * from `key` and the TIDAL account, and all of it goes at logout, with another account, and when keepSongs is turned
 * off. A file is written once, whole. Songs play for OFFLINE_DAYS after TIDAL last gave this account an address;
 * after that TIDAL is asked first.
 *
 *   const sv = createSaved({ dir, on, owner (the account's id, null: nobody), log, now (time of day),
 *                            space() -> Promise<{ kind: 'flash'|'ram'|'?', avail (bytes) } | null> });
 *   sv.has(id)                 it can be played from here
 *   sv.load(id) -> Promise<trackdata | null>      null: gone or damaged (then it is removed)
 *   sv.heard(id, { seconds, duration (null: not known) }, data, track)   listened to for so long: its points, and it is kept
 *   sv.items() -> tracks, the last played first      sv.bytes()   sv.limit() (null: not known, or off)
 *   sv.confirmed()             TIDAL gave an address to this account
 *   sv.ending()                the service stops: points are still counted, nothing more is kept (and nothing goes for it)
 *   sv.setOn(on)   sv.setOwner(owner)   sv.logout()   sv.check() -> Promise (the room looked at)   sv.close() -> Promise
 *
 * Node 8.9.4.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createTrackData } = require('./trackdata');
const { rmrf } = require('./state');

const GB = 1024 * 1024 * 1024;
const MAX_BYTES = 2 * GB;
const FREE_BYTES = GB;
const LISTEN_S = 30;                   // less than this is no listen (of a song under a minute: less than half)
const HALF_DAYS = 14, GAP_DAYS = 30;
const DATE_KNOWN = Date.UTC(2027, 0, 1);   // when this was written: a unit that says less does not know the date
const WAITING = 2;                     // songs held in memory until they are written (more, on a slow storage: not kept this time)
const OFFLINE_DAYS = 30;
const OTHERS = 3000;                   // songs listened to and not kept: their points are remembered, of the best this many
const DAY = 24 * 3600 * 1000;
const IV = 12, TAG = 16, PIECE = 64 * 1024;

const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const call = (fn) => new Promise((resolve, reject) => fn((e, v) => (e ? reject(e) : resolve(v))));
const mb = (n) => (n >= GB ? Math.round(n / GB * 10) / 10 + ' GB' : Math.round(n / 1024 / 1024) + ' MB');
const validSong = (s) => isObj(s) && isInt(s.id) && s.id > 0 && isInt(s.bytes) && s.bytes > 0 && isInt(s.use) && isObj(s.track) && s.track.id === s.id && typeof s.track.title === 'string';

/** what a listen is worth: 0 to 1 */
function points(seconds, duration) {
    const half = duration > 0 ? duration / 2 : 120;   // (a length not known: as of a song of 4 minutes)
    return !(seconds >= Math.min(LISTEN_S, half)) ? 0 : Math.min(1, seconds / half);
}
/** the sum of two numbers of points, each (and the sum) as its log2 */
const sum = (a, b) => Math.max(a, b) + Math.log2(1 + Math.pow(2, -Math.abs(a - b)));
const isNum = (v) => typeof v === 'number' && isFinite(v);

function createSaved(o) {
    const log = o.log || (() => {});
    const dir = o.dir, now = o.now || Date.now;
    const maxBytes = o.maxBytes || MAX_BYTES, freeBytes = o.freeBytes === undefined ? FREE_BYTES : o.freeBytes;
    let on = false, owner = null, key = null, ix = null, limit = null, run = 0, said = null;
    let chain = Promise.resolve();       // one file at a time
    let waiting = 0, ending = false;
    const file = (id) => path.join(dir, id + '.bin');
    const fresh = () => ({ version: 1, owner: String(owner), okAt: now(), use: 0, clock: 0, at: 0, leap: null, songs: [], others: [], heard: [] });

    /* ---------- the index and the key ---------- */
    function whole(f, data) {
        const tmp = f + '.tmp', fd = fs.openSync(tmp, 'w', 0o600);
        try { fs.writeSync(fd, data, 0, data.length); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        fs.renameSync(tmp, f);
    }
    function write() { try { whole(path.join(dir, 'index.json'), Buffer.from(JSON.stringify(ix) + '\n')); } catch (e) { log('saved songs: ' + e.message); } }
    function readIndex() {
        try {
            const j = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
            if (!isObj(j) || j.version !== 1 || j.owner !== String(owner) || !isInt(j.okAt) || !isInt(j.use) || !Array.isArray(j.songs) || !Array.isArray(j.heard)) return null;
            j.songs = j.songs.filter(validSong);
            if (!isNum(j.clock)) {
                // from 0.1.10 and before: each song in it was played twice, `heard` [id, times played]; the last played keeps its lead
                j.clock = 0; j.at = 0;
                j.songs.slice().sort((a, b) => a.use - b.use).forEach((s, i) => { s.score = 1 + i / 1e4; });
                j.others = j.heard.filter((h) => Array.isArray(h) && isInt(h[0]) && h[1] > 0).map((h) => [h[0], Math.log2(h[1])]);
            }
            j.heard = [];          // (still there: without it 0.1.10 would throw all of it away, should it be put back)
            if (!isNum(j.at)) j.at = 0;
            if (!isObj(j.leap) || !['at', 'clock', 'to'].every((k) => isNum(j.leap[k]))) j.leap = null;
            j.songs.forEach((s) => { if (!isNum(s.score)) s.score = j.clock / (HALF_DAYS * DAY); });
            j.others = (Array.isArray(j.others) ? j.others : []).filter((h) => Array.isArray(h) && isInt(h[0]) && isNum(h[1]));
            return j;
        } catch (e) { return null; }
    }
    /** what is there for this account; anything else in the folder goes */
    function load() {
        ix = null; key = null; limit = null; said = null;
        if (!on || owner === null) return;
        try {
            let secret = null;
            const was = readIndex();
            try { secret = fs.readFileSync(path.join(dir, 'key')); } catch (e) { /* none */ }
            if (!was || !secret || secret.length !== 32) {
                rmrf(dir);
                fs.mkdirSync(dir, 0o700);
                secret = crypto.randomBytes(32);
                whole(path.join(dir, 'key'), secret);
                ix = fresh();
                write();
            } else ix = was;
            key = crypto.createHmac('sha256', secret).update('cmocan-tidal ' + owner).digest();
            const there = {};
            fs.readdirSync(dir).forEach((n) => {
                const m = /^(\d+)\.bin$/.exec(n);
                if (m && ix.songs.some((s) => s.id === Number(m[1]))) there[m[1]] = fs.statSync(path.join(dir, n)).size;
                else if (n !== 'key' && n !== 'index.json') rmrf(path.join(dir, n));
            });
            const n = ix.songs.length;
            ix.songs.filter((s) => there[s.id] !== s.bytes + IV + TAG).forEach((s) => drop(s, 'its file is not whole'));
            if (ix.songs.length !== n) write();
        } catch (e) { log('saved songs: ' + e.message); ix = null; key = null; }
    }
    const song = (id) => (ix ? ix.songs.filter((s) => s.id === id)[0] || null : null);
    const bytes = () => (ix ? ix.songs.reduce((n, s) => n + s.bytes, 0) : 0);
    // (a clock behind the last time, as after a start without GPS, is no proof that the time is over)
    const valid = () => !!ix && now() - ix.okAt <= OFFLINE_DAYS * DAY;

    function drop(s, why) {
        ix.songs = ix.songs.filter((x) => x !== s);
        other(s.id, s.score);
        rmrf(file(s.id));
        log('saved songs: track ' + s.id + ' removed (' + why + ')');
    }

    /* ---------- the points ---------- */
    /** a song that is not kept: its score remembered, in place of the one before */
    function other(id, score) { ix.others = ix.others.filter((x) => x[0] !== id).concat([[id, score]]).sort((a, b) => b[1] - a[1]).slice(0, OTHERS); }
    const scoreOf = (id) => { const s = song(id) || ix.others.filter((x) => x[0] === id).map((x) => ({ score: x[1] }))[0]; return s ? s.score : null; };
    /**
     * The index's clock put on to now. A step longer than GAP_DAYS is a leap: no time for the clock. ix.leap: the place before it (or
     * before the very first date), { at, clock }, and `to`, where it went: a date between the two says that it was wrong, and
     * the clock goes on from before it. Forgotten once the dates have gone on from `to` for GAP_DAYS.
     */
    function wind() {
        const t = now(), gap = GAP_DAYS * DAY, step = (from) => (t - from <= gap ? t - from : 0);
        if (!ix.at) ix.leap = { at: DATE_KNOWN, clock: ix.clock, to: t };
        else if (t >= ix.at) {
            if (t - ix.at > gap) ix.leap = Object.assign({ at: ix.at, clock: ix.clock }, ix.leap, { to: t });
            else if (ix.leap && t - ix.leap.to > gap) ix.leap = null;
            ix.clock += step(ix.at);
        } else if (ix.leap && t >= ix.leap.at && t < ix.leap.to) {
            ix.clock = ix.leap.clock + step(ix.leap.at);
            ix.leap = null;
        } else return;
        ix.at = t;
    }

    /* ---------- the room ---------- */
    /** what may be kept now, and the songs over it removed; for a song of `more` bytes with this score also the ones it is worth
     *  more than, when it fits then. -> the limit, or null when it cannot be told */
    function room(more, score) {
        const r = run;
        return Promise.resolve().then(() => o.space()).catch(() => null).then((sp) => {
            if (r !== run || !ix) return null;
            const known = sp && sp.kind !== 'ram' && typeof sp.avail === 'number' && isFinite(sp.avail);
            limit = known ? Math.max(0, Math.min(maxBytes, bytes() + sp.avail - freeBytes)) : null;
            if (limit === null) { tell(sp && sp.kind === 'ram' ? 'saved songs: off, the state folder is in memory' : 'saved songs: the free storage is not known, nothing is kept'); return null; }
            const n = ix.songs.length, least = ix.songs.slice().sort((a, b) => a.score - b.score || a.use - b.use);
            while (bytes() > limit) drop(least.shift(), 'room is needed');
            if (more && more <= limit) {
                // all that have to go, or none
                const go = [];
                let free = limit - bytes();
                while (free < more && least.length && least[0].score < score) { go.push(least.shift()); free += go[go.length - 1].bytes; }
                if (free >= more) go.forEach((s) => drop(s, 'listened to less'));
            }
            if (ix.songs.length !== n) write();
            if (limit < (more || 1)) tell('saved songs: not enough storage available (' + mb(sp.avail) + ' free, ' + mb(freeBytes) + ' always stays free)');
            else if (!more) tell('saved songs: ' + ix.songs.length + ' (' + mb(bytes()) + ' of up to ' + mb(limit) + '; ' + mb(sp.avail) + ' free)');
            return limit;
        });
    }
    /** the same thing is not said for every song */
    function tell(l) { const k = l.replace(/\d+/g, ''); if (k === said) return; said = k; log(l); }

    /* ---------- a song in, a song out ---------- */
    const aad = (id) => Buffer.from('track ' + id);
    /** r: the run it was heard in; score: its points then (more by now, if it was heard again) */
    function keep(r, id, score, data, track) {
        const worth = () => { const s = scoreOf(id); return s === null ? score : s; };
        if (r !== run || ending || !ix || song(id)) return null;
        return room(data.bytes, worth()).then((lim) => {
            if (r !== run || !ix || lim === null || data.bytes > lim || song(id)) return;
            if (bytes() + data.bytes > lim) return log('saved songs: track ' + id + ' not kept, the ones here are listened to more');
            const tmp = file(id) + '.tmp', iv = crypto.randomBytes(IV);
            const c = crypto.createCipheriv('aes-256-gcm', key, iv);
            c.setAAD(aad(id));
            return call((cb) => fs.open(tmp, 'w', 0o600, cb)).then((fd) => {
                let pos = 0;
                const put = (b) => {
                    let at = 0;
                    const more = () => (at >= b.length ? null : call((cb) => fs.write(fd, b, at, b.length - at, null, cb)).then((n) => { at += n; return more(); }));
                    return Promise.resolve(more());
                };
                const next = () => {
                    if (r !== run) throw new Error('given up');
                    const all = data.read(pos), b = all && all.slice(0, PIECE);
                    if (!b) { if (pos !== data.bytes) throw new Error('the bytes are gone'); return put(Buffer.concat([c.final(), c.getAuthTag()])); }
                    pos += b.length;
                    return put(c.update(b)).then(next);
                };
                return put(iv).then(next).then(() => call((cb) => fs.fsync(fd, cb)))
                    .then(() => call((cb) => fs.close(fd, cb)), (e) => call((cb) => fs.close(fd, cb)).then(() => { throw e; }, () => { throw e; }));
            }).then(() => {
                if (r !== run) throw new Error('given up');
                fs.renameSync(tmp, file(id));
                ix.songs.push({ id: id, bytes: data.bytes, use: ++ix.use, score: worth(), quality: data.quality, gain: data.gain, track: track });
                ix.others = ix.others.filter((x) => x[0] !== id);
                write();
                log('saved songs: track ' + id + ' kept, ' + mb(data.bytes) + ' (' + ix.songs.length + ' songs, ' + mb(bytes()) + ')');
            }).catch((e) => { rmrf(tmp); if (r === run) log('saved songs: track ' + id + ' not kept (' + e.message + ')'); });
        });
    }
    function read(id) {
        const s = song(id), k = key;
        if (!s) return Promise.resolve(null);
        const d = createTrackData.empty(id, { gain: s.gain, quality: s.quality });
        return call((cb) => fs.open(file(id), 'r', cb)).then((fd) => {
            const piece = Buffer.allocUnsafeSlow(PIECE);
            const get = (len, pos) => {
                const b = piece.slice(0, len);
                let at = 0;
                const more = () => (at >= len ? b : call((cb) => fs.read(fd, b, at, len - at, pos + at, cb)).then((n) => { if (!n) throw new Error('cut short'); at += n; return more(); }));
                return Promise.resolve(more());
            };
            const copy = Buffer.from;
            const work = get(IV, 0).then(copy).then((iv) => get(TAG, IV + s.bytes).then(copy).then((tag) => {
                const c = crypto.createDecipheriv('aes-256-gcm', k, iv);
                c.setAAD(aad(id));
                c.setAuthTag(tag);
                let pos = 0;
                const next = () => {
                    if (pos >= s.bytes) { c.final(); d.done(); return d; }   // (final throws when a byte was changed)
                    const len = Math.min(PIECE, s.bytes - pos);
                    return get(len, IV + pos).then((b) => { d.append(c.update(b)); pos += len; return next(); });
                };
                return next();
            }));
            return work.then((b) => call((cb) => fs.close(fd, cb)).then(() => b), (e) => call((cb) => fs.close(fd, cb)).then(() => { throw e; }, () => { throw e; }));
        }).catch((e) => {
            d.close();
            if (ix && song(id) === s) { log('saved songs: track ' + id + ': ' + e.message); drop(s, 'damaged'); write(); }
            return null;
        });
    }

    function heard(id, x, data, track) {
        const p = points(x.seconds, x.duration);
        if (!ix || !p) return;
        wind();
        const s = song(id), was = scoreOf(id), worth = ix.clock / (HALF_DAYS * DAY) + Math.log2(p), score = Math.round((was === null ? worth : sum(was, worth)) * 1e4) / 1e4;
        if (s) { s.score = score; s.use = ++ix.use; } else other(id, score);
        write();
        if (s || ending || !data || !data.complete || !data.whole() || !track) return;
        if (waiting >= WAITING) return log('saved songs: track ' + id + ' not kept, the ones before it are still being written');
        const r = run;
        waiting++;
        data.pin();
        chain = chain.then(() => keep(r, id, score, data, track)).catch((e) => log('saved songs: ' + e.message)).then(() => { waiting--; data.unpin(); });
    }

    function check() { if (!ix) return Promise.resolve(); chain = chain.then(() => room(0)).catch((e) => log('saved songs: ' + e.message)); return chain; }
    /** everything gone */
    function clear() {
        run++;
        ix = null; key = null; limit = null; said = null;
        if (fs.existsSync(dir)) { log('saved songs: removed'); rmrf(dir); }
    }
    const sv = {
        has: (id) => valid() && !!song(id),
        load: read, heard: heard, check: check, bytes: bytes,
        logout: () => { clear(); owner = null; },
        limit: () => limit,
        items: () => (valid() ? ix.songs.slice().sort((a, b) => b.use - a.use).map((s) => s.track) : []),
        confirmed: () => { if (!ix) return; const far = Math.abs(now() - ix.okAt) > DAY; if (far) { ix.okAt = now(); write(); } },
        ending: () => { ending = true; },
        setOn: (v) => { if (v === on) return; on = v; run++; if (!v) clear(); else { load(); check(); } },
        setOwner: (v) => { if (v === owner) return; run++; owner = v; load(); check(); },
        close: () => { run++; return chain; },
    };
    on = o.on === true;
    owner = o.owner === undefined ? null : o.owner;
    if (on) load(); else if (fs.existsSync(dir)) rmrf(dir);
    return sv;
}

module.exports = { createSaved: createSaved, MAX_BYTES: MAX_BYTES, FREE_BYTES: FREE_BYTES, points: points, HALF_DAYS: HALF_DAYS, OTHERS: OTHERS, OFFLINE_DAYS: OFFLINE_DAYS };

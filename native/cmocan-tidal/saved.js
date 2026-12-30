'use strict';
/**
 * saved.js - the songs kept in the car (WORKPLAN.md, C1): a track played to its end for the KEEP_AFTER-th time is kept
 * on the car's storage and plays from there, also with no internet. Off unless prefs.json's keepSongs says on.
 *
 * The room: never more than MAX_BYTES (2 GB), and FREE_BYTES (1 GB) of the storage always stay free. Too little for a
 * song: "not enough storage available" in the log, and it is not kept. When it is full, or the storage gets short, the
 * song not played for longest goes first. Never on a memory filesystem.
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
 *   sv.played(id, data, track) played to its end: counted, kept, or marked as just played
 *   sv.items() -> tracks, the last played first      sv.bytes()   sv.limit() (null: not known, or off)
 *   sv.confirmed()             TIDAL gave an address to this account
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
const KEEP_AFTER = 2;
const OFFLINE_DAYS = 30;
const HEARD_KEPT = 1000;               // tracks played once are remembered, the newest this many
const DAY = 24 * 3600 * 1000;
const IV = 12, TAG = 16, PIECE = 64 * 1024;

const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const call = (fn) => new Promise((resolve, reject) => fn((e, v) => (e ? reject(e) : resolve(v))));
const mb = (n) => (n >= GB ? Math.round(n / GB * 10) / 10 + ' GB' : Math.round(n / 1024 / 1024) + ' MB');
const validSong = (s) => isObj(s) && isInt(s.id) && s.id > 0 && isInt(s.bytes) && s.bytes > 0 && isInt(s.use) && isObj(s.track) && s.track.id === s.id && typeof s.track.title === 'string';

function createSaved(o) {
    const log = o.log || (() => {});
    const dir = o.dir, now = o.now || Date.now;
    const maxBytes = o.maxBytes || MAX_BYTES, freeBytes = o.freeBytes === undefined ? FREE_BYTES : o.freeBytes;
    let on = false, owner = null, key = null, ix = null, limit = null, run = 0, said = null;
    let chain = Promise.resolve();       // one file at a time
    const file = (id) => path.join(dir, id + '.bin');
    const fresh = () => ({ version: 1, owner: String(owner), okAt: now(), use: 0, songs: [], heard: [] });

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
            j.heard = j.heard.filter((h) => Array.isArray(h) && isInt(h[0]) && isInt(h[1]));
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
            ix.songs = ix.songs.filter((s) => { if (there[s.id] === s.bytes + IV + TAG) return true; rmrf(file(s.id)); return false; });
            if (ix.songs.length !== n) write();
        } catch (e) { log('saved songs: ' + e.message); ix = null; key = null; }
    }
    const song = (id) => (ix ? ix.songs.filter((s) => s.id === id)[0] || null : null);
    const bytes = () => (ix ? ix.songs.reduce((n, s) => n + s.bytes, 0) : 0);
    // (a clock behind the last time, as after a start without GPS, is no proof that the time is over)
    const valid = () => !!ix && now() - ix.okAt <= OFFLINE_DAYS * DAY;

    function drop(s, why) {
        ix.songs = ix.songs.filter((x) => x !== s);
        rmrf(file(s.id));
        log('saved songs: track ' + s.id + ' removed (' + why + ')');
    }

    /* ---------- the room ---------- */
    /** what may be kept now, and the songs over it removed; -> the limit, or null when it cannot be told */
    function room(more) {
        const r = run;
        return Promise.resolve().then(() => o.space()).catch(() => null).then((sp) => {
            if (r !== run || !ix) return null;
            const known = sp && sp.kind !== 'ram' && typeof sp.avail === 'number' && isFinite(sp.avail);
            limit = known ? Math.max(0, Math.min(maxBytes, bytes() + sp.avail - freeBytes)) : null;
            if (limit === null) { tell(sp && sp.kind === 'ram' ? 'saved songs: off, the state folder is in memory' : 'saved songs: the free storage is not known, nothing is kept'); return null; }
            // (a song that does not fit at all pushes no other one out)
            const need = more && more <= limit ? more : 0;
            const n = ix.songs.length;
            ix.songs.slice().sort((a, b) => a.use - b.use).some((s) => { if (bytes() + need <= limit) return true; drop(s, 'room is needed'); return false; });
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
    function keep(id, data, track) {
        const r = run;
        return room(data.bytes).then((lim) => {
            if (r !== run || !ix || lim === null || data.bytes > lim || song(id)) return;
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
                ix.songs.push({ id: id, bytes: data.bytes, use: ++ix.use, quality: data.quality, gain: data.gain, track: track });
                ix.heard = ix.heard.filter((h) => h[0] !== id);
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

    function played(id, data, track) {
        if (!ix) return;
        const s = song(id);
        if (s) { s.use = ++ix.use; write(); return; }
        const h = ix.heard.filter((x) => x[0] === id)[0], n = (h ? h[1] : 0) + 1;
        ix.heard = ix.heard.filter((x) => x !== h).concat([[id, n]]).slice(-HEARD_KEPT);
        write();
        if (n < KEEP_AFTER || !data || !data.complete || !data.whole() || !track) return;
        data.pin();
        chain = chain.then(() => keep(id, data, track)).catch((e) => log('saved songs: ' + e.message)).then(() => data.unpin());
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
        load: read, played: played, check: check, bytes: bytes,
        logout: () => { clear(); owner = null; },
        limit: () => limit,
        items: () => (valid() ? ix.songs.slice().sort((a, b) => b.use - a.use).map((s) => s.track) : []),
        confirmed: () => { if (!ix) return; const far = Math.abs(now() - ix.okAt) > DAY; if (far) { ix.okAt = now(); write(); } },
        setOn: (v) => { if (v === on) return; on = v; run++; if (!v) clear(); else { load(); check(); } },
        setOwner: (v) => { if (v === owner) return; run++; owner = v; load(); check(); },
        close: () => { run++; return chain; },
    };
    on = o.on === true;
    owner = o.owner === undefined ? null : o.owner;
    if (on) load(); else if (fs.existsSync(dir)) rmrf(dir);
    return sv;
}

module.exports = { createSaved: createSaved, MAX_BYTES: MAX_BYTES, FREE_BYTES: FREE_BYTES, KEEP_AFTER: KEEP_AFTER, OFFLINE_DAYS: OFFLINE_DAYS };

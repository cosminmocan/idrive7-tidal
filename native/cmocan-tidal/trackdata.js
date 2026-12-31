'use strict';
/**
 * trackdata.js - one track's bytes in memory: downloaded from TIDAL ahead of the player, whole, so a stretch without
 * internet does not stop the music (WORKPLAN.md, C1). playback.js holds them: the track playing and the next two.
 *
 *   const d = createTrackData({ id, quality, tidal, netx, log, debug, now, waits, streamTimeoutMs, maxBytes,
 *                               url, gain (an address that is known already), ahead (true: fetched before its turn) });
 *   d.address -> Promise       the address is known (d.url, d.gain, d.quality); rejected with TIDAL's refusal. Ahead of its
 *                              turn no internet is no refusal: asked again until there is some
 *   d.read(pos) -> Buffer | null    the bytes from pos on, as many as lie together; null: none yet
 *   d.consumed(pos)            the player has the bytes before pos: their write is over (of a windowed track they are gone then)
 *   d.on(fn)                   fn() after more bytes, the end, a break or an error; d.off(fn)
 *   d.bytes, d.total (null: not known), d.complete, d.error ({ code, message }: it will not go on), d.brokeAt (now() of
 *   the first break since the last byte, else null), d.brokeWhy
 *   d.whole()                  every byte from the first on is held (a seek and the kept songs need that)
 *   d.size()                   the memory it takes once it is loaded, as far as known
 *   d.adopt()                  its turn has come (ahead no more)
 *   d.pin(), d.unpin()         its bytes are being used (a write, a copy to the storage): they stay, also after close(), until
 *                              the last unpin
 *   d.close()
 *   createTrackData.empty(id, { gain, quality })    one filled with d.append(buffer), d.done() (saved.js)
 *
 * A break is continued from the byte it stopped at (HTTP Range); an expired address (401, 403, 410) is asked for again
 * once until bytes come. It goes on trying as long as it is held: playback.js decides when a track has failed.
 *
 * A track over maxBytes (an hour-long mix) is not held whole: once its turn has come, only WINDOW bytes past the
 * player's place are; ahead of its turn it is left alone (error 'too-big').
 *
 * The bytes are copied into blocks of BLOCK, and a closed track's blocks are used again for the next one (SPARE of them
 * wait): left to Node 8's garbage collection, songs that are gone pile up past the unit's MemoryLimit.
 * Node 8.9.4.
 */
const BLOCK = 256 * 1024;
const WINDOW = 8 * 1024 * 1024;
const SPARE = 192;                        // 48 MB: playback.js' BUDGET
const spare = [];
const block = () => spare.pop() || Buffer.allocUnsafeSlow(BLOCK);
const free = (list) => { list.forEach((b) => { if (spare.length < SPARE) spare.push(b); }); };

const destroy = (s) => { try { s.destroy(); } catch (e) { /* gone */ } };

function createTrackData(o) {
    const log = o.log || (() => {});
    const name = 'track ' + o.id;
    const listeners = [];
    let blocks = [], base = 0;            // base: the place of blocks[0]'s first byte
    let pins = 0, left = [];              // left: blocks to free once nobody uses them
    let stream = null, timer = null, closed = false, held = false, brokeHeld = false;
    let tries = 0, refreshed = false, windowed = false, player = 0, ahead = !!o.ahead;
    let openedAt = null, breaks = 0;
    let resolveAddress, rejectAddress;

    const d = { id: o.id, url: o.url || null, gain: o.gain || null, quality: o.quality || null, bytes: 0, total: null, complete: false,
        error: null, brokeAt: null, brokeWhy: null };
    d.address = new Promise((res, rej) => { resolveAddress = res; rejectAddress = rej; });
    d.address.catch(() => {});            // (nobody may be waiting for it)

    function tell() { listeners.slice().forEach((fn) => fn()); }
    d.on = (fn) => { listeners.push(fn); };
    d.off = (fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    d.whole = () => !windowed && !closed;
    d.pin = () => { pins++; };
    d.unpin = () => { pins--; release(closed && !pins ? blocks.splice(0) : []); };
    function release(list) { left = left.concat(list); if (!pins) { free(left); left = []; } }
    /** the memory it takes, or will */
    d.size = () => (d.error ? 0 : windowed ? WINDOW : d.total || d.bytes);
    d.close = () => { if (closed) return; closed = true; clearTimeout(timer); if (!pins) release(blocks.splice(0)); listeners.length = 0; const s = stream; stream = null; if (s) destroy(s); };

    /* ---------- the bytes held ---------- */
    d.append = append;
    d.done = () => { d.complete = true; d.total = d.bytes; resolveAddress(); };
    function append(b) {
        let from = 0;
        while (from < b.length) {
            const at = (d.bytes - base) % BLOCK;
            if (at === 0) blocks.push(block());
            const n = Math.min(BLOCK - at, b.length - from);
            b.copy(blocks[blocks.length - 1], at, from, from + n);
            from += n; d.bytes += n;
        }
    }
    d.read = (pos) => {
        if ((closed && !pins) || d.error || pos >= d.bytes || pos < base) return null;
        const k = Math.floor((pos - base) / BLOCK), at = (pos - base) % BLOCK;
        return blocks[k].slice(at, Math.min(BLOCK, d.bytes - base - k * BLOCK));
    };
    d.consumed = (pos) => {
        player = Math.max(player, pos);
        if (!windowed) return;
        while (blocks.length > 1 && base + BLOCK <= player) { free([blocks.shift()]); base += BLOCK; }
        if (!held || d.bytes - player > WINDOW / 2) return;
        held = false;
        if (stream) stream.resume();
        else if (brokeHeld) { brokeHeld = false; broke('broken while the player was full'); }
    };
    /** more than may be held whole: a window from now on; ahead of its turn, none of it. -> false: it ended here */
    function tooBig() {
        if (windowed) return true;
        if (ahead) { fail('too-big', 'more than ' + o.maxBytes + ' bytes'); return false; }
        windowed = true;
        d.consumed(player);
        return true;
    }
    d.adopt = () => { ahead = false; };

    /* ---------- the download ---------- */
    function fail(code, message) {
        if (closed || d.error) return;
        d.error = { code: code, message: message || code };
        clearTimeout(timer);
        const s = stream; stream = null; if (s) destroy(s);
        release(blocks.splice(0));
        rejectAddress(Object.assign(new Error(d.error.message), { code: code }));
        tell();
    }
    function again(why) {
        if (closed || d.error) return 0;
        if (d.brokeAt === null) d.brokeAt = o.now();
        d.brokeWhy = why;
        breaks++;
        const wait = o.waits[Math.min(tries, o.waits.length - 1)];
        tries++;
        return wait;
    }
    function broke(why) {
        const wait = again(why);
        if (!wait) return;
        log(name + ': download broke at byte ' + d.bytes + ' (' + why + '); again in ' + wait + ' ms');
        timer = setTimeout(open, wait);
        tell();
    }
    const lost = (e) => !!e && (e.code === 'not-logged-in' || e.code === 'login-expired');
    function ask() {
        return Promise.resolve().then(() => o.tidal.streamUrl(o.id, o.quality)).then((r) => {
            d.url = r.url;
            if (r.gain) d.gain = r.gain;
            if (r.quality) d.quality = r.quality;
        });
    }
    function start() {
        if (closed || d.error) return;
        ask().then(() => { if (closed) return; d.brokeAt = null; tries = 0; resolveAddress(); open(); }, (e) => {
            if (closed) return;
            const code = (e && e.code) || 'tidal-error';
            if (!ahead || code !== 'offline') return fail(code, e && e.message);
            const wait = again(e.message);
            if (wait) timer = setTimeout(start, wait);
        });
    }
    function open() {
        if (closed || d.error) return;
        const offset = d.bytes;
        if (openedAt === null) openedAt = o.now();
        const headers = offset > 0 ? { Range: 'bytes=' + offset + '-' } : {};
        Promise.resolve().then(() => o.netx.openStream({ url: d.url, headers: headers, timeoutMs: o.streamTimeoutMs })).then((r) => {
            if (closed || d.error) return destroy(r.stream);
            const status = r.status;
            if (status === 403 || status === 401 || status === 410) {
                destroy(r.stream);
                if (refreshed) return fail('tidal-error', 'the stream address was refused again (' + status + ')');
                refreshed = true;
                log(name + ': the stream address expired (' + status + '), asking for a new one');
                return renew();
            }
            if (status === 429 || status >= 500) { destroy(r.stream); return broke('HTTP ' + status); }
            if (status !== 200 && status !== 206) { destroy(r.stream); return fail('tidal-error', 'HTTP ' + status); }
            // where this answer starts: a server that ignores Range sends it all again
            const m = status === 206 ? /^bytes (\d+)-/.exec(r.headers['content-range'] || '') : null;
            const from = m ? Number(m[1]) : 0;
            if (from > offset) { destroy(r.stream); return fail('tidal-error', 'the server continued at ' + from + ', not ' + offset); }
            const length = Number(r.headers['content-length']);
            if (length > 0) { d.total = from + length; if (d.total > o.maxBytes && !tooBig()) return destroy(r.stream); }
            read(r.stream, offset - from);
        }, (e) => {
            if (closed || d.error) return;
            if (lost(e)) return fail(e.code, e.message);
            broke(e && e.message);
        });
    }
    function renew() {
        ask().then(open, (e) => {
            if (closed || d.error) return;
            // no internet just now: the same question again, not the end of the track
            if (e && e.code === 'offline') { refreshed = false; return broke(e.message); }
            fail((e && e.code) || 'tidal-error', e && e.message);
        });
    }
    function read(s, skip) {
        stream = s;
        s.on('data', (b) => {
            if (stream !== s) return;
            if (skip) { if (b.length <= skip) { skip -= b.length; return; } b = b.slice(skip); skip = 0; }
            append(b);
            d.brokeAt = null; tries = 0;
            refreshed = false;   // this address worked: a later expiry may ask again
            if (d.bytes > o.maxBytes && !tooBig()) return;
            if (windowed && !held && d.bytes - player > WINDOW) { held = true; s.pause(); }
            tell();
        });
        s.on('end', () => {
            if (stream !== s) return;
            stream = null;
            d.complete = true;
            d.total = d.bytes;
            log(name + ': downloaded, ' + d.bytes + ' bytes' + (ahead ? ' ahead' : ''));
            if (o.debug) speed();
            tell();
        });
        s.on('error', (e) => {
            if (stream !== s) return;
            stream = null;
            // a connection that went quiet while enough was held: continued when the player wants more
            if (held) { brokeHeld = true; return; }
            broke(e && e.message);
        });
    }

    /** for the debug log */
    function speed() {
        const ms = Math.max(1, o.now() - openedAt);
        o.debug('download', { song: [o.id, 'track'], mb: d.bytes / 1024 / 1024, s: Math.round(ms / 100) / 10, kbytes_s: Number((d.bytes / 1024 / ms * 1000).toPrecision(2)), breaks: breaks, ahead: ahead, windowed: windowed });
    }

    if (o.empty) return d;
    if (d.url) { resolveAddress(); open(); }
    else start();
    return d;
}
createTrackData.empty = (id, x) => createTrackData({ id: id, empty: true, gain: x && x.gain, quality: x && x.quality });

module.exports = { createTrackData: createTrackData, BLOCK: BLOCK, WINDOW: WINDOW };

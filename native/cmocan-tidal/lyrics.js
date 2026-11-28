'use strict';
/**
 * lyrics.js - the service's `lyrics {trackId}` command (task F5; docs/PROTOCOL.md, contract 5): the TIDAL module's
 * lyrics(trackId) (lib/tidal/lyrics.js), its answer checked once more against the contract (rule R2), and a small
 * cache by track: the app asks again for each track it opens the view on, and for the same track after a seek, a
 * reopened view or a restart of the app. An answer (also "no lyrics") is kept for the service's life, CACHE_SIZE
 * tracks, the least recently asked going first; asks for a track on its way share that request; an error is not kept
 * (offline now, there later). A kept answer needs no internet.
 *
 *   const lyrics = createLyricsCommand({ tidal, needLogin });   handlers.lyrics = lyrics   (r) -> answer fields | Promise
 * Node 8.9.4 syntax.
 */
const CACHE_SIZE = 8;
const MAX_LINES = 1000;
const MAX_TEXT = 500;
const MAX_PLAIN = 50000;

const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
function codeError(code, message) { const e = new Error(message || code); e.code = code; return e; }

/** the contract's shape, whatever the module gave: lines in time order with whole ms, or null; plain or null */
function clean(v) {
    const o = v !== null && typeof v === 'object' ? v : {};
    let lines = Array.isArray(o.lines) ? o.lines.filter((l) => l && isInt(l.ms) && l.ms >= 0 && typeof l.text === 'string')
        .map((l) => ({ ms: l.ms, text: l.text.slice(0, MAX_TEXT) })) : [];
    lines = lines.map((l, i) => ({ l: l, i: i })).sort((a, b) => a.l.ms - b.l.ms || a.i - b.i).map((x) => x.l).slice(0, MAX_LINES);
    const plain = typeof o.plain === 'string' && o.plain.length ? o.plain.slice(0, MAX_PLAIN) : null;
    const provider = typeof o.provider === 'string' && o.provider ? o.provider : null;
    return { lines: lines.length ? lines : null, plain: plain, provider: provider };
}

function createLyricsCommand(o) {
    const size = o.size || CACHE_SIZE;
    const cache = new Map();    // trackId -> { value } | { pending }
    function keep(id, e) {
        cache.delete(id);
        cache.set(id, e);
        while (cache.size > size) cache.delete(cache.keys().next().value);
    }
    return function lyrics(r) {
        const id = r && r.trackId;
        if (!isInt(id) || id < 1) throw codeError('bad-request', 'lyrics needs a trackId');
        o.needLogin();
        const kept = cache.get(id);
        if (kept) {
            keep(id, kept);
            return kept.value || kept.pending;
        }
        const e = {};
        e.pending = Promise.resolve().then(() => o.tidal.lyrics(id)).then((v) => {
            e.value = clean(v);
            e.pending = null;
            return e.value;
        }, (err) => {
            if (cache.get(id) === e) cache.delete(id);
            throw err;
        });
        keep(id, e);
        return e.pending;
    };
}

module.exports = { createLyricsCommand: createLyricsCommand, clean: clean, CACHE_SIZE: CACHE_SIZE };

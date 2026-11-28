'use strict';
/**
 * lyrics.js - a track's lyrics (task F5; docs/live-check-results.md, L5): GET tracks/<id>/lyrics at api.tidal.com/v1,
 * TIDAL's { lyrics (plain, \n between lines), subtitles (LRC), lyricsProvider, isRightToLeft }, mapped to contract 5
 * (docs/PROTOCOL.md, `lyrics`): { lines: [{ ms, text }] | null, plain: text | null, provider: text | null }. TIDAL's
 * 404 is "no lyrics": { lines: null, plain: null, provider: null }, an answer, not an error.
 *
 *   createLyrics(ctx, api).lyrics(trackId) -> Promise<{ lines, plain, provider }>
 *   parseLrc(text) -> [{ ms, text }] in time order, or null      fromTidal(json) -> the contract's shape
 *
 * LRC: a line is one or more stamps [mm:ss], [mm:ss.x], [mm:ss.xx], [mm:ss.xxx] (or [mm:ss:xx]) and its words; each
 * stamp gives the words at that time. [offset:+n] shows every line n ms sooner (LRC's rule), never before 0; other
 * tags ([ar:], [ti:], ...) and lines without a stamp are skipped; word stamps (<mm:ss.xx>) are taken out. A stamp with
 * no words is a pause (text ''), kept: TIDAL ends its LRC with one at the song's end (the end marker), where the last
 * words end. A pause right after a pause says nothing more and is dropped. No line with words: null. At most
 * MAX_LINES lines of MAX_TEXT characters; the plain text at most MAX_PLAIN characters. Node 8.9.4 syntax.
 */
const E = require('./errors');

const MAX_LINES = 1000;
const MAX_TEXT = 500;
const MAX_PLAIN = 50000;

const STAMP = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
const OFFSET = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i;
const WORD_STAMP = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;

/** a stamp's fraction in ms: "5" is 500, "50" is 500, "505" is 505 */
function fraction(f) {
    if (!f) return 0;
    return Number(f) * (f.length === 1 ? 100 : f.length === 2 ? 10 : 1);
}

function parseLrc(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const rows = text.split(/\r\n|\r|\n/);
    let offset = 0;
    rows.forEach((r) => { const m = OFFSET.exec(r); if (m) offset = Number(m[1]); });
    const out = [];
    rows.forEach((r) => {
        let rest = r.trim(), m;
        const times = [];
        while ((m = STAMP.exec(rest))) {
            times.push((Number(m[1]) * 60 + Number(m[2])) * 1000 + fraction(m[3]));
            rest = rest.slice(m[0].length);
        }
        if (!times.length) return;
        const words = rest.replace(WORD_STAMP, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
        times.forEach((t) => out.push({ ms: Math.max(0, Math.round(t - offset)), text: words }));
    });
    // in time order (a stable sort: lines at the same time keep the file's order)
    const sorted = out.map((l, i) => ({ l: l, i: i })).sort((a, b) => a.l.ms - b.l.ms || a.i - b.i).map((x) => x.l);
    const lines = sorted.filter((l, i) => l.text !== '' || i === 0 || sorted[i - 1].text !== '');
    if (!lines.some((l) => l.text !== '')) return null;
    return lines.slice(0, MAX_LINES);
}

function plainOf(v) {
    if (typeof v !== 'string') return null;
    const t = v.replace(/\r\n|\r/g, '\n').replace(/\s+$/, '').replace(/^\s*\n/, '');
    return t.trim() ? t.slice(0, MAX_PLAIN) : null;
}

function fromTidal(j) {
    const o = j !== null && typeof j === 'object' && !Array.isArray(j) ? j : {};
    const provider = typeof o.lyricsProvider === 'string' && o.lyricsProvider.trim() ? o.lyricsProvider.trim().slice(0, 100) : null;
    return { lines: parseLrc(o.subtitles), plain: plainOf(o.lyrics), provider: provider };
}

function createLyrics(ctx, api) {
    function lyrics(trackId) {
        if (!isInt(trackId) || trackId < 1) return Promise.reject(E.tidalError('bad-request', 'lyrics: a track id is a whole number'));
        return api.get('tracks/' + trackId + '/lyrics').then(fromTidal, (e) => {
            if (e && e.code === 'not-found') return { lines: null, plain: null, provider: null };
            throw e;
        });
    }
    return { lyrics: lyrics };
}

module.exports = { createLyrics: createLyrics, parseLrc: parseLrc, fromTidal: fromTidal, MAX_LINES: MAX_LINES, MAX_TEXT: MAX_TEXT, MAX_PLAIN: MAX_PLAIN };

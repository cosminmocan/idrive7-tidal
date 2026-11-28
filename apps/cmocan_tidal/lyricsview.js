'use strict';
/**
 * lyricsview.js - now playing's lyrics view (task F5; docs/ui-mock/np-lyrics.png). Opened by the Lyrics button
 * (npbuttons.js, model event np-view); drawn by screens.js in the box over the button row, in place of the title and
 * the progress line. The words come from the service, `lyrics {trackId}` (docs/PROTOCOL.md, contract 5).
 *
 * Timed lines (the usual case) follow the playing position: the current line large and white in the middle, the lines
 * before it dimmer, the ones after it dim; when the next line starts the lines glide up one place in GLIDE_MS (eased
 * out; at once while paused or seeking). A tap on a line seeks there (act seek-to: tidal.js' seek path, seek.js). A
 * pause (a line with no words, also TIDAL's end marker) is a quiet mark and lights nothing. Under the lines the
 * progress line, thin; with the controller on it (up from the button row) the knob winds 10 s a step as on the
 * track's page. Plain lyrics (no times) are rows in one size from the top, wrapped to the box: the controller up from
 * the row is on them and the knob scrolls SCROLL_ROWS rows a step (act lyrics-scroll); a finger drags them. "Loading
 * lyrics" while the service is asked, "No lyrics for this track" when it has none, "Lyrics could not be loaded" on an
 * error (asked again when the view is opened again). The provider's credit ("Lyrics: Musixmatch") at the right.
 * Calm while driving (the owner wants it there, no block): nothing blinks, one glide a line, no word-by-word light.
 *
 *   draw(c, box, h)       c: screens.js' drawing context ({ cv, p (palette), s (state), ui, info }); box: { x, y, w, h }
 *                         in the page's units; h: screens.js' pieces { txt, target, focusPlate, alpha, DOT, ... }.
 *                         ui.lyrics: what createLyrics().view() gives; ui.position, ui.duration, ui.seeking as for
 *                         the progress line. Plain lyrics put info.npView.scroll = { rows, vis, top, x, y, w, h, pitch }
 *   current(lines, ms)    the index of the last line at or before ms, -1 before the first
 *   place(lines, ms, still)   the line (a fraction while gliding) the view has in its middle
 *   credit(provider)      'Lyrics: <provider>' ('' with none)
 *   const lc = createLyrics({ ask(cmd, params) -> Promise<answer>, changed(), where() -> info.npView })   (tidal.js)
 *     lc.update(state)    after every model change: asks when the view is open on a track (not a video) whose lyrics
 *                         are not here or on their way; another track asks again; an error is asked again when the
 *                         view is opened again
 *     lc.view()           { trackId, status: 'loading' | 'ready' | 'failed', lines, plain, provider, top } or null
 *     lc.scroll(steps)    plain lyrics: SCROLL_ROWS rows a step, kept inside the words
 *     lc.touch(phase, x, y)   for ctx.onTouch (listtouch.js firstTaker): a finger down on plain words drags them
 * Rule R1: any answer is cleaned (lines with whole ms and text, in time order; plain text; the provider), never trusted.
 * Letters: every word drawn goes through text.js (as titles do: screens.js txt and T.ascii in the wrapping and the
 * width of the lit line), so lyrics with diacritics (Romanian ă â î ș ț, German umlauts, decomposed or not) show
 * their plain letters, never "?", in the kit's ASCII fonts.
 * Node 8.9.4 syntax.
 */
const M = require('./model');
const P = require('./pages');
const T = require('./text');

const GLIDE_MS = 450;
const SCROLL_ROWS = 2;
const PITCH = 50;           // timed lines, baseline to baseline
const PLAIN_PITCH = 40;
const SIZE = 27, CUR_SIZES = [38, 34, 30], PLAIN_SIZE = 26;
const CREDIT_W = 230;       // the right column the credit has (the lines stay left of it)
const PAUSE = '·  ·  ·';
const FADE = 24;
const TEXT = { loading: 'Loading lyrics', none: 'No lyrics for this track', failed: 'Lyrics could not be loaded', video: 'No lyrics for a video' };

const isNum = (v) => typeof v === 'number' && isFinite(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function current(lines, ms) {
    if (!Array.isArray(lines) || !lines.length || !(ms >= lines[0].ms)) return -1;
    let lo = 0, hi = lines.length - 1;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (lines[mid].ms <= ms) lo = mid; else hi = mid - 1;
    }
    return lo;
}

function place(lines, ms, still) {
    const i = current(lines, ms);
    if (i <= 0) return 0;
    const since = ms - lines[i].ms;
    if (still || since >= GLIDE_MS) return i;
    const t = since / GLIDE_MS;
    return i - 1 + (1 - Math.pow(1 - t, 3));
}

function credit(provider) {
    if (typeof provider !== 'string' || !provider.trim()) return '';
    const p = provider.trim();
    const name = p === p.toUpperCase() ? p.charAt(0) + p.slice(1).toLowerCase() : p;
    return 'Lyrics: ' + name;
}

/** plain text in rows that fit w (words wrapped; a blank line stays a blank row); the last result kept */
let wrapped = { key: null, rows: [] };
function wrapRows(cv, text, size, w) {
    const key = size + '|' + w + '|' + text;
    if (wrapped.key === key) return wrapped.rows;
    const o = { font: 'label', literal: true };
    const width = (s) => cv.textWidth(s, size, o);
    const rows = [];
    text.replace(/\r/g, '').split('\n').forEach((para) => {
        const words = T.ascii(para).split(/\s+/).filter(Boolean);
        if (!words.length) { rows.push(''); return; }
        let line = '';
        words.forEach((wd) => {
            const next = line ? line + ' ' + wd : wd;
            if (!line || width(next) <= w) line = next; else { rows.push(line); line = wd; }
        });
        rows.push(line);
    });
    wrapped = { key: key, rows: rows };
    return rows;
}

/* ---------- drawing ---------- */
function draw(c, box, h) {
    const s = c.s, cv = c.cv, p = s.player, tr = p && p.track;
    if (!tr) return;
    h.txt(c, 'Lyrics' + h.DOT + tr.title, box.x, box.y + 40, 23, c.p.dim, { w: box.w - 200 });
    const L = c.ui.lyrics;
    const g = { top: box.y + 52, bottom: box.y + box.h - 20, cy: box.y + 180, lineY: box.y + box.h - 8, lw: box.w - CREDIT_W };
    const video = tr.kind === 'video';
    const mine = !video && L && typeof L === 'object' && L.trackId === tr.id ? L : null;
    if (mine && mine.status === 'ready') {
        const cr = credit(mine.provider);
        if (cr) h.txt(c, cr, box.x + box.w, box.y + 74, 20, h.alpha(c.p.dim, 0.85), { align: 'right', w: CREDIT_W - 20 });
    }
    const timed = !!(mine && mine.status === 'ready' && Array.isArray(mine.lines) && mine.lines.length);
    const plain = !!(!timed && mine && mine.status === 'ready' && typeof mine.plain === 'string' && mine.plain);
    const pos = isNum(c.ui.position) ? c.ui.position : (isNum(p.position) ? p.position : 0);
    if (plain) drawPlain(c, box, h, g, mine);
    else if (timed) drawTimed(c, box, h, g, mine.lines, pos);
    else {
        const msg = video ? TEXT.video : !mine || mine.status === 'loading' ? TEXT.loading : mine.status === 'failed' ? TEXT.failed : TEXT.none;
        h.txt(c, msg, box.x, g.cy, SIZE, c.p.dim, { w: g.lw });
    }
    thinLine(c, box, h, g, pos, !plain);
    return undefined;
}

/** a line's strength near the top and bottom of the words' area: 1 inside, down to 0 over FADE px at the edges
 *  (lines glide in and out softly; the software renderer does not cut at a clip) */
function edge(y, lo, hi) { return clamp(Math.min((y - lo) / FADE, (hi - y) / FADE), 0, 1); }

/** the progress line under the lyrics, thin; lit when the controller is on it (not with plain words: they have it) */
function thinLine(c, box, h, g, pos, focusable) {
    const p = c.s.player, tr = p.track;
    const dur = isNum(c.ui.duration) && c.ui.duration > 0 ? c.ui.duration : (p.duration || tr.duration || 0);
    const on = focusable && P.area(c.s) === 'progress';
    if (on) { h.focusPlate(c, 'progress', box.x - 14, g.lineY - 10, box.w + 28, 23, 10); c.info.barFocus = true; }
    c.cv.roundRect(box.x, g.lineY, box.w, 3, 1.5, c.p.track);
    if (!dur) return;
    const f = clamp(pos / dur, 0, 1);
    c.cv.roundRect(box.x, g.lineY, Math.max(3, box.w * f), 3, 1.5, p.state === 'playing' || c.ui.seeking ? c.p.text : c.p.dim);
    if (on || c.ui.seeking) c.cv.circle(box.x + box.w * f, g.lineY + 1.5, 8, c.p.text);
}

function drawTimed(c, box, h, g, lines, pos) {
    const cv = c.cv, ms = Math.round(pos * 1000);
    const still = c.s.player.state !== 'playing' || c.ui.seeking === true;
    const cur = current(lines, ms), f = place(lines, ms, still);
    cv.clip(box.x - 4, g.top, box.w + 8, g.bottom - g.top);
    const from = Math.max(0, Math.floor(f) - 3), to = Math.min(lines.length - 1, Math.ceil(f) + 3);
    for (let j = from; j <= to; j++) {
        const y = g.cy + (j - f) * PITCH, a = edge(y, g.top + 4, g.lineY + 4);
        if (a <= 0) continue;
        const l = lines[j], on = j === cur && l.text !== '';
        let size = SIZE;
        if (on) {
            const v = T.ascii(l.text);
            size = CUR_SIZES.filter((z) => cv.textWidth(v, z, { font: 'light', literal: true }) <= g.lw)[0] || CUR_SIZES[CUR_SIZES.length - 1];
        }
        const color = on ? (a < 1 ? h.alpha(c.p.text, a) : c.p.text) : h.alpha(c.p.dim, (j < cur ? 0.7 : 1) * a);
        h.txt(c, l.text || PAUSE, box.x, y + (on ? 4 : 0), size, color, { font: on ? 'light' : 'label', w: g.lw });
        // a tap on a line seeks to its time (shown whole in the box only)
        if (y - PITCH * 0.7 >= g.top - 12 && y + PITCH * 0.3 <= g.bottom + 12) {
            h.target(c, { x: box.x, y: y - PITCH * 0.7, w: g.lw, h: PITCH, key: 'lyric:' + j, act: { type: 'seek-to', position: l.ms / 1000 } }, 8);
        }
    }
    cv.noclip();
}

function drawPlain(c, box, h, g, L) {
    const cv = c.cv, rows = wrapRows(cv, L.plain, PLAIN_SIZE, g.lw);
    const areaH = g.lineY - 10 - g.top;
    const vis = Math.max(1, Math.floor(areaH / PLAIN_PITCH)), max = Math.max(0, rows.length - vis);
    const top = clamp(isNum(L.top) ? L.top : 0, 0, max);
    c.info.npView.scroll = { rows: rows.length, vis: vis, top: top, x: box.x, y: g.top, w: box.w, h: areaH, pitch: PLAIN_PITCH };
    if (P.area(c.s) === 'progress') h.focusPlate(c, 'np-lyrics', box.x - 14, g.top - 6, g.lw + 28, areaH + 12, 12);
    cv.clip(box.x - 4, g.top, box.w + 8, areaH);
    for (let i = Math.floor(top); i < Math.min(rows.length, Math.floor(top) + vis + 2); i++) {
        const y = g.top + 30 + (i - top) * PLAIN_PITCH, a = edge(y, g.top + 6, g.top + areaH);
        if (rows[i] && a > 0) h.txt(c, rows[i], box.x, y, PLAIN_SIZE, h.alpha(c.p.soft, 0.85 * a), { w: g.lw });
    }
    cv.noclip();
    // where in the words: a slim bar right of them when they are longer than the box
    if (max > 0) {
        const bx = box.x + g.lw + 26, bh = areaH, th = Math.max(24, bh * vis / rows.length);
        cv.roundRect(bx, g.top, 3, bh, 1.5, c.p.track);
        cv.roundRect(bx, g.top + (bh - th) * (top / max), 3, th, 1.5, c.p.dim);
    }
    return undefined;
}

/* ---------- the answers: asked, kept, cleaned ---------- */
function clean(trackId, a) {
    if (!a || typeof a !== 'object' || a.ok !== true) return { trackId: trackId, status: 'failed', lines: null, plain: null, provider: null };
    const lines = (Array.isArray(a.lines) ? a.lines : []).filter((l) => l && isNum(l.ms) && l.ms >= 0 && typeof l.text === 'string')
        .map((l, i) => ({ l: { ms: Math.round(l.ms), text: l.text }, i: i })).sort((x, y) => x.l.ms - y.l.ms || x.i - y.i).map((x) => x.l);
    return { trackId: trackId, status: 'ready', lines: lines.length ? lines : null, plain: typeof a.plain === 'string' && a.plain.trim() ? a.plain : null,
        provider: typeof a.provider === 'string' ? a.provider : null };
}

function createLyrics(o) {
    let cur = null, top = 0, wanted = null, seq = 0, finger = null;
    function changed() { try { if (o.changed) o.changed(); } catch (e) { /* the app's own */ } }
    function geo() {
        let g = null;
        try { g = o.where ? o.where() : null; } catch (e) { g = null; }
        const sc = g && g.scroll;
        return sc && isNum(sc.pitch) && sc.pitch > 0 && isNum(sc.rows) && isNum(sc.vis) ? sc : null;
    }
    const plainShown = () => !!(cur && cur.status === 'ready' && !cur.lines && cur.plain);
    /** the track the view wants lyrics for, or null */
    function want(s) {
        const p = s && s.player, t = p && p.track;
        if (!s || s.screen !== 'NOW_PLAYING' || s.npView !== 'lyrics' || !M.trackOn(s) || t.kind === 'video') return null;
        return typeof t.id === 'number' && isFinite(t.id) ? t.id : null;
    }
    function load(id) {
        const n = ++seq;
        cur = { trackId: id, status: 'loading', lines: null, plain: null, provider: null };
        top = 0;
        let req;
        try { req = Promise.resolve(o.ask('lyrics', { trackId: id })); } catch (e) { req = Promise.resolve(null); }
        req.then((a) => a, () => null).then((a) => {
            if (n !== seq) return;
            cur = clean(id, a);
            changed();
        });
        changed();
    }
    function update(s) {
        const w = want(s);
        if (w === wanted) return;
        wanted = w;
        if (w === null) return;
        if (cur && cur.trackId === w && cur.status !== 'failed') return;
        load(w);
    }
    function scroll(steps) {
        const g = geo();
        if (!g || !plainShown() || !isNum(steps)) return;
        top = clamp(Math.round(top) + Math.round(steps) * SCROLL_ROWS, 0, Math.max(0, g.rows - g.vis));
        changed();
    }
    function move(y) {
        top = clamp(finger.top + (finger.y - y) / finger.pitch, 0, finger.max);
        changed();
    }
    function touch(phase, x, y) {
        if (phase === 1) {
            finger = null;
            const g = geo();
            if (!g || !plainShown() || !(x >= g.x && x < g.x + g.w && y >= g.y && y < g.y + g.h)) return false;
            finger = { y: y, top: top, pitch: g.pitch, max: Math.max(0, g.rows - g.vis) };
            return true;
        }
        if (!finger || !isNum(y)) return false;
        move(y);
        if (phase === 3) { top = Math.round(top); finger = null; changed(); }
        return true;
    }
    return {
        update: update, scroll: scroll, touch: touch,
        view: () => (cur ? Object.assign({}, cur, { top: top }) : null),
        // (tests: an answer as if it had come)
        _set: (v) => { cur = v; top = (v && v.top) || 0; },
    };
}

module.exports = { draw: draw, current: current, place: place, credit: credit, createLyrics: createLyrics, GLIDE_MS: GLIDE_MS, SCROLL_ROWS: SCROLL_ROWS, TEXT: TEXT };

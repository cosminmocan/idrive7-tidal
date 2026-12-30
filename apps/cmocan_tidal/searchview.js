'use strict';
/**
 * searchview.js - draws the search page (task S3) for screens.js: on the left what was typed and the keyboard
 * (keyboard.js: large touch keys), on the right the kinds (tracks, albums, artists, playlists, videos) and the results
 * of the kind chosen, five rows of 78 (a finger moves them as it moves any list: info.list, ui.listShift,
 * listtouch.js). screens.js hands it its own pieces (h: txt, target, focusPlate, cover,
 * scrollBar, icons, alpha, messageOn, onPage), so everything is drawn as on the other screens: the theme's colours
 * only, the one highlight where the controller is (a key, a kind or a result), every text through text.js.
 *
 *   draw(c, f, h)      c: screens.js' drawing context ({ cv, p, s, ui, info }); f: the search page's list (model.js)
 *   KINDS              the kinds' words and what one or several results are called
 *   COL                the results' column: { x, w }
 * Layout, in the app's 1600 x 520 units: the text line 40..940 at y 50 (54 high); the keyboard under it (114..504);
 * the kinds 970..1540 at y 50; the results under them, rows of 78 from y 114 (the keyboard's rows).
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const KB = require('./keyboard');
const L = require('./listview');
const M = require('./model');
const NP = require('./nowplaying');
const P = require('./pages');

const FIELD = { x: KB.X, y: 50, w: KB.W, h: 54 };
const COL = { x: 970, w: 570 };
const CHIP = { y: 50, h: 54 };
const KINDS = {
    tracks: { label: 'Tracks', one: '{0} track', many: '{0} tracks', none: 'No tracks found' },
    albums: { label: 'Albums', one: '{0} album', many: '{0} albums', none: 'No albums found' },
    artists: { label: 'Artists', one: '{0} artist', many: '{0} artists', none: 'No artists found' },
    playlists: { label: 'Playlists', one: '{0} playlist', many: '{0} playlists', none: 'No playlists found' },
    videos: { label: 'Videos', one: '{0} video', many: '{0} videos', none: 'No videos found' },
};

/** the line on the right of the text typed, or the note in place of the results: what the search is doing */
function state(c, f) {
    const k = KINDS[f.of] || KINDS.tracks, q = f.source.params.query;
    if (!q) return { note: I.t('Type a name to search TIDAL') };
    if (q.length < M.MIN_QUERY) return { note: I.t('Type at least two letters') };
    if (f.loading) return { line: I.t('Searching...'), note: I.t('Searching...') };
    if (f.error) return { line: I.t('The search failed'), note: f.error === 'rate-limited' ? I.t(NP.errorText(f.error)) : I.t('The search failed ({0}). Try again in a moment.', f.error), warn: true };
    const n = typeof f.total === 'number' ? f.total : f.items.length;
    return { line: I.n(n, k.one, k.many), note: I.t(k.none) };
}

/** what was typed, with the caret, and the search's state on the right */
function field(c, f, h, zone) {
    const cv = c.cv, s = c.s, x = FIELD.x, y = FIELD.y;
    cv.roundRect(x, y, FIELD.w, FIELD.h, 8, c.p.tile);
    h.icons.search(cv, x + 32, y + FIELD.h / 2, 26, c.p.dim);
    const q = s.search.query;
    const st = state(c, f);
    let right = st.line || '', rc = st.warn ? c.p.warn : c.p.dim;
    const done = h.messageOn(c) && !!s.noteDone;
    if (h.messageOn(c)) { right = I.t(s.message); rc = done ? c.p.text : c.p.warn; }
    const rw = right ? Math.min(420, c.cv.textWidth(right, 20, { literal: true }) + 10) + (done ? 26 : 0) : 0;
    const tw = q ? h.txt(c, q, x + 64, y + 38, 30, c.p.text, { w: FIELD.w - 64 - 40 - rw }) : 0;
    cv.fillRect(x + 64 + tw + (q ? 4 : 0), y + 10, 2.5, FIELD.h - 20, zone === 'keys' && h.onPage(c) ? c.p.focus : c.p.dim);
    const used = right ? h.txt(c, right, x + FIELD.w - 18, y + 35, 20, rc, { align: 'right', w: 420 }) : 0;
    if (done) h.icons.tick(cv, x + FIELD.w - 18 - used - 18, y + 28, 22, rc);
}

/** the keys: each a plate with its letter, a touch target as large as its cell; the highlight on the controller's */
function keyboard(c, h, zone) {
    const cv = c.cv, on = zone === 'keys' && h.onPage(c), at = KB.step(c.s.search.key, 0);
    KB.KEYS.forEach((k) => {
        const focused = on && k.i === at, mx = k.x + k.w / 2, my = k.y + k.h / 2;
        if (focused) h.focusPlate(c, 'key:' + k.i, k.x + 3, k.y + 3, k.w - 6, k.h - 6, 10);
        else cv.roundRect(k.x + 4, k.y + 4, k.w - 8, k.h - 8, 10, c.p.tile);
        const col = focused ? c.p.text : c.p.soft;
        if (k.key === ' ') h.icons.space(cv, mx, my, 44, col);
        else if (k.key.length > 1) {
            if (k.key === 'DEL') h.icons.back(cv, mx - 62, my, 26, col);
            h.txt(c, I.t(k.label), mx + (k.key === 'DEL' ? 14 : 0), my + 9, 24, col, { align: 'center' });
        } else h.txt(c, k.label, mx, my + 12, 34, col, { align: 'center' });
        h.target(c, { x: k.x, y: k.y, w: k.w, h: k.h, key: 'key:' + k.i, act: { type: 'key', key: k.key, at: k.i } }, 10);
    });
}

/** the kinds over the results: the one searched for is underlined (as the header's tabs are) */
function kinds(c, h, zone) {
    const cv = c.cv, s = c.s, list = M.SEARCH_KINDS, w = COL.w / list.length;
    const on = zone === 'kinds' && h.onPage(c), at = Math.max(0, Math.min(list.length - 1, s.search.chip));
    list.forEach((k, i) => {
        const x = COL.x + i * w, chosen = k === s.search.kind, focused = on && i === at;
        if (focused) h.focusPlate(c, 'kind:' + i, x + 2, CHIP.y + 2, w - 4, CHIP.h - 4, 10);
        h.txt(c, I.t(KINDS[k].label), x + w / 2, CHIP.y + 34, 21, chosen || focused ? c.p.text : c.p.dim, { align: 'center', w: w - 8 });
        if (chosen) cv.fillRect(x + 18, CHIP.y + CHIP.h - 6, w - 36, 3, c.p.text);
        h.target(c, { x: x, y: CHIP.y, w: w, h: CHIP.h, key: 'kind:' + i, act: { type: 'search-kind', kind: k } }, 10);
    });
    cv.fillRect(COL.x, CHIP.y + CHIP.h, COL.w, 1, c.p.line);
}

/** a result: a cover, the name over its second line, a track's time; a video's mark; the playing mark */
function row(c, h, y, r, kind) {
    const x = COL.x, mid = y + L.SEARCH_ROW_H / 2, off = !!r.off;
    const c1 = off ? c.p.off : c.p.text, c2 = off ? c.p.offDim : c.p.dim;
    h.cover(c, r.coverId, x + 12, y + 11, 56, true);
    if (off) c.cv.fillRect(x + 12, y + 11, 56, 56, h.alpha(c.p.bg, 0.6));
    let sub = r.sub, right = '';
    if (kind === 'tracks') { if (off) sub = I.t('Not available'); else right = r.right; }
    else if (kind === 'albums') sub = [r.sub, r.right].filter(Boolean).join('  ·  ');
    else if (kind === 'playlists') sub = r.right;
    const rw = (right ? c.cv.textWidth(right, 20, { literal: true }) + 18 : 0) + (r.video ? 38 : 0);
    let tx = x + 84;
    const w = x + COL.w - 16 - rw - tx;
    if (r.playing) { h.icons.playing(c.cv, tx + 10, y + 22, 20, c.p.text); tx += 32; }
    h.txt(c, r.label, tx, y + (sub ? 35 : 47), 25, c1, { w: w - (r.playing ? 32 : 0) });
    if (sub) h.txt(c, sub, x + 84, y + 60, 20, c2, { w: w });
    if (right) h.txt(c, right, x + COL.w - 16, mid + 7, 20, c2, { align: 'right' });
    if (r.video) h.icons.film(c.cv, x + COL.w - 16 - (right ? rw - 38 : 0) - 16, mid, 24, c2);
}

function results(c, f, h, zone) {
    const s = c.s, rows = L.rows(s);
    if (!rows.length) {
        const st = state(c, f);
        if (st.note) h.txt(c, st.note, COL.x + COL.w / 2, 300, 24, st.warn ? c.p.warn : c.p.dim, { align: 'center', w: COL.w - 20 });
        return;
    }
    const cur = L.cursor(s), vis = L.SEARCH_VISIBLE, rh = L.SEARCH_ROW_H, kind = L.kindOf(f), y0 = L.SEARCH_Y0, lh = vis * rh;
    const r = L.range(cur, rows.length, vis), on = zone === 'results' && h.onPage(c);
    // a finger moving the results (ui.listShift, listtouch.js: task U2): the rows drawn px higher, the one under them
    // shown too, all clipped to the results' place (as screens.js drawRows)
    const sh = c.ui.listShift, px = sh && sh.key === f.key && r.last < rows.length && sh.px > 0 ? Math.min(rh - 1, sh.px) : 0;
    const clip = px > 0 && typeof c.cv.clip === 'function';
    if (clip) c.cv.clip(COL.x, y0, 1600 - COL.x, lh);
    for (let i = r.first; i < r.last + (px > 0 ? 1 : 0); i++) {
        const y = y0 + (i - r.first) * rh - px;
        if (on && i === cur.sel) h.focusPlate(c, 'row:' + i, COL.x, y + 3, COL.w, rh - 6, 10);
        else c.cv.fillRect(COL.x + 8, y + rh - 1, COL.w - 16, 1, c.p.hair);
        row(c, h, y, rows[i], kind);
        const ty = Math.max(y, y0), th = Math.min(y + rh, y0 + lh) - ty;
        if (th > 0) h.target(c, { x: COL.x, y: ty, w: COL.w, h: th, key: 'row:' + i, row: i, act: c.s.rowMenu ? { type: 'row-menu-close' } : { type: 'row', index: i } }, 10);
    }
    if (clip) c.cv.noclip();
    h.scrollBar(c, r.first + px / rh, vis, rows.length, y0, lh);
    // where the results are: a finger on them moves them (listtouch.js)
    c.info.list = { key: f.key, x: COL.x, y: y0, w: COL.w, h: lh, rowH: rh, vis: vis, count: rows.length, top: r.first, shift: px };
}

function draw(c, f, h) {
    const zone = P.searchZone(c.s);
    field(c, f, h, zone);
    keyboard(c, h, zone);
    kinds(c, h, zone);
    results(c, f, h, zone);
}

module.exports = { draw: draw, KINDS: KINDS, COL: COL, FIELD: FIELD };

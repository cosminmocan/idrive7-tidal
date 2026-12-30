'use strict';
/**
 * queueview.js - now playing's queue view (task F3; the approved picture docs/ui-mock/np-queue.png). Opened by the
 * Queue button (npbuttons.js, model event np-view); drawn by screens.js in the box over the button row, in place of
 * the title and the progress line. What it shows is the model's npQueue: the service's `queue` (docs/PROTOCOL.md,
 * contract 5) from the item playing on, in play order. The playing item first, with the playing mark; the ones after
 * it numbered by their place in the queue. A press (nav.js) or a tap on a row jumps there (`jump {index}`); a finger
 * scrolls the rows (listtouch.js, as the lists: info.queueList says where they are, ui.queueShift how far a finger
 * holds them between two rows).
 *
 *   ROW_H, VISIBLE        rows of 62, four in the box (from 60 under its top, the caption's line above them)
 *   rows(state)           [{ pos (the queue's position), playing, label, sub, right, coverId, video, item }]
 *   cursor(state)         { sel, top } of the rows (row = pos - npQueue.offset)
 *   request(npQueue)      the `queue` request to send now ({ offset, limit }) or null: the rows from the item playing
 *                         when they are to be (re)loaded, the next page when the controller or the rows shown near the
 *                         end of what is loaded
 *   draw(c, box, h)       as lyricsview.js (h: screens.js' pieces)
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const L = require('./listview');
const M = require('./model');
const P = require('./pages');

const ROW_H = 62, VISIBLE = 4, TOP = 60, PAGE = 50;
const KEY = 'queue';

function rows(s) {
    const q = s.npQueue;
    if (!q) return [];
    return q.items.map((it, r) => {
        const pos = q.offset + r;
        return { pos: pos, playing: pos === q.index, label: String(it.title || ''), sub: L.joinArtists(it.artists),
            right: L.mmss(it.duration), coverId: it.coverId || null, video: it.kind === 'video', item: it };
    });
}
function cursor(s) { const q = s.npQueue; return q ? { sel: q.sel, top: q.top } : { sel: 0, top: 0 }; }

function request(q) {
    if (!q) return null;
    if (q.loading) return { offset: q.want, limit: PAGE };
    if (q.error || typeof q.total !== 'number' || q.offset + q.items.length >= q.total) return null;
    const n = q.items.length;
    if (q.sel + 2 * VISIBLE < n && q.top + 2 * VISIBLE < n) return null;
    return { offset: q.offset + n, limit: PAGE };
}

/** one row: the playing mark or the place, a small cover, title over artists, the length; a film mark for a video */
function row(c, h, r, x, y, w) {
    const mid = y + ROW_H / 2, right = x + w;
    if (r.playing) h.icons.playing(c.cv, x + 16, mid - 4, 20, c.p.text);
    else h.txt(c, String(r.pos + 1), x + 28, mid + 8, 22, c.p.dim, { align: 'right' });
    h.cover(c, r.coverId, x + 46, y + 9, 44, true);
    const tw = w - 220;
    h.txt(c, r.label, x + 106, y + 29, 26, c.p.text, { w: tw });
    if (r.sub) h.txt(c, r.sub, x + 106, y + 53, 20, c.p.dim, { w: tw });
    if (r.right) h.txt(c, r.right, right - 12, mid + 8, 22, c.p.dim, { align: 'right' });
    if (r.video) h.icons.film(c.cv, right - 96, mid, 24, c.p.dim);
}

function draw(c, box, h) {
    const s = c.s, p = s.player, q = s.npQueue;
    const where = p && p.queueLength > 0 && p.queueIndex >= 0 ? I.t('{0} of {1}', p.queueIndex + 1, p.queueLength) : '';
    if (!(h.messageOn && h.messageOn(c))) h.txt(c, I.t('Queue') + (where ? h.DOT + where : ''), box.x, box.y + 40, 23, c.p.dim, { w: box.w - 200 });
    const list = rows(s), y0 = box.y + TOP, x = box.x, w = box.w;
    const note = (t) => h.txt(c, t, x, y0 + 40, 24, c.p.dim, { w: w });
    if (!list.length) {
        if (!q || q.loading) note(I.t('Loading...'));
        else if (q.error === 'rate-limited') note(I.t(M.WAIT_TEXT));
        else if (q.error) note(I.t('Could not load the queue ({0}).', q.error));
        else note(I.t('The queue is empty.'));
        return;
    }
    // the rows shown (one more under them while a finger holds the list between two rows), clipped to their place
    const cur = cursor(s), rg = L.range(cur, list.length, VISIBLE), sh = c.ui.queueShift, hgt = VISIBLE * ROW_H;
    const px = sh && sh.key === KEY && rg.last < list.length && sh.px > 0 ? Math.min(ROW_H - 1, sh.px) : 0;
    const clip = px > 0 && typeof c.cv.clip === 'function', onRows = P.area(s) === 'queue';
    if (clip) c.cv.clip(x - 12, y0, w + 24, hgt);
    for (let i = rg.first; i < rg.last + (px > 0 ? 1 : 0); i++) {
        const y = y0 + (i - rg.first) * ROW_H - px, focused = onRows && i === cur.sel;
        if (focused) h.focusPlate(c, 'qrow:' + i, x - 12, y + 3, w + 24, ROW_H - 6, 10);
        else c.cv.fillRect(x, y + ROW_H - 1, w, 1, c.p.hair);
        row(c, h, list[i], x, y, w);
        const ty = Math.max(y, y0), th = Math.min(y + ROW_H, y0 + hgt) - ty;
        if (th > 0) h.target(c, { x: x - 12, y: ty, w: w + 24, h: th, key: 'qrow:' + i, qrow: i, act: { type: 'queue-row', index: i } }, 10);
    }
    if (clip) c.cv.noclip();
    c.info.queueList = { key: KEY, x: x - 12, y: y0, w: w + 24, h: hgt, rowH: ROW_H, vis: VISIBLE, count: list.length, top: rg.first, shift: px };
}

module.exports = { draw: draw, rows: rows, cursor: cursor, request: request, ROW_H: ROW_H, VISIBLE: VISIBLE, KEY: KEY };

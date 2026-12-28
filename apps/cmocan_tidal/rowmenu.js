'use strict';
/**
 * rowmenu.js - a track or video row's menu (wave A: F3's "Play next" and F6's "Radio" together). A finger held still on
 * the row (listtouch.js HOLD_MS) or the knob's long press on it (ccu.js hold) opens it; nothing else does. It offers
 * only what that row can do: "Play next" (a track or video that can be played: listview.nextActs) and "Radio" (a
 * track, not a video: listview.radioActs). The model keeps it (model.js rowMenu, area 'menu'); nav.js moves in it.
 *
 * Drawn as the app's other small panels (the volume popup): a plate in the theme's background with a faint edge, by
 * the right edge of the list, under the row it belongs to (over it when there is no room under it); the rows of the
 * list are dimmed but that one. Its rows are 70 high (docs/ui-redesign.md section 3): an icon, the words in label 30,
 * the one highlight on the row the controller is on.
 *
 *   ITEMS                  { next: { label, icon }, radio: { label, icon } }
 *   offer(state, row)      the item ids row `row` of the list shown offers (['next', 'radio'], ['next'] or [])
 *   open(state, row)       the model event that opens it there ([{ type: 'row-menu', row, items }]) or []
 *   pick(state, i)         what choosing item i does: [{ type: 'row-menu-close' }, the item's act (play-next / radio)]
 *   draw(c, h)             over the list (screens.js: c its context, h its pieces); info.hits gets each item ('menu:i',
 *                          rmenu: i) and, under them, the rest of the page (a tap there closes the menu: no row plays)
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const L = require('./listview');

const ITEMS = { next: { label: 'Play next', icon: 'queue' }, radio: { label: 'Radio', icon: 'radio' } };
const ROW_H = 70, W = 420, PAD = 8, GAP = 4, PAGE_W = 1600, PAGE_H = 520;

function actsOf(s, row, id) { return id === 'next' ? L.nextActs(s, row) : id === 'radio' ? L.radioActs(s, row) : []; }

function offer(s, row) { return ['next', 'radio'].filter((id) => actsOf(s, row, id).length > 0); }

function open(s, row) {
    const items = offer(s, row);
    return items.length ? [{ type: 'row-menu', row: row, items: items }] : [];
}

function pick(s, i) {
    const m = s.rowMenu;
    if (!m || !(i >= 0 && i < m.items.length)) return [];
    return [{ type: 'row-menu-close' }].concat(actsOf(s, m.row, m.items[i]));
}

/** where it goes: by the list's right edge, under the row (over it near the bottom) */
function place(list, m) {
    const ry = list.y + (m.row - list.top) * list.rowH - (list.shift || 0);
    const h = m.items.length * ROW_H + 2 * PAD, x = list.x + list.w - W - 16;
    let y = ry + list.rowH + GAP;
    if (y + h > list.y + list.h) y = ry - GAP - h;
    return { x: x, y: Math.max(4, y), w: W, h: h, rowY: ry, rowH: list.rowH };
}

function draw(c, h) {
    const s = c.s, m = s.rowMenu, list = c.info.list;
    if (!m || !list) return null;
    const cv = c.cv, b = place(list, m), veil = h.alpha(c.p.bg, 0.62);
    // the list dimmed, but the row the menu is for
    if (b.rowY > list.y) cv.fillRect(0, list.y, PAGE_W, b.rowY - list.y, veil);
    const below = b.rowY + b.rowH, end = list.y + list.h;
    if (end > below) cv.fillRect(0, below, PAGE_W, end - below, veil);
    // a tap anywhere else only closes it (drawn before the items: they come first in nav.js' hitAt)
    h.target(c, { x: 0, y: 0, w: PAGE_W, h: PAGE_H, key: 'menu-off', act: { type: 'row-menu-close' } }, 0);
    // the plate, as the volume popup's
    cv.roundRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4, 14, h.alpha(c.p.text, 0.19));
    cv.roundRect(b.x, b.y, b.w, b.h, 12, h.alpha(c.p.bg, 0.98));
    const on = h.area(s) === 'menu';
    m.items.forEach((id, i) => {
        const it = ITEMS[id], y = b.y + PAD + i * ROW_H, mid = y + ROW_H / 2, x = b.x + PAD, w = b.w - 2 * PAD;
        if (on && i === m.sel) h.focusPlate(c, 'menu:' + i, x, y + 3, w, ROW_H - 6, 10);
        else if (i < m.items.length - 1) cv.fillRect(x + 8, y + ROW_H - 1, w - 16, 1, c.p.hair);
        (h.icons[it.icon] || h.icons.none)(cv, x + 38, mid, 30, c.p.text);
        h.txt(c, I.t(it.label), x + 78, mid + 11, 30, c.p.text, { w: w - 100 });
        h.target(c, { x: x, y: y, w: w, h: ROW_H, key: 'menu:' + i, rmenu: i, act: { type: 'row-menu-pick', index: i } }, 10);
    });
    c.info.rowMenu = { x: b.x, y: b.y, w: b.w, h: b.h, row: m.row, items: m.items.slice() };
    return c.info.rowMenu;
}

module.exports = { ITEMS: ITEMS, offer: offer, open: open, pick: pick, draw: draw, place: place, ROW_H: ROW_H };

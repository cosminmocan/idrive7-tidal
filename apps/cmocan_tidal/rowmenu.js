'use strict';
/**
 * rowmenu.js - a list row's menu. A finger held still on
 * the row (listtouch.js HOLD_MS) or the knob's long press on it (ccu.js hold) opens it; nothing else does. It offers
 * only what that row can do (listview.js): a track or video that can be played: Play next, Add to queue, Radio (not a
 * video), Go to album and Go to artist (not in that album's or artist's own list), Save to... (the favourites, an own playlist; a video: the favourites); an album, playlist,
 * mix or artist: Play and Shuffle (all of it), Radio and Albums (an artist), Similar albums (an album), Go to artist (an album), the favourites (an album, an artist, somebody else's playlist, a mix). The model keeps it (model.js rowMenu, area 'menu'); nav.js moves in it.
 *
 * Drawn as the app's other small panels (the volume popup): a plate in the theme's background with a faint edge, by
 * the right edge of the list, under the row it belongs to (over it when there is no room under it; beside it when there is none over it
 * either, never under the kit's header); the rows of the
 * list are dimmed but that one. Its rows are 70 high (docs/ui-redesign.md section 3): an icon, the words in label 30,
 * the one highlight on the row the controller is on.
 *
 * A button in the caption with a menu (captionbar.js) uses the same plate, under that button; the whole list is dimmed.
 *
 *   ITEMS                  { <id>: { label, icon } } in the menu's order; ids as in model.js ROW_MENU_ITEMS
 *   offer(state, row)      the item ids row `row` of the list shown offers, or []
 *   open(state, row)       the model event that opens it there ([{ type: 'row-menu', row, items }]) or []
 *   pick(state, i)         what choosing item i does: [{ type: 'row-menu-close' }, the item's act (play-next, open-list, ...)]
 *   draw(c, h)             over the list (screens.js: c its context, h its pieces); info.hits gets each item ('menu:i',
 *                          rmenu: i) and, under them, the rest of the page (a tap there closes the menu: no row plays)
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const L = require('./listview');
const CB = require('./captionbar');

const ITEMS = {
    play: { label: 'Play', icon: 'play' }, shuffle: { label: 'Shuffle', icon: 'shuffle' },
    next: { label: 'Play next', icon: 'queue' }, last: { label: 'Add to queue', icon: 'queueLast' }, radio: { label: 'Radio', icon: 'radio' },
    album: { label: 'Go to album', icon: 'disc' }, artist: { label: 'Go to artist', icon: 'person' },
    albums: { label: 'Albums', icon: 'disc' }, similar: { label: 'Similar albums', icon: 'disc' },
    save: { label: 'Save to...', icon: 'heart' },
    favorite: { label: 'Add to favourites', icon: 'heart' },
};
const REMOVE = { label: 'Remove from favourites', icon: 'heartFilled' };
const ROW_H = 70, W = 480, PAD = 8, GAP = 4, PAGE_W = 1600, PAGE_H = 520, LEFT = 40;
const TOP = 42;     // the page above it is under the kit's header

const ACTS = {
    play: (s, r) => L.collectionActs(s, r, false), shuffle: (s, r) => L.collectionActs(s, r, true),
    next: L.nextActs, last: L.lastActs, radio: L.radioActs, album: L.albumActs, artist: L.artistActs, albums: L.albumsActs, similar: L.similarActs, save: L.saveActs,
    favorite: (s, r) => (L.saveActs(s, r).length ? [] : L.favoriteActs(s, r)),   // (a track's are the first choice of Save to...)
};
function actsOf(s, row, id) { return ACTS[id] ? ACTS[id](s, row) : []; }

function offer(s, row) { return Object.keys(ITEMS).filter((id) => actsOf(s, row, id).length > 0); }

function open(s, row) {
    const items = offer(s, row);
    return items.length ? [{ type: 'row-menu', row: row, items: items }] : [];
}

function pick(s, i) {
    const m = s.rowMenu;
    if (!m || !(i >= 0 && i < m.items.length)) return [];
    return [{ type: 'row-menu-close' }].concat(m.btn ? CB.menuActs(s, m.btn, m.items[i]) : actsOf(s, m.row, m.items[i]));
}

/** where it goes: by the list's right edge, under the row (over it near the bottom) */
function place(list, m) {
    const ry = list.y + (m.row - list.top) * list.rowH - (list.shift || 0);
    const h = m.items.length * ROW_H + 2 * PAD, x = list.x + list.w - W - 16;
    let y = ry + list.rowH + GAP;
    if (y + h > list.y + list.h) y = ry - GAP - h;
    // no room over it either: as low as it goes, over the row's right end
    if (y < TOP) y = Math.max(TOP, list.y + list.h - h);
    return { x: x, y: y, w: W, h: h, rowY: ry, rowH: list.rowH };
}

/** a caption button's: under it, its right edge at the button's (never past the page's left) */
function placeUnder(btn, m) {
    return { x: Math.max(LEFT, btn.x + btn.w - W), y: btn.y + btn.h + GAP, w: W, h: m.items.length * ROW_H + 2 * PAD, rowY: 0, rowH: btn.y + btn.h };
}
function itemOf(s, m, id) {
    if (m.btn) return CB.menuItem(s, m.btn, id);
    return id === 'favorite' && L.isFavorite(s, m.row) === true ? REMOVE : ITEMS[id];
}

function draw(c, h) {
    const s = c.s, m = s.rowMenu, list = c.info.list, btn = m && m.btn ? (c.info.caption || {})[m.btn] : null;
    if (!m || !(m.btn ? btn : list)) return null;
    const cv = c.cv, b = m.btn ? placeUnder(btn, m) : place(list, m), veil = h.alpha(c.p.bg, 0.62);
    // the list and its caption dimmed, but the row (or the caption with the button) the menu is for
    if (!m.btn) cv.fillRect(0, 0, PAGE_W, Math.max(list.y, b.rowY), veil);
    const below = b.rowY + b.rowH, end = m.btn ? PAGE_H : list.y + list.h;
    if (end > below) cv.fillRect(0, below, PAGE_W, end - below, veil);
    // a tap anywhere else only closes it (drawn before the items: they come first in nav.js' hitAt)
    h.target(c, { x: 0, y: 0, w: PAGE_W, h: PAGE_H, key: 'menu-off', act: { type: 'row-menu-close' } }, 0);
    // the plate, as the volume popup's
    cv.roundRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4, 14, h.alpha(c.p.text, 0.19));
    cv.roundRect(b.x, b.y, b.w, b.h, 12, h.alpha(c.p.bg, 0.98));
    const on = h.area(s) === 'menu';
    m.items.forEach((id, i) => {
        const it = itemOf(s, m, id), y = b.y + PAD + i * ROW_H, mid = y + ROW_H / 2, x = b.x + PAD, w = b.w - 2 * PAD;
        if (on && i === m.sel) h.focusPlate(c, 'menu:' + i, x, y + 3, w, ROW_H - 6, 10);
        else if (i < m.items.length - 1) cv.fillRect(x + 8, y + ROW_H - 1, w - 16, 1, c.p.hair);
        (h.icons[it.icon] || h.icons.none)(cv, x + 38, mid, 30, c.p.text);
        h.txt(c, I.t(it.label), x + 78, mid + 11, 30, c.p.text, { w: w - 100 });
        h.target(c, { x: x, y: y, w: w, h: ROW_H, key: 'menu:' + i, rmenu: i, act: { type: 'row-menu-pick', index: i } }, 10);
    });
    c.info.rowMenu = { x: b.x, y: b.y, w: b.w, h: b.h, row: m.btn ? null : m.row, items: m.items.slice() };
    return c.info.rowMenu;
}

module.exports = { ITEMS: ITEMS, offer: offer, open: open, pick: pick, draw: draw, place: place, ROW_H: ROW_H, TOP: TOP };

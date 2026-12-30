'use strict';
/**
 * nav.js - the iDrive controller and the touchscreen on the app's screens: input(state, info, ev) -> a list of
 * model events (model.js) and acts for tidal.js ({ type: 'play', tracks, index }, { type: 'bar', id }, { type: 'tab',
 * index }, { type: 'seek-step', steps }, { type: 'seek-to', position }, { type: 'login-new' }, { type: 'retry' },
 * { type: 'leave' }, ...). Pure.
 *
 *   ev: { knob: d }      the knob turned d steps (+ clockwise)
 *       { press: true }  the knob pressed
 *       { tilt: 'N' | 'S' | 'E' | 'W' }   the controller pushed up / down / right / left
 *       { tap: { x, y } }                 a finger on the screen (the app's drawing px)
 *       { hold: { x, y } }                a finger held still on a list (listtouch.js, F3): on a list's row
 *                                         (that row selected) its menu (rowmenu.js); elsewhere nothing
 *       { hold: true }                    the knob's long press (ccu.js): the same menu on a list's row;
 *                                         elsewhere (and in the menu) the press it was before
 *   info: what screens.draw returned for the frame on the screen (its hit areas), or null
 *
 * One rule on every screen (U1, docs/ui-redesign.md section 2). Where the controller is, is the model's focus:
 *   page      turn: along the list (stops at its ends, skips tracks that cannot be played) or a message's choices;
 *             press: choose; up: the tabs (a list with buttons in its caption: those first); down: the bar
 *   caption   the list's buttons in its caption (captionbar.js; coming up from the rows: the last one, Shuffle on a
 *             track list): turn along them (stops at the ends), press presses; up: the tabs; down: back to the row
 *   search    (task S3) the page has three places. Its keys: turn steps key by key (reading order, stopping at both
 *             ends), up and down go to the key over and under (from the digits: the tabs; from the bottom row: the
 *             bar), press types, right: the results (none: the kinds). Its results: as a list, but up: the kinds,
 *             left: the keys. Its kinds (tracks, albums, ...): turn along them, press searches that kind, down: the
 *             results, left: the keys
 *   bar       BACK (one level, as pushing left), PLAY / PAUSE, HOME (the library's first page): turn along them, press presses; up: back to the page (now playing: its
 *             button row, Q5; over a video's picture, which has no row: the progress line, when there is one)
 *   buttons   now playing's button row (Q5, npbuttons.js): favourite, shuffle, repeat, radio, lyrics, queue. Turn along
 *             them (stops at the ends, steps over one not enabled), press presses; up: the progress line (none: the
 *             tabs); down: the bar
 *   queue     now playing's queue view (F3, queueview.js): turn along its rows (stops at the ends), press jumps to
 *             that item (`jump`); up: the tabs; down: the button row; left: closes the view. From the button row and
 *             the tabs, up and down come back onto the rows while the view is open
 *   menu      a row's menu (wave A, rowmenu.js) over a list: turn along its items (stops at the ends), press chooses
 *             one (the menu closes); left: closes it; up, down, right: nothing. A tap on an item chooses it, a tap
 *             anywhere else only closes it; a drag of the list closes it (model.js)
 *   tabs      LIBRARY, NOW PLAYING, SETTINGS: turn along them, press opens; down: back to the page
 *   progress  now playing's progress line (phase 2, S2): turn and left / right wind 10 s a step; press: done (the bar);
 *             down: the button row (over a video's picture: the bar); the lyrics view's plain words take its place
             (F5): turn and left / right scroll them;
 *             up: the tabs, or over a video's picture its scale button
 *   scale     a video's scale button over its picture (V2): press steps Best fit / Fill / Zoom; down: the progress
 *             line; up: the tabs
 * Everywhere (but on the progress line): left = back one level (from a top screen: leave the app), right = now
 * playing while a track is on (on now playing: the list that plays). Turning never leaves the place it is in.
 * Node 8.9.4 syntax.
 */
const M = require('./model');
const L = require('./listview');
const P = require('./pages');
const KB = require('./keyboard');
const { barPosition } = require('./seek');
const NPB = require('./npbuttons');
const QV = require('./queueview');
const RM = require('./rowmenu');
const CB = require('./captionbar');

const TILTS = ['N', 'S', 'E', 'W'];

function hitAt(info, p) {
    if (!info || !p) return null;
    const hits = info.hits || [];
    for (let i = hits.length - 1; i >= 0; i--) {
        const h = hits[i];
        if (p.x >= h.x && p.x < h.x + h.w && p.y >= h.y && p.y < h.y + h.h) return h;
    }
    return null;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isList = (s) => s.screen === 'LIBRARY' || s.screen === 'LIST';

function tabOf(s) { return s.screen === 'NOW_PLAYING' ? 1 : 0; }
const toTabs = (s) => [{ type: 'focus', area: 'tabs', tab: Math.min(tabOf(s), P.tabCount(s) - 1) }];
const toBar = [{ type: 'focus', area: 'bar' }];

/** one level back, from a top screen out of the app: pushed left, and the bar's BACK */
function back(s) { return s.screen === 'LIST' || s.screen === 'NOW_PLAYING' || s.screen === 'ERROR' ? [{ type: 'back' }] : [{ type: 'leave' }]; }
/** left and right, the same everywhere */
function sideways(s, tilt) {
    if (tilt === 'W') return back(s);
    if (s.screen === 'NOW_PLAYING') return s.queue ? [{ type: 'show-queue' }] : [];
    return M.trackOn(s) ? [{ type: 'open-now-playing' }] : [];
}

function listPage(s, knob, tilt, press) {
    const count = L.rows(s).length, cur = L.cursor(s);
    if (knob) {
        const c = L.move(cur, knob, count, L.visible(s), L.skips(s));
        return c.sel === cur.sel && c.top === cur.top ? [] : [{ type: 'cursor', sel: c.sel, top: c.top }];
    }
    if (press) return count ? L.rowActs(s, cur.sel) : [];
    // search's results: the kinds are over them, the keys to their left
    const found = P.searchZone(s) === 'results';
    if (tilt === 'N') return found ? [{ type: 'search-zone', zone: 'kinds' }] : M.captionButtons(s).length ? [{ type: 'focus', area: 'caption', cap: M.captionButtons(s).slice(-1)[0] }] : toTabs(s);
    if (tilt === 'S') return toBar;
    if (tilt === 'W' && found) return [{ type: 'search-zone', zone: 'keys' }];
    return sideways(s, tilt);
}

/** the list's buttons in its caption, over its rows (captionbar.js) */
function captionPlace(s, knob, tilt, press) {
    const b = M.captionButtons(s), on = M.captionOn(s);
    if (knob) { const to = b[clamp(b.indexOf(on) + knob, 0, b.length - 1)]; return to === on ? [] : [{ type: 'focus', area: 'caption', cap: to }]; }
    if (press) return CB.press(s, on);
    if (tilt === 'N') return toTabs(s);
    if (tilt === 'S') return [{ type: 'focus', area: 'page' }];
    return sideways(s, tilt);
}

/** search's keys (keyboard.js) */
function keysPage(s, knob, tilt, press) {
    const k = KB.step(s.search.key, 0);
    const to = (n) => (n === s.search.key ? [] : [{ type: 'focus', key: n }]);
    if (knob) return to(KB.step(k, knob));
    if (press) return [{ type: 'key', key: KB.KEYS[k].key }];
    if (tilt === 'N' || tilt === 'S') {
        const v = KB.vertical(k, tilt === 'N' ? -1 : 1);
        return v === null ? (tilt === 'N' ? toTabs(s) : toBar) : to(v);
    }
    if (tilt === 'E') return [{ type: 'search-zone', zone: M.top(s).items.length ? 'results' : 'kinds' }];
    return sideways(s, tilt);
}

/** search's kinds: tracks, albums, artists, playlists, videos */
function kindsPage(s, knob, tilt, press) {
    const n = M.SEARCH_KINDS.length, c = clamp(s.search.chip, 0, n - 1);
    if (knob) { const to = clamp(c + knob, 0, n - 1); return to === s.search.chip ? [] : [{ type: 'search-zone', zone: 'kinds', chip: to }]; }
    if (press) return [{ type: 'search-kind', kind: M.SEARCH_KINDS[c] }];
    if (tilt === 'N') return toTabs(s);
    if (tilt === 'S') return M.top(s).items.length ? [{ type: 'search-zone', zone: 'results' }] : toBar;
    if (tilt === 'W') return [{ type: 'search-zone', zone: 'keys' }];
    return sideways(s, tilt);
}

function messagePage(s, knob, tilt, press) {
    const m = P.message(s), choices = (m && m.choices) || [], row = clamp(s.focus.row, 0, Math.max(0, choices.length - 1));
    if (knob) { const n = clamp(row + knob, 0, Math.max(0, choices.length - 1)); return n === s.focus.row ? [] : [{ type: 'focus', row: n }]; }
    if (press) return choices[row] ? [Object.assign({}, choices[row].act)] : [];
    if (tilt === 'N') return toTabs(s);
    if (tilt === 'S') return toBar;
    return sideways(s, tilt);
}

/** now playing draws its button row: a track on, and not a video's picture (the frame drawn says: info.video) */
const hasRow = (s, info) => s.screen === 'NOW_PLAYING' && M.trackOn(s) && !P.message(s) && !(info && info.video);
const toRow = [{ type: 'focus', area: 'buttons' }];
const queueOpen = (s) => s.screen === 'NOW_PLAYING' && s.npView === 'queue' && !!s.npQueue && M.trackOn(s);
const toQueue = [{ type: 'focus', area: 'queue' }];

function barPlace(s, knob, tilt, press, info) {
    const b = clamp(s.focus.bar, 0, P.BAR.length - 1);
    if (knob) { const n = clamp(b + knob, 0, P.BAR.length - 1); return n === s.focus.bar ? [] : [{ type: 'focus', area: 'bar', bar: n }]; }
    if (press) return [{ type: 'bar', id: P.BAR[b] }];
    if (tilt === 'N') {
        if (s.screen === 'NOW_PLAYING') return hasRow(s, info) ? toRow : M.seekable(s) ? [{ type: 'focus', area: 'progress' }] : P.message(s) ? [{ type: 'focus', area: 'page' }] : toTabs(s);
        return [{ type: 'focus', area: 'page' }];
    }
    if (tilt === 'S') return [];
    return sideways(s, tilt);
}

function tabPlace(s, knob, tilt, press, info) {
    const n = P.tabCount(s), t = clamp(s.focus.tab, 0, n - 1);
    if (knob) { const to = clamp(t + knob, 0, n - 1); return to === s.focus.tab ? [] : [{ type: 'focus', area: 'tabs', tab: to }]; }
    if (press) return [{ type: 'tab', index: t }];
    if (tilt === 'S') {
        if (s.screen === 'NOW_PLAYING' && !P.message(s)) return queueOpen(s) ? toQueue : M.seekable(s) ? [{ type: 'focus', area: 'progress' }] : hasRow(s, info) ? toRow : toBar;
        return [{ type: 'focus', area: 'page' }];
    }
    if (tilt === 'N') return [];
    return sideways(s, tilt);
}

function progressPlace(s, knob, tilt, press, info) {
    // the lyrics view's plain words (F5, lyricsview.js) are in the progress line's place: the knob scrolls them
    if (info && info.npView && info.npView.scroll && (knob || tilt === 'E' || tilt === 'W')) return [{ type: 'lyrics-scroll', steps: knob || (tilt === 'E' ? 1 : -1) }];
    if (knob) return [{ type: 'seek-step', steps: knob }];
    if (tilt === 'E') return [{ type: 'seek-step', steps: 1 }];
    if (tilt === 'W') return [{ type: 'seek-step', steps: -1 }];
    if (press) return toBar;
    if (tilt === 'S') return hasRow(s, info) ? toRow : toBar;
    // over a video's picture (the frame drew it: info.video) the scale button is above the line
    if (tilt === 'N') return info && info.video ? [{ type: 'focus', area: 'scale' }] : toTabs(s);
    return [];
}

/** now playing's button row (Q5) */
function buttonsPlace(s, knob, tilt, press) {
    const b = Math.max(0, Math.min(NPB.IDS.length - 1, s.focus.btn || 0));
    if (knob) { const n = NPB.step(s, b, knob); return n === b ? [] : [{ type: 'focus', area: 'buttons', btn: n }]; }
    if (press) return [{ type: 'np-button', id: NPB.IDS[b] }];
    if (tilt === 'N') return queueOpen(s) ? toQueue : M.seekable(s) ? [{ type: 'focus', area: 'progress' }] : toTabs(s);
    if (tilt === 'S') return toBar;
    return sideways(s, tilt);
}

/** now playing's queue view (F3): its rows */
function queuePlace(s, knob, tilt, press) {
    const q = s.npQueue, count = q.items.length, cur = QV.cursor(s);
    if (knob) {
        const c = L.move(cur, knob, count, QV.VISIBLE);
        return c.sel === cur.sel && c.top === cur.top ? [] : [{ type: 'queue-cursor', sel: c.sel, top: c.top }];
    }
    if (press) return count ? [{ type: 'jump', index: q.offset + Math.min(cur.sel, count - 1) }] : [];
    if (tilt === 'N') return toTabs(s);
    if (tilt === 'S') return toRow;
    return sideways(s, tilt);
}

/** a row's menu over a list (wave A, rowmenu.js) */
function menuPlace(s, knob, tilt, press) {
    const m = s.rowMenu, sel = clamp(m.sel, 0, m.items.length - 1);
    if (knob) { const n = clamp(sel + knob, 0, m.items.length - 1); return n === m.sel ? [] : [{ type: 'row-menu-cursor', sel: n }]; }
    if (press) return RM.pick(s, sel);
    if (tilt === 'W') return [{ type: 'row-menu-close' }];
    return [];
}

/** a video's scale button over its picture (V2) */
function scalePlace(s, knob, tilt, press) {
    if (knob) return [];
    if (press) return [{ type: 'video-scale' }];
    if (tilt === 'S') return [{ type: 'focus', area: 'progress' }];
    if (tilt === 'N') return toTabs(s);
    return sideways(s, tilt);
}

/** a finger: rows, choices, search's keys and kinds, and the progress line under it (info's hit areas) */
function tapInput(s, info, p) {
    const h = hitAt(info, p);
    // a row's menu open: a tap on an item chooses it, anywhere else it only closes the menu
    if (s.rowMenu && P.area(s) === 'menu') return h && typeof h.rmenu === 'number' ? RM.pick(s, h.rmenu) : [{ type: 'row-menu-close' }];
    if (!h) return [];
    if (h.bar) { const pos = barPosition(h.bar, p.x); return pos == null ? [] : [{ type: 'seek-to', position: pos }]; }
    if (typeof h.qrow === 'number' && s.npQueue && h.qrow < s.npQueue.items.length) {
        const c = L.move({ sel: h.qrow, top: QV.cursor(s).top }, 0, s.npQueue.items.length, QV.VISIBLE);
        return [{ type: 'queue-cursor', sel: c.sel, top: c.top }, { type: 'jump', index: s.npQueue.offset + h.qrow }];
    }
    if (typeof h.row === 'number' && isList(s)) {
        const count = L.rows(s).length, c = L.move({ sel: h.row, top: L.cursor(s).top }, 0, count, L.visible(s));
        return [{ type: 'cursor', sel: c.sel, top: c.top }].concat(L.rowActs(s, h.row));
    }
    return h.act ? [Object.assign({}, h.act)] : [];
}

/**
 * a row's menu (rowmenu.js): a finger held on a row (p: that row selected first), or
 * the knob's long press on the row it is on (p null; null back: not a row with a menu, the press it was)
 */
function holdInput(s, info, p) {
    if (p) {
        if (s.rowMenu) return [];
        const h = hitAt(info, p);
        if (!h || typeof h.row !== 'number' || s.screen !== 'LIST') return [];
        const c = L.move({ sel: h.row, top: L.cursor(s).top }, 0, L.rows(s).length, L.visible(s));
        const acts = RM.open(s, h.row);
        return acts.length ? [{ type: 'cursor', sel: c.sel, top: c.top }].concat(acts) : [];
    }
    const onRows = P.area(s) === 'page' && s.screen === 'LIST' && !(P.searchZone(s) === 'keys' || P.searchZone(s) === 'kinds');
    const acts = onRows ? RM.open(s, L.cursor(s).sel) : [];
    return acts.length ? acts : null;
}

function input(s, info, ev) {
    if (!s || !ev || typeof ev !== 'object') return [];
    if (ev.tap && typeof ev.tap === 'object') return tapInput(s, info, ev.tap);
    if (ev.hold && typeof ev.hold === 'object') return holdInput(s, info, ev.hold);
    if (ev.hold === true) { const a = holdInput(s, info, null); if (a) return a; }
    const knob = typeof ev.knob === 'number' && isFinite(ev.knob) ? Math.round(ev.knob) : 0;
    const tilt = TILTS.indexOf(ev.tilt) >= 0 ? ev.tilt : null, press = ev.press === true || ev.hold === true;
    if (!knob && !tilt && !press) return [];
    switch (P.area(s)) {
        case 'bar': return barPlace(s, knob, tilt, press, info);
        case 'tabs': return tabPlace(s, knob, tilt, press, info);
        case 'buttons': return buttonsPlace(s, knob, tilt, press);
        case 'queue': return queuePlace(s, knob, tilt, press);
        case 'caption': return captionPlace(s, knob, tilt, press);
        case 'menu': return menuPlace(s, knob, tilt, press);
        case 'progress': return progressPlace(s, knob, tilt, press, info);
        case 'scale': return scalePlace(s, knob, tilt, press);
        default:
            if (P.searchZone(s) === 'keys') return keysPage(s, knob, tilt, press);
            if (P.searchZone(s) === 'kinds') return kindsPage(s, knob, tilt, press);
            if (isList(s)) return listPage(s, knob, tilt, press);
            return messagePage(s, knob, tilt, press);
    }
}

module.exports = { input: input, back: back, hitAt: hitAt, area: P.area, BAR: P.BAR };

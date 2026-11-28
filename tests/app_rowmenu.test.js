'use strict';
/**
 * Wave A: a track or video row's menu (apps/cmocan_tidal/rowmenu.js), F3's "Play next" and F6's "Radio" together.
 *
 * Success:
 *   - a finger held still on a track or video row (listtouch.js HOLD_MS), or the knob's long press on it (ccu.js hold),
 *     opens a small menu for that row with "Play next" and "Radio" (a video: "Play next" only; an album row, a track
 *     that cannot be played: no menu); nothing is sent by the hold itself
 *   - in the menu the knob turns along its items (stops at the ends), a press chooses (the menu closes and the item's
 *     act goes: play-next / radio), push left closes it; up, down, right do nothing
 *   - a tap on an item chooses it; a tap anywhere else only closes the menu (no row plays); back closes the menu, not
 *     the list; anything that moves the list (a drag, another row) or leaves it closes it
 *   - drawn by the list's right edge under its row (over it near the bottom), the rows of 70 with the one highlight on
 *     the item the controller is on, the rest of the list dimmed; the kit's focus on that item
 *   - a tap still plays the row; a drag never does anything
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const { defaultState, createFakeService, TRACK, VIDEO, ALBUM, RADIO } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const PG = require('../apps/cmocan_tidal/pages');
const LT = require('../apps/cmocan_tidal/listtouch');
const RM = require('../apps/cmocan_tidal/rowmenu');

const theme = themes.theme('m_tricolour');
const ev = (s, e) => M.reduce(s, e);
const evs = (s, list) => list.reduce((x, a) => M.reduce(x, a), s);
const OFF = Object.assign({}, TRACK, { id: 5, title: 'Gone', streamReady: false });
const EIGHT = [TRACK, VIDEO, OFF].concat(RADIO, [Object.assign({}, TRACK, { id: 77, title: 'Seven' }), Object.assign({}, TRACK, { id: 78, title: 'Eight' })]);

function list(items, kind) {
    let s = ev(ev(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }),
        { type: 'open-list', key: 'k', title: 'Favourite tracks', kind: kind || 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } });
    return ev(s, { type: 'list-loaded', key: 'k', offset: 0, total: items.length, items: items });
}
function drawn(s) { const cv = spyCanvas(); const info = S.draw(cv, theme, s, { now: 0 }); return { cv: cv, info: info }; }
/** the menu opened on row `row` by the knob's long press there */
function menuOn(s, row) {
    const at = ev(s, { type: 'cursor', sel: row, top: s.stack[s.stack.length - 1].top });
    return evs(at, N.input(at, null, { hold: true }));
}

/* ---------- what a row offers ---------- */
test('offer: a track row Play next and Radio; a video row Play next only; a track that cannot play, an album row: no menu', () => {
    const s = list(EIGHT);
    assert.deepStrictEqual(RM.offer(s, 0), ['next', 'radio']);
    assert.deepStrictEqual(RM.offer(s, 1), ['next']);
    assert.deepStrictEqual(RM.offer(s, 2), []);
    assert.deepStrictEqual(RM.open(s, 2), []);
    assert.deepStrictEqual(RM.offer(list([ALBUM], 'albums'), 0), []);
    assert.deepStrictEqual([RM.ITEMS.next.label, RM.ITEMS.radio.label], ['Play next', 'Radio']);
});

/* ---------- the model ---------- */
test('model: row-menu opens it on the row (the controller in it: area menu, menu:0); bad events are ignored', () => {
    const s = menuOn(list(EIGHT), 0);
    assert.deepStrictEqual(s.rowMenu, { key: 'k', row: 0, top: 0, items: ['next', 'radio'], sel: 0 });
    assert.strictEqual(PG.area(s), 'menu');
    assert.strictEqual(PG.pageKey(s), 'menu:0');
    assert.deepStrictEqual(PG.kitPlace(s), { k: 'tgt:menu:0' });
    const l = list(EIGHT);
    [{ type: 'row-menu', row: 0, items: [] }, { type: 'row-menu', row: 0, items: ['next', 'next'] }, { type: 'row-menu', row: 0, items: ['delete'] },
        { type: 'row-menu', row: 99, items: ['next'] }, { type: 'row-menu', row: -1, items: ['next'] }, { type: 'row-menu', row: 0 }]
        .forEach((e) => assert.strictEqual(ev(l, e).rowMenu, null, JSON.stringify(e)));
    assert.strictEqual(ev(s, { type: 'row-menu-cursor', sel: 2 }).rowMenu.sel, 0, 'past its items');
    assert.strictEqual(ev(s, { type: 'row-menu-cursor', sel: 1 }).rowMenu.sel, 1);
});

test('model: back closes the menu, not the list; a scroll, another row, another list or screen close it too', () => {
    const s = menuOn(list(EIGHT), 3);
    const b = ev(s, { type: 'back' });
    assert.strictEqual(b.rowMenu, null);
    assert.deepStrictEqual([b.screen, b.stack.length, PG.area(b)], ['LIST', 1, 'page'], 'still the list, on its rows');
    assert.strictEqual(ev(s, { type: 'cursor', sel: 3, top: 1 }).rowMenu, null, 'the list scrolled (a drag)');
    assert.strictEqual(ev(s, { type: 'cursor', sel: 4, top: 0 }).rowMenu, null, 'another row');
    assert.strictEqual(ev(s, { type: 'open-now-playing' }).rowMenu, null);
    assert.strictEqual(ev(s, { type: 'open-list', key: 'k2', title: 'X', kind: 'tracks', source: { cmd: 'album', params: { id: 1 } } }).rowMenu, null);
    assert.ok(ev(s, { type: 'list-loaded', key: 'k', offset: 8, total: 20, items: [TRACK] }).rowMenu, 'more rows loaded: it stays');
});

/* ---------- the controller ---------- */
test('nav: the knob turns along the items (stops at the ends), a press chooses (the menu closes first), left closes it; up, down, right nothing', () => {
    const s = menuOn(list(EIGHT), 0);
    assert.deepStrictEqual(N.input(s, null, { knob: 1 }), [{ type: 'row-menu-cursor', sel: 1 }]);
    assert.deepStrictEqual(N.input(s, null, { knob: -1 }), []);
    const r = ev(s, { type: 'row-menu-cursor', sel: 1 });
    assert.deepStrictEqual(N.input(r, null, { knob: 3 }), []);
    assert.deepStrictEqual(N.input(s, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'play-next', itemId: TRACK.id, kind: 'track', title: TRACK.title }]);
    assert.deepStrictEqual(N.input(r, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'radio', trackId: TRACK.id, title: TRACK.title, track: TRACK }]);
    assert.deepStrictEqual(N.input(r, null, { hold: true }), N.input(r, null, { press: true }), 'a long press in the menu is a press');
    assert.deepStrictEqual(N.input(s, null, { tilt: 'W' }), [{ type: 'row-menu-close' }]);
    ['N', 'S', 'E'].forEach((t) => assert.deepStrictEqual(N.input(s, null, { tilt: t }), [], t));
    const v = menuOn(list(EIGHT), 1);
    assert.deepStrictEqual(v.rowMenu.items, ['next']);
    assert.deepStrictEqual(N.input(v, null, { knob: 1 }), []);
    assert.deepStrictEqual(N.input(v, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'play-next', itemId: VIDEO.id, kind: 'video', title: VIDEO.title }]);
});

test('nav: a finger held on a track row selects it and opens the menu; on a video row Play next only; elsewhere nothing; a tap still plays the row', () => {
    const s = list(EIGHT), d = drawn(s);
    const row = (i) => d.info.hits.filter((h) => h.row === i)[0];
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: row(4).x + 300, y: row(4).y + 20 } }),
        [{ type: 'cursor', sel: 4, top: 0 }, { type: 'row-menu', row: 4, items: ['next', 'radio'] }]);
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: row(1).x + 300, y: row(1).y + 20 } }),
        [{ type: 'cursor', sel: 1, top: 0 }, { type: 'row-menu', row: 1, items: ['next'] }]);
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: row(2).x + 300, y: row(2).y + 20 } }), [], 'a track that cannot play');
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: 800, y: 30 } }), [], 'the caption');
    const tap = N.input(s, d.info, { tap: { x: row(4).x + 300, y: row(4).y + 20 } });
    assert.strictEqual(tap[tap.length - 1].type, 'play', 'a tap plays the row');
});

test('nav: with the menu open a tap on an item chooses it; a tap on another row or the caption only closes the menu (nothing plays)', () => {
    const s = menuOn(list(EIGHT), 0), d = drawn(s);
    const it = d.info.hits.filter((h) => h.rmenu === 1)[0];
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: it.x + 50, y: it.y + 30 } }), [{ type: 'row-menu-close' }, { type: 'radio', trackId: TRACK.id, title: TRACK.title, track: TRACK }]);
    const r5 = d.info.hits.filter((h) => h.row === 5)[0];
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: r5.x + 100, y: r5.y + 30 } }), [{ type: 'row-menu-close' }]);
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: 800, y: 30 } }), [{ type: 'row-menu-close' }]);
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: r5.x + 100, y: r5.y + 30 } }), [], 'a hold with it open: nothing new');
    // the rows' own targets (where the kit runs the screen and does the tap) only close it as well
    assert.deepStrictEqual(r5.act, { type: 'row-menu-close' });
});

/* ---------- the picture ---------- */
test('drawn: by the list\'s right edge under its row, two rows of 70, the highlight on the item the controller is on, the rest dimmed', () => {
    const s = menuOn(list(EIGHT), 0), d = drawn(s), m = d.info.rowMenu, l = d.info.list;
    assert.ok(m, 'drawn');
    assert.strictEqual(m.w, 420);
    assert.strictEqual(m.x + m.w, l.x + l.w - 16, 'by the right edge');
    assert.ok(m.y >= l.y + l.rowH, 'under row 0: ' + m.y);
    assert.strictEqual(m.h, 2 * 70 + 16);
    assert.deepStrictEqual(d.info.focus.key, 'menu:0');
    assert.ok(d.cv.has('Play next') && d.cv.has('Radio'));
    const items = d.info.hits.filter((h) => typeof h.rmenu === 'number');
    assert.deepStrictEqual(items.map((h) => [h.key, h.h]), [['menu:0', 70], ['menu:1', 70]]);
    // the focus colour only on the highlight (one plate, one edge)
    const focus = theme.sel || theme.accent;
    assert.strictEqual(d.cv.strokes.filter((x) => x.c === focus).length, 1);
    // the list dimmed above and below the row (row 0: only below)
    const veil = d.cv.rects.filter((r) => r.x === 0 && r.w === 1600 && r.y >= l.y);
    assert.strictEqual(veil.length, 1);
    assert.strictEqual(veil[0].y, l.y + l.rowH);
    // on row 5 (the last shown) there is no room under it: over it
    const low = drawn(menuOn(list(EIGHT), 5)).info, lr = low.list;
    assert.ok(low.rowMenu.y + low.rowMenu.h <= lr.y + 5 * lr.rowH, 'over row 5: ' + JSON.stringify(low.rowMenu));
    // a video's menu: one row
    assert.strictEqual(drawn(menuOn(list(EIGHT), 1)).info.rowMenu.h, 70 + 16);
    // the second item focused
    assert.strictEqual(drawn(ev(s, { type: 'row-menu-cursor', sel: 1 })).info.focus.key, 'menu:1');
});

/* ---------- end to end: the app on the kit's display, the fake service ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
async function start() {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-rm-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    h.svc = svc;
    h.s = () => h.app.state();
    h.touch = (p, x, y) => h.disp.gpu.emit('touch', p, x, y);
    h.done = async () => { h.close(); await svc.close(); };
    try {
        await waitFor(() => h.s().screen === 'LIBRARY', 3000, 'the library');
        h.ccu({ press: true });   // Favourite tracks (the fake's: TRACK)
        await waitFor(() => h.s().screen === 'LIST' && M.top(h.s()).items.length === 1, 3000, 'the list');
        await h.frame();
    } catch (e) { await h.done(); throw e; }
    return h;
}
const sent = (h, cmd) => h.svc.requests.filter((r) => r.cmd === cmd);
const actions = (h) => ['play', 'playNext', 'radio'].map((c) => sent(h, c).length);

test('kit: a finger held on a track row opens the menu (nothing sent); Radio there sends radio once; a drag does nothing', async () => {
    const h = await start();
    try {
        const r = h.app.info().hits.filter((t) => t.row === 0)[0];
        // a drag over the row: nothing at all
        h.touch(1, 600, r.y + 10);
        for (let y = r.y + 30; y <= r.y + 90; y += 20) { await sleep(25); h.touch(2, 600, y); }
        await sleep(LT.HOLD_MS + 100); h.touch(3, 600, r.y + 90); await sleep(200);
        assert.deepStrictEqual([actions(h), h.s().rowMenu], [[0, 0, 0], null], 'a drag');
        // held still: the menu
        h.touch(1, 600, r.y + 30);
        await sleep(LT.HOLD_MS + 250);
        h.touch(3, 600, r.y + 30);
        await waitFor(() => h.s().rowMenu, 2000, 'the menu');
        await h.frame();
        assert.deepStrictEqual(actions(h), [0, 0, 0], 'the hold alone sends nothing');
        assert.strictEqual(h.disp.focusKey, 'tgt:menu:0', 'the kit\'s focus on Play next');
        const it = h.app.info().hits.filter((t) => t.rmenu === 1)[0];
        h.touch(1, it.x + 100, it.y + 30); h.touch(3, it.x + 100, it.y + 30);
        await waitFor(() => sent(h, 'radio').length === 1, 2000, 'radio');
        assert.strictEqual(sent(h, 'radio')[0].trackId, TRACK.id);
        assert.strictEqual(h.s().rowMenu, null);
        await sleep(200);
        assert.deepStrictEqual(actions(h), [0, 0, 1], 'once, nothing else');
    } finally { await h.done(); }
});

test('kit: the knob\'s long press opens the menu; turn and press: Radio; a tap outside only closes it; a tap on the row still plays it', async () => {
    const h = await start();
    try {
        h.ccu({ hold: true });
        assert.ok(h.s().rowMenu, 'the menu');
        await h.frame();
        // a tap on the caption: closed, nothing sent
        h.touch(1, 800, 30); h.touch(3, 800, 30);
        await waitFor(() => !h.s().rowMenu, 2000, 'closed');
        await sleep(100);
        assert.deepStrictEqual(actions(h), [0, 0, 0]);
        h.ccu({ hold: true }); h.ccu({ knob: 1 }); h.ccu({ press: true });
        await waitFor(() => sent(h, 'radio').length === 1, 2000, 'radio');
        assert.deepStrictEqual(actions(h), [0, 0, 1]);
        await h.frame();
        const r = h.app.info().hits.filter((t) => t.row === 0)[0];
        h.touch(1, 600, r.y + 30); h.touch(3, 600, r.y + 30);
        await waitFor(() => sent(h, 'play').length === 1, 2000, 'a tap plays');
    } finally { await h.done(); }
});

run();

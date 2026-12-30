'use strict';
/**
 * A list row's menu (apps/cmocan_tidal/rowmenu.js).
 *
 * Success:
 *   - a finger held still on a track or video row (listtouch.js HOLD_MS), or the knob's long press on it (ccu.js hold),
 *     opens a small menu for that row: Play next, Add to queue, Radio (not a video), Go to album, Go to artist (not in
 *     that list itself, not without an id), the favourites; an album, playlist, mix or artist row: Play, Shuffle and
 *     what of the rest fits; a track that cannot be played: no menu; nothing is played by the hold itself
 *   - six items fit between the kit's header and the bar whatever the row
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
const { defaultState, createFakeService, TRACK, VIDEO, ALBUM, PLAYLIST, ARTIST, RADIO } = require('./fakes/fake_service');
const L = require('../apps/cmocan_tidal/listview');
const P = require('./fakes/protocol');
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
const ALL = ['next', 'last', 'radio', 'album', 'artist', 'save'], VID = ['next', 'last', 'favorite'];
test('offer: what each kind of row can do; a track that cannot play: no menu', () => {
    const s = list(EIGHT);
    assert.deepStrictEqual(RM.offer(s, 0), ALL);
    assert.deepStrictEqual(RM.offer(s, 1), VID);
    assert.deepStrictEqual(RM.offer(s, 2), []);
    assert.deepStrictEqual(RM.open(s, 2), []);
    assert.deepStrictEqual(RM.offer(list([ALBUM], 'albums'), 0), ['play', 'shuffle', 'artist', 'similar', 'favorite']);
    assert.deepStrictEqual(RM.offer(list([ARTIST], 'artists'), 0), ['play', 'shuffle', 'radio', 'albums', 'favorite']);
    assert.deepStrictEqual(RM.offer(list([PLAYLIST], 'playlists'), 0), ['play', 'shuffle']);
    assert.deepStrictEqual(RM.offer(list([{ id: 'm1', title: 'My Mix 1' }], 'mixes'), 0), ['play', 'shuffle', 'favorite']);
    assert.deepStrictEqual(RM.offer(list([Object.assign({}, PLAYLIST, { numberOfTracks: 0 })], 'playlists'), 0), [], 'an empty playlist');
    assert.deepStrictEqual(Object.keys(RM.ITEMS), M.ROW_MENU_ITEMS, 'the model takes each');
    const noIds = Object.assign({}, TRACK, { album: null, artistId: undefined });
    assert.deepStrictEqual(RM.offer(list([noIds]), 0), ['next', 'last', 'radio', 'save'], 'an older service: no ids');
});

test('Go to album and Go to artist: left out in that album\'s or artist\'s own list, there in another\'s', () => {
    const inList = (cmd, params) => {
        const s = ev(ev(ev(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }),
            { type: 'open-list', key: 'k', title: 'X', kind: 'tracks', source: { cmd: cmd, params: params } }), { type: 'list-loaded', key: 'k', offset: 0, total: 1, items: [TRACK] });
        return RM.offer(s, 0);
    };
    assert.deepStrictEqual(inList('album', { albumId: TRACK.album.id }), ALL.filter((x) => x !== 'album'));
    assert.deepStrictEqual(inList('artist', { artistId: TRACK.artistId }), ALL.filter((x) => x !== 'artist'));
    assert.deepStrictEqual(inList('album', { albumId: 5 }), ALL);
    const s = menuOn(list(EIGHT), 0), pick = (id) => RM.pick(s, s.rowMenu.items.indexOf(id))[1];
    assert.deepStrictEqual([pick('album').source, pick('album').title], [{ cmd: 'album', params: { albumId: TRACK.album.id } }, TRACK.album.title]);
    assert.deepStrictEqual([pick('artist').source, pick('artist').title], [{ cmd: 'artist', params: { artistId: TRACK.artistId } }, 'Daft Punk']);
    assert.deepStrictEqual(pick('last'), { type: 'play-last', itemId: TRACK.id, kind: 'track', title: TRACK.title });
});

test('the favourites item: Add or Remove by what is known; the requests are the contract\'s', () => {
    const word = (s) => { const d = drawn(menuOn(s, 0)); return [d.cv.has('Add to favourites'), d.cv.has('Remove from favourites')]; };
    const req = (s) => { const a = L.favoriteActs(s, 0)[0]; assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: a.cmd }, a.params)), []); return a.params; };
    const fav = list(EIGHT);
    assert.deepStrictEqual([word(fav), req(fav)], [[false, false], { kind: 'track', itemId: TRACK.id, on: false }], 'a track\'s are in "Save to..." (app_save.test.js)');
    let s = list([ALBUM], 'albums');
    assert.deepStrictEqual([L.isFavorite(s, 0), word(s), req(s)], [null, [true, false], { kind: 'album', itemId: ALBUM.id, on: true }], 'not known');
    s = ev(s, { type: 'favorite-known', kind: 'album', itemId: ALBUM.id, favorite: true });
    assert.deepStrictEqual([word(s), req(s).on], [[false, true], false]);
    assert.strictEqual(req(list([ARTIST], 'artists')).kind, 'artist');
    // the answer: known, a note, the list of that kind loaded again; the item playing keeps its own ids (an album's id is no track's)
    let on = ev(s, { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in', player: { state: 'playing', track: Object.assign({}, TRACK, { id: ALBUM.id }), position: 0, duration: 1, queueIndex: 0, queueLength: 1, quality: 'HIGH', error: null, favorite: false, shuffle: false, repeat: 'off' } }) });
    on = ev(on, { type: 'favorite-done', say: true, params: { kind: 'album', itemId: ALBUM.id, on: true }, answer: { ok: true, favorite: true } });
    assert.deepStrictEqual([on.message, on.player.favorite, on.favKnown['album:' + ALBUM.id]], ['Added to favourites', false, true]);
    on = ev(on, { type: 'favorite-done', say: true, params: { kind: 'track', itemId: ALBUM.id, on: true }, answer: { ok: true, favorite: true } });
    assert.strictEqual(on.player.favorite, true, 'the track playing: its heart follows');
    const old = ev(s, { type: 'favorite-done', say: true, params: { kind: 'album', itemId: 1, on: true }, answer: { ok: false, error: 'bad-request' } });
    assert.strictEqual(old.message, M.OLD_SERVICE_TEXT, 'an older service says so');
});

/* ---------- the model ---------- */
test('model: row-menu opens it on the row (the controller in it: area menu, menu:0); bad events are ignored', () => {
    const s = menuOn(list(EIGHT), 0);
    assert.deepStrictEqual(s.rowMenu, { key: 'k', row: 0, top: 0, items: ALL, sel: 0 });
    assert.strictEqual(PG.area(s), 'menu');
    assert.strictEqual(PG.pageKey(s), 'menu:0');
    assert.deepStrictEqual(PG.kitPlace(s), { k: 'tgt:menu:0' });
    const l = list(EIGHT);
    [{ type: 'row-menu', row: 0, items: [] }, { type: 'row-menu', row: 0, items: ['next', 'next'] }, { type: 'row-menu', row: 0, items: ['delete'] },
        { type: 'row-menu', row: 99, items: ['next'] }, { type: 'row-menu', row: -1, items: ['next'] }, { type: 'row-menu', row: 0 }]
        .forEach((e) => assert.strictEqual(ev(l, e).rowMenu, null, JSON.stringify(e)));
    assert.strictEqual(ev(s, { type: 'row-menu-cursor', sel: 6 }).rowMenu.sel, 0, 'past its items');
    assert.strictEqual(ev(s, { type: 'row-menu-cursor', sel: 1 }).rowMenu.sel, 1);
});

test('a list loaded again under an open menu: it stays on its item, and is gone when another item is at that row', () => {
    const two = [Object.assign({}, PLAYLIST, { own: false }), Object.assign({}, PLAYLIST, { uuid: '4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e', title: 'Other', own: false })];
    [[EIGHT.slice(3), 'tracks'], [two, 'playlists'], [[ALBUM, Object.assign({}, ALBUM, { id: 9 })], 'albums'], [[{ id: 'm1', title: '1' }, { id: 'm2', title: '2' }], 'mixes']].forEach((x) => {
        const s = menuOn(list(x[0], x[1]), 0), again = (items) => ev(s, { type: 'list-loaded', key: 'k', offset: 0, total: items.length, items: items });
        assert.deepStrictEqual([!!s.rowMenu, again(x[0].slice(1)).rowMenu, again([]).rowMenu], [true, null, null], x[1]);
        assert.ok(again(x[0].slice(0, 1)).rowMenu, 'the item is where it was');
    });
    // a track and a video can have the same number
    const s = menuOn(list([TRACK]), 0);
    assert.strictEqual(ev(s, { type: 'list-loaded', key: 'k', offset: 0, total: 1, items: [Object.assign({}, TRACK, { kind: 'video' })] }).rowMenu, null);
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
    assert.deepStrictEqual(N.input(ev(s, { type: 'row-menu-cursor', sel: 5 }), null, { knob: 3 }), []);
    const r = ev(s, { type: 'row-menu-cursor', sel: 2 });
    assert.deepStrictEqual(N.input(s, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'play-next', itemId: TRACK.id, kind: 'track', title: TRACK.title }]);
    assert.deepStrictEqual(N.input(r, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'radio', trackId: TRACK.id, title: TRACK.title, track: TRACK }]);
    assert.deepStrictEqual(N.input(r, null, { hold: true }), N.input(r, null, { press: true }), 'a long press in the menu is a press');
    assert.deepStrictEqual(N.input(s, null, { tilt: 'W' }), [{ type: 'row-menu-close' }]);
    ['N', 'S', 'E'].forEach((t) => assert.deepStrictEqual(N.input(s, null, { tilt: t }), [], t));
    const v = menuOn(list(EIGHT), 1);
    assert.deepStrictEqual(v.rowMenu.items, VID);
    assert.deepStrictEqual(N.input(v, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'play-next', itemId: VIDEO.id, kind: 'video', title: VIDEO.title }]);
});

test('nav: a finger held on a track row selects it and opens the menu; on a video row its own; elsewhere nothing; a tap still plays the row', () => {
    const s = list(EIGHT), d = drawn(s);
    const row = (i) => d.info.hits.filter((h) => h.row === i)[0];
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: row(4).x + 300, y: row(4).y + 20 } }),
        [{ type: 'cursor', sel: 4, top: 0 }, { type: 'row-menu', row: 4, items: RM.offer(s, 4) }]);
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: row(1).x + 300, y: row(1).y + 20 } }),
        [{ type: 'cursor', sel: 1, top: 0 }, { type: 'row-menu', row: 1, items: VID }]);
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: row(2).x + 300, y: row(2).y + 20 } }), [], 'a track that cannot play');
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: 800, y: 30 } }), [], 'the caption');
    const tap = N.input(s, d.info, { tap: { x: row(4).x + 300, y: row(4).y + 20 } });
    assert.strictEqual(tap[tap.length - 1].type, 'play', 'a tap plays the row');
});

test('nav: with the menu open a tap on an item chooses it; a tap on another row or the caption only closes the menu (nothing plays)', () => {
    const s = menuOn(list(EIGHT), 0), d = drawn(s);
    const it = d.info.hits.filter((h) => h.rmenu === 2)[0];
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: it.x + 50, y: it.y + 30 } }), [{ type: 'row-menu-close' }, { type: 'radio', trackId: TRACK.id, title: TRACK.title, track: TRACK }]);
    const r5 = d.info.hits.filter((h) => h.row === 5)[0];
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: r5.x + 100, y: r5.y + 30 } }), [{ type: 'row-menu-close' }]);
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: 800, y: 30 } }), [{ type: 'row-menu-close' }]);
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: r5.x + 100, y: r5.y + 30 } }), [], 'a hold with it open: nothing new');
    // the rows' own targets (where the kit runs the screen and does the tap) only close it as well
    assert.deepStrictEqual(r5.act, { type: 'row-menu-close' });
});

/* ---------- the picture ---------- */
test('drawn: by the list\'s right edge under its row, rows of 70, the highlight on the item the controller is on, the rest dimmed', () => {
    const s = menuOn(list(EIGHT), 0), d = drawn(s), m = d.info.rowMenu, l = d.info.list;
    assert.ok(m, 'drawn');
    assert.strictEqual(m.w, 480);
    assert.strictEqual(m.x + m.w, l.x + l.w - 16, 'by the right edge');
    assert.strictEqual(m.h, 6 * 70 + 16);
    // six items fit neither under nor over a row: still under the kit's header and above the bar, on every row
    for (let i = 0; i < 6; i++) { const b = RM.place(l, { row: i, items: ALL }); assert.ok(b.y >= RM.TOP && b.y + b.h <= l.y + l.h, i + ': ' + JSON.stringify(b)); }
    const two = RM.place(l, { row: 0, items: ['play', 'shuffle'] });
    assert.ok(two.y >= l.y + l.rowH, 'two items: under row 0');
    assert.deepStrictEqual(d.info.focus.key, 'menu:0');
    assert.ok(d.cv.has('Play next') && d.cv.has('Radio'));
    const items = d.info.hits.filter((h) => typeof h.rmenu === 'number');
    assert.deepStrictEqual(items.map((h) => [h.key, h.h]), ALL.map((x, i) => ['menu:' + i, 70]));
    // the focus colour only on the highlight (one plate, one edge)
    const focus = theme.sel || theme.accent;
    assert.strictEqual(d.cv.strokes.filter((x) => x.c === focus).length, 1);
    // the list and its caption dimmed above and below the row
    const veil = d.cv.rects.filter((r) => r.x === 0 && r.w === 1600);
    assert.deepStrictEqual(veil.map((r) => [r.y, r.h]), [[0, l.y], [l.y + l.rowH, l.h - l.rowH]]);
    // on row 5 (the last shown) there is no room under it: over it
    const six = [1, 2, 3, 4, 5, 6].map((i) => Object.assign({}, PLAYLIST, { uuid: 'u' + i }));
    const low = drawn(menuOn(list(six, 'playlists'), 5)).info, lr = low.list;
    assert.ok(low.rowMenu.y + low.rowMenu.h <= lr.y + 5 * lr.rowH, 'over row 5: ' + JSON.stringify(low.rowMenu));
    // a video's menu: three rows
    assert.strictEqual(drawn(menuOn(list(EIGHT), 1)).info.rowMenu.h, 3 * 70 + 16);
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
        const it = h.app.info().hits.filter((t) => t.rmenu === 2)[0];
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
        h.ccu({ hold: true }); h.ccu({ knob: 2 }); h.ccu({ press: true });
        await waitFor(() => sent(h, 'radio').length === 1, 2000, 'radio');
        assert.deepStrictEqual(actions(h), [0, 0, 1]);
        await h.frame();
        const r = h.app.info().hits.filter((t) => t.row === 0)[0];
        h.touch(1, 600, r.y + 30); h.touch(3, 600, r.y + 30);
        await waitFor(() => sent(h, 'play').length === 1, 2000, 'a tap plays');
    } finally { await h.done(); }
});

/* ---------- a whole list: Shuffle over it, Play and Shuffle in a menu ---------- */
const many = (n, o) => { const a = []; for (let i = 0; i < n; i++) a.push(Object.assign({}, TRACK, { id: 1000 + i, title: 'T' + i }, o ? o(i) : {})); return a; };
test('playAll: without what cannot be played, at most 1000; shuffled from any of them; videos with their kinds; none: null', () => {
    const s = list(EIGHT), f = { key: 'k', title: 'X' };
    const a = L.playAll(s, f, many(1200, (i) => (i % 2 ? {} : { streamReady: false })), true, () => 0.999);
    assert.deepStrictEqual([a.tracks.length, a.index, a.tracks[0]], [600, 599, 1001]);
    assert.strictEqual(L.playAll(s, f, many(1200), false).tracks.length, 1000);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'play', tracks: a.tracks, index: a.index }), []);
    const v = L.playAll(s, f, [TRACK, VIDEO], true, () => 0.5);
    assert.deepStrictEqual([v.kinds, v.index, v.watch], [['track', 'video'], 1, true]);
    assert.strictEqual(L.playAll(s, f, [OFF], true), null);
    assert.strictEqual(L.playAll(s, f, [], false), null);
});

test('app: Shuffle loads the whole list in pages of 100, then sends mode and play; a play pressed meanwhile wins; an album\'s Play turns shuffle off', async () => {
    const h = await start();
    try {
        const pages = [], all = many(250);
        h.svc.answer = (r) => {
            if (r.cmd !== 'favorites' && r.cmd !== 'album') return undefined;
            pages.push([r.cmd, r.offset, r.limit]);
            return { id: r.id, ok: true, total: 250, items: all.slice(r.offset, r.offset + r.limit) };
        };
        const src = { type: 'play-list', key: 'album:9', title: 'Nine', source: { cmd: 'album', params: { albumId: 9 } } };
        h.app.act(Object.assign({ shuffle: true }, src));
        await waitFor(() => sent(h, 'play').length === 1, 3000, 'play');
        assert.deepStrictEqual(pages, [['album', 0, 100], ['album', 100, 100], ['album', 200, 100]]);
        const order = h.svc.requests.map((r) => r.cmd).filter((c) => c === 'mode' || c === 'play');
        assert.deepStrictEqual([order, sent(h, 'mode')[0].shuffle, sent(h, 'play')[0].tracks.length], [['mode', 'play'], true, 250]);
        await waitFor(() => h.s().player && h.s().player.shuffle, 3000, 'shuffle on in the status');
        h.app.act(Object.assign({ shuffle: false }, src));
        await waitFor(() => sent(h, 'play').length === 2, 3000, 'play in order');
        assert.deepStrictEqual([sent(h, 'mode')[1].shuffle, sent(h, 'play')[1].index], [false, 0]);
        // something else played while it loads
        h.app.act(Object.assign({ shuffle: true }, src));
        h.app.act({ type: 'play', tracks: [5], index: 0 });
        await sleep(400);
        assert.strictEqual(sent(h, 'play').length, 3, 'only that one');
    } finally { await h.done(); }
});

test('app: a menu opened asks whether the album is a favourite; choosing the item sends the change; Add to queue sends playLast', async () => {
    const h = await start();
    try {
        h.app.act({ type: 'open-library' });
        h.ccu({ knob: 1 }); h.ccu({ press: true });      // Favourite albums
        await waitFor(() => h.s().screen === 'LIST' && M.top(h.s()).key === 'fav-albums' && M.top(h.s()).items.length === 1, 3000, 'the albums');
        h.ccu({ hold: true });
        await sleep(150);
        assert.strictEqual(sent(h, 'favorite').length, 0, 'in the favourites it is known');
        h.app.act({ type: 'back' });
        const other = { type: 'open-list', key: 'q', title: 'Q', kind: 'albums', source: { cmd: 'mixes', params: {} } };
        h.app.act(other); await sleep(200);
        h.app.act({ type: 'list-loaded', key: 'q', offset: 0, total: 1, items: [ALBUM] });
        h.svc.favorites['album:' + ALBUM.id] = true;
        h.ccu({ hold: true });
        await waitFor(() => h.s().favKnown['album:' + ALBUM.id] === true, 3000, 'known');
        h.ccu({ knob: 9 }); h.ccu({ press: true });
        await waitFor(() => sent(h, 'favorite').length === 2, 3000, 'the change');
        assert.strictEqual(sent(h, 'favorite')[1].on, false);
        await waitFor(() => h.s().message === 'Removed from favourites', 3000, 'the note');
        h.app.act({ type: 'play-last', itemId: 77, kind: 'track', title: 'Seven' });
        await waitFor(() => sent(h, 'playLast').length === 1, 3000, 'playLast');
        assert.deepStrictEqual(P.validateRequest(sent(h, 'playLast')[0]), []);
    } finally { await h.done(); }
});

/* ---------- now playing: a tap on the artist or the album ---------- */
test('now playing: the artist and the album are targets that open them; back comes back; no ids (an older service): plain text', () => {
    const on = (t) => ev(ev(list(EIGHT), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in', player: { state: 'playing', track: t, position: 0, duration: 320, queueIndex: 0, queueLength: 1, quality: 'HIGH', error: null } }) }), { type: 'open-now-playing' });
    const s = on(TRACK), d = drawn(s), hit = (x, k) => x.info.hits.filter((h) => h.key === k)[0];
    const tap = (k) => { const h = hit(d, k); return evs(s, N.input(s, d.info, { tap: { x: h.x + 20, y: h.y + 20 } })); };
    [['np-artist', 'artist:' + TRACK.artistId], ['np-album', 'album:' + TRACK.album.id]].forEach((x) => {
        const o = tap(x[0]);
        assert.deepStrictEqual([o.screen, M.top(o).key, o.stack.length], ['LIST', x[1], 2]);
        const b = ev(o, { type: 'back' });
        assert.deepStrictEqual([b.screen, b.stack.length], ['NOW_PLAYING', 1], 'back: now playing');
        assert.deepStrictEqual([ev(b, { type: 'back' }).screen, M.top(ev(b, { type: 'back' })).key], ['LIST', 'k'], 'and the list before it');
        // again from now playing over that list: not twice in the stack
        const again = evs(ev(o, { type: 'open-now-playing' }), N.input(s, d.info, { tap: { x: hit(d, x[0]).x + 20, y: hit(d, x[0]).y + 20 } }));
        assert.strictEqual(again.stack.length, 2);
    });
    const plain = drawn(on(Object.assign({}, TRACK, { artistId: undefined, album: { title: 'Discovery' } })));
    assert.ok(!hit(plain, 'np-artist') && !hit(plain, 'np-album'));
});

run();

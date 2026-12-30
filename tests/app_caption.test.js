'use strict';
/**
 * The buttons in a list's caption and their menus (apps/cmocan_tidal/captionbar.js, contract 7).
 *
 * Success:
 *   - an artist's tracks have More beside Shuffle; push up from the rows: Shuffle, as before; the knob goes along the
 *     buttons and stops at the ends; up: the tabs, down: the rows
 *   - More opens a menu under its button: the knob along its items, press chooses; push left, BACK or a tap beside it only
 *     close it, the list stays; it works by touch and where the list has nothing to show
 *   - the four favourites lists have Sort: "Sort: <how>", its menu marks the one it has; another one loads the list again; each
 *     list keeps its own choice over a restart of the app
 *   - the controller's highlight and the kit's focus are always on the same place; targets of two buttons do not overlap
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const { defaultState, createFakeService, TRACK, ALBUM, ARTIST: FAKE_ARTIST } = require('./fakes/fake_service');
const P = require('./fakes/protocol');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const PG = require('../apps/cmocan_tidal/pages');
const CB = require('../apps/cmocan_tidal/captionbar');

const theme = themes.theme('m_tricolour');
const evs = (s, list) => list.reduce((x, a) => M.reduce(x, a), s);
const START = [{ type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }, { type: 'open-library' }];
const ARTIST = { type: 'open-list', key: 'artist:8847', title: 'Daft Punk', kind: 'tracks', source: { cmd: 'artist', params: { artistId: 8847 } } };
const rows = (n) => { const a = []; for (let i = 0; i < n; i++) a.push(Object.assign({}, TRACK, { id: 100 + i })); return a; };
/** the artist's tracks open, `n` of them loaded */
const artist = (n) => evs(M.initial(), START.concat([ARTIST, { type: 'list-loaded', key: 'artist:8847', offset: 0, total: n, items: rows(n) }]));
const drawn = (s) => { const cv = spyCanvas(); return { cv: cv, info: S.draw(cv, theme, s, { now: 0 }) }; };
/** a controller step, its model events applied (caption-press as tidal.js does it) */
function step(s, ev) {
    return N.input(s, drawn(s).info, ev).reduce((x, a) => (a.type === 'caption-press' ? evs(x, CB.press(x, a.id)) : M.reduce(x, a)), s);
}
const at = (s) => {
    const key = PG.pageKey(s), f = drawn(s).info.focus;
    assert.strictEqual(f && f.key, key, 'the highlight is where the controller is');
    assert.deepStrictEqual(PG.kitPlace(s), { k: 'tgt:' + key }, 'and the kit\'s focus');
    return key;
};

test('controller: up to Shuffle, the knob to More, a press opens its menu, left closes it, down is the row again', () => {
    let s = step(artist(8), { tilt: 'N' });
    assert.strictEqual(at(s), 'cap:shuffle');
    s = step(s, { knob: 1 });
    assert.strictEqual(at(s), 'cap:shuffle', 'the right end');
    s = step(s, { knob: -3 });
    assert.strictEqual(at(s), 'cap:more');
    const open = step(s, { press: true });
    assert.strictEqual(at(open), 'menu:0');
    ['N', 'S', 'E'].forEach((t) => assert.strictEqual(step(open, { tilt: t }), open, t));
    const closed = step(open, { tilt: 'W' });
    assert.deepStrictEqual([at(closed), closed.stack.length], ['cap:more', 1], 'left: the menu closes, the list stays');
    assert.deepStrictEqual([M.reduce(open, { type: 'back' }).rowMenu, M.reduce(open, { type: 'back' }).screen], [null, 'LIST'], 'the bar\'s BACK the same');
    assert.strictEqual(at(step(s, { tilt: 'S' })), 'row:0');
    assert.strictEqual(PG.area(step(s, { tilt: 'N' })), 'tabs');
    assert.strictEqual(at(step(step(s, { tilt: 'S' }), { tilt: 'N' })), 'cap:shuffle', 'up again: always Shuffle first');
});

test('touch: More opens its menu under the button; beside the menu a tap only closes it; the two buttons\' targets do not overlap', () => {
    const s = artist(8), hits = drawn(s).info.hits, hit = (k) => hits.filter((h) => h.key === k)[0];
    const a = hit('cap:more'), b = hit('cap:shuffle');
    assert.ok(a.x + a.w <= b.x && b.x + b.w <= 1600, JSON.stringify([a, b]));
    const tap = (st, h) => step(st, { tap: { x: h.x + h.w / 2, y: h.y + h.h / 2 } });
    const open = tap(s, a), info = drawn(open).info;
    assert.ok(info.rowMenu.y >= a.y + a.h - 6 && info.rowMenu.y + info.rowMenu.h <= 520, JSON.stringify(info.rowMenu));
    const beside = N.input(open, info, { tap: { x: 200, y: 200 } });
    assert.deepStrictEqual(beside, [{ type: 'row-menu-close' }], 'no row plays');
    assert.deepStrictEqual(N.input(open, info, { tap: { x: b.x + 40, y: b.y + 20 } }), [{ type: 'row-menu-close' }], 'nor Shuffle');
});

test('More is there while the artist\'s tracks load, when there are none and when they failed; not on other lists', () => {
    const loading = evs(M.initial(), START.concat([ARTIST]));
    [loading, artist(0), M.reduce(loading, { type: 'list-failed', key: 'artist:8847', code: 'timeout' })].forEach((s) => {
        const up = step(s, { tilt: 'N' });
        assert.strictEqual(at(up), 'cap:more');
        const open = step(up, { press: true });
        assert.strictEqual(at(open), 'menu:0');
        assert.ok(M.reduce(open, { type: 'list-loaded', key: 'artist:8847', offset: 0, total: 3, items: rows(3) }).rowMenu, 'the tracks come: the menu stays');
    });
    const album = evs(M.initial(), START.concat([Object.assign({}, ARTIST, { source: { cmd: 'album', params: { albumId: 1 } } }), { type: 'list-loaded', key: 'artist:8847', offset: 0, total: 3, items: rows(3) }]));
    assert.deepStrictEqual(M.captionButtons(album), ['shuffle']);
});

test('model: a caption menu the list has not, or with items it does not know, is ignored; it closes when the list goes', () => {
    const s = artist(3);
    [{ btn: 'more', items: [] }, { btn: 'more', items: ['delete'] }, { btn: 'shuffle', items: ['radio'] }, { btn: 'x', items: ['radio'] }, {}]
        .forEach((e) => assert.strictEqual(M.reduce(s, Object.assign({ type: 'caption-menu' }, e)), s, JSON.stringify(e)));
    const open = M.reduce(s, { type: 'caption-menu', btn: 'more', items: ['radio'] });
    assert.ok(open.rowMenu);
    assert.strictEqual(M.reduce(open, { type: 'open-now-playing' }).rowMenu, null);
    assert.deepStrictEqual(Object.keys(CB.MENUS).map((b) => [b, Object.keys(CB.MENUS[b])]), Object.keys(M.CAPTION_MENUS).map((b) => [b, M.CAPTION_MENUS[b]]), 'every item has its words');
});

/* ---------- sort ---------- */
const FAV = (kind) => ({ type: 'open-list', key: 'fav-' + kind, title: 'Favourite ' + kind, kind: kind === 'videos' ? 'tracks' : kind, source: { cmd: 'favorites', params: { kind: kind } } });
const favs = (n) => evs(M.initial(), START.concat([FAV('tracks'), { type: 'list-loaded', key: 'fav-tracks', offset: 0, total: n, items: rows(n) }, { type: 'cursor', sel: 7, top: 2 }]));
const paramsOf = (s) => M.top(s).source.params;

test('sort: the button says how it is; its menu starts on that and marks it; another one loads the list again from its first row', () => {
    let s = step(step(favs(20), { tilt: 'N' }), { knob: -1 });
    assert.strictEqual(at(s), 'cap:sort');
    assert.ok(drawn(s).cv.has('Sort: Date added'));
    s = step(s, { press: true });
    assert.deepStrictEqual([at(s), s.rowMenu.items], ['menu:0', ['DATE', 'NAME', 'ARTIST', 'ALBUM', 'LENGTH']]);
    s = step(step(s, { knob: 2 }), { press: true });
    const f = M.top(s);
    assert.deepStrictEqual([f.key, paramsOf(s), f.items, f.loading, f.sel, f.top, s.rowMenu, PG.area(s)], ['fav-tracks', { kind: 'tracks', order: 'ARTIST' }, [], true, 0, 0, null, 'page']);
    assert.ok(drawn(s).cv.has('Sort: Artist'));
    // the rows of the order before, late: not these
    assert.strictEqual(M.reduce(s, { type: 'list-loaded', key: 'fav-tracks', params: { kind: 'tracks' }, offset: 0, total: 20, items: rows(20) }), s);
    s = M.reduce(s, { type: 'list-loaded', key: 'fav-tracks', params: { kind: 'tracks', order: 'ARTIST' }, order: 'ARTIST', offset: 0, total: 20, items: rows(20) });
    s = step(step(step(s, { tilt: 'N' }), { knob: -1 }), { press: true });
    assert.strictEqual(at(s), 'menu:2', 'the one it has');
    const same = step(s, { press: true });
    assert.deepStrictEqual([M.top(same).items.length, same.rowMenu], [20, null], 'the same again: nothing loads');
});

test('sort: each favourites list has its own orders and keeps its own choice; other lists have no such button', () => {
    let s = evs(favs(3), [{ type: 'sort', order: 'LENGTH' }, { type: 'list-loaded', key: 'fav-tracks', order: 'LENGTH', offset: 0, total: 3, items: rows(3) }]);
    s = evs(s, [{ type: 'back' }, FAV('albums')]);
    assert.deepStrictEqual([paramsOf(s), CB.press(s, 'sort')[0].items], [{ kind: 'albums' }, ['DATE', 'NAME', 'ARTIST', 'RELEASE_DATE']]);
    assert.strictEqual(M.reduce(s, { type: 'sort', order: 'LENGTH' }), s, 'albums have no length');
    s = evs(s, [{ type: 'back' }, FAV('tracks')]);
    assert.deepStrictEqual(paramsOf(s), { kind: 'tracks', order: 'LENGTH' }, 'opened again: as chosen');
    s = M.reduce(s, { type: 'sort', order: 'DATE' });
    assert.deepStrictEqual(paramsOf(s), { kind: 'tracks' }, 'TIDAL\'s own order goes without');
    assert.deepStrictEqual([M.captionButtons(artist(3)), M.captionButtons(evs(s, [FAV('artists')]))], [['more', 'shuffle'], ['sort']]);
    assert.strictEqual(M.reduce(artist(3), { type: 'sort', order: 'NAME' }).stack[0].loading, false);
});

test('sort: an order TIDAL refuses for a list opened so: the list as TIDAL has it and a note, not an error page', () => {
    let s = evs(M.initial(), START.concat([{ type: 'sort-known', orders: { tracks: 'ALBUM' } }, FAV('tracks')]));
    s = M.reduce(s, { type: 'list-failed', key: 'fav-tracks', params: { kind: 'tracks', order: 'ALBUM' }, code: 'tidal-error' });
    assert.deepStrictEqual([s.screen, s.message, paramsOf(s), M.top(s).loading], ['LIST', 'TIDAL could not sort this list', { kind: 'tracks' }, true]);
    assert.strictEqual(M.reduce(s, { type: 'list-failed', key: 'fav-tracks', params: { kind: 'tracks' }, code: 'tidal-error' }).screen, 'ERROR', 'then as any list');
    // a later page that fails: the list stays sorted
    const some = evs(favs(3), [{ type: 'sort', order: 'ALBUM' }, { type: 'list-loaded', key: 'fav-tracks', order: 'ALBUM', offset: 0, total: 90, items: rows(50) }, { type: 'list-failed', key: 'fav-tracks', code: 'tidal-error' }]);
    assert.deepStrictEqual([paramsOf(some).order, M.top(some).items.length], ['ALBUM', 50]);
});

test('sort: an order that cannot be had (no internet, TIDAL refuses, no answer): the list that was there comes back with its row, a note says why, the choice is not kept', () => {
    const before = favs(20);
    [['offline', 'No internet'], ['tidal-error', 'TIDAL could not sort this list'], ['timeout', 'The service did not answer']].forEach((x) => {
        const fail = { type: 'list-failed', key: 'fav-tracks', params: { kind: 'tracks', order: 'LENGTH' }, code: x[0] };
        // (NAME, then LENGTH before NAME came)
        const asked = evs(before, [{ type: 'sort', order: 'NAME' }, { type: 'sort', order: 'LENGTH' }]), s = M.reduce(asked, fail);
        const f = M.top(s);
        assert.deepStrictEqual([s.screen, s.message, f.items.length, f.total, f.sel, f.top, f.loading, f.error, f.source.params, s.sort], ['LIST', x[1], 20, 20, 7, 2, false, null, { kind: 'tracks' }, {}], x[0]);
        // the user went on meanwhile: the same, without a word
        const away = M.reduce(M.reduce(asked, { type: 'open-now-playing' }), fail);
        assert.deepStrictEqual([away.screen, away.message, away.stack[0].items.length], ['NOW_PLAYING', null, 20], x[0]);
    });
    const out = M.reduce(M.reduce(before, { type: 'sort', order: 'NAME' }), { type: 'list-failed', key: 'fav-tracks', code: 'login-expired' });
    assert.strictEqual(out.screen, 'LOGIN');
});

test('sort: a list opened in the order kept, no internet, that order never fetched: the list in date order is asked for (the service may have it); none: the offline page', () => {
    let s = evs(M.initial(), START.concat([{ type: 'sort-known', orders: { tracks: 'NAME' } }, FAV('tracks')]));
    s = M.reduce(s, { type: 'list-failed', key: 'fav-tracks', params: { kind: 'tracks', order: 'NAME' }, code: 'offline' });
    assert.deepStrictEqual([s.screen, paramsOf(s), M.top(s).loading, s.sort], ['LIST', { kind: 'tracks' }, true, { tracks: 'NAME' }]);
    const kept = M.reduce(s, { type: 'list-loaded', key: 'fav-tracks', params: { kind: 'tracks' }, offset: 0, total: 3, items: rows(3), stale: true });
    assert.deepStrictEqual([kept.screen, M.top(kept).items.length], ['LIST', 3]);
    assert.strictEqual(M.reduce(s, { type: 'list-failed', key: 'fav-tracks', params: { kind: 'tracks' }, code: 'offline' }).screen, 'OFFLINE');
});

test('sort: a service from before contract 7 answers in date order and names none: the list says Date added, the note that the service needs an update; nothing is kept', () => {
    const s = evs(favs(3), [{ type: 'sort', order: 'NAME' }, { type: 'list-loaded', key: 'fav-tracks', params: { kind: 'tracks', order: 'NAME' }, offset: 0, total: 90, items: rows(50) }]);
    assert.deepStrictEqual([s.message, paramsOf(s), M.top(s).items.length, M.top(s).loading, s.sort], [M.OLD_SERVICE_TEXT, { kind: 'tracks' }, 50, false, {}]);
    assert.ok(drawn(s).cv.has('Sort: Date added'));
    assert.strictEqual(M.top(M.reduce(s, { type: 'list-loaded', key: 'fav-tracks', params: { kind: 'tracks' }, offset: 50, total: 90, items: rows(40) })).items.length, 90, 'and its next pages follow');
});

test('sorted anew while it plays: push right on now playing no longer opens it as the list that plays; in the order it plays in, it does', () => {
    const playing = { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in', player: Object.assign({}, defaultState().player, { state: 'playing', track: rows(3)[2], queueIndex: 2, queueLength: 20, duration: 320 }) }) };
    const play = require('../apps/cmocan_tidal/listview').rowActs(favs(20), 2)[0];
    const on = evs(favs(20), [playing, { type: 'played', queue: play.queue }]);
    const right = (s) => step(M.reduce(s, { type: 'open-now-playing' }), { tilt: 'E' });
    const back = right(on);
    assert.deepStrictEqual([back.screen, M.top(back).sel], ['LIST', 2]);
    const sorted = evs(on, [{ type: 'sort', order: 'NAME' }, { type: 'list-loaded', key: 'fav-tracks', order: 'NAME', offset: 0, total: 20, items: rows(20).reverse() }]);
    assert.strictEqual(right(sorted).screen, 'NOW_PLAYING');
    const again = evs(sorted, [{ type: 'sort', order: 'DATE' }, { type: 'list-loaded', key: 'fav-tracks', offset: 0, total: 20, items: rows(20) }]);
    assert.strictEqual(right(again).screen, 'LIST');
});

/* ---------- the artist's radio ---------- */
test('model: an artist\'s radio that is not there, or fails late, is a message on whatever screen is on', () => {
    const s = evs(artist(3), [{ type: 'open-library' }]), err = (code) => M.reduce(s, { type: 'error', code: code, cmd: 'radio', artistId: 8847 });
    [['not-available', 'No radio for this artist'], ['bad-request', M.OLD_SERVICE_TEXT], ['tidal-error', 'TIDAL error'], ['rate-limited', 'Busy, try again shortly'], ['timeout', 'The service did not answer']]
        .forEach((x) => assert.deepStrictEqual([err(x[0]).screen, err(x[0]).message], ['LIBRARY', x[1]], x[0]));
    assert.strictEqual(err('login-expired').screen, 'LOGIN');
});

/* ---------- what else TIDAL has of an artist, and what is like it ---------- */
test('More opens the artist\'s albums, singles, similar artists and videos; from there on as any list; BACK one level at a time', () => {
    const s = step(step(step(artist(3), { tilt: 'N' }), { knob: -1 }), { press: true });
    const open = (i) => step(step(s, { knob: i }), { press: true });
    const got = [1, 2, 3, 4].map((i) => { const f = M.top(open(i)); assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: f.source.cmd }, f.source.params)), []); return [f.title, f.kind, f.source.cmd, f.source.params.filter || null]; });
    assert.deepStrictEqual(got, [['Albums: Daft Punk', 'albums', 'artistAlbums', null], ['Singles and EPs: Daft Punk', 'albums', 'artistAlbums', 'EPSANDSINGLES'],
        ['Similar to Daft Punk', 'artists', 'similar', null], ['Videos: Daft Punk', 'tracks', 'artistVideos', null]]);
    let a = M.reduce(open(1), { type: 'list-loaded', key: 'albums:8847', offset: 0, total: 1, items: [ALBUM] });
    a = step(a, { press: true });
    assert.deepStrictEqual([M.top(a).key, a.stack.length], ['album:' + ALBUM.id, 3]);
    a = step(step(a, { tilt: 'W' }), { tilt: 'W' });
    assert.deepStrictEqual([M.top(a).key, a.rowMenu, at(a)], ['artist:8847', null, 'row:0']);
});

test('row menus: an artist\'s Albums, an album\'s Similar albums; an older service: the list says it needs an update', () => {
    const L = require('../apps/cmocan_tidal/listview');
    const of = (kind, item) => evs(M.initial(), START.concat([FAV(kind), { type: 'list-loaded', key: 'fav-' + kind, offset: 0, total: 1, items: [item] }]));
    assert.deepStrictEqual(L.albumsActs(of('artists', FAKE_ARTIST), 0).map((x) => [x.title, x.source]), [['Albums: Daft Punk', { cmd: 'artistAlbums', params: { artistId: FAKE_ARTIST.id } }]]);
    const similar = L.similarActs(of('albums', ALBUM), 0)[0];
    assert.deepStrictEqual([similar.title, similar.kind, similar.source], ['Similar to Discovery', 'albums', { cmd: 'similar', params: { kind: 'album', itemId: ALBUM.id } }]);
    const old = evs(of('albums', ALBUM), [similar, { type: 'list-failed', key: similar.key, params: similar.source.params, code: 'bad-request' }]);
    assert.deepStrictEqual([old.screen, drawn(old).cv.has(M.OLD_SERVICE_TEXT)], ['LIST', true]);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
async function start(files) {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-cap-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, files: files, kit: { pollMs: 100 } });
    h.svc = svc; h.s = () => h.app.state(); h.sent = (cmd) => svc.requests.filter((r) => r.cmd === cmd);
    h.done = async () => { h.close(); await svc.close(); };
    await waitFor(() => h.s().screen === 'LIBRARY', 3000, 'the library');
    return h;
}

test('app: More, Radio with the controller: radio {artistId}; now playing\'s list is "Radio: Daft Punk"', async () => {
    const h = await start();
    try {
        h.app.act(ARTIST);
        await waitFor(() => M.top(h.s()).items.length, 3000, 'the tracks');
        await h.frame();
        [{ tilt: 'N' }, { knob: -1 }, { press: true }].forEach((e) => h.ccu(e));
        await h.frame();
        assert.strictEqual(h.disp.focusKey, 'tgt:menu:0');
        h.ccu({ press: true });
        await waitFor(() => h.s().queue && h.s().queue.title === 'Radio: Daft Punk', 3000, 'the radio\'s queue');
        assert.deepStrictEqual(h.sent('radio').map((r) => [r.artistId, r.trackId, P.validateRequest(r)]), [[8847, undefined, []]]);
        assert.deepStrictEqual([h.s().screen, h.s().rowMenu], ['LIST', null]);
    } finally { await h.done(); }
});

test('app: the order chosen is asked for, kept in the app\'s data folder and taken from there at the next start; a broken file is no harm', async () => {
    const h = await start({ 'sort.json': '{"tracks":"NAME","albums":"LENGTH","x":1}' });
    try {
        const asked = () => h.sent('favorites').map((r) => [r.kind, r.order]);
        h.app.act(FAV('tracks'));
        await waitFor(() => asked().length === 1 && M.top(h.s()).items.length, 3000, 'the list');
        await h.frame();
        [{ tilt: 'N' }, { knob: -1 }, { press: true }, { knob: 1 }, { press: true }].forEach((e) => h.ccu(e));
        await waitFor(() => asked().length === 2, 3000, 'the list again');
        assert.deepStrictEqual(asked(), [['tracks', 'NAME'], ['tracks', 'ARTIST']]);
        // kept once the list has come in that order, so after the request: wait for the file
        const kept = () => JSON.parse(fs.readFileSync(path.join(h.ctx.dataDir, 'sort.json'), 'utf8') || '{}');
        await waitFor(() => kept().tracks === 'ARTIST', 3000, 'the order in the file');
        assert.deepStrictEqual(kept(), { tracks: 'ARTIST' });
    } finally { await h.done(); }
    const b = await start({ 'sort.json': '{"tr' });
    try { b.app.act(FAV('tracks')); await waitFor(() => b.sent('favorites').length === 1, 3000, 'the list'); assert.strictEqual(b.sent('favorites')[0].order, undefined); } finally { await b.done(); }
});

run();

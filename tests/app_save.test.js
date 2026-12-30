'use strict';
/**
 * "Save to..." (contract 7, release B): a track's menu opens a list to choose from: the favourites first, then the account's own
 * playlists; and a playlist of somebody else or a mix kept in, or taken out of, the collection.
 *
 * Success:
 *   - a press saves the track and is back in the list it came from at once, on the same row; how it went is a note there,
 *     whatever screen is on by then, and no late answer moves the driver to another screen
 *   - the favourites can be chosen while the playlists load, when there are none and when they failed
 *   - no answer is not told as a failure (TIDAL may have taken the track); a track that is in it already is told so
 *   - BACK and push left only close the choice; a service from before says it needs an update
 *   - the favourites item is never there on an own playlist, nor on one whose owner is not known
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const { defaultState, createFakeService, TRACK, VIDEO, PLAYLIST, SAVED } = require('./fakes/fake_service');
const P = require('./fakes/protocol');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const L = require('../apps/cmocan_tidal/listview');
const RM = require('../apps/cmocan_tidal/rowmenu');
const PG = require('../apps/cmocan_tidal/pages');

const theme = themes.theme('m_tricolour');
const evs = (s, list) => list.reduce((x, a) => M.reduce(x, a), s);
const rows = (n) => { const a = []; for (let i = 0; i < n; i++) a.push(Object.assign({}, TRACK, { id: 100 + i, title: 'T' + i })); return a; };
const START = [{ type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }, { type: 'open-library' }];
const LIST = { type: 'open-list', key: 'album:1', title: 'An album', kind: 'tracks', source: { cmd: 'album', params: { albumId: 1 } } };
const tracks = () => evs(M.initial(), START.concat([LIST, { type: 'list-loaded', key: 'album:1', offset: 0, total: 20, items: rows(20) }, { type: 'cursor', sel: 7, top: 4 }]));
const drawn = (s) => { const cv = spyCanvas(); return { cv: cv, info: S.draw(cv, theme, s, { now: 0 }) }; };
/** a controller step; `sent` gets what is not the model's */
function step(s, ev, sent) {
    return N.input(s, drawn(s).info, ev).reduce((x, a) => { const n = M.reduce(x, a); if (n === x && sent) sent.push(a); return n; }, s);
}
const at = (s) => { const key = PG.pageKey(s), f = drawn(s).info.focus; assert.strictEqual(f && f.key, key); assert.deepStrictEqual(PG.kitPlace(s), { k: 'tgt:' + key }); return key; };
const mine = (n) => { const a = []; for (let i = 0; i < n; i++) a.push(Object.assign({}, PLAYLIST, { uuid: '36ea71a8-445e-41a4-82ab-00000000000' + i, title: 'P' + i })); return a; };
/** the choice open for the track on the row, from its menu with the controller */
function picker() {
    const menu = step(tracks(), { hold: true });
    assert.deepStrictEqual(menu.rowMenu.items.slice(-1), ['save']);
    assert.ok(drawn(menu).cv.has('Save to...'));
    return step(step(menu, { knob: 9 }), { press: true });
}
const loaded = (s, items) => M.reduce(s, { type: 'list-loaded', key: 'save:107', params: { own: true }, offset: 0, total: items.length, items: items });
const back = (s) => [s.screen, M.top(s).key, M.top(s).sel, M.top(s).top];
const HOME = ['LIST', 'album:1', 7, 4];

test('the menu: a track has "Save to..." where the favourites were; a video keeps them', () => {
    const s = evs(M.initial(), START.concat([LIST, { type: 'list-loaded', key: 'album:1', offset: 0, total: 2, items: [TRACK, VIDEO] }]));
    assert.deepStrictEqual([RM.offer(s, 0), RM.offer(s, 1)], [['next', 'last', 'radio', 'album', 'artist', 'save'], ['next', 'last', 'favorite']]);
});

test('the choice: the favourites are there at once, then the own playlists; a press adds and is back on the row it came from', () => {
    const s = picker();
    assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: M.top(s).source.cmd }, M.top(s).source.params)), []);
    assert.deepStrictEqual([at(s), M.top(s).title, L.rows(s).map((r) => r.label)], ['row:0', 'Save "T7" to', ['Add to favourites']]);
    assert.ok(drawn(s).cv.has('Loading...'));
    const full = loaded(s, mine(3));
    assert.deepStrictEqual(L.rows(full).map((r) => r.label), ['Add to favourites', 'P0', 'P1', 'P2']);
    const sent = [], done = step(step(full, { knob: 2 }), { press: true }, sent);
    assert.deepStrictEqual([back(done), at(done)], [HOME, 'row:7']);
    assert.deepStrictEqual(sent, [{ type: 'playlist-add', uuid: mine(3)[1].uuid, trackId: 107, title: 'P1' }]);
    // the favourites, by touch, while the playlists load
    const h = drawn(s).info.hits.filter((x) => x.key === 'row:0')[0], favs = [];
    const fav = step(s, { tap: { x: h.x + 50, y: h.y + 20 } }, favs);
    assert.deepStrictEqual([back(fav), favs[0].cmd, favs[0].params], [HOME, 'favorite', { kind: 'track', itemId: 107, on: true }]);
    assert.strictEqual(L.rows(M.reduce(s, { type: 'favorite-known', kind: 'track', itemId: 107, favorite: true }))[0].label, 'Remove from favourites');
});

test('opened in the favourites the first row says Remove', () => {
    const FAV = { type: 'open-list', key: 'fav-tracks', title: 'F', kind: 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } };
    const s = evs(M.initial(), START.concat([FAV, { type: 'list-loaded', key: 'fav-tracks', offset: 0, total: 1, items: [TRACK] }]));
    const p = M.reduce(s, L.saveActs(s, 0)[0]);
    assert.deepStrictEqual([L.rows(p)[0].label, L.rowActs(p, 0)[1].params.on], ['Remove from favourites', false]);
});

test('no dead end: no own playlists, a failure, a service from before (its answer has no `own`): it says so, the favourites stay, BACK and left close it', () => {
    const s = picker(), fail = (code) => M.reduce(s, { type: 'list-failed', key: 'save:107', code: code });
    [[loaded(s, []), 'You have no playlists of your own yet.'], [fail('tidal-error'), 'Could not load this list (tidal-error).'], [fail('timeout'), 'Could not load this list (timeout).'],
        [loaded(s, [{ uuid: SAVED.uuid, title: 'X', numberOfTracks: 1, coverId: null }]), M.OLD_SERVICE_TEXT]].forEach((x) => {
        assert.ok(drawn(x[0]).cv.has(x[1]), x[1]);
        assert.deepStrictEqual([x[0].screen, L.rows(x[0]).length, at(x[0])], ['LIST', 1, 'row:0'], x[1]);
        assert.deepStrictEqual(back(step(x[0], { tilt: 'W' })), HOME);
        assert.deepStrictEqual(back(M.reduce(x[0], { type: 'back' })), HOME);
        assert.strictEqual(step(x[0], { hold: true }).rowMenu, null, 'no menu on its rows');
    });
});

test('TIDAL asks to wait: in words, here and on every list; closed and opened again it loads', () => {
    const WAIT = 'TIDAL asked to wait a moment. Try again shortly.', s = picker();
    const busy = M.reduce(s, { type: 'list-failed', key: 'save:107', code: 'rate-limited' });
    assert.ok(drawn(busy).cv.has(WAIT), drawn(busy).cv.all());
    const again = M.reduce(M.reduce(busy, { type: 'back' }), L.saveActs(M.reduce(busy, { type: 'back' }), 7)[0]);
    assert.deepStrictEqual([M.top(again).key, M.top(again).loading, M.top(again).error], ['save:107', true, null]);
    assert.strictEqual(L.rows(loaded(again, mine(2))).length, 3);
    // any other list: TIDAL's page, and the note in its place behind it
    const list = M.reduce(evs(M.initial(), START.concat([Object.assign({}, LIST, { key: 'other' })])), { type: 'list-failed', key: 'other', code: 'rate-limited' });
    assert.ok(drawn(list).cv.has(WAIT), drawn(list).cv.all());
    assert.ok(drawn(Object.assign({}, list, { screen: 'LIST' })).cv.has(WAIT));
});

test('a press acts only on the choice it was made in: its late "done" closes no other list', () => {
    const s = loaded(picker(), mine(1)), other = M.reduce(s, { type: 'back' });
    assert.strictEqual(M.reduce(other, { type: 'picker-done', key: 'save:107' }), other);
    const np = M.reduce(s, { type: 'show-library' });
    assert.strictEqual(M.top(np).key, 'save:107');
});

test('the answer: a note on whatever screen is on; no answer is not called a failure; the lists that count the track load again', () => {
    const s = evs(M.initial(), START.concat([{ type: 'open-list', key: 'playlists', title: 'P', kind: 'playlists', source: { cmd: 'playlists', params: {} } }, { type: 'list-loaded', key: 'playlists', offset: 0, total: 1, items: [PLAYLIST] }, LIST]));
    const done = (answer, st) => M.reduce(st || s, { type: 'playlist-added', uuid: PLAYLIST.uuid, title: 'Road trip', answer: answer });
    [[{ ok: true, added: true }, 'Added to Road trip', true, true], [{ ok: true, added: false }, 'Already in Road trip', false, true],
        [{ ok: false, error: 'timeout' }, 'No answer from TIDAL yet. Check Road trip.', true], [{ ok: false, error: 'disconnected' }, 'No answer from TIDAL yet. Check Road trip.', true],
        [{ ok: false, error: 'offline' }, 'No internet', true], [{ ok: false, error: 'tidal-error' }, 'Can\'t add to Road trip', true], [{ ok: false, error: 'not-available' }, 'Can\'t add to Road trip', true],
        [{ ok: false, error: 'not-found' }, 'Can\'t add to Road trip', true], [{ ok: false, error: 'bad-request' }, M.OLD_SERVICE_TEXT, false]].forEach((x) => {
        const n = done(x[0]);
        assert.deepStrictEqual([n.message, n.screen, n.stack.length, n.stack[0].loading, !!n.noteDone], [x[1], 'LIST', 2, x[2], !!x[3]], JSON.stringify(x[0]));
        const lib = M.reduce(s, { type: 'open-library' });
        assert.deepStrictEqual([done(x[0], lib).screen, done(x[0], lib).message], ['LIBRARY', x[1]]);
    });
    assert.strictEqual(done({ ok: false, error: 'login-expired' }).screen, 'LOGIN');
});

test('a save answered while another choice is open: that choice stays as it is, its cursor on the same playlist; the lists under it load again', () => {
    const under = evs(M.initial(), START.concat([{ type: 'open-list', key: 'playlists', title: 'P', kind: 'playlists', source: { cmd: 'playlists', params: {} } }, { type: 'list-loaded', key: 'playlists', offset: 0, total: 1, items: [PLAYLIST] }, LIST,
        { type: 'list-loaded', key: 'album:1', offset: 0, total: 20, items: rows(20) }]));
    const open = M.reduce(under, L.saveActs(under, 7)[0]), many = [];
    for (let i = 0; i < 60; i++) many.push(Object.assign({}, PLAYLIST, { uuid: '36ea71a8-445e-41a4-82ab-0000000000' + (10 + i), title: 'P' + i }));
    const part = (offset, items) => ({ type: 'list-loaded', key: 'save:107', params: { own: true }, offset: offset, total: 60, items: items });
    // on the last row, past the first part of the list
    const s = evs(open, [part(0, many.slice(0, 50)), part(50, many.slice(50)), { type: 'cursor', sel: 60, top: 55 }]);
    [{ type: 'playlist-added', uuid: many[0].uuid, title: 'P0', answer: { ok: true, added: true } }, { type: 'playlist-added', uuid: many[0].uuid, title: 'P0', answer: { ok: false, error: 'timeout' } },
        { type: 'favorite-done', say: true, params: { kind: 'playlist', itemId: SAVED.uuid, on: false }, answer: { ok: true, favorite: false } }].forEach((ev) => {
        const n = M.reduce(s, ev), f = M.top(n);
        assert.ok(n.message);
        assert.strictEqual(f, M.top(s), 'not touched: ' + ev.type);
        assert.strictEqual(n.stack[0].loading, true);
        assert.strictEqual(L.rowActs(n, f.sel)[1].uuid, many[59].uuid);
    });
});

test('favourites on a playlist: only when it is certainly somebody else\'s; on every mix; the requests are the contract\'s, the list loads again', () => {
    const of = (kind, items) => evs(M.initial(), START.concat([{ type: 'open-list', key: kind, title: kind, kind: kind, source: { cmd: kind, params: {} } }, { type: 'list-loaded', key: kind, offset: 0, total: items.length, items: items }]));
    const p = of('playlists', [PLAYLIST, SAVED, Object.assign({}, SAVED, { own: undefined })]);
    assert.deepStrictEqual([0, 1, 2].map((i) => RM.offer(p, i)), [['play', 'shuffle'], ['play', 'shuffle', 'favorite'], ['play', 'shuffle']]);
    const a = L.favoriteActs(p, 1)[0], m = L.favoriteActs(of('mixes', [{ id: 'abc', title: 'Mix', coverId: null }]), 0)[0];
    assert.deepStrictEqual([a.params, m.params], [{ kind: 'playlist', itemId: SAVED.uuid, on: false }, { kind: 'mix', itemId: 'abc', on: true }], 'in the account\'s playlists: Remove');
    [a, m].forEach((x) => assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: x.cmd }, x.params)), []));
    const gone = M.reduce(p, { type: 'favorite-done', say: true, params: a.params, answer: { ok: true, favorite: false } });
    assert.deepStrictEqual([gone.message, M.top(gone).loading, M.top(gone).items.length, gone.favKnown['playlist:' + SAVED.uuid]], ['Removed from favourites', true, 3, false]);
    const mixes = M.reduce(of('mixes', []), { type: 'favorite-done', say: true, params: m.params, answer: { ok: true, favorite: true } });
    assert.strictEqual(M.top(mixes).loading, true);
});

test('a list that came in part says so, until it is whole', () => {
    const open = evs(M.initial(), START.concat([{ type: 'open-list', key: 'mixes', title: 'Mixes', kind: 'mixes', source: { cmd: 'mixes', params: {} } }]));
    const got = (partial) => M.reduce(open, { type: 'list-loaded', key: 'mixes', offset: 0, total: 1, items: [{ id: 'abc', title: 'Mix', coverId: null }], partial: partial });
    assert.ok(drawn(got(true)).cv.has('Incomplete  ·  1 of 1'), drawn(got(true)).cv.all());
    assert.ok(!drawn(got(undefined)).cv.has(/Incomplete/));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what) { const end = Date.now() + 4000; while (Date.now() < end) { if (fn()) return; await sleep(20); } throw new Error('waited in vain for ' + what); }

test('app: a playlist taken out, TIDAL slow: said so, not as a failure; the late answer is told and the list loads again', async () => {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-out-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100, slowMs: 300 } });
    const s = () => h.app.state();
    try {
        await waitFor(() => s().screen === 'LIBRARY', 'the library');
        h.app.act({ type: 'open-list', key: 'playlists', title: 'Playlists', kind: 'playlists', source: { cmd: 'playlists', params: {} } });
        await waitFor(() => M.top(s()).items.length === 2, 'the playlists');
        await h.frame();
        let held = null;
        const conn = svc.conns[0], write = conn.write.bind(conn), lists = () => svc.requests.filter((r) => r.cmd === 'playlists').length;
        conn.write = (d) => { if (/"favorite":false/.test(d) && !/"state"/.test(d)) { held = d; return true; } return write(d); };
        h.ccu({ knob: 1 }); h.ccu({ hold: true }); h.ccu({ knob: 9 }); h.ccu({ press: true });
        await waitFor(() => held, 'the request');
        await waitFor(() => s().message === 'No answer from TIDAL yet. Check Of a friend.', 'the note');
        const n = lists();
        write(held);
        await waitFor(() => s().message === 'Removed from favourites' && lists() === n + 1, 'the late answer');
        // no answer at all: the same words, never "did not answer"
        const none = M.reduce(s(), { type: 'favorite-done', say: true, title: 'X', params: { kind: 'playlist', itemId: SAVED.uuid, on: false }, answer: { ok: false, error: 'timeout' } });
        assert.deepStrictEqual([none.message, M.top(none).loading], ['No answer from TIDAL yet. Check X.', true]);
        // the login ends while one is waited for: its note is not for whoever logs in next
        held = null;
        h.app.act({ type: 'command', cmd: 'favorite', params: { kind: 'playlist', itemId: SAVED.uuid, on: false }, then: 'favorite-done', say: true, title: 'Gone' });
        await waitFor(() => held, 'the request');
        svc.state.login = 'logged-out';
        await waitFor(() => s().screen === 'LOGIN', 'the login');
        await sleep(400);
        assert.ok(!/Gone/.test(String(s().message)), s().message);
    } finally { h.close(); await svc.close(); }
});

test('app: two mixes taken out one after the other, the list slow: it is asked for again after the second, and neither comes back', async () => {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-two-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    let items = ['a', 'b', 'c'].map((x) => ({ id: x, title: 'M' + x, coverId: null })), held = null, hold = false;
    svc.answer = (r) => (r.cmd === 'mixes' ? { id: r.id, ok: true, total: items.length, items: items.slice() } : undefined);
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    const s = () => h.app.state(), out = (id) => { items = items.filter((m) => m.id !== id); h.app.act({ type: 'command', cmd: 'favorite', params: { kind: 'mix', itemId: id, on: false }, then: 'favorite-done', say: true }); };
    try {
        await waitFor(() => s().screen === 'LIBRARY', 'the library');
        h.app.act({ type: 'open-list', key: 'mixes', title: 'Mixes', kind: 'mixes', source: { cmd: 'mixes', params: {} } });
        await waitFor(() => M.top(s()).items.length === 3, 'the mixes');
        const conn = svc.conns[0], write = conn.write.bind(conn);
        conn.write = (d) => { if (hold && /"title":"M/.test(d)) { held = d; hold = false; return true; } return write(d); };
        hold = true;
        out('a');
        await waitFor(() => held, 'the first reload');
        out('b');
        await waitFor(() => s().favKnown['mix:b'] === false, 'the second taken out');
        write(held);
        await waitFor(() => !M.top(s()).loading, 'the list');
        assert.deepStrictEqual(M.top(s()).items.map((m) => m.title), ['Mc']);
    } finally { h.close(); await svc.close(); }
});

test('app: Save to a playlist with the controller; a slow answer: the driver goes on, the note comes on the screen he is on', async () => {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-save-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    const s = () => h.app.state(), sent = (cmd) => svc.requests.filter((r) => r.cmd === cmd);
    try {
        await waitFor(() => s().screen === 'LIBRARY', 'the library');
        svc.favorites['track:' + TRACK.id] = true;
        h.app.act(LIST);
        await waitFor(() => M.top(s()).items.length, 'the tracks');
        await h.frame();
        h.ccu({ hold: true }); h.ccu({ knob: 9 }); h.ccu({ press: true });
        await waitFor(() => M.top(s()).items.length === 1 && M.top(s()).kind === 'picker', 'the playlists');
        await waitFor(() => L.rows(s())[0].label === 'Remove from favourites', 'the favourite known');
        assert.deepStrictEqual([sent('playlists')[0].own, sent('playlists').length], [true, 1]);
        await h.frame();
        assert.strictEqual(h.disp.focusKey, 'tgt:row:0');
        let held = null;
        const conn = svc.conns[0], write = conn.write.bind(conn);
        conn.write = (d) => { if (/"added"/.test(d)) { held = d; return true; } return write(d); };
        h.ccu({ knob: 1 }); h.ccu({ press: true });
        await waitFor(() => held, 'the request');
        assert.deepStrictEqual([M.top(s()).key, s().message, sent('playlistAdd').map((r) => [r.uuid, r.trackId])], ['album:1', 'Saving...', [[PLAYLIST.uuid, TRACK.id]]]);
        h.app.act({ type: 'open-library' });
        write(held);
        await waitFor(() => s().message === 'Added to Road trip', 'the note');
        assert.strictEqual(s().screen, 'LIBRARY');
    } finally { h.close(); await svc.close(); }
});

run();

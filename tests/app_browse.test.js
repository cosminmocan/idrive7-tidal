'use strict';
/**
 * Contract 7, release C, in the app: moods and genres (`browse`), and the folders of the account's playlists.
 *
 * Success:
 *   - My music has "Moods & genres" under Videos; its pages open one from another, a section shows what is in it, a list from there
 *     is played, held and scrolled as any other; push left goes one page back, always
 *   - a page of links or folders has no row menu; an empty one says so; a service from before says it needs an update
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

const theme = themes.theme('m_tricolour');
const evs = (s, list) => list.reduce((x, a) => M.reduce(x, a), s);
const START = [{ type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }, { type: 'open-library' }];
const drawn = (s) => { const cv = spyCanvas(); return { cv: cv, info: S.draw(cv, theme, s, { now: 0 }) }; };
function step(s, ev, sent) {
    return N.input(s, drawn(s).info, ev).reduce((x, a) => { const n = M.reduce(x, a); if (n === x && sent) sent.push(a); return n; }, s);
}
const request = (s) => { const q = M.top(s).source, r = Object.assign({ id: 1, cmd: q.cmd }, q.params, { offset: 0, limit: 50 }); assert.deepStrictEqual(P.validateRequest(r), []); return r; };
/** the list on the screen answered */
const answered = (s, items, kind) => M.reduce(s, { type: 'list-loaded', key: M.top(s).key, params: M.top(s).source.params, offset: 0, total: items.length, items: items, kind: kind });
const PARTY = [{ page: 'aaaaaaaa-11111111-33333333', title: 'Party Playlists', of: 'playlists' }, { page: 'aaaaaaaa-11111111-44444444', title: 'Party Tracks', of: 'tracks' }, { page: 'aaaaaaaa-11111111-55555555', title: 'Party Videos', of: 'videos' }, { page: 'aaaaaaaa-11111111-66666666', title: 'Search' }];

test('moods and genres: from My music, page by page, to a list that plays; left is one page back', () => {
    const lib = evs(M.initial(), START), i = L.rows(lib).map((r) => r.label).indexOf('Moods & genres');
    assert.strictEqual(L.rows(lib)[i - 1].label, 'Videos');
    let s = step(M.reduce(lib, { type: 'cursor', sel: i, top: 2 }), { press: true });
    assert.deepStrictEqual([s.screen, request(s).cmd, request(s).page], ['LIST', 'browse', undefined]);
    assert.ok(drawn(s).cv.has('Loading...') && drawn(s).cv.has('Moods & genres'));
    s = answered(s, [{ page: 'aaaaaaaa', title: 'Moods' }, { page: 'bbbbbbbb', title: 'Genres' }], 'pages');
    s = step(s, { press: true });
    assert.deepStrictEqual([request(s).page, M.top(s).title], ['aaaaaaaa', 'Moods']);
    s = step(answered(s, [{ page: 'aaaaaaaa-11111111', title: 'Party' }], 'pages'), { press: true });
    s = answered(s, PARTY, 'pages');
    // a section says what is in it; TIDAL's own words are not translated
    const cv = drawn(s).cv;
    ['Party', 'Party Playlists', 'Playlists', 'Tracks', 'Videos', 'Search'].forEach((x) => assert.ok(cv.has(x), x));
    assert.deepStrictEqual(PARTY.map((x, k) => RM.offer(s, k)), [[], [], [], []]);
    assert.strictEqual(step(s, { hold: true }).rowMenu, null);
    const sect = step(M.reduce(s, { type: 'cursor', sel: 1, top: 0 }), { press: true });
    const songs = answered(sect, [Object.assign({}, TRACK, { streamReady: false }), Object.assign({}, TRACK, { id: 5 }), VIDEO], 'tracks');
    assert.deepStrictEqual([M.top(songs).kind, M.top(songs).sel, M.captionButtons(songs), RM.offer(songs, 1)], ['tracks', 1, ['shuffle'], ['next', 'last', 'radio', 'album', 'artist', 'save']], 'a track list as any other');
    const sent = [];
    step(songs, { press: true }, sent);
    assert.deepStrictEqual([sent[0].type, sent[0].tracks, sent[0].index], ['play', [TRACK.id, 5, VIDEO.id], 1]);
    // back, one page at a time
    const way = [];
    for (let b = songs; way.length < 5; way.push(b.screen === 'LIST' ? M.top(b).title : b.screen)) b = step(b, { tilt: 'W' });
    assert.deepStrictEqual(way, ['Party', 'Moods', 'Moods & genres', 'LIBRARY', 'LIBRARY']);
});

test('a page turns out to be a list of playlists: rows, menu and favourites of playlists; the next part is asked for', () => {
    const s0 = M.reduce(evs(M.initial(), START), { type: 'open-list', key: 'browse:aaaaaaaa', title: 'Relax', kind: 'pages', source: { cmd: 'browse', params: { page: 'aaaaaaaa' } } }), items = [];
    for (let i = 0; i < 50; i++) items.push(Object.assign({}, SAVED, { title: 'P' + i }));
    const s = evs(s0, [{ type: 'list-loaded', key: 'browse:aaaaaaaa', params: { page: 'aaaaaaaa' }, offset: 0, total: 60, items: items, kind: 'playlists' }, { type: 'cursor', sel: 47, top: 42 }]);
    assert.deepStrictEqual([L.rows(s)[0].right, RM.offer(s, 0)], ['7 tracks', ['play', 'shuffle', 'favorite']]);
    assert.deepStrictEqual(L.needMore(M.top(s)), { key: 'browse:aaaaaaaa', cmd: 'browse', params: { page: 'aaaaaaaa', offset: 50, limit: 50 } });
    assert.strictEqual(L.isFavorite(s, 0), null, 'asked for: not said to be one');
});

test('nothing on a page, a kind from a newer service, a service from before: said so, left goes back', () => {
    const s = M.reduce(evs(M.initial(), START), { type: 'open-list', key: 'browse', title: 'x', kind: 'pages', source: { cmd: 'browse', params: {} } });
    [[answered(s, [], 'pages'), 'Nothing here yet.'], [answered(s, [{ page: 'aaaaaaaa', title: 'X' }], 'podcasts'), 'Could not load this list (bad-answer).'],
        [M.reduce(s, { type: 'list-failed', key: 'browse', code: 'bad-request' }), M.OLD_SERVICE_TEXT]].forEach((x) => {
        assert.ok(drawn(x[0]).cv.has(x[1]), x[1]);
        assert.strictEqual(step(x[0], { tilt: 'W' }).screen, 'LIBRARY');
    });
});

const FOLDER = { id: 'f1', title: 'Car', numberOfPlaylists: 2 };
const playlists = () => evs(M.initial(), START.concat([{ type: 'open-list', key: 'playlists', title: 'Playlists', kind: 'playlists', source: { cmd: 'playlists', params: {} } }, { type: 'list-loaded', key: 'playlists', offset: 0, total: 1, items: [PLAYLIST] }]));

test('folders: a button over the playlists only when the account has any; folders, a folder\'s playlists, one of them; reading only', () => {
    const none = playlists();
    assert.deepStrictEqual([M.captionButtons(none), M.captionButtons(M.reduce(none, { type: 'folders-known', count: 0 }))], [[], []]);
    let s = M.reduce(none, { type: 'folders-known', count: 1 });
    assert.ok(M.captionButtons(s)[0] === 'folders' && drawn(s).cv.has('Folders'));
    s = step(step(s, { tilt: 'N' }), { press: true });
    assert.deepStrictEqual([request(s).cmd, M.top(s).title], ['folders', 'Folders']);
    s = answered(s, [FOLDER]);
    assert.ok(drawn(s).cv.has('Car') && drawn(s).cv.has('2 playlists'));
    assert.deepStrictEqual([RM.offer(s, 0), M.captionButtons(s)], [[], []]);
    s = step(s, { press: true });
    assert.deepStrictEqual([request(s).cmd, request(s).folderId, M.top(s).title], ['folder', 'f1', 'Car']);
    s = answered(s, [PLAYLIST, SAVED]);
    // taking a playlist out is for the list of playlists
    assert.deepStrictEqual([RM.offer(s, 0), RM.offer(s, 1), M.captionButtons(s)], [['play', 'shuffle'], ['play', 'shuffle'], []]);
    const one = step(s, { press: true });
    assert.deepStrictEqual(request(one).uuid, PLAYLIST.uuid);
    const way = [];
    for (let b = one; way.length < 4; way.push(b.screen === 'LIST' ? M.top(b).title : b.screen)) b = step(b, { tilt: 'W' });
    assert.deepStrictEqual(way, ['Car', 'Folders', 'Playlists', 'LIBRARY']);
    // a track saved from in there: the folder's counts are asked for again
    assert.strictEqual(M.reduce(s, { type: 'playlist-added', uuid: PLAYLIST.uuid, title: 'x', answer: { ok: true, added: true } }).stack[2].loading, true);
    // logged out: another account's folders are not known
    const out = M.reduce(M.reduce(none, { type: 'folders-known', count: 1 }), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-out' }) });
    assert.strictEqual(out.folders, 0);
    assert.strictEqual(M.reduce(out, { type: 'folders-known', count: 3 }).folders, 0, 'an answer from before');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what) { const end = Date.now() + 4000; while (Date.now() < end) { if (fn()) return; await sleep(20); } throw new Error('waited in vain for ' + what); }
async function withApp(fn) {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-browse-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    const s = () => h.app.state();
    /** a press on row i, with the knob; the list it opens */
    const press = async (i, title) => { h.ccu({ knob: -20 }); if (i) h.ccu({ knob: i }); h.ccu({ press: true }); await waitFor(() => s().screen === 'LIST' && M.top(s()).title === title && !M.top(s()).loading, title); await h.frame(); };
    try { await waitFor(() => s().screen === 'LIBRARY', 'the library'); await h.frame(); await fn(h, svc, s, press); } finally { h.close(); await svc.close(); }
}

test('app: with the controller from My music to a list of tracks, and it plays; a late page replaces no other screen', () => withApp(async (h, svc, s, press) => {
    await press(7, 'Moods & genres');
    await press(0, 'Moods');
    await press(0, 'Party');
    await press(1, 'Party Tracks');
    assert.deepStrictEqual([M.top(s()).kind, h.disp.focusKey], ['tracks', 'tgt:row:0']);
    h.ccu({ press: true });
    await waitFor(() => svc.requests.some((r) => r.cmd === 'play'), 'play');
    assert.strictEqual(svc.requests.filter((r) => r.cmd === 'browse').length, 4);
    // the answer comes when the driver is elsewhere
    let held = null;
    const conn = svc.conns[0], write = conn.write.bind(conn);
    conn.write = (d) => { if (/"kind":"playlists"/.test(d)) { held = d; return true; } return write(d); };
    h.ccu({ tilt: 'W' });
    h.ccu({ knob: -5 }); h.ccu({ press: true });
    await waitFor(() => held, 'the request');
    h.app.act({ type: 'open-library' });
    write(held);
    await sleep(100);
    assert.deepStrictEqual([s().screen, s().stack.length], ['LIBRARY', 0]);
}));

test('app: Playlists asks whether there are folders; a service from before: no button and no message', () => withApp(async (h, svc, s, press) => {
    await press(3, 'Playlists');
    await waitFor(() => svc.requests.some((r) => r.cmd === 'folders'), 'the question');
    assert.deepStrictEqual(M.captionButtons(s()), []);
    svc.folders.push(FOLDER);
    h.ccu({ tilt: 'W' });
    await press(3, 'Playlists');
    await waitFor(() => M.captionButtons(s()).length, 'the button');
    await h.frame();
    h.ccu({ tilt: 'N' }); h.ccu({ press: true });
    await waitFor(() => M.top(s()).title === 'Folders' && M.top(s()).items.length, 'the folders');
    await h.frame();
    await press(0, 'Car');
    assert.strictEqual(M.top(s()).items.length, 2);
    svc.answer = (r) => (r.cmd === 'folders' ? { id: r.id, ok: false, error: 'bad-request' } : undefined);
    h.app.act({ type: 'open-library' });
    await h.frame();
    const n = svc.requests.length;
    await press(3, 'Playlists');
    await waitFor(() => svc.requests.slice(n).some((r) => r.cmd === 'folders'), 'asked again');
    await waitFor(() => !M.captionButtons(s()).length, 'the button gone');
    assert.strictEqual(s().message, null);
}));

run();

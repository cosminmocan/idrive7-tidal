'use strict';
/**
 * The buttons in a list's caption and their menus (apps/cmocan_tidal/captionbar.js, contract 7).
 *
 * Success:
 *   - an artist's tracks have More beside Shuffle; push up from the rows: Shuffle, as before; the knob goes along the
 *     buttons and stops at the ends; up: the tabs, down: the rows
 *   - More opens a menu under its button: the knob along its items, press chooses; push left, BACK or a tap beside it only
 *     close it, the list stays; it works by touch and where the list has nothing to show
 *   - the controller's highlight and the kit's focus are always on the same place; targets of two buttons do not overlap
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const { defaultState, createFakeService, TRACK } = require('./fakes/fake_service');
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

/* ---------- the artist's radio ---------- */
test('model: an artist\'s radio that is not there, or fails late, is a message on whatever screen is on', () => {
    const s = evs(artist(3), [{ type: 'open-library' }]), err = (code) => M.reduce(s, { type: 'error', code: code, cmd: 'radio', artistId: 8847 });
    [['not-available', 'No radio for this artist'], ['bad-request', M.OLD_SERVICE_TEXT], ['tidal-error', 'TIDAL error'], ['rate-limited', 'Busy, try again shortly'], ['timeout', 'The service did not answer']]
        .forEach((x) => assert.deepStrictEqual([err(x[0]).screen, err(x[0]).message], ['LIBRARY', x[1]], x[0]));
    assert.strictEqual(err('login-expired').screen, 'LOGIN');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
async function start() {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-cap-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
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

run();

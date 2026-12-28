'use strict';
/**
 * F3: the queue view on now playing (apps/cmocan_tidal/queueview.js; docs/ui-mock/np-queue.png) and "Play next" from
 * a list's track or video row.
 *
 * Success:
 *   - the Queue button opens the view: the service's `queue` from the item playing on, 4 rows of 62 in the box over
 *     the button row; the playing item first with the playing mark, the next ones numbered by their place in the
 *     queue; the controller on the item after the playing one
 *   - the knob moves along the rows (stops at the ends, the row kept in view), a press jumps there (`jump {index}`,
 *     the queue's position); push down: the button row, up: the tabs, left: closes the view (the controller back on the
 *     Queue button); from the button row push up comes back onto the rows
 *   - a finger scrolls the rows (listtouch.js, as the lists); a tap on a row jumps there once; a drag never jumps
 *   - near the end of what is loaded the next page is asked for; a new item playing (or a new queue) loads it again
 *   - Play next: a finger held still on a track or video row (HOLD_MS), or the knob's long press reported as such
 *     (DREHGEBER_LANG_GEDRUECKT), opens the row's menu (wave A, rowmenu.js); its "Play next" sends `playNext {itemId,
 *     kind}` once and plays nothing; a short tap still plays the row; the caption says what plays next
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const P = require('./fakes/protocol');
const { defaultState, createFakeService, TRACK, VIDEO, ALBUM, RADIO } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const L = require('../apps/cmocan_tidal/listview');
const LT = require('../apps/cmocan_tidal/listtouch');
const PG = require('../apps/cmocan_tidal/pages');
const B = require('../apps/cmocan_tidal/npbuttons');
const QV = require('../apps/cmocan_tidal/queueview');
const { createCcu } = require('../apps/cmocan_tidal/ccu');

const theme = themes.theme('m_tricolour');
const ev = (s, e) => M.reduce(s, e);
const many = (n, from) => { const a = []; for (let i = 0; i < n; i++) a.push(Object.assign({}, RADIO[i % 3], { id: (from || 9000) + i, title: 'Item ' + ((from || 0) + i + 1) })); return a; };

function playing(extra, item) {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = Object.assign({ state: 'playing', track: item || TRACK, position: 42.5, duration: 320, queueIndex: 2, queueLength: 14, quality: 'HIGH', error: null, skipped: [] }, extra || {});
    return M.reduce(M.reduce(M.initial(), { type: 'status', state: st }), { type: 'open-now-playing' });
}
/** now playing with the queue view open and its first page loaded: the queue's items from `index` (2) on */
function opened(n, extra) {
    const s = ev(playing(extra), { type: 'np-view', view: 'queue' });
    const idx = s.player.queueIndex, total = s.player.queueLength;
    const items = [TRACK].concat(many(Math.min(n === undefined ? 12 : n, total - idx) - 1, idx + 1));
    return ev(s, { type: 'queue-loaded', offset: idx, total: total, index: idx, items: items });
}
function drawn(s, ui) { const cv = spyCanvas(); const info = S.draw(cv, theme, s, Object.assign({ now: 0, position: 42.5, duration: 320 }, ui || {})); return { cv: cv, info: info }; }
const qHits = (info) => info.hits.filter((h) => typeof h.qrow === 'number');
const step = (s, e, info) => N.input(s, info || null, e).reduce((x, a) => (a.type === 'focus' || a.type === 'queue-cursor' || a.type === 'back' ? M.reduce(x, a) : x), s);

/* ---------- the model and the request ---------- */
test('the Queue button opens the view: the queue is asked for from the item playing on; the controller goes onto the rows', () => {
    const s = ev(playing(), { type: 'np-view', view: 'queue' });
    assert.strictEqual(s.npView, 'queue');
    assert.ok(s.npQueue && s.npQueue.loading, 'loading');
    assert.deepStrictEqual(QV.request(s.npQueue), { offset: 2, limit: 50 }, 'from the playing item (queueIndex 2)');
    assert.strictEqual(PG.area(s), 'queue');
    assert.ok(P.validateRequest(Object.assign({ id: 1, cmd: 'queue' }, QV.request(s.npQueue))).length === 0);
    assert.strictEqual(B.press(s, 'queue')[0].view, null, 'a second press closes it');
});

test('loaded: the rows are the playing item (marked) and the ones after it, numbered by their place; the controller on the next one', () => {
    const s = opened();
    const rows = QV.rows(s);
    assert.strictEqual(rows.length, 12);
    assert.deepStrictEqual(rows.slice(0, 3).map((r) => [r.pos, r.playing, r.label]), [[2, true, TRACK.title], [3, false, 'Item 4'], [4, false, 'Item 5']]);
    assert.deepStrictEqual(QV.cursor(s), { sel: 1, top: 0 });
    assert.strictEqual(QV.request(s.npQueue), null, 'nothing more to ask yet');
    assert.strictEqual(PG.pageKey(s), 'qrow:1');
    assert.deepStrictEqual(PG.kitPlace(s), { k: 'tgt:qrow:1' });
});

test('drawn as the approved picture: 4 rows of 62 from y 136 in the right column, the playing mark, numbers, the highlight on the next item', () => {
    const d = drawn(opened());
    const h = qHits(d.info);
    assert.deepStrictEqual(h.map((x) => x.qrow), [0, 1, 2, 3], 'four rows shown');
    h.forEach((x, i) => { assert.strictEqual(x.y, 136 + i * QV.ROW_H); assert.strictEqual(x.h, QV.ROW_H); assert.ok(x.x >= 500 && x.x + x.w <= 1560, JSON.stringify(x)); });
    assert.strictEqual(QV.ROW_H, 62); assert.strictEqual(QV.VISIBLE, 4);
    assert.ok(h[3].y + h[3].h <= B.ROW.y, 'above the button row');
    assert.strictEqual(d.info.focus.key, 'qrow:1', 'the one highlight on the next item');
    assert.ok(d.cv.has(TRACK.title) && d.cv.has('Item 4') && d.cv.has('Item 6'), d.cv.all());
    assert.ok(!d.cv.has('Item 7'), 'only the rows shown');
    assert.ok(d.cv.texts.some((t) => t.s === '4') && !d.cv.texts.some((t) => t.s === '3'), 'the next ones numbered by place; the playing one has the mark');
    assert.ok(d.cv.has('Queue') && d.cv.has('3 of 14'), 'the caption');
    assert.deepStrictEqual(d.info.queueList, { key: 'queue', x: h[0].x, y: 136, w: h[0].w, h: 4 * 62, rowH: 62, vis: 4, count: 12, top: 0, shift: 0 });
    assert.strictEqual(qHits(drawn(ev(playing(), { type: 'np-view', view: 'queue' })).info).length, 0);
    assert.ok(drawn(ev(playing(), { type: 'np-view', view: 'queue' })).cv.has('Loading'), 'before the answer');
});

test('the controller on the rows: the knob moves (stops at the ends, the row kept in view), press jumps to that place, down: the buttons, up: the tabs', () => {
    let s = opened();
    assert.deepStrictEqual(N.input(s, null, { press: true }), [{ type: 'jump', index: 3 }], 'the queue\'s position of the row');
    s = step(s, { knob: 4 });
    assert.deepStrictEqual(QV.cursor(s), { sel: 5, top: 2 }, 'kept in view');
    assert.deepStrictEqual(N.input(s, null, { press: true }), [{ type: 'jump', index: 7 }]);
    s = step(s, { knob: -9 });
    assert.deepStrictEqual(QV.cursor(s), { sel: 0, top: 0 }, 'the first row: the playing item (a press starts it again)');
    assert.deepStrictEqual(N.input(s, null, { knob: -1 }), [], 'the top end');
    s = step(s, { knob: 50 });
    assert.strictEqual(QV.cursor(s).sel, 11, 'the bottom end');
    assert.deepStrictEqual(N.input(s, null, { tilt: 'S' }), [{ type: 'focus', area: 'buttons' }]);
    assert.deepStrictEqual(N.input(s, null, { tilt: 'N' }), [{ type: 'focus', area: 'tabs', tab: 1 }]);
    const b = step(s, { tilt: 'S' });
    assert.strictEqual(PG.area(b), 'buttons');
    assert.strictEqual(PG.area(step(b, { tilt: 'N' })), 'queue', 'up from the row: back onto the rows');
    assert.strictEqual(PG.area(step(step(s, { tilt: 'N' }), { tilt: 'S' })), 'queue', 'down from the tabs: the rows');
});

test('push left closes the view; the controller is then on the Queue button', () => {
    const s = step(opened(), { tilt: 'W' });
    assert.deepStrictEqual([s.screen, s.npView, s.npQueue], ['NOW_PLAYING', null, null]);
    assert.deepStrictEqual([PG.area(s), s.focus.btn], ['buttons', B.IDS.indexOf('queue')]);
    const t = ev(opened(), { type: 'np-view', view: null });
    assert.deepStrictEqual([PG.area(t), t.focus.btn], ['buttons', B.IDS.indexOf('queue')], 'closed by its button too');
    assert.strictEqual(ev(ev(opened(), { type: 'show-library' }), { type: 'open-now-playing' }).npQueue, null, 'leaving now playing');
});

test('paging: near the end of what is loaded the next page is asked for and added; a page for another place is ignored', () => {
    let s = opened(50, { queueLength: 120, queueIndex: 2 });
    assert.strictEqual(QV.request(s.npQueue), null);
    s = step(s, { knob: 44 });
    assert.deepStrictEqual(QV.request(s.npQueue), { offset: 52, limit: 50 });
    s = ev(s, { type: 'queue-loaded', offset: 52, total: 120, index: 2, items: many(50, 52) });
    assert.strictEqual(QV.rows(s).length, 100);
    assert.strictEqual(QV.rows(s)[50].pos, 52);
    assert.strictEqual(ev(s, { type: 'queue-loaded', offset: 7, total: 120, index: 2, items: many(3) }), s, 'not the next page: ignored');
    assert.strictEqual(QV.cursor(s).sel, 45, 'the controller stays');
});

test('a new item playing (next, a jump, the queue changed) loads the queue again from it; the old rows stay until then', () => {
    let s = opened();
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = Object.assign({}, s.player, { track: RADIO[0], queueIndex: 3 });
    s = ev(s, { type: 'status', state: st });
    assert.ok(s.npQueue.loading, 'asked again');
    assert.deepStrictEqual(QV.request(s.npQueue), { offset: 3, limit: 50 });
    assert.strictEqual(QV.rows(s)[0].label, TRACK.title, 'the old rows meanwhile');
    s = ev(s, { type: 'queue-loaded', offset: 3, total: 14, index: 3, items: [RADIO[0]].concat(many(10, 4)) });
    assert.deepStrictEqual([QV.rows(s)[0].pos, QV.rows(s)[0].playing, QV.cursor(s).sel], [3, true, 1]);
    // the same status again: nothing asked
    assert.strictEqual(ev(s, { type: 'status', state: st }).npQueue, s.npQueue);
    // an answer whose playing index is not where it was asked from: asked again from there
    const odd = ev(ev(playing(), { type: 'np-view', view: 'queue' }), { type: 'queue-loaded', offset: 2, total: 14, index: 5, items: many(11, 2) });
    assert.deepStrictEqual(QV.request(odd.npQueue), { offset: 5, limit: 50 });
    // an old service has no queue: the view says so
    const f = ev(ev(playing(), { type: 'np-view', view: 'queue' }), { type: 'queue-failed', code: 'bad-request' });
    assert.strictEqual(QV.request(f.npQueue), null);
    assert.ok(drawn(f).cv.has('Could not load the queue'));
});

test('a tap on a queue row: that row selected and one jump to its place', () => {
    const s = opened(), d = drawn(s);
    const r = qHits(d.info)[2];
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: r.x + 100, y: r.y + 20 } }), [{ type: 'queue-cursor', sel: 2, top: 0 }, { type: 'jump', index: 4 }]);
});

/* ---------- Play next from a list row ---------- */
function list(items, kind) {
    let s = ev(ev(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }), { type: 'open-list', key: 'k', title: 'L', kind: kind || 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } });
    s = ev(s, { type: 'list-loaded', key: 'k', offset: 0, total: items.length, items: items });
    return s;
}
test('Play next acts: a track row -> playNext {itemId}, a video row -> kind video; an album row or a track that cannot play: none', () => {
    const s = list([TRACK, VIDEO, Object.assign({}, TRACK, { id: 5, streamReady: false })]);
    assert.deepStrictEqual(L.nextActs(s, 0), [{ type: 'play-next', itemId: TRACK.id, kind: 'track', title: TRACK.title }]);
    assert.deepStrictEqual(L.nextActs(s, 1), [{ type: 'play-next', itemId: VIDEO.id, kind: 'video', title: VIDEO.title }]);
    assert.deepStrictEqual(L.nextActs(s, 2), []);
    assert.deepStrictEqual(L.nextActs(list([ALBUM], 'albums'), 0), []);
    const a = L.nextActs(s, 1)[0];
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'playNext', itemId: a.itemId, kind: a.kind }), []);
});

// (wave A: the hold opens the row's menu, rowmenu.js, where Play next is the first item: tests/app_rowmenu.test.js)
test('nav: a finger held on a track row selects it and opens its menu (Play next first); held on an album row: that row\'s; the knob\'s long press too', () => {
    const s = list([TRACK, VIDEO, TRACK]);
    const d = drawn(s);
    const r = d.info.hits.filter((h) => h.row === 1)[0];
    assert.deepStrictEqual(N.input(s, d.info, { hold: { x: r.x + 300, y: r.y + 20 } }),
        [{ type: 'cursor', sel: 1, top: 0 }, { type: 'row-menu', row: 1, items: ['next', 'last', 'favorite'] }]);
    const al = list([ALBUM], 'albums'), da = drawn(al), ra = da.info.hits.filter((h) => h.row === 0)[0];
    assert.deepStrictEqual(N.input(al, da.info, { hold: { x: ra.x + 300, y: ra.y + 20 } }).map((a) => a.type), ['cursor', 'row-menu']);
    const on2 = ev(s, { type: 'cursor', sel: 2, top: 0 });
    assert.deepStrictEqual(N.input(on2, null, { hold: true }), [{ type: 'row-menu', row: 2, items: ['next', 'last', 'radio', 'album', 'artist', 'favorite'] }]);
    const m = ev(on2, N.input(on2, null, { hold: true })[0]);
    assert.deepStrictEqual(N.input(m, null, { press: true }), [{ type: 'row-menu-close' }, { type: 'play-next', itemId: TRACK.id, kind: 'track', title: TRACK.title }]);
    // elsewhere a long press is the press it was before
    const lib = ev(s, { type: 'open-library' });
    assert.strictEqual(lib.screen, 'LIBRARY');
    assert.deepStrictEqual(N.input(lib, null, { hold: true }), N.input(lib, null, { press: true }));
});

test('ccu: the knob reported long-pressed at once (LANG_GEDRUECKT) is a hold; a short press that becomes long is only the press', () => {
    const out = [];
    const f = createCcu((e) => out.push(e));
    const v = (pb) => f({ frontRotaryEncoderOperation: 5, frontRotaryEncoderPushButton: pb, frontRotaryEncoderDeflection: 0 });
    v(0); v(2); v(0);
    assert.deepStrictEqual(out, [{ hold: true }]);
    out.length = 0;
    v(1); v(2); v(0);
    assert.deepStrictEqual(out, [{ press: true }], 'the press acted already');
});

function clock() {
    let t = 1000, q = [], id = 0;
    return {
        now: () => t,
        setTimeout: (fn, ms) => { id++; q.push({ id: id, at: t + Math.max(0, ms || 0), fn: fn }); return id; },
        clearTimeout: (h) => { q = q.filter((x) => x.id !== h); },
        pass(ms) { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const n = q[0]; if (!n || n.at > end) break; q.shift(); t = n.at; n.fn(); } t = end; },
    };
}
function touchRig(holdAnswer) {
    const ck = clock(), r = { taps: [], holds: [], cur: { sel: 0, top: 0 } };
    r.lt = LT.createListTouch({
        where: () => ({ key: 'k', x: 40, y: 92, w: 1500, h: 420, rowH: 70, vis: 6, count: 40 }), cursor: () => r.cur, move: (c) => { r.cur = c; },
        tap: (x, y) => r.taps.push([x, y]), hold: (x, y) => { r.holds.push([x, y]); return holdAnswer; },
        now: ck.now, setTimeout: ck.setTimeout, clearTimeout: ck.clearTimeout,
    });
    r.ck = ck;
    return r;
}
test('listtouch: a finger held still for HOLD_MS is a hold, once, and no tap; a short touch is a tap; a moving finger never holds', () => {
    assert.ok(LT.HOLD_MS >= 500 && LT.HOLD_MS <= 800, String(LT.HOLD_MS));
    let r = touchRig(true);
    r.lt.touch(1, 600, 200); r.ck.pass(LT.HOLD_MS + 50); r.lt.touch(2, 603, 202); r.ck.pass(400); r.lt.touch(3, 603, 202);
    assert.deepStrictEqual([r.holds, r.taps], [[[600, 200]], []]);
    r = touchRig(true);
    r.lt.touch(1, 600, 200); r.ck.pass(150); r.lt.touch(3, 600, 200); r.ck.pass(LT.HOLD_MS * 2);
    assert.deepStrictEqual([r.holds.length, r.taps.length], [0, 1]);
    r = touchRig(true);
    r.lt.touch(1, 600, 300); r.ck.pass(100); r.lt.touch(2, 600, 260); r.ck.pass(LT.HOLD_MS); r.lt.touch(3, 600, 260);
    assert.deepStrictEqual([r.holds.length, r.taps.length], [0, 0], 'a drag');
    // a hold nobody takes (not a track row): the lift is the tap it always was
    r = touchRig(false);
    r.lt.touch(1, 600, 200); r.ck.pass(LT.HOLD_MS + 50); r.lt.touch(3, 600, 200);
    assert.deepStrictEqual([r.holds.length, r.taps.length], [1, 1]);
});

/* ---------- end to end: the app on the kit's display, the fake service ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
const ALL = [TRACK.id].concat(RADIO.map((t) => t.id), [801, 802, 803, 804, 805, 806, 807, 808]);
async function start(o) {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-q-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    h.svc = svc;
    h.s = () => h.app.state();
    h.touch = (p, x, y) => h.disp.gpu.emit('touch', p, x, y);
    h.done = async () => { h.close(); await svc.close(); };
    try {
        await waitFor(() => h.s().screen === 'LIBRARY', 3000, 'the library');
        if (!(o && o.idle)) {
            h.app.act({ type: 'play', tracks: ALL, index: 0, queue: { key: 'k', title: 'Favourite tracks', tracks: [TRACK] } });
            await waitFor(() => h.s().player && h.s().player.track && h.s().player.track.id === TRACK.id, 3000, 'playing');
            h.app.act({ type: 'open-now-playing' });
            h.app.act({ type: 'np-button', id: 'queue' });
            await waitFor(() => h.s().npQueue && !h.s().npQueue.loading, 3000, 'the queue loaded');
            await h.frame();
        }
    } catch (e) { await h.done(); throw e; }
    return h;
}
const sent = (h, cmd) => h.svc.requests.filter((r) => r.cmd === cmd);

test('kit: the view shows the service\'s queue; the controller turns and presses: one jump, status follows, the view loads from the new item', async () => {
    const h = await start();
    try {
        assert.deepStrictEqual(sent(h, 'queue').map((r) => [r.offset, r.limit]), [[0, 50]]);
        assert.strictEqual(h.app.info().focus.key, 'qrow:1');
        assert.strictEqual(h.disp.focusKey, 'tgt:qrow:1', 'the kit\'s focus on the row');
        h.ccu({ knob: 2 }); h.ccu({ press: true });
        await waitFor(() => sent(h, 'jump').length === 1, 2000, 'the jump');
        assert.strictEqual(sent(h, 'jump')[0].index, 3);
        await waitFor(() => h.s().player.queueIndex === 3 && h.s().npQueue.offset === 3 && !h.s().npQueue.loading, 3000, 'the view from the new item');
        await h.frame();
        assert.strictEqual(QV.rows(h.s())[0].label, RADIO[2].title);
        assert.strictEqual(sent(h, 'jump').length, 1, 'once');
        h.ccu({ tilt: 'W' });
        assert.deepStrictEqual([h.s().npView, PG.area(h.s())], [null, 'buttons']);
    } finally { await h.done(); }
});

test('kit: a finger drags the queue (no jump); a tap on a row jumps there once', async () => {
    const h = await start();
    try {
        const l = h.app.info().queueList, x = l.x + l.w / 2;
        h.touch(1, x, l.y + 200);
        for (let y = l.y + 180; y >= l.y + 76; y -= 26) { await sleep(25); h.touch(2, x, y); await h.frame(); }
        await sleep(200); h.touch(3, x, l.y + 76); await sleep(300); await h.frame();
        assert.strictEqual(QV.cursor(h.s()).top, 2, 'two rows further: ' + JSON.stringify(QV.cursor(h.s())));
        assert.strictEqual(sent(h, 'jump').length, 0, 'a drag never jumps');
        const r = h.app.info().hits.filter((t) => t.qrow === 3)[0];
        h.touch(1, x, r.y + 25); h.touch(2, x + 3, r.y + 27); h.touch(3, x + 3, r.y + 27);
        await waitFor(() => sent(h, 'jump').length === 1, 2000, 'the jump');
        await sleep(300);
        assert.strictEqual(sent(h, 'jump').length, 1, 'once');
        assert.strictEqual(sent(h, 'jump')[0].index, 3);
    } finally { await h.done(); }
});

async function openFavourites(h) {
    h.app.act({ type: 'open-library' });
    h.ccu({ press: true });   // Favourite tracks (the fake's: TRACK)
    await waitFor(() => h.s().screen === 'LIST' && M.top(h.s()).items.length === 1, 3000, 'the list');
    await h.frame();
}
test('kit: a finger held on a track row opens its menu; Play next there sends playNext once and plays nothing; the caption says so; a short tap still plays', async () => {
    const h = await start();
    try {
        await openFavourites(h);
        const before = sent(h, 'play').length;
        const r = h.app.info().hits.filter((t) => t.row === 0)[0];
        h.touch(1, 600, r.y + 30);
        await sleep(LT.HOLD_MS + 250);
        h.touch(3, 600, r.y + 30);
        await waitFor(() => h.s().rowMenu, 2000, 'the menu');
        await h.frame();
        assert.strictEqual(sent(h, 'playNext').length, 0, 'the hold alone sends nothing');
        const it = h.app.info().hits.filter((t) => t.rmenu === 0)[0];
        h.touch(1, it.x + 100, it.y + 30); h.touch(3, it.x + 100, it.y + 30);
        await waitFor(() => sent(h, 'playNext').length === 1, 2000, 'playNext');
        assert.strictEqual(h.s().rowMenu, null, 'the menu closed');
        await h.frame();
        await sleep(300);
        assert.deepStrictEqual(sent(h, 'playNext').map((q) => [q.itemId, q.kind]), [[TRACK.id, 'track']]);
        assert.strictEqual(sent(h, 'play').length, before, 'nothing played');
        assert.ok(/next/i.test(h.s().message || ''), 'the caption: ' + h.s().message);
        h.touch(1, 600, r.y + 30); h.touch(3, 600, r.y + 30);
        await waitFor(() => sent(h, 'play').length === before + 1, 2000, 'a tap plays');
        assert.strictEqual(sent(h, 'playNext').length, 1);
    } finally { await h.done(); }
});

test('kit: the knob\'s long press on a track row opens its menu; a press on Play next sends playNext; with nothing playing the item plays', async () => {
    const h = await start({ idle: true });
    try {
        await openFavourites(h);
        h.ccu({ hold: true });
        assert.ok(h.s().rowMenu, 'the menu');
        assert.strictEqual(sent(h, 'playNext').length, 0);
        h.ccu({ press: true });
        await waitFor(() => sent(h, 'playNext').length === 1, 2000, 'playNext');
        assert.strictEqual(sent(h, 'play').length, 0);
        await waitFor(() => h.s().player && h.s().player.track && h.s().player.track.id === TRACK.id, 3000, 'it plays (the fake: an empty queue)');
    } finally { await h.done(); }
});

run();

'use strict';
/**
 * U2: a finger on a list (apps/cmocan_tidal/listtouch.js). In the car (docs/car-log.md, second visit) a finger
 * dragged on a list did not scroll it, while the seek bar's drag worked: the kit (kit/runtime/display.js _touch)
 * hands the app down, move and up only through ctx.onTouch, and the app took them only on the seek bar; on a list
 * the kit saw a tap on a row target (down and up on the same row played it, a drag included) and nothing else.
 *
 * Success: the list follows the finger by its distance, clamped at both ends; a touch that moves 12 px or more never
 * acts on a row, one that moves less is a tap on the row where it began; a flick glides on and stops on a row; the
 * selection stays on a visible row; a drag to the end of what is loaded asks for the next page; the seek bar's drag
 * is as before. Node 8.9.4 syntax.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const { defaultState, createFakeService, TRACK } = require('./fakes/fake_service');
const { kitApp } = require('./lib/kit_display');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const L = require('../apps/cmocan_tidal/listview');
const LT = require('../apps/cmocan_tidal/listtouch');
const SV = require('../apps/cmocan_tidal/searchview');
const KB = require('../apps/cmocan_tidal/keyboard');

/* ---------- the module alone: a list of `count` rows, a clock and timers of our own ---------- */

function clock() {
    let t = 1000, q = [], id = 0;
    const c = {
        now: () => t,
        setTimeout: (fn, ms) => { id++; q.push({ id: id, at: t + Math.max(0, ms || 0), fn: fn }); return id; },
        clearTimeout: (h) => { q = q.filter((x) => x.id !== h); },
        /** time goes by ms, timers fire on the way */
        pass(ms) {
            const end = t + ms;
            for (;;) {
                q.sort((a, b) => a.at - b.at);
                const n = q[0];
                if (!n || n.at > end) break;
                q.shift();
                t = n.at;
                n.fn();
            }
            t = end;
        },
        pending: () => q.length,
    };
    return c;
}
function rig(o) {
    o = o || {};
    const ck = clock();
    const r = { ck: ck, cur: { sel: o.sel || 0, top: o.top || 0 }, moves: [], taps: [], changed: 0, count: o.count != null ? o.count : 40, key: 'k', gone: false };
    const geo = () => (r.gone ? null : { key: r.key, x: 40, y: 92, w: 1500, h: 6 * 70, rowH: 70, vis: o.vis || 6, count: r.count });
    r.lt = LT.createListTouch({
        where: geo,
        cursor: () => r.cur,
        skip: () => o.skip || (() => false),
        move: (c) => { r.moves.push(c); r.cur = { sel: c.sel, top: c.top }; },
        changed: () => { r.changed++; },
        tap: (x, y) => r.taps.push({ x: x, y: y }),
        now: ck.now, setTimeout: ck.setTimeout, clearTimeout: ck.clearTimeout,
    });
    r.px = () => { const s = r.lt.shift(); return s ? s.px : 0; };
    /** where the list is: in px from its top (the first row's top at the list's top: 0) */
    r.pos = () => r.cur.top * 70 + r.px();
    /** a finger: down at y, moved by each of dys (ms apart), resting `rest` ms, then up */
    r.drag = (y, dys, ms, rest) => {
        const x = 600;
        let at = y;
        assert.strictEqual(r.lt.touch(1, x, at), true, 'the list takes the gesture');
        dys.forEach((d) => { ck.pass(ms || 16); at += d; r.lt.touch(2, x, at); });
        ck.pass(rest || 0);
        r.lt.touch(3, x, at);
    };
    return r;
}

test('a drag moves the list by the finger\'s distance: 35 px up is half a row, 140 px up two rows', () => {
    const r = rig();
    assert.strictEqual(r.lt.touch(1, 600, 400), true);
    r.ck.pass(100); r.lt.touch(2, 600, 390);
    assert.strictEqual(r.pos(), 0, 'under 12 px nothing moves yet');
    r.ck.pass(100); r.lt.touch(2, 600, 365);
    assert.strictEqual(r.pos(), 35, 'from there it follows the finger exactly (no jump of the 12 px)');
    assert.deepStrictEqual(r.lt.shift(), { key: 'k', px: 35 }, 'what the screen draws: the rows 35 px higher');
    r.ck.pass(100); r.lt.touch(2, 600, 260);
    assert.deepStrictEqual([r.cur.top, r.px()], [2, 0], '140 px: two rows');
    r.ck.pass(100); r.lt.touch(2, 600, 330);
    assert.strictEqual(r.pos(), 70, 'and back down with the finger');
    r.ck.pass(300); r.lt.touch(3, 600, 330);
    r.ck.pass(2000);
    assert.deepStrictEqual([r.cur.top, r.px()], [1, 0], 'lifted after resting: no glide, on a row');
    assert.deepStrictEqual(r.taps, [], 'a drag is no tap');
    assert.strictEqual(r.ck.pending(), 0, 'no timer left');
    assert.ok(r.changed > 0, 'the screen was told to draw');
});

test('clamped at both ends: down from the top does nothing; far up stops with the last row at the bottom', () => {
    const r = rig({ count: 20 });
    r.drag(200, [20, 20, 20, 20, 20, 100], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual([r.cur.top, r.px()], [0, 0], 'the top stays the top');
    r.drag(500, [-100, -100, -100, -100, -100, -100, -100, -100, -100, -100, -100, -100, -100, -100, -100], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual([r.cur.top, r.px()], [14, 0], '20 rows, 6 shown: the top row is 14 at most');
    const s = rig({ count: 4 });
    s.drag(300, [-100, -100], 100, 300);
    s.ck.pass(2000);
    assert.deepStrictEqual([s.cur.top, s.px()], [0, 0], 'a list that fits does not move');
    assert.deepStrictEqual(s.taps, [], 'nor is the drag a tap');
});

test('tap or drag: under 12 px the row where the finger came down is tapped, once; 12 px or more never taps', () => {
    const r = rig();
    r.drag(300, [5, 6], 30, 0);
    assert.deepStrictEqual(r.taps, [{ x: 600, y: 300 }], '11 px: a tap where it came down');
    assert.strictEqual(r.pos(), 0);
    r.drag(300, [12], 30, 0);
    assert.strictEqual(r.taps.length, 1, '12 px: no tap');
    r.drag(300, [30, -30], 30, 0);
    assert.strictEqual(r.taps.length, 1, 'away and back to the same row: still no tap');
    // sideways too
    assert.strictEqual(r.lt.touch(1, 600, 300), true);
    r.lt.touch(2, 615, 300); r.lt.touch(3, 615, 300);
    assert.strictEqual(r.taps.length, 1, '15 px sideways: no tap');
    r.ck.pass(2000);
    assert.strictEqual(r.pos(), 0);
});

test('a flick glides on, slows down and stops on a row; a lift after resting does not glide', () => {
    const r = rig({ count: 200 });
    r.drag(450, [-20, -20, -20, -20, -20], 16, 0);         // 100 px at 1.25 px/ms, lifted while moving
    assert.strictEqual(r.taps.length, 0);
    const lifted = r.pos();
    r.ck.pass(100);
    const early = r.pos();
    assert.ok(early > lifted, 'it goes on after the lift: ' + lifted + ' -> ' + early);
    r.ck.pass(3000);
    const end = r.pos();
    assert.strictEqual(r.px(), 0, 'it stops on a row');
    assert.ok(end - lifted >= 140, 'a little further (two rows at least): ' + (end - lifted));
    assert.ok(end - lifted <= 600, 'but not far (under nine rows): ' + (end - lifted));
    assert.ok(early - lifted > (end - lifted) / 4, 'faster at first than later');
    assert.strictEqual(r.ck.pending(), 0, 'and then no timer is left');
    // the same, but the finger rests 200 ms before it lifts
    const s = rig({ count: 200 });
    s.drag(450, [-20, -20, -20, -20, -20], 16, 200);
    s.ck.pass(3000);
    assert.deepStrictEqual([s.cur.top, s.px()], [1, 0], '100 px: settles on the nearest row, no glide');
    // a flick down at the top: nothing to glide to
    const t = rig({ count: 200 });
    t.drag(200, [20, 20, 20, 20, 20], 16, 0);
    t.ck.pass(3000);
    assert.deepStrictEqual([t.cur.top, t.px()], [0, 0]);
    // a glide ends at the list's end, on its last rows
    const u = rig({ count: 12 });
    u.drag(450, [-40, -40, -40, -40, -40], 16, 0);
    u.ck.pass(3000);
    assert.deepStrictEqual([u.cur.top, u.px()], [6, 0], 'the end holds it');
});

test('a finger on a gliding list stops it, and that touch is no tap', () => {
    const r = rig({ count: 200 });
    r.drag(450, [-30, -30, -30, -30, -30], 16, 0);
    r.ck.pass(60);
    assert.strictEqual(r.lt.touch(1, 600, 300), true);
    const held = r.pos();
    r.ck.pass(500);
    assert.strictEqual(r.pos(), held, 'held where it was');
    r.lt.touch(3, 600, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual(r.taps, [], 'the touch that stopped it plays nothing');
    assert.strictEqual(r.px(), 0, 'and it settles on a row');
});

test('the selection after a drag: kept while visible, else the nearest visible row the knob may land on', () => {
    const r = rig({ sel: 4 });
    r.drag(400, [-70, -70], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual(r.cur, { sel: 4, top: 2 }, 'row 4 is still on screen: kept');
    r.drag(400, [-70, -70, -70, -70], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual(r.cur, { sel: 6, top: 6 }, 'scrolled away above: the first row shown');
    r.drag(150, [70, 70, 70], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual(r.cur, { sel: 6, top: 3 }, 'still on screen (now the last row shown): kept');
    r.drag(150, [70, 70], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual(r.cur, { sel: 6, top: 1 }, 'the last one shown');
    r.drag(150, [70], 100, 300);
    r.ck.pass(2000);
    assert.deepStrictEqual(r.cur, { sel: 5, top: 0 }, 'scrolled away below: the last row shown');
    // rows the knob passes over (tracks that cannot be played) are passed over here too
    const s = rig({ sel: 0, skip: (i) => i === 3 || i === 4 });
    s.drag(400, [-70, -70, -70], 100, 300);
    s.ck.pass(2000);
    assert.deepStrictEqual(s.cur, { sel: 5, top: 3 }, 'rows 3 and 4 cannot be played: row 5');
    // during the drag every step keeps the selection on screen (the model would move the list back to it otherwise)
    r.moves.forEach((c) => assert.ok(c.sel >= c.top && c.sel < c.top + 6, JSON.stringify(c)));
});

test('the controller during a glide stops it; the list going away ends the gesture without a tap', () => {
    const r = rig({ count: 200 });
    r.drag(450, [-30, -30, -30, -30, -30], 16, 0);
    r.ck.pass(50);
    r.cur = { sel: 20, top: 15 };                           // the knob moved the list meanwhile
    const n = r.moves.length;
    r.ck.pass(3000);
    assert.strictEqual(r.moves.length, n, 'the glide moved nothing after the knob');
    assert.strictEqual(r.lt.shift(), null, 'nor is a shift drawn');
    assert.strictEqual(r.ck.pending(), 0);
    // another screen while the finger is down
    const s = rig();
    assert.strictEqual(s.lt.touch(1, 600, 300), true);
    s.gone = true;
    assert.strictEqual(s.lt.touch(2, 600, 200), true, 'the rest of the gesture is still ours');
    assert.strictEqual(s.lt.touch(3, 600, 200), true);
    assert.deepStrictEqual([s.moves.length, s.taps.length], [0, 0]);
    // and another list (a new key) under the same finger
    const t = rig();
    t.lt.touch(1, 600, 300);
    t.key = 'other';
    t.lt.touch(2, 600, 200); t.lt.touch(3, 600, 300);
    assert.deepStrictEqual([t.moves.length, t.taps.length], [0, 0]);
    assert.strictEqual(t.lt.shift(), null);
});

test('a down outside the list, or on an empty one, is not taken; nothing after it either', () => {
    const r = rig();
    assert.strictEqual(r.lt.touch(1, 600, 60), false, 'over the list (the caption)');
    assert.strictEqual(r.lt.touch(2, 600, 300), false);
    assert.strictEqual(r.lt.touch(3, 600, 300), false);
    assert.strictEqual(r.lt.touch(1, 20, 300), false, 'left of it');
    assert.strictEqual(r.lt.touch(1, 600, 92 + 420), false, 'under its last row');
    const e = rig({ count: 0 });
    assert.strictEqual(e.lt.touch(1, 600, 300), false, 'no rows');
    const g = rig();
    g.gone = true;
    assert.strictEqual(g.lt.touch(1, 600, 300), false, 'no list on the screen');
});

test('one finger handler for the seek bar and the list: the first that takes the down gets the gesture', () => {
    const got = [];
    const bar = (p, x, y) => { got.push('bar' + p); return p === 1 ? y > 400 : true; };
    const list = (p, x, y) => { got.push('list' + p); return p === 1 ? y > 100 : true; };
    const fn = LT.firstTaker(bar, list);
    assert.strictEqual(fn(1, 0, 450), true);
    fn(2, 0, 200); fn(3, 0, 200);
    assert.deepStrictEqual(got, ['bar1', 'bar2', 'bar3'], 'the bar\'s gesture is the bar\'s only, wherever it goes');
    got.length = 0;
    assert.strictEqual(fn(1, 0, 200), true);
    fn(2, 0, 450); fn(3, 0, 450);
    assert.deepStrictEqual(got, ['bar1', 'list1', 'list2', 'list3']);
    got.length = 0;
    assert.strictEqual(fn(1, 0, 50), false, 'nobody: the kit has it');
    assert.strictEqual(fn(2, 0, 60), false);
    assert.strictEqual(fn(3, 0, 60), false);
    assert.deepStrictEqual(got, ['bar1', 'list1']);
});

test('paging: a list moved by the finger asks for more when its last rows shown near the loaded end, wherever the selection is', () => {
    const f = { key: 'k', source: { cmd: 'favorites', params: { kind: 'tracks' } }, items: new Array(50), total: 120, loading: false, error: null };
    assert.strictEqual(L.needMore(Object.assign({}, f, { sel: 37, top: 37 })), null, 'rows 37 to 42 shown: not yet');
    assert.deepStrictEqual(L.needMore(Object.assign({}, f, { sel: 38, top: 38 })), { key: 'k', cmd: 'favorites', params: { kind: 'tracks', offset: 50, limit: 50 } },
        'rows 38 to 43 shown: the last within six of the end (as the knob asks at row 44)');
    assert.strictEqual(L.needMore(Object.assign({}, f, { sel: 38, top: 38, loading: true })), null, 'not while a page is on its way');
});

/* ---------- the screen: rows drawn with the finger's shift ---------- */

const theme = themes.theme('m_tricolour');
const track = (i) => Object.assign({}, TRACK, { id: 1000 + i, title: 'Track ' + i, coverId: null });
const tracks = (n, from) => { const a = []; for (let i = from || 0; i < (from || 0) + n; i++) a.push(track(i)); return a; };
function listOf(n) {
    let s = M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) });
    s = M.reduce(s, { type: 'open-list', key: 'k', title: 'A list', kind: 'tracks', source: { cmd: 'playlist', params: { uuid: 'u' } } });
    return M.reduce(s, { type: 'list-loaded', key: 'k', offset: 0, total: n, items: tracks(n) });
}
function drawn(s, ui) {
    const cv = spyCanvas(), clips = [];
    cv.clip = (x, y, w, h) => { clips.push({ x: x, y: y, w: w, h: h }); return cv; };
    cv.noclip = () => { clips.push(null); return cv; };
    const info = S.draw(cv, theme, s, Object.assign({ now: 0 }, ui || {}));
    return { cv: cv, info: info, clips: clips };
}
const titleY = (cv, i) => { const t = cv.texts.filter((x) => x.s === 'Track ' + i)[0]; return t ? t.y : null; };

test('screen: info.list says where the list is; with a shift its rows are drawn that much higher, one more below, clipped', () => {
    const s = M.reduce(listOf(30), { type: 'cursor', sel: 3, top: 2 });
    const a = drawn(s);
    assert.deepStrictEqual(a.info.list, { key: 'k', x: 40, y: L.Y0, w: 1500, h: 6 * 70, rowH: 70, vis: 6, count: 30, top: 2, shift: 0 });
    assert.strictEqual(titleY(a.cv, 8), null, 'rows 2 to 7 drawn');
    const b = drawn(s, { listShift: { key: 'k', px: 30 } });
    assert.strictEqual(b.info.list.shift, 30);
    assert.strictEqual(titleY(b.cv, 2), titleY(a.cv, 2) - 30, 'row 2 is 30 px higher');
    assert.strictEqual(titleY(b.cv, 8), titleY(a.cv, 7) + 70 - 30, 'and row 8 shows under row 7');
    assert.deepStrictEqual(b.clips, [{ x: 0, y: L.Y0, w: 1600, h: 6 * 70 }, null], 'inside the rows\' place only');
    const hits = b.info.hits.filter((h) => h.row != null);
    hits.forEach((h) => assert.ok(h.y >= L.Y0 && h.y + h.h <= L.Y0 + 420 && h.h > 0, JSON.stringify(h)));
    assert.deepStrictEqual(hits.map((h) => h.row), [2, 3, 4, 5, 6, 7, 8]);
    assert.strictEqual(hits[0].h, 40, 'row 2 shows 40 px of its 70');
    b.cv.targets.forEach((t) => assert.ok(t.y >= L.Y0 - 1 || !/^row:/.test(t.key), 'the kit\'s targets too: ' + t.key));
    // a shift for another list, or none drawn when the list is at its end, changes nothing
    assert.deepStrictEqual(drawn(s, { listShift: { key: 'other', px: 30 } }).info.list.shift, 0);
    const end = M.reduce(listOf(30), { type: 'cursor', sel: 29, top: 24 });
    assert.strictEqual(drawn(end, { listShift: { key: 'k', px: 30 } }).info.list.shift, 0, 'no row below the last');
    assert.deepStrictEqual(drawn(end).clips, [], 'no shift: no clip');
});

test('screen: My music and search\'s results tell their place too (search, S3: 5 rows of 78 from 114, right of the keyboard); a shift moves the results', () => {
    const lib = M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) });
    const a = drawn(lib).info.list;
    assert.deepStrictEqual([a.key, a.y, a.vis, a.count], ['LIBRARY', L.Y0, 6, 6]);
    let s = M.reduce(lib, { type: 'open-search' });
    'tone'.split('').forEach((ch) => { s = M.reduce(s, { type: 'key', key: ch }); });
    s = M.reduce(s, { type: 'search-submit' });
    const f = M.top(s);
    s = M.reduce(s, { type: 'list-loaded', key: f.key, offset: 0, total: 9, items: tracks(9) });
    const b = drawn(s).info.list;
    assert.ok(b, 'search\'s results: ' + JSON.stringify(drawn(s).info.list));
    assert.deepStrictEqual([b.key, b.x, b.y, b.w, b.rowH, b.vis, b.count, b.h], [f.key, SV.COL.x, L.SEARCH_Y0, SV.COL.w, L.SEARCH_ROW_H, 5, 9, 390]);
    // the keyboard is not the list's: a finger there is a key's
    assert.ok(b.x > KB.X + KB.W, 'the results right of the keyboard');
    // a finger 30 px into the results: drawn 30 higher, one row more below, clipped to the results' place
    const c = drawn(s, { listShift: { key: f.key, px: 30 } });
    assert.strictEqual(c.info.list.shift, 30);
    assert.deepStrictEqual(c.clips, [{ x: SV.COL.x, y: L.SEARCH_Y0, w: 1600 - SV.COL.x, h: 390 }, null]);
    const rows = c.info.hits.filter((h) => h.row != null);
    assert.deepStrictEqual(rows.map((h) => h.row), [0, 1, 2, 3, 4, 5]);
    assert.strictEqual(rows[0].h, 48, 'row 0 shows 48 of its 78');
    rows.forEach((h) => assert.ok(h.y >= L.SEARCH_Y0 && h.y + h.h <= L.SEARCH_Y0 + 390, JSON.stringify(h)));
});

/* ---------- the app on the kit's display, as in the car (tests/lib/kit_display.js) ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function tmpSock() { return path.join(os.tmpdir(), 'cmocan-lt-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock'); }
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
async function start(o) {
    o = o || {};
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    if (o.player) svc.state.player = { state: 'playing', track: TRACK, position: 10, duration: 320, queueIndex: 0, queueLength: 3, quality: 'HIGH', error: null, skipped: [] };
    const total = o.total || 120;
    svc.answer = (r) => {
        if (r.cmd === 'favorites' || r.cmd === 'playlist') return { id: r.id, ok: true, total: total, items: tracks(Math.min(50, total - (r.offset || 0)), r.offset || 0) };
        return undefined;
    };
    const h = await kitApp({ socketPath: sock });
    h.svc = svc;
    h.s = () => h.app.state();
    h.done = async () => { h.close(); await svc.close(); };
    h.touch = (p, x, y) => h.disp.gpu.emit('touch', p, x, y);
    await waitFor(() => h.s().screen === 'LIBRARY' && (!o.player || (h.s().player && h.s().player.track)), 3000, 'LIBRARY');
    await h.frame();
    return h;
}
/** open favourite tracks (the first row of My music) with the controller; 50 of `total` loaded */
async function openTracks(h) {
    h.ccu({ press: true });
    await waitFor(() => h.s().screen === 'LIST' && M.top(h.s()).items.length === 50, 3000, 'the list');
    await h.frame();
}
/** a finger dragged slowly (step px, 20 by default, every 25 ms), resting before it lifts: no glide */
async function slowDrag(h, x, y0, y1, step) {
    h.touch(1, x, y0);
    const d = (y1 > y0 ? 1 : -1) * (step || 20);
    for (let y = y0 + d; d > 0 ? y <= y1 : y >= y1; y += d) { await sleep(25); h.touch(2, x, y); await h.frame(); }
    await sleep(200);
    h.touch(3, x, y1);
    await sleep(200);
    await h.frame();
}
const plays = (h) => h.svc.requests.filter((r) => r.cmd === 'play');
const where = (h) => JSON.stringify({ sel: M.top(h.s()).sel, top: M.top(h.s()).top });

test('kit: a finger dragged on a list scrolls it by the finger\'s distance and plays nothing', async () => {
    const h = await startOpen();
    try {
        await slowDrag(h, 600, 400, 120);                       // 280 px up: four rows
        assert.strictEqual(M.top(h.s()).top, 4, 'four rows further: ' + where(h));
        assert.strictEqual(h.app.info().list.shift, 0, 'on a row');
        assert.strictEqual(plays(h).length, 0, 'nothing played');
        assert.ok(h.logs.filter((l) => /^error/.test(l)).length === 0, h.logs.join('\n'));
    } finally { await h.done(); }
});

test('kit: a drag that starts and ends on one row plays nothing (the kit took it for a tap on that row)', async () => {
    const h = await startOpen();
    try {
        h.touch(1, 600, 100); await sleep(30); h.touch(2, 600, 130); await sleep(250); h.touch(3, 600, 130);   // 30 px inside row 0
        await sleep(400);
        assert.strictEqual(plays(h).length, 0, 'nothing played');
    } finally { await h.done(); }
});

test('kit: a tap on a row still plays that row, and selects it', async () => {
    const h = await startOpen();
    try {
        const row = h.app.info().hits.filter((x) => x.row === 2)[0];
        h.touch(1, 600, row.y + 30); h.touch(2, 605, row.y + 34); h.touch(3, 605, row.y + 34);
        await waitFor(() => plays(h).length === 1, 2000, 'the play');
        assert.strictEqual(plays(h)[0].index, 2, 'from row 2');
        assert.strictEqual(M.top(h.s()).sel, 2);
    } finally { await h.done(); }
});

test('kit: dragged near the end of what is loaded, the next page is asked for once, and the list goes on into it', async () => {
    const h = await startOpen();
    try {
        let n = 0;
        while (M.top(h.s()).top < 38 && n++ < 12) await slowDrag(h, 600, 500, 100, 40);   // 400 px a time
        await waitFor(() => M.top(h.s()).items.length === 100, 3000, 'the next page');
        const more = h.svc.requests.filter((r) => r.cmd === 'favorites' && r.offset === 50);
        assert.strictEqual(more.length, 1, 'asked once: ' + JSON.stringify(h.svc.requests.map((r) => r.cmd + ' ' + r.offset)));
        assert.ok(M.top(h.s()).sel < 44, 'asked for by the rows shown, not the selection: ' + M.top(h.s()).sel);
        await h.frame();
        for (let i = 0; i < 3; i++) await slowDrag(h, 600, 500, 100, 40);
        assert.ok(M.top(h.s()).top > 44, 'on past the old end: ' + M.top(h.s()).top);
    } finally { await h.done(); }
});

test('kit: after a drag the controller is on a row shown, and the knob goes on from there', async () => {
    const h = await startOpen();
    try {
        assert.strictEqual(M.top(h.s()).sel, 0);
        await slowDrag(h, 600, 450, 100);                       // 350 px: five rows
        const f = M.top(h.s());
        assert.deepStrictEqual([f.top, f.sel], [5, 5], 'the first row shown: ' + where(h));
        assert.strictEqual(h.disp.focusKey, 'tgt:row:5', 'the kit\'s focus is the app\'s');
        assert.strictEqual(h.app.info().focus.key, 'row:5', 'the one highlight drawn there');
        h.ccu({ knob: 1 });
        await h.frame();
        assert.deepStrictEqual([M.top(h.s()).sel, M.top(h.s()).top], [6, 5], 'one step on, the list stays');
    } finally { await h.done(); }
});

test('kit: the seek bar\'s drag is as before: the target follows the finger, one seek when it lifts', async () => {
    const h = await start({ player: true });
    try {
        h.app.act({ type: 'open-now-playing' });
        await h.frame();
        const b = h.app.info().hits.filter((x) => x.bar)[0];
        assert.ok(b, 'the bar is drawn');
        const y = b.y + b.h / 2, at = (f) => b.bar.x + b.bar.w * f;
        h.touch(1, at(0.5), y); await sleep(30);
        h.touch(2, at(0.25), y); await sleep(30);
        h.touch(2, at(0.75), y); await sleep(30);
        h.touch(3, at(0.75), y);
        await waitFor(() => h.svc.requests.some((r) => r.cmd === 'seek'), 2000, 'the seek');
        await sleep(600);
        const seeks = h.svc.requests.filter((r) => r.cmd === 'seek');
        assert.strictEqual(seeks.length, 1);
        assert.ok(Math.abs(seeks[0].position - 240) < 0.5, String(seeks[0].position));
    } finally { await h.done(); }
});

test('kit: search\'s results (S3) follow the finger too: a drag plays nothing, a tap on a result plays it once', async () => {
    const h = await start({ total: 120 });
    try {
        const prev = h.svc.answer;
        h.svc.answer = (r) => (r.cmd === 'search' ? { id: r.id, ok: true, total: 30, items: tracks(30) } : prev(r));
        h.app.act({ type: 'open-search' });
        'tone'.split('').forEach((ch) => h.app.act({ type: 'key', key: ch }));
        await waitFor(() => M.top(h.s()).kind === 'search' && M.top(h.s()).items.length === 30, 4000, 'the results');
        await h.frame();
        const l = h.app.info().list;
        assert.ok(l && l.x === SV.COL.x && l.rowH === L.SEARCH_ROW_H, 'the results are the list: ' + JSON.stringify(l));
        const x = l.x + l.w / 2;
        await slowDrag(h, x, 480, 168, 26);                     // 312 px up: four rows of 78
        assert.strictEqual(M.top(h.s()).top, 4, 'four rows further: ' + where(h));
        assert.strictEqual(plays(h).length, 0, 'a drag plays nothing');
        await h.frame();
        const row = h.app.info().hits.filter((t) => t.row === 6)[0];
        assert.ok(row, 'row 6 shown');
        h.touch(1, x, row.y + 30); h.touch(2, x + 4, row.y + 33); h.touch(3, x + 4, row.y + 33);
        await waitFor(() => plays(h).length === 1, 2000, 'the play');
        await sleep(400);
        assert.strictEqual(plays(h).length, 1, 'played once');
        assert.strictEqual(plays(h)[0].index, 6, 'from result 6');
        assert.strictEqual(M.top(h.s()).sel, 6);
        assert.strictEqual(M.top(h.s()).kind, 'search', 'the search page stays');
    } finally { await h.done(); }
});

async function startOpen() {
    const h = await start({ total: 120 });
    try { await openTracks(h); } catch (e) { await h.done(); throw e; }
    return h;
}

run();

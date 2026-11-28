'use strict';
/**
 * Q5 (phase 5): the button row on now playing (apps/cmocan_tidal/npbuttons.js), the scaffolding wave A fills:
 * favourite (F1), shuffle and repeat (F2), track radio (F6), lyrics (F5), queue (F3). Here: the six buttons in their
 * order with their states read from status, what a press sends (contract 5, through the app's request path), where
 * they are drawn (touch targets big enough for a car, side by side, between the progress line and the bar), where
 * the controller goes (bar -> buttons -> progress line -> tabs), and the views lyrics and queue open on now playing.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const P = require('./fakes/protocol');
const { defaultState, createFakeService, TRACK, VIDEO } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const PG = require('../apps/cmocan_tidal/pages');
const B = require('../apps/cmocan_tidal/npbuttons');

const theme = themes.theme('m_tricolour');
const IDS = ['favorite', 'shuffle', 'repeat', 'radio', 'lyrics', 'queue'];

function playing(extra, item) {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = Object.assign({ state: 'playing', track: item || TRACK, position: 42.5, duration: 320, queueIndex: 0, queueLength: 14, quality: 'HIGH', error: null, skipped: [] }, extra || {});
    return M.reduce(M.reduce(M.initial(), { type: 'status', state: st }), { type: 'open-now-playing' });
}
const ev = (s, e) => M.reduce(s, e);
const byId = (s) => { const o = {}; B.buttons(s).forEach((b) => { o[b.id] = b; }); return o; };
function drawn(s, ui) { const cv = spyCanvas(); const info = S.draw(cv, theme, s, Object.assign({ now: 0, position: 42.5, duration: 320 }, ui || {})); return { cv: cv, info: info }; }
const btnHits = (info) => info.hits.filter((h) => /^np-btn:/.test(h.key || ''));

/* ---------- the buttons and their states ---------- */
test('six buttons in this order: favourite, shuffle, repeat, radio, lyrics, queue (the controller\'s order, left to right)', () => {
    assert.deepStrictEqual(B.IDS, IDS);
    assert.deepStrictEqual(B.buttons(playing()).map((b) => b.id), IDS);
    B.buttons(playing()).forEach((b) => { assert.strictEqual(typeof b.label, 'string'); assert.ok(b.label.length > 0 && b.label.length <= 12, b.label); });
});

test('states come from status: favourite (true / false / null: not known), shuffle, repeat off / all / one; an old service has none: all off', () => {
    let b = byId(playing({ favorite: true, shuffle: true, repeat: 'one' }));
    assert.deepStrictEqual([b.favorite.on, b.shuffle.on, b.repeat.on, b.repeat.level, b.repeat.label], [true, true, true, 'one', 'Repeat one']);
    b = byId(playing({ favorite: false, shuffle: false, repeat: 'all' }));
    assert.deepStrictEqual([b.favorite.on, b.shuffle.on, b.repeat.on, b.repeat.level, b.repeat.label], [false, false, true, 'all', 'Repeat all']);
    b = byId(playing({}));
    assert.deepStrictEqual([b.favorite.on, b.favorite.known, b.shuffle.on, b.repeat.level, b.repeat.label], [false, false, false, 'off', 'Repeat']);
    assert.strictEqual(byId(playing({ favorite: null })).favorite.known, false);
    assert.strictEqual(byId(playing({ favorite: false })).favorite.known, true);
    // garbage from the service (rule R1): read as off
    b = byId(playing({ favorite: 'yes', shuffle: 1, repeat: 'twice' }));
    assert.deepStrictEqual([b.favorite.on, b.shuffle.on, b.repeat.level], [false, false, 'off']);
});

test('a video: favourite, shuffle, repeat and queue work; radio and lyrics are for tracks only (not enabled)', () => {
    const b = byId(playing({}, VIDEO));
    assert.deepStrictEqual(IDS.map((id) => b[id].enabled), [true, true, true, false, false, true]);
    assert.deepStrictEqual(IDS.map((id) => byId(playing())[id].enabled), [true, true, true, true, true, true]);
});

test('nothing playing: no buttons', () => {
    assert.deepStrictEqual(B.buttons(ev(M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }), { type: 'open-now-playing' })), []);
});

/* ---------- what a press does ---------- */
const cmds = (acts) => acts.filter((a) => a.type === 'command');
test('favourite: a press sends favorite {kind, itemId, on: not what it is}; a valid contract-5 request', () => {
    const on = B.press(playing({ favorite: false }), 'favorite');
    // F1: the heart changes at once (favorite-set), the answer comes back to the model (then: favorite-done)
    assert.deepStrictEqual(cmds(on), [{ type: 'command', cmd: 'favorite', params: { kind: 'track', itemId: TRACK.id, on: true }, then: 'favorite-done' }]);
    assert.deepStrictEqual(cmds(B.press(playing({ favorite: true }), 'favorite'))[0].params.on, false);
    assert.deepStrictEqual(cmds(B.press(playing({}), 'favorite'))[0].params.on, true, 'not known: add');
    assert.deepStrictEqual(cmds(B.press(playing({}, VIDEO), 'favorite'))[0].params, { kind: 'video', itemId: VIDEO.id, on: true });
});

test('shuffle toggles, repeat steps off -> all -> one -> off: both through mode', () => {
    assert.deepStrictEqual(B.press(playing({ shuffle: false, repeat: 'off' }), 'shuffle'), [{ type: 'command', cmd: 'mode', params: { shuffle: true } }]);
    assert.deepStrictEqual(B.press(playing({ shuffle: true, repeat: 'off' }), 'shuffle')[0].params, { shuffle: false });
    assert.deepStrictEqual(['off', 'all', 'one'].map((r) => B.press(playing({ shuffle: false, repeat: r }), 'repeat')[0].params.repeat), ['all', 'one', 'off']);
    assert.deepStrictEqual(B.press(playing({}), 'repeat')[0].params, { repeat: 'all' }, 'an old service: from off');
});

test('radio sends radio {trackId} (F6: as the radio act, tests/app_radio.test.js); lyrics and queue open (and close) their view on now playing; a button not enabled does nothing', () => {
    assert.deepStrictEqual(B.press(playing(), 'radio'), [{ type: 'radio', trackId: TRACK.id, title: TRACK.title, track: TRACK }]);
    assert.deepStrictEqual(B.press(playing(), 'lyrics'), [{ type: 'np-view', view: 'lyrics' }]);
    assert.deepStrictEqual(B.press(playing(), 'queue'), [{ type: 'np-view', view: 'queue' }]);
    const open = ev(playing(), { type: 'np-view', view: 'lyrics' });
    assert.strictEqual(byId(open).lyrics.on, true, 'the open view\'s button is lit');
    assert.deepStrictEqual(B.press(open, 'lyrics'), [{ type: 'np-view', view: null }], 'pressed again: closed');
    assert.deepStrictEqual(B.press(open, 'queue'), [{ type: 'np-view', view: 'queue' }], 'the other one: switched');
    assert.deepStrictEqual(B.press(playing({}, VIDEO), 'radio'), []);
    assert.deepStrictEqual(B.press(playing({}, VIDEO), 'lyrics'), []);
    assert.deepStrictEqual(B.press(playing(), 'nonsense'), []);
});

test('every command a button sends is a valid contract-5 request', () => {
    const states = [playing({ favorite: true, shuffle: true, repeat: 'one' }), playing({}), playing({}, VIDEO)];
    states.forEach((s) => IDS.forEach((id) => cmds(B.press(s, id)).forEach((a, i) =>
        assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1 + i, cmd: a.cmd }, a.params)), [], id + ' ' + JSON.stringify(a)))));
});

/* ---------- the model: the view, the focus ---------- */
test('model: np-view opens lyrics or queue on now playing, null closes it; push left closes the view first; leaving now playing closes it', () => {
    let s = playing();
    assert.strictEqual(s.npView, null);
    s = ev(s, { type: 'np-view', view: 'queue' });
    assert.strictEqual(s.npView, 'queue');
    assert.strictEqual(ev(s, { type: 'np-view', view: 'nonsense' }), s, 'an unknown view is ignored');
    const back = ev(s, { type: 'back' });
    assert.deepStrictEqual([back.screen, back.npView], ['NOW_PLAYING', null], 'back closes the view, the screen stays');
    const left = ev(ev(s, { type: 'show-library' }), { type: 'open-now-playing' });
    assert.strictEqual(left.npView, null, 'coming back: the track\'s page');
    const lib = M.reduce(M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }), { type: 'np-view', view: 'lyrics' });
    assert.strictEqual(lib.npView, null, 'only on now playing');
});

test('model: focus {area: buttons, btn} is where the controller is on the row; only on now playing with a track on', () => {
    const s = ev(playing(), { type: 'focus', area: 'buttons', btn: 3 });
    assert.deepStrictEqual([M.area(s), s.focus.btn], ['buttons', 3]);
    assert.strictEqual(ev(s, { type: 'focus', btn: 6 }), s, 'past the row');
    assert.strictEqual(PG.pageKey(s), 'np-btn:radio');
    assert.deepStrictEqual(PG.kitPlace(s), { k: 'tgt:np-btn:radio' }, 'the kit\'s focus on the button\'s target');
    const idle = ev(s, { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) });
    assert.strictEqual(M.area(idle), 'bar', 'nothing on: no row');
});

/* ---------- the controller ---------- */
const at = (s, e, info) => N.input(s, info || null, e).reduce((x, a) => (a.type === 'focus' ? M.reduce(x, a) : x), s);
test('controller: bar -> up: the row (on the button last used, first: favourite) -> up: the progress line -> up: the tabs; and back down the same way', () => {
    let s = playing();
    assert.strictEqual(PG.area(s), 'bar', 'arrives on PAUSE');
    s = at(s, { tilt: 'N' });
    assert.deepStrictEqual([PG.area(s), s.focus.btn], ['buttons', 0]);
    s = at(s, { tilt: 'N' });
    assert.strictEqual(PG.area(s), 'progress');
    s = at(s, { tilt: 'N' });
    assert.strictEqual(PG.area(s), 'tabs');
    s = at(s, { tilt: 'S' });
    assert.strictEqual(PG.area(s), 'progress');
    s = at(s, { tilt: 'S' });
    assert.strictEqual(PG.area(s), 'buttons');
    s = at(s, { tilt: 'S' });
    assert.strictEqual(PG.area(s), 'bar');
    // remembered
    s = at(at(at(s, { tilt: 'N' }), { knob: 2 }), { tilt: 'S' });
    assert.strictEqual(at(s, { tilt: 'N' }).focus.btn, 2);
});

test('controller on the row: the knob goes along it (stops at the ends, steps over a button not enabled), press presses, left is back', () => {
    const s = ev(playing(), { type: 'focus', area: 'buttons', btn: 0 });
    assert.deepStrictEqual(N.input(s, null, { press: true }), [{ type: 'np-button', id: 'favorite' }]);
    assert.deepStrictEqual(N.input(s, null, { knob: 1 }), [{ type: 'focus', area: 'buttons', btn: 1 }]);
    assert.deepStrictEqual(N.input(s, null, { knob: -1 }), [], 'the left end');
    assert.deepStrictEqual(N.input(ev(s, { type: 'focus', btn: 5 }), null, { knob: 3 }), [], 'the right end');
    const v = ev(playing({}, VIDEO), { type: 'focus', area: 'buttons', btn: 2 });
    assert.deepStrictEqual(N.input(v, null, { knob: 1 }), [{ type: 'focus', area: 'buttons', btn: 5 }], 'radio and lyrics stepped over');
    assert.deepStrictEqual(N.input(s, null, { tilt: 'W' }), [{ type: 'back' }]);
    const unseekable = ev(playing({ duration: null }, Object.assign({}, TRACK, { duration: 0 })), { type: 'focus', area: 'buttons', btn: 0 });
    assert.deepStrictEqual(N.input(unseekable, null, { tilt: 'N' }), [{ type: 'focus', area: 'tabs', tab: 1 }], 'no progress line: the tabs');
});

test('controller over a video\'s picture (the frame has no row): bar up goes to the progress line as before', () => {
    const s = playing({}, VIDEO);
    assert.deepStrictEqual(N.input(s, { hits: [], video: { x: 0, y: 0, w: 10, h: 10 } }, { tilt: 'N' }), [{ type: 'focus', area: 'progress' }]);
    const p = ev(s, { type: 'focus', area: 'progress' });
    assert.deepStrictEqual(N.input(p, { hits: [], video: { x: 0, y: 0, w: 10, h: 10 } }, { tilt: 'S' }), [{ type: 'focus', area: 'bar' }]);
});

/* ---------- the drawing ---------- */
test('drawn: six targets side by side between the progress line and the bar, each at least 150 x 80 (175 x 93 px on the screen), no gaps', () => {
    const { info } = drawn(playing());
    const h = btnHits(info);
    assert.deepStrictEqual(h.map((x) => x.key), IDS.map((id) => 'np-btn:' + id));
    h.forEach((x, i) => {
        assert.ok(x.w >= 150 && x.h >= 80, x.key + ' ' + x.w + 'x' + x.h);
        assert.deepStrictEqual(x.act, { type: 'np-button', id: IDS[i] });
        if (i) assert.strictEqual(x.x, h[i - 1].x + h[i - 1].w, 'touching the one before');
        assert.strictEqual(x.y, h[0].y);
    });
    const bar = info.hits.filter((x) => x.key === 'np-bar')[0];
    assert.ok(bar.y + bar.h <= h[0].y, 'under the progress line\'s finger area');
    assert.ok(h[0].y + h[0].h <= S.H, 'on the page, above the bar');
    assert.deepStrictEqual(B.ROW, { x: h[0].x, y: h[0].y, w: h[5].x + h[5].w - h[0].x, h: h[0].h, slot: h[0].w });
});

test('drawn: the labels say the state (Repeat all / Repeat one), the focused button has the one highlight, nothing on the row otherwise', () => {
    let d = drawn(playing({ repeat: 'one', shuffle: true }));
    ['Favourite', 'Shuffle', 'Repeat one', 'Radio', 'Lyrics', 'Queue'].forEach((l) => assert.ok(d.cv.has(l), l + ' in ' + d.cv.all()));
    assert.strictEqual(d.info.focus, null, 'the controller is on the bar');
    d = drawn(ev(playing(), { type: 'focus', area: 'buttons', btn: 4 }));
    assert.strictEqual(d.info.focus.key, 'np-btn:lyrics');
    const t = btnHits(d.info)[4];
    assert.ok(d.info.focus.x >= t.x && d.info.focus.x + d.info.focus.w <= t.x + t.w, 'the highlight inside its target');
});

test('drawn: no row with nothing playing, nor over a video\'s picture', () => {
    const idle = M.reduce(M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) }), { type: 'open-now-playing' });
    assert.strictEqual(btnHits(drawn(idle).info).length, 0);
    const v = playing({ video: { file: '/dev/shm/mgu-video-cmocan-tidal', width: 1280, height: 720 } }, VIDEO);
    assert.strictEqual(btnHits(drawn(v, { video: { w: 1280, h: 720, overlay: true, draw() {} } }).info).length, 0);
});

test('drawn: an open view (lyrics, queue) takes the place of the title and progress line; the row and its lit button stay', () => {
    ['lyrics', 'queue'].forEach((v) => {
        const d = drawn(ev(playing(), { type: 'np-view', view: v }));
        assert.strictEqual(btnHits(d.info).length, 6, v);
        assert.ok(!d.info.hits.some((x) => x.key === 'np-bar'), v + ': no progress line under the view');
        assert.ok(d.cv.has(v === 'lyrics' ? 'Lyrics' : 'Queue'), v);
        assert.ok(d.info.npView && d.info.npView.view === v && d.info.npView.box.y + d.info.npView.box.h <= B.ROW.y, v + ': the view\'s box, above the row');
    });
});

/* ---------- end to end: the app, the kit, the fake service ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
async function start() {
    const { kitApp } = require('./lib/kit_display');
    const sock = path.join(os.tmpdir(), 'cmocan-npb-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    h.svc = svc;
    h.s = () => h.app.state();
    h.done = async () => { h.close(); await svc.close(); };
    await waitFor(() => h.s().screen === 'LIBRARY', 3000, 'the library');
    // the fake plays (contract 5 behaviour: play fills its queue and status)
    h.app.act({ type: 'play', tracks: [TRACK.id, 17927865], index: 0, queue: { key: 'k', title: 'Favourite tracks', tracks: [TRACK] } });
    await waitFor(() => h.s().player && h.s().player.track && h.s().player.track.id === TRACK.id, 3000, 'playing');
    h.app.act({ type: 'open-now-playing' });
    await h.frame();
    return h;
}
const sent = (h, cmd) => h.svc.requests.filter((r) => r.cmd === cmd);

test('end to end: a tap on the heart sends favorite to the service; status comes back and the heart is lit', async () => {
    const h = await start();
    try {
        const t = h.app.info().hits.filter((x) => x.key === 'np-btn:favorite')[0];
        assert.ok(t, 'the heart is on the page');
        h.app.input({ tap: { x: t.x + t.w / 2, y: t.y + t.h / 2 } });
        await waitFor(() => sent(h, 'favorite').length === 1, 2000, 'favorite sent');
        assert.deepStrictEqual(sent(h, 'favorite')[0], { id: sent(h, 'favorite')[0].id, cmd: 'favorite', kind: 'track', itemId: TRACK.id, on: true });
        await waitFor(() => h.s().player.favorite === true, 3000, 'status: favourite');
        assert.strictEqual(byId(h.s()).favorite.on, true);
    } finally { await h.done(); }
});

test('end to end: the controller up from PAUSE onto the row, along to shuffle and repeat, presses: mode is sent and status follows', async () => {
    const h = await start();
    try {
        h.ccu({ tilt: 'N' });
        await h.frame();
        assert.strictEqual(h.app.info().focus.key, 'np-btn:favorite');
        h.ccu({ knob: 1 }); h.ccu({ press: true });
        await waitFor(() => h.s().player.shuffle === true, 3000, 'shuffle on');
        h.ccu({ knob: 1 }); h.ccu({ press: true });
        await waitFor(() => h.s().player.repeat === 'all', 3000, 'repeat all');
        assert.deepStrictEqual(sent(h, 'mode').map((r) => [r.shuffle, r.repeat]), [[true, undefined], [undefined, 'all']]);
        await h.frame();
        assert.strictEqual(h.disp.focusKey, 'tgt:np-btn:repeat', 'the kit\'s focus is on the button');
    } finally { await h.done(); }
});

test('end to end: radio replaces the queue (the fake\'s radio), lyrics opens its view and push left closes it', async () => {
    const h = await start();
    try {
        h.app.act({ type: 'np-button', id: 'radio' });
        await waitFor(() => sent(h, 'radio').length === 1 && h.s().player.queueLength === 4, 3000, 'the radio playing');
        assert.strictEqual(sent(h, 'radio')[0].trackId, TRACK.id);
        h.app.act({ type: 'np-button', id: 'lyrics' });
        assert.strictEqual(h.s().npView, 'lyrics');
        await h.frame();
        assert.ok(h.app.info().npView, 'drawn');
        h.ccu({ tilt: 'W' });
        assert.deepStrictEqual([h.s().screen, h.s().npView], ['NOW_PLAYING', null]);
    } finally { await h.done(); }
});

run();

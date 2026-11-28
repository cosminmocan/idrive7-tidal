'use strict';
/**
 * F1 (phase 5): the heart on now playing (apps/cmocan_tidal/npbuttons.js, model.js, tidal.js). It shows
 * status.player.favorite; a press sends favorite {kind, itemId, on: not what it is} and lights (or darkens) the heart
 * at once (optimistic: a status still showing the old state meanwhile does not flip it back); an error answer puts it
 * back as it was with a short note ("Can't change favourites" when TIDAL refuses it: the QR login may not be
 * allowed to write); a service before contract 5 (bad-request) puts it back with no note. The Favourite tracks or
 * Videos list open in the library is loaded again when it is shown next.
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
const B = require('../apps/cmocan_tidal/npbuttons');

const theme = themes.theme('m_tricolour');
const NOTE = 'Can\'t change favourites';

function stateWith(extra, item) {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = Object.assign({ state: 'playing', track: item || TRACK, position: 42.5, duration: 320, queueIndex: 0, queueLength: 14, quality: 'HIGH', error: null, skipped: [] }, extra || {});
    return st;
}
const playing = (extra, item) => M.reduce(M.reduce(M.initial(), { type: 'status', state: stateWith(extra, item) }), { type: 'open-now-playing' });
const ev = (s, e) => M.reduce(s, e);
const status = (s, extra, item) => ev(s, { type: 'status', state: stateWith(extra, item) });
const heart = (s) => B.buttons(s).filter((b) => b.id === 'favorite')[0];
/** what a press on the heart does in the model (the acts that are model events), and the command it sends */
function press(s) {
    const acts = B.press(s, 'favorite');
    const cmd = acts.filter((a) => a.type === 'command')[0];
    return { s: acts.filter((a) => a.type !== 'command').reduce(ev, s), cmd: cmd };
}
const done = (s, cmd, answer) => ev(s, { type: cmd.then, cmd: cmd.cmd, params: cmd.params, answer: answer });

/* ---------- the button and the press ---------- */
test('the heart shows status: filled and on for a favourite, plain for not, plain and "not known" for null', () => {
    assert.deepStrictEqual([heart(playing({ favorite: true })).on, heart(playing({ favorite: true })).icon], [true, 'heartFilled']);
    assert.deepStrictEqual([heart(playing({ favorite: false })).on, heart(playing({ favorite: false })).icon, heart(playing({ favorite: false })).known], [false, 'heart', true]);
    assert.deepStrictEqual([heart(playing({ favorite: null })).on, heart(playing({})).known], [false, false]);
});

test('a press sends favorite {kind, itemId, on: not what it is} (a valid contract-5 request), with its answer back to the model', () => {
    const a = press(playing({ favorite: false })).cmd;
    assert.deepStrictEqual([a.cmd, a.params], ['favorite', { kind: 'track', itemId: TRACK.id, on: true }]);
    assert.strictEqual(a.then, 'favorite-done');
    assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: a.cmd }, a.params)), []);
    assert.deepStrictEqual(press(playing({ favorite: true })).cmd.params.on, false);
    assert.deepStrictEqual(press(playing({}, VIDEO)).cmd.params, { kind: 'video', itemId: VIDEO.id, on: true });
});

test('optimistic: the press lights the heart at once; a status still showing the old state meanwhile keeps it lit', () => {
    const p = press(playing({ favorite: false }));
    assert.strictEqual(heart(p.s).on, true, 'lit at once');
    const mid = status(p.s, { favorite: false });
    assert.strictEqual(heart(mid).on, true, 'the old status does not flip it back while the answer is on its way');
    const off = press(playing({ favorite: true }));
    assert.strictEqual(heart(off.s).on, false, 'and darkened at once');
});

test('the answer ok: the heart is what the answer says; from then on status rules again', () => {
    const p = press(playing({ favorite: false }));
    let s = done(p.s, p.cmd, { id: 9, ok: true, favorite: true });
    assert.strictEqual(heart(s).on, true);
    assert.strictEqual(s.message, null, 'no note');
    s = status(s, { favorite: false });
    assert.strictEqual(heart(s).on, false, 'a later change (on the phone) shows');
});

test('refused (not-available): the heart goes back as it was, with the short note "Can\'t change favourites"; the screen stays', () => {
    const p = press(playing({ favorite: false }));
    const s = done(p.s, p.cmd, { id: 9, ok: false, error: 'not-available', message: '403 from users/<id>/favorites/tracks' });
    assert.strictEqual(heart(s).on, false, 'reverted');
    assert.strictEqual(s.message, NOTE);
    assert.strictEqual(s.screen, 'NOW_PLAYING');
    assert.strictEqual(heart(status(s, { favorite: false })).on, false, 'and status rules again');
    const q = press(playing({ favorite: true }));
    assert.strictEqual(heart(done(q.s, q.cmd, { id: 9, ok: false, error: 'not-available' })).on, true, 'a favourite stays one');
});

test('other errors: put back too, a short note, the screen stays (no internet, TIDAL, busy, not found, no answer); an old service (bad-request): no note', () => {
    const cases = { 'offline': 'No internet', 'tidal-error': NOTE, 'not-found': NOTE, 'rate-limited': 'Busy, try again shortly', 'timeout': 'The service did not answer' };
    Object.keys(cases).forEach((code) => {
        const p = press(playing({ favorite: false }));
        const s = done(p.s, p.cmd, { id: 9, ok: false, error: code });
        assert.deepStrictEqual([heart(s).on, s.message, s.screen], [false, cases[code], 'NOW_PLAYING'], code);
    });
    const p = press(playing({ favorite: false }));
    const s = done(p.s, p.cmd, { id: 9, ok: false, error: 'bad-request' });
    assert.deepStrictEqual([heart(s).on, s.message], [false, null], 'an old service: nothing said');
});

test('the item changed before the answer came: the new item\'s heart is its own (nothing kept over, nothing put back on it)', () => {
    const p = press(playing({ favorite: false }));
    const other = Object.assign({}, TRACK, { id: 5, title: 'Five' });
    let s = status(p.s, { favorite: false }, other);
    assert.strictEqual(heart(s).on, false, 'the next track: not lit by the press');
    s = done(s, p.cmd, { id: 9, ok: false, error: 'not-available' });
    assert.strictEqual(heart(s).on, false);
    assert.strictEqual(s.message, NOTE, 'still told');
    const q = press(playing({ favorite: true }));
    const t = done(status(q.s, { favorite: true }, other), q.cmd, { id: 9, ok: false, error: 'not-available' });
    assert.strictEqual(heart(t).on, true, 'the other item\'s heart is not put back to the first one\'s');
});

/* ---------- the favourites lists ---------- */
function withList(kind, items) {
    let s = M.reduce(M.initial(), { type: 'status', state: stateWith({ favorite: false }) });
    s = ev(s, { type: 'open-list', key: 'fav-' + kind, title: 'Favourite ' + kind, kind: 'tracks', source: { cmd: 'favorites', params: { kind: kind } } });
    s = ev(s, { type: 'list-loaded', key: 'fav-' + kind, offset: 0, total: items.length, items: items });
    s = ev(s, { type: 'cursor', sel: items.length - 1, top: 0 });
    return ev(s, { type: 'open-now-playing' });
}
test('after a change the Favourite tracks list open in the library is loaded again (its rows kept meanwhile); the albums and other lists are left alone', () => {
    const items = [TRACK, Object.assign({}, TRACK, { id: 2 }), Object.assign({}, TRACK, { id: 3 })];
    const p = press(withList('tracks', items));
    let s = done(p.s, p.cmd, { id: 9, ok: true, favorite: true });
    const f = M.top(s);
    assert.deepStrictEqual([f.loading, f.total, f.items.length], [true, null, 3], 'to be loaded again, its rows still there');
    // loaded again with one fewer row: the cursor stays on the list
    s = ev(ev(s, { type: 'show-library' }), { type: 'list-loaded', key: 'fav-tracks', offset: 0, total: 2, items: items.slice(0, 2) });
    assert.deepStrictEqual([M.top(s).items.length, M.top(s).sel, M.top(s).loading], [2, 1, false]);
    const v = press(withList('videos', [VIDEO]));
    assert.strictEqual(M.top(done(v.s, v.cmd, { id: 9, ok: true, favorite: true })).loading, false, 'a track changed: the Videos list stays');
    const a = press(playing({ favorite: false }, VIDEO));
    const vs = done(Object.assign({}, a.s, { stack: withList('videos', [VIDEO]).stack }), a.cmd, { id: 9, ok: true, favorite: true });
    assert.strictEqual(M.top(vs).loading, true, 'a video changed: the Videos list is loaded again');
    const failed = done(p.s, p.cmd, { id: 9, ok: false, error: 'not-available' });
    assert.strictEqual(M.top(failed).loading, false, 'nothing changed: nothing loaded again');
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
    const sock = path.join(os.tmpdir(), 'cmocan-f1-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    h.svc = svc;
    h.s = () => h.app.state();
    h.done = async () => { h.close(); await svc.close(); };
    await waitFor(() => h.s().screen === 'LIBRARY', 3000, 'the library');
    return h;
}
async function nowPlaying(h) {
    h.app.act({ type: 'play', tracks: [TRACK.id, 17927865], index: 0, queue: { key: 'k', title: 'Favourite tracks', tracks: [TRACK] } });
    await waitFor(() => h.s().player && h.s().player.track && h.s().player.track.id === TRACK.id && h.s().player.favorite === false, 3000, 'playing');
    h.app.act({ type: 'open-now-playing' });
    await h.frame();
}
const sent = (h, cmd) => h.svc.requests.filter((r) => r.cmd === cmd);
const tapHeart = (h) => { const t = h.app.info().hits.filter((x) => x.key === 'np-btn:favorite')[0]; h.app.input({ tap: { x: t.x + t.w / 2, y: t.y + t.h / 2 } }); };

test('end to end: a tap on the heart lights it at once and sends favorite; the service\'s answer and status keep it lit; again: off', async () => {
    const h = await start();
    try {
        await nowPlaying(h);
        tapHeart(h);
        assert.strictEqual(heart(h.s()).on, true, 'lit before any answer');
        await waitFor(() => sent(h, 'favorite').length === 1 && h.s().player.favorite === true && !h.s().favPending, 3000, 'the answer');
        assert.deepStrictEqual(sent(h, 'favorite')[0], { id: sent(h, 'favorite')[0].id, cmd: 'favorite', kind: 'track', itemId: TRACK.id, on: true });
        await h.frame();
        tapHeart(h);
        assert.strictEqual(heart(h.s()).on, false);
        await waitFor(() => sent(h, 'favorite').length === 2 && h.svc.favorites['track:' + TRACK.id] === undefined, 3000, 'off');
        assert.strictEqual(sent(h, 'favorite')[1].on, false);
    } finally { await h.done(); }
});

test('end to end: TIDAL refuses (not-available): lit at once, then back as it was with "Can\'t change favourites" on the screen for a short while', async () => {
    const h = await start();
    try {
        h.svc.answer = (r) => (r.cmd === 'favorite' ? { id: r.id, ok: false, error: 'not-available', message: '403 from users/<id>/favorites/tracks' } : undefined);
        await nowPlaying(h);
        tapHeart(h);
        assert.strictEqual(heart(h.s()).on, true, 'optimistic');
        await waitFor(() => h.s().message === NOTE, 3000, 'the note');
        assert.strictEqual(heart(h.s()).on, false, 'reverted');
        assert.strictEqual(h.s().screen, 'NOW_PLAYING');
        await h.frame();
        const cv = spyCanvas();
        S.draw(cv, theme, h.s(), { now: 1, toastUntil: 2, position: 1, duration: 320 });
        assert.ok(cv.has(NOTE), 'drawn: ' + cv.all());
    } finally { await h.done(); }
});

test('end to end: the Favourite tracks list is asked for again when shown after a change on now playing', async () => {
    const h = await start();
    try {
        h.app.act({ type: 'open-list', key: 'fav-tracks', title: 'Favourite tracks', kind: 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } });
        await waitFor(() => sent(h, 'favorites').length === 1 && M.top(h.s()).total === 1, 3000, 'the list');
        await nowPlaying(h);
        tapHeart(h);
        await waitFor(() => !h.s().favPending && h.s().player.favorite === true, 3000, 'the answer');
        assert.strictEqual(sent(h, 'favorites').length, 1, 'not while it is not shown');
        h.app.act({ type: 'show-library' });
        await waitFor(() => sent(h, 'favorites').length === 2 && M.top(h.s()).loading === false, 3000, 'asked again');
        assert.deepStrictEqual([sent(h, 'favorites')[1].kind, sent(h, 'favorites')[1].offset], ['tracks', 0]);
    } finally { await h.done(); }
});

run();

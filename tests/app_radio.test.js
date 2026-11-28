'use strict';
/**
 * F6 (phase 5): track radio in the app. The Radio button on now playing (npbuttons.js; not enabled for a video) sends
 * `radio {trackId}` (contract 5) through the app's request path; once the service says ok, the queue the app shows
 * (now playing's caption and its next track) is the radio: "Radio: <the track's title>", its items from the service's
 * `queue` (only the track itself when the service has no `queue`). No radio for the track: "No radio for this track",
 * the queue and the track as they were. A list's track row has the same radio act (listview.js radioActs), for a row
 * options mechanism to offer.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const P = require('./fakes/protocol');
const { defaultState, createFakeService, TRACK, VIDEO, RADIO } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const L = require('../apps/cmocan_tidal/listview');
const B = require('../apps/cmocan_tidal/npbuttons');

const theme = themes.theme('m_tricolour');
function playing(extra, item) {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = Object.assign({ state: 'playing', track: item || TRACK, position: 42.5, duration: 320, queueIndex: 0, queueLength: 14, quality: 'HIGH', error: null, skipped: [] }, extra || {});
    return M.reduce(M.reduce(M.initial(), { type: 'status', state: st }), { type: 'open-now-playing' });
}
const radioBtn = (s) => B.buttons(s).filter((b) => b.id === 'radio')[0];
const RADIO_ACT = { type: 'radio', trackId: TRACK.id, title: TRACK.title, track: TRACK };

/* ---------- the button ---------- */
test('app button sends the radio act for the track on (its id and title); disabled for video: no act', () => {
    assert.deepStrictEqual(B.press(playing(), 'radio'), [RADIO_ACT]);
    assert.strictEqual(radioBtn(playing()).enabled, true);
    assert.strictEqual(radioBtn(playing({}, VIDEO)).enabled, false);
    assert.deepStrictEqual(B.press(playing({}, VIDEO), 'radio'), []);
});

test('the radio act\'s request is a valid contract-5 request', () => {
    const a = B.press(playing(), 'radio')[0];
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'radio', trackId: a.trackId }), []);
});

/* ---------- a list's track row ---------- */
function listOf(items) {
    let s = M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) });
    s = M.reduce(s, { type: 'open-list', key: 'fav-tracks', title: 'Favourite tracks', kind: 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } });
    return M.reduce(s, { type: 'list-loaded', key: 'fav-tracks', offset: 0, total: items.length, items: items });
}
test('row action: a track row has the radio act; a video row, a track that cannot be played, an album row have none', () => {
    const off = Object.assign({}, RADIO[0], { streamReady: false });
    const s = listOf([TRACK, VIDEO, off]);
    assert.deepStrictEqual(L.radioActs(s, 0), [RADIO_ACT]);
    assert.deepStrictEqual(L.radioActs(s, 1), []);
    assert.deepStrictEqual(L.radioActs(s, 2), []);
    assert.deepStrictEqual(L.radioActs(s, 7), []);
    let a = M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) });
    a = M.reduce(a, { type: 'open-list', key: 'fav-albums', title: 'Favourite albums', kind: 'albums', source: { cmd: 'favorites', params: { kind: 'albums' } } });
    a = M.reduce(a, { type: 'list-loaded', key: 'fav-albums', offset: 0, total: 1, items: [{ id: 1, title: 'A', artists: [], coverId: null, numberOfTracks: 3 }] });
    assert.deepStrictEqual(L.radioActs(a, 0), []);
});

/* ---------- the model ---------- */
test('model: a radio the service has not (not-available) says "No radio for this track"; the track is not marked as not playable', () => {
    const s = M.reduce(playing(), { type: 'error', code: 'not-available', cmd: 'radio' });
    assert.strictEqual(s.message, 'No radio for this track');
    assert.strictEqual(s.screen, 'NOW_PLAYING');
    assert.ok(!s.unavailable || !s.unavailable[TRACK.id]);
    // any other not-available is as before
    assert.strictEqual(M.reduce(playing(), { type: 'error', code: 'not-available', cmd: 'play' }).message, 'This track cannot be played here');
});

test('model: the radio played: now playing\'s caption says "Radio: <title>" and its next track is the radio\'s second', () => {
    const items = [TRACK].concat(RADIO);
    let s = playing({ queueIndex: 0, queueLength: items.length });
    s = M.reduce(s, { type: 'played', queue: { key: 'radio:' + TRACK.id, title: 'Radio: ' + TRACK.title, tracks: items } });
    const cv = spyCanvas();
    S.draw(cv, theme, s, { now: 0, position: 42.5, duration: 320 });
    assert.ok(cv.has('Radio: One More Time'), 'the caption');
    assert.ok(cv.has(RADIO[0].title), 'the next track');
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
    const sock = path.join(os.tmpdir(), 'cmocan-f6-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } });
    h.svc = svc;
    h.s = () => h.app.state();
    h.done = async () => { h.close(); await svc.close(); };
    await waitFor(() => h.s().screen === 'LIBRARY', 3000, 'the library');
    h.app.act({ type: 'play', tracks: [TRACK.id, 17927899], index: 0, queue: { key: 'k', title: 'Favourite tracks', tracks: [TRACK] } });
    await waitFor(() => h.s().player && h.s().player.track && h.s().player.track.id === TRACK.id, 3000, 'playing');
    h.app.act({ type: 'open-now-playing' });
    await h.frame();
    return h;
}
const sent = (h, cmd) => h.svc.requests.filter((r) => r.cmd === cmd);

test('end to end: a tap on Radio sends radio {trackId}; the queue shown is the radio ("Radio: One More Time", its items from queue)', async () => {
    const h = await start();
    try {
        const t = h.app.info().hits.filter((x) => x.key === 'np-btn:radio')[0];
        assert.ok(t, 'the Radio button is on the page');
        h.app.input({ tap: { x: t.x + t.w / 2, y: t.y + t.h / 2 } });
        await waitFor(() => h.s().queue && h.s().queue.title === 'Radio: One More Time', 3000, 'the radio\'s queue');
        assert.deepStrictEqual(sent(h, 'radio').map((r) => r.trackId), [TRACK.id]);
        assert.strictEqual(sent(h, 'queue').length, 1);
        assert.deepStrictEqual(h.s().queue.tracks.map((x) => x.id), [TRACK.id].concat(RADIO.map((x) => x.id)));
        await waitFor(() => h.s().player.queueLength === 1 + RADIO.length, 3000, 'status: the radio');
        await h.frame();
        assert.strictEqual(h.s().screen, 'NOW_PLAYING', 'the screen stays');
    } finally { await h.done(); }
});

test('end to end: a service without queue (bad-request): the radio\'s queue holds the track itself; no message', async () => {
    const h = await start();
    try {
        h.svc.answer = (r) => (r.cmd === 'queue' ? { id: r.id, ok: false, error: 'bad-request' } : undefined);
        h.app.act({ type: 'np-button', id: 'radio' });
        await waitFor(() => h.s().queue && h.s().queue.key === 'radio:' + TRACK.id, 3000, 'the radio\'s queue');
        assert.deepStrictEqual(h.s().queue.tracks.map((x) => x.id), [TRACK.id]);
        assert.strictEqual(h.s().queue.title, 'Radio: One More Time');
        assert.strictEqual(h.s().message, null);
    } finally { await h.done(); }
});

test('end to end: not-available keeps the queue: "No radio for this track", the list it played from stays the queue', async () => {
    const h = await start();
    try {
        h.svc.answer = (r) => (r.cmd === 'radio' ? { id: r.id, ok: false, error: 'not-available', message: '404 from tracks/' + r.trackId + '/radio' } : undefined);
        h.app.act({ type: 'np-button', id: 'radio' });
        await waitFor(() => h.s().message === 'No radio for this track', 3000, 'the message');
        assert.deepStrictEqual([h.s().queue.key, h.s().queue.title], ['k', 'Favourite tracks']);
        assert.strictEqual(sent(h, 'queue').length, 0);
        assert.strictEqual(h.s().player.track.id, TRACK.id);
    } finally { await h.done(); }
});

test('end to end: an old service answers radio with bad-request: nothing changes, no message', async () => {
    const h = await start();
    try {
        h.svc.answer = (r) => (r.cmd === 'radio' ? { id: r.id, ok: false, error: 'bad-request' } : undefined);
        h.app.act({ type: 'np-button', id: 'radio' });
        await waitFor(() => sent(h, 'radio').length === 1, 3000, 'radio sent');
        await sleep(300);
        assert.deepStrictEqual([h.s().queue.key, h.s().message || null], ['k', null]);
    } finally { await h.done(); }
});

run();

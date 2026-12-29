'use strict';
/**
 * D7: the car's speed. It comes from the kit's parked.js (Vehicle2.statusCarSpeed2, moving above 3 km/h; a quiet
 * signal keeps the last reading; no speed at all = parked) and reaches the model as `driving`.
 * Rule R9 (typing a search only while parked) was lifted by the owner on 2026-11-28 (task S3): search and its
 * keyboard work while the car moves, as lists, play, pause and skip always did. The speed still decides a video's
 * picture (the setting "Picture only while parked", tests/app_video.test.js).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const parkedKit = require('../kit/runtime/parked');
const { defaultState, TRACK } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');

const theme = themes.theme('m_tricolour');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** kit/parked.js on a fake ctx.signals: feed(kmh) is a speed notification, feedRaw(v) a raw one */
function speedSource() {
    let h = null;
    const ctx = { signals: { watch: (iface, inst, handlers) => { if (iface === 'de.bmw.infotainment.vehicle.Vehicle2') h = handlers; return Promise.resolve({ available: true }); } } };
    const parked = parkedKit.watch(ctx, { info() {} });
    return {
        parked,
        feed: (kmh) => h.statusCarSpeed2({ speedVehicleCentreOfGravity: Math.round(kmh / 0.015625) }),
        feedRaw: (v) => h.statusCarSpeed2(v),
    };
}
const loggedIn = () => M.reduce(M.initial(), { type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }) });
const at = (s, moving) => M.reduce(s, { type: 'driving', moving: moving });
function drawn(s) { const cv = spyCanvas(); const info = S.draw(cv, theme, s, { now: 0 }); return { cv, info }; }
const key = (info, k) => info.hits.filter((h) => h.act && h.act.type === 'key' && h.act.key === k)[0];
function typeWord(s, word) {
    for (const ch of word) {
        const h = key(drawn(s).info, ch);
        assert.ok(h, 'a key for ' + ch);
        N.input(s, drawn(s).info, { tap: { x: h.x + 2, y: h.y + 2 } }).forEach((a) => { s = M.reduce(s, a); });
    }
    return s;
}

test('app.json asks for the car\'s speed as kit/parked.js needs it', () => {
    const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8'));
    assert.strictEqual(spec.signals['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2, 'rs');
});

test('at 0 km/h search opens with the keyboard; typing works', () => {
    const src = speedSource();
    src.feed(0);
    assert.strictEqual(src.parked.moving(), false);
    let s = M.reduce(at(loggedIn(), src.parked.moving()), { type: 'open-search' });
    assert.strictEqual(s.screen, 'LIST');
    assert.strictEqual(M.top(s).kind, 'search');
    assert.strictEqual(s.search.zone, 'keys');
    const d = drawn(s);
    assert.ok(key(d.info, 'q') && key(d.info, 'm') && key(d.info, '7') && key(d.info, ' ') && key(d.info, 'DEL'), 'letters, digits, space, delete');
    s = typeWord(s, 'daft');
    s = M.reduce(s, { type: 'key', key: ' ' });
    s = typeWord(s, 'punk');
    assert.strictEqual(s.search.query, 'daft punk');
    s = M.reduce(s, { type: 'key', key: 'DEL' });
    assert.strictEqual(s.search.query, 'daft pun');
});

test('at 10 km/h search opens and types as when parked; a car that starts to move closes nothing (R9 lifted, 2026-11-28)', () => {
    const src = speedSource();
    src.feed(10);
    assert.strictEqual(src.parked.moving(), true);
    let s = M.reduce(at(loggedIn(), src.parked.moving()), { type: 'open-search' });
    assert.strictEqual(s.screen, 'LIST', 'opened');
    assert.strictEqual(s.message, null, 'no "only while parked"');
    assert.strictEqual(s.search.zone, 'keys');
    assert.ok(key(drawn(s).info, 'q'), 'the keyboard is drawn and takes a finger');
    s = typeWord(s, 'ab');
    assert.strictEqual(s.search.query, 'ab');
    let p = M.reduce(M.reduce(loggedIn(), { type: 'open-search' }), { type: 'key', key: 'a' });
    p = at(p, true);
    assert.deepStrictEqual([p.moving, p.search.zone, p.search.query, p.message], [true, 'keys', 'a', null]);
    assert.strictEqual(M.reduce(p, { type: 'key', key: 'b' }).search.query, 'ab', 'typing goes on');
    assert.ok(!drawn(p).cv.has(/parked/i), drawn(p).cv.all());
});

test('the speed signal going quiet after driving still counts as moving; invalid readings change nothing', async () => {
    const src = speedSource();
    src.feed(50);
    await sleep(50);
    assert.strictEqual(src.parked.moving(), true, 'quiet after driving: moving');
    src.feedRaw({ speedVehicleCentreOfGravity: 65535 });
    assert.strictEqual(src.parked.moving(), true, 'an invalid reading keeps the last one');
    src.feedRaw(null); src.feedRaw({}); src.feedRaw('x');
    assert.strictEqual(src.parked.moving(), true);
    src.feed(2);
    assert.strictEqual(src.parked.moving(), false, 'at or under 3 km/h: parked');
    src.feed(3.5);
    assert.strictEqual(src.parked.moving(), true, 'above 3 km/h: moving');
});

test('no speed signal at all counts as parked (rule R9)', () => {
    const src = speedSource();
    assert.strictEqual(src.parked.moving(), false);
    assert.strictEqual(src.parked.speed(), null);
    const s = M.reduce(at(loggedIn(), src.parked.moving()), { type: 'open-search' });
    assert.strictEqual(s.search.zone, 'keys');
});

test('while moving, lists, play, pause and home stay available', () => {
    let s = at(loggedIn(), true);
    s = M.reduce(s, { type: 'open-list', key: 'k', title: 'T', kind: 'tracks', source: { cmd: 'mixes' } });
    s = M.reduce(s, { type: 'list-loaded', key: 'k', offset: 0, total: 2, items: [TRACK, Object.assign({}, TRACK, { id: 2 })] });
    const moved = N.input(s, null, { knob: 1 });
    assert.strictEqual(moved[0].type, 'cursor');
    s = M.reduce(s, moved[0]);
    assert.deepStrictEqual(N.input(s, null, { press: true }).map((a) => [a.type, a.tracks, a.index]), [['play', [TRACK.id, 2], 1]]);
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = { state: 'playing', track: TRACK, position: 1, duration: 320, queueIndex: 0, queueLength: 2, quality: 'HIGH', error: null };
    let np = M.reduce(M.reduce(at(loggedIn(), true), { type: 'status', state: st }), { type: 'open-now-playing' });
    assert.deepStrictEqual(N.input(np, null, { press: true }), [{ type: 'bar', id: 'BTN_PLAY' }], 'U1: the bar\'s PAUSE');
    np = M.reduce(np, N.input(np, null, { knob: 1 })[0]);
    assert.deepStrictEqual(N.input(np, null, { press: true }), [{ type: 'bar', id: 'BTN_LIBRARY' }]);
});

test('search results stay usable while moving, and so do the keys', () => {
    let s = M.reduce(loggedIn(), { type: 'open-search' });
    s = M.reduce(M.reduce(M.reduce(s, { type: 'key', key: 'a' }), { type: 'key', key: 'b' }), { type: 'search-submit' });
    s = M.reduce(s, { type: 'list-loaded', key: M.top(s).key, offset: 0, total: 1, items: [TRACK] });
    s = at(s, true);
    const d = drawn(s);
    assert.ok(d.cv.has('One More Time'), d.cv.all());
    assert.strictEqual(d.info.hits.filter((h) => h.act && h.act.type === 'key').length, 39, 'the keys take a finger');
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'E' }), [{ type: 'search-zone', zone: 'results' }], 'pushed right: the results');
    s = M.reduce(s, { type: 'search-zone', zone: 'results' });
    assert.deepStrictEqual(N.input(s, d.info, { press: true }).map((a) => [a.type, a.tracks, a.index]), [['play', [TRACK.id], 0]], 'a result plays');
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'W' }), [{ type: 'search-zone', zone: 'keys' }], 'pushed left: the keys, moving or not');
});

run();

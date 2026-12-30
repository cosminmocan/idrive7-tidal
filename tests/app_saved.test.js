'use strict';
/**
 * Contract 8 (C1) in the app: "Available offline" in My music and on the "No internet" page, which works with no internet;
 * the mark on a track that is kept; the setting "Keep songs" sent as prefs {keepSongs}, as "Even volume" is. Against the fake
 * service, and the model alone.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const parkedKit = require('../kit/runtime/parked');
const { createFakeService } = require('./fakes/fake_service');
const P = require('./fakes/protocol');
const decodeJpeg = require('../apps/cmocan_tidal/jpeg');
const { createApp } = require('../apps/cmocan_tidal/tidal');

const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + (what || fn.toString()));
}

function fakeCtx(o) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-data-'));
    const handlers = {}, loops = {}, frames = [], logs = [], setL = [];
    const values = {};
    SPEC.settings.forEach((x) => { values[x.key] = x.default; });
    Object.assign(values, (o && o.sets) || {});
    const ctx = {
        dataDir, handlers, loops, frames, logs, values,
        log: { info() {}, debug() {}, warn(m) { logs.push('warn ' + m); }, error(m, e) { logs.push('error ' + m + (e ? ' ' + (e.stack || e) : '')); } },
        ui: { onClick: (n, fn) => { handlers[n] = fn; }, image: (n, cv) => { frames.push(cv); return Promise.resolve(); }, isVisible: () => true, onVisible() {}, close() {} },
        settings: { get: (k) => values[k], onChange: (fn) => setL.push(fn), set(k, v) { values[k] = v; setL.forEach((f) => f(k, v)); } },
        theme: () => themes.theme('m_tricolour'),
        canvas: (w, h) => spyCanvas(w, h),
        loop: (name, fps, fn) => { loops[name] = fn; return { stop() {}, kick() {} }; },
        signals: {
            watch: () => Promise.resolve({ available: true }),
            proxy: () => Promise.reject(new Error('no SOME/IP in the test')), call: () => Promise.reject(new Error('none')),
            on: () => Promise.reject(new Error('none')), onAvailable: () => {},
        },
        controller: { grab() {}, onInput(fn) { ctx.ccu = fn; } },
        onTap(fn) { ctx.tap = fn; },
    };
    return ctx;
}
function start(sock, o) {
    const ctx = fakeCtx(o);
    const app = createApp(ctx, { socketPath: sock, pollMs: 100, parked: parkedKit.watch(ctx, ctx.log), setImage() {}, decodeJpeg: decodeJpeg });
    return { ctx, app };
}
function tmpSock() { return path.join(os.tmpdir(), 'cmocan-even-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock'); }
const noErrors = (ctx) => assert.deepStrictEqual(ctx.logs.filter((l) => /^error/.test(l)), []);
const sentKeep = (svc) => svc.requests.filter((r) => r.cmd === 'prefs' && r.keepSongs !== undefined).map((r) => r.keepSongs);
const M = require('../apps/cmocan_tidal/model');
const L = require('../apps/cmocan_tidal/listview');
const N = require('../apps/cmocan_tidal/nav');
const S = require('../apps/cmocan_tidal/screens');
const { defaultState } = require('./fakes/fake_service');

const status = (x) => ({ type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }, x) });
const drawn = (s) => { const cv = spyCanvas(1920, 720); S.draw(cv, themes.theme('m_tricolour'), s, {}); return cv; };
const press = (s) => N.input(s, null, { press: true }).reduce((n, e) => M.reduce(n, e), s);

test('no internet: "Available offline" opens from that page and stays open; back leads to My music; online again nothing changes', () => {
    let s = M.reduce(M.reduce(M.initial(), status()), status({ online: false }));
    assert.strictEqual(s.screen, 'OFFLINE');
    s = N.input(s, null, { knob: 1 }).reduce((n, e) => M.reduce(n, e), s);
    s = press(s);
    assert.deepStrictEqual([s.screen, M.top(s).source], ['LIST', { cmd: 'saved', params: {} }]);
    s = M.reduce(s, { type: 'list-loaded', key: 'saved', offset: 0, total: 1, items: [{ id: 5, title: 'Kept', artists: [], album: null, coverId: null, duration: 60, streamReady: true, explicit: false, saved: true }] });
    s = M.reduce(s, status({ online: false }));
    assert.strictEqual(s.screen, 'LIST', 'the next status leaves it open');
    assert.deepStrictEqual(L.rows(s).map((r) => [r.label, r.saved]), [['Kept', true]]);
    assert.strictEqual(L.rowActs(s, 0)[0].type, 'play');
    const b = N.input(s, null, { tilt: 'W' }).reduce((n, e) => M.reduce(n, e), s);
    assert.strictEqual(M.reduce(b, status({ online: false })).screen, 'LIBRARY');
    assert.strictEqual(M.reduce(s, status()).screen, 'LIST');
});

test('the list empty: what it is for and how songs come to it; a service from before: that it needs an update', () => {
    const open = M.reduce(M.reduce(M.initial(), status()), L.SAVED);
    const e = drawn(M.reduce(open, { type: 'list-loaded', key: 'saved', offset: 0, total: 0, items: [] }));
    assert.ok(e.has('No songs are kept in the car yet.') && e.has(/"Keep songs" on in Settings/), e.all());
    const old = drawn(M.reduce(open, { type: 'list-failed', key: 'saved', code: 'bad-request' }));
    assert.ok(old.has(M.OLD_SERVICE_TEXT), old.all());
});

test('app: "Keep songs", off by default, is sent once at start when the service has another, and when it is changed; never to a service without it', async () => {
    const spec = SPEC.settings.filter((x) => x.key === 'keepSongs')[0];
    assert.deepStrictEqual([spec.type, spec.default], ['bool', false]);
    for (const has of [true, false]) {
        const sock = tmpSock();
        const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in', prefs: Object.assign({ quality: 'HIGH' }, has ? { keepSongs: false } : {}) } });
        const { ctx, app } = start(sock, { sets: { keepSongs: true } });
        try {
            await waitFor(() => app.state().screen === 'LIBRARY', 3000, 'LIBRARY');
            await sleep(400);
            assert.deepStrictEqual(sentKeep(svc), has ? [true] : []);
            ctx.settings.set('keepSongs', false);
            await sleep(200);
            assert.deepStrictEqual(sentKeep(svc), has ? [true, false] : []);
            svc.requests.forEach((r) => assert.deepStrictEqual(P.validateRequest(r), []));
            noErrors(ctx);
        } finally { app.stop(); await svc.close(); }
    }
});

run();

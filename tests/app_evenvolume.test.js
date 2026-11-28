'use strict';
/**
 * F4 (phase 5): the app's "Even volume" setting (app.json `normalize`, a bool, off by default). Sent to the service as
 * prefs {normalize} as "Video size" is sent as prefs {videoHeight}: once at start when it differs from the service's
 * status.prefs.normalize, and whenever it is changed; never to a service without even volume (no prefs.normalize,
 * a service before contract 5). Against the fake service.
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
const sentNormalize = (svc) => svc.requests.filter((r) => r.cmd === 'prefs' && r.normalize !== undefined);

test('app.json: the setting "Even volume" (normalize), a bool, off by default', () => {
    const s = SPEC.settings.filter((x) => x.key === 'normalize')[0];
    assert.ok(s, 'the setting');
    assert.deepStrictEqual([s.type, s.default, s.label], ['bool', false, 'Even volume']);
});

test('app: "Even volume" ticked is sent as prefs {normalize: true} once at start when the service has it off; unticked: {normalize: false}', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const { ctx, app } = start(sock, { sets: { normalize: true } });
    try {
        await waitFor(() => sentNormalize(svc).length > 0, 3000, 'prefs normalize');
        await sleep(400);
        assert.deepStrictEqual(sentNormalize(svc).map((r) => r.normalize), [true], 'once, a boolean');
        sentNormalize(svc).forEach((r) => assert.deepStrictEqual(P.validateRequest(r), []));
        assert.strictEqual(svc.state.prefs.normalize, true, 'the service has it now');
        ctx.settings.set('normalize', false);
        await waitFor(() => sentNormalize(svc).length === 2, 3000, 'the change');
        assert.strictEqual(sentNormalize(svc).pop().normalize, false);
        noErrors(ctx);
    } finally { app.stop(); await svc.close(); }
});

test('app: the default (off) equals the service\'s: nothing sent; a service without even volume (no prefs.normalize): nothing sent, ticked or changed', async () => {
    for (const c of [{ prefs: { quality: 'HIGH', videoHeight: 720, normalize: false }, sets: {} }, { prefs: { quality: 'HIGH', videoHeight: 720 }, sets: { normalize: true } }]) {
        const sock = tmpSock();
        const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in', prefs: c.prefs } });
        const { ctx, app } = start(sock, { sets: c.sets });
        try {
            await waitFor(() => app.state().screen === 'LIBRARY', 3000, 'LIBRARY');
            await sleep(500);
            if (c.prefs.normalize === undefined) { ctx.settings.set('normalize', false); ctx.settings.set('normalize', true); await sleep(300); }
            assert.deepStrictEqual(sentNormalize(svc), [], JSON.stringify(c));
            noErrors(ctx);
        } finally { app.stop(); await svc.close(); }
    }
});

run();

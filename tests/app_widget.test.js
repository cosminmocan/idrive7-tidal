'use strict';
/**
 * The home screen's widget (apps/cmocan_tidal/widget.js): what each size shows, how often the HMI is given something,
 * the safe area, app.json's startWidget, and the hook in tidal.js. The HMI itself is only in the car.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const { Canvas } = require('../kit/runtime/canvas');
const { createFakeService, TRACK } = require('./fakes/fake_service');
const themes = require('../kit/runtime/themes');
const parkedKit = require('../kit/runtime/parked');
const I = require('../apps/cmocan_tidal/i18n');
const W = require('../apps/cmocan_tidal/widget');

const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8')).startWidget;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const player = (o) => Object.assign({ state: 'playing', track: TRACK, position: 40, duration: 320 }, o);
const SMALL = { spawnId: 1, big: false, visible: true }, BIG = { spawnId: 2, big: true, visible: true };

/** ctx.widget as the kit's: the cells set, the loop's function, the change listeners */
function fakeWidget() {
    const w = { sets: [], change: null, fps: 0, draw: null, set: (id, k, v, t) => { w.sets.push([id, k, v, t]); return Promise.resolve(); },
        onChange: (fn) => { w.change = fn; }, onTap() {}, loop: (fps, fn) => { w.fps = fps; w.draw = fn; }, instances: () => [SMALL, BIG], active: () => true };
    return w;
}
function made(o) {
    const w = fakeWidget(), x = { p: player(), at: { pos: 40, dur: 320 }, t: 1000, asked: [] };
    W.createWidget(Object.assign({ widget: w, spec: SPEC, Canvas: Canvas, player: () => x.p, where: () => x.at, now: () => x.t,
        request: (cmd, p) => { x.asked.push([cmd, p.coverId]); return Promise.resolve({ ok: true, data: '/9j/4AAQ' }); },
        decode: () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(200) }) }, o));
    return { w: w, x: x };
}

test('infoOf: the item that plays or is paused; nothing, stopped, an error: null; no duration: no bar', () => {
    assert.deepStrictEqual(W.infoOf(player(), { pos: 80, dur: 320 }), { title: 'One More Time', artist: 'Daft Punk', coverId: TRACK.coverId, note: '', fill: 0.25 });
    assert.strictEqual(W.infoOf(player({ state: 'paused' }), { pos: 80, dur: 320 }).note, 'Paused');
    assert.strictEqual(W.infoOf(player(), { pos: 80, dur: null }).fill, null);
    assert.strictEqual(W.infoOf(player(), { pos: 900, dur: 320 }).fill, 1);
    [null, player({ state: 'idle' }), player({ state: 'error' }), player({ track: null })].forEach((p) => assert.strictEqual(W.infoOf(p, null), null));
});

test('the small widget: its text lines and bar; the big one\'s cells empty', () => {
    const i = W.infoOf(player({ state: 'paused' }), { pos: 160, dur: 320 });
    assert.deepStrictEqual(W.cells(i, true), { Title: ['One More Time', 'Text'], TextRecordings: ['Daft Punk', 'Text'], TextCam: ['Paused', 'Text'], ProgressbarVisible: [true, 'Bool'], Progress: [0.5, 'Float'] });
    assert.deepStrictEqual(W.cells(null, true), { Title: ['TIDAL', 'Text'], TextRecordings: ['Nothing is playing', 'Text'], TextCam: ['', 'Text'], ProgressbarVisible: [false, 'Bool'], Progress: [0, 'Float'] });
    const big = W.cells(i, false);
    assert.deepStrictEqual(Object.keys(big).map((k) => big[k][0]), ['', '', '', false, 0]);
});

test('the big widget: cover, title, artist, bar, all inside the safe area; in the app\'s language', () => {
    const spy = [];
    function Spy(w, h) { const cv = spyCanvas(w, h); cv.drawImage = (d, sw, sh, x, y, dw, dh) => { cv.rects.push({ x: x, y: y, w: dw, h: dh }); return cv; }; spy.push(cv); return cv; }
    const long = W.infoOf(player({ state: 'paused', track: Object.assign({}, TRACK, { title: 'A very long title that goes on and on and on', artists: ['An artist with a long name', 'Another'] }) }), { pos: 320, dur: 320 });
    const cover = { w: 2, h: 2, d: new Uint8Array(16) };
    [[long, cover], [long, null], [null, null]].forEach((c) => W.render(c[0], c[1], Spy, SPEC));
    const x0 = 384 * SPEC.safe[0], y0 = 256 * SPEC.safe[1];
    spy.forEach((cv) => {
        cv.rects.forEach((r) => assert.ok(r.x >= x0 && r.x + r.w <= 384 - x0 && r.y >= y0 && r.y + r.h <= 256 - y0, JSON.stringify(r)));
        cv.texts.forEach((t) => assert.ok(t.x >= x0 && t.x + t.s.length * t.size * 0.5 <= 384 - x0 + 1 && t.y - t.size * 0.8 >= y0 - 1 && t.y <= 256 - y0, JSON.stringify(t)));
    });
    assert.ok(spy[0].has(/^A very long.*\.\.\.$/) && spy[0].has('Paused') && spy[2].has('Nothing is playing'));
    I.setHmiLanguage('DEUTSCH');
    try { W.render(null, null, Spy, SPEC); } finally { I.setHmiLanguage('ENGLISCH_UK'); }
    assert.ok(spy[3].has('Es läuft nichts'));
});

test('a picture and the cells are sent only when something changed, all again after a minute or a change of the widget', async () => {
    const { w, x } = made();
    assert.strictEqual(w.fps, 1);
    assert.ok(w.draw(BIG) instanceof Canvas);
    await sleep(20);
    assert.deepStrictEqual(x.asked, [['cover', TRACK.coverId]]);
    assert.ok(w.draw(BIG), 'the cover came');
    assert.strictEqual(w.draw(BIG), null);
    x.at = { pos: 41, dur: 320 };
    assert.strictEqual(w.draw(BIG), null, 'the bar did not move a step');
    x.at = { pos: 60, dur: 320 };
    assert.ok(w.draw(BIG), 'the bar moved');
    x.t += W.REFRESH_MS;
    assert.ok(w.draw(BIG), 'a picture the HMI may have lost');
    const n = w.sets.length;
    w.draw(BIG);
    assert.strictEqual(w.sets.length, n);
    assert.strictEqual(w.draw(SMALL), null, 'no picture for the small one');
    assert.deepStrictEqual(w.sets.slice(n).map((s) => s[1]), ['Title', 'TextRecordings', 'TextCam', 'ProgressbarVisible', 'Progress']);
    x.p = player({ state: 'paused' });
    const m = w.sets.length;
    w.draw(SMALL);
    assert.deepStrictEqual(w.sets.slice(m), [[1, 'TextCam', 'Paused', 'Text']]);
    w.change('resized');
    assert.ok(w.draw(BIG), 'resized: again');
    w.draw(SMALL);
    assert.strictEqual(w.sets.length, m + 11);
});

test('no widget, a stub without methods, no canvas: nothing happens; the app ended: nothing is drawn', () => {
    [{ widget: null }, { widget: {} }, { Canvas: null }].forEach((o) => {
        const c = W.createWidget(Object.assign({ widget: fakeWidget(), spec: SPEC, Canvas: Canvas, player: () => null, where: () => null }, o));
        assert.strictEqual(c.draw(BIG), null);
    });
    const { w } = made({ stopped: () => true });
    assert.strictEqual(w.draw(BIG), null);
    assert.strictEqual(w.sets.length, 0);
});

test('app.json: the layout, cells and size of BMW\'s Drive Recorder widget', () => {
    assert.deepStrictEqual([SPEC.name, SPEC.layout, SPEC.image, SPEC.size], ['TIDAL', 'LT_Table_OnlineApps_DriveRecorderWidget', 'BackgroundImage1', [384, 256]]);
    assert.deepStrictEqual([SPEC.cells.ErrorInfo, SPEC.cells.background], [[false, 'Bool'], [true, 'Bool']]);
});

test('in the app: a placed widget shows what the service plays, with the app never opened', async () => {
    const sock = path.join(os.tmpdir(), 'cmocan-wg-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in', player: Object.assign(player(), { queueIndex: 0, queueLength: 1, quality: 'HIGH', error: null }) } });
    const w = fakeWidget(), log = { info() {}, warn() {}, error() {}, debug() {} };
    const ctx = { spec: { startWidget: SPEC }, config: {}, settings: { get: () => undefined }, theme: () => themes.get('m'), log: log, ui: { onClick() {}, onCcu() {} }, onTap() {},
        loop: () => ({ stop() {}, kick() {} }), app: { on() {} }, signals: { watch: () => Promise.resolve({ error: 'preview' }), proxy: () => Promise.reject(new Error('preview')) },
        input: { keyboard: () => Promise.resolve(null) }, canvas: (a, b) => spyCanvas(a, b), widget: w };
    const app = require('../apps/cmocan_tidal/tidal').createApp(ctx, { socketPath: sock, pollMs: 50, Canvas: Canvas, parked: parkedKit.watch(ctx, log), setImage() {}, decodeJpeg: () => ({ width: 1, height: 1, data: new Uint8Array(4) }) });
    try {
        for (let i = 0; i < 100 && !(app.state().player && app.state().player.track); i++) await sleep(30);
        assert.ok(w.draw(BIG) instanceof Canvas);
        w.draw(SMALL);
        assert.ok(w.sets.some((s) => s[0] === 1 && s[1] === 'Title' && s[2] === 'One More Time'), JSON.stringify(w.sets));
    } finally { app.stop(); await svc.close(); }
});

run();

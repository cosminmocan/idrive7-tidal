'use strict';
/**
 * V2 (phase 4): the video view. The owner, after watching video in the car: (a) "when video is playing the buttons
 * should disappear until touched again"; (b) "video scaling (best fit, fill screen (aspect ratio fill, not stretch),
 * zoom)".
 *
 * (a) While a video's picture shows and plays, everything else (the kit's header with the tabs, its bar, the title
 *     and the seek bar) goes after 4 s and the picture has the whole screen; a touch or a controller step brings it
 *     back, and that first touch or step does nothing else; it stays while paused, loading or seeking.
 * (b) Best fit (all of the picture, bars), Fill (the screen filled, aspect kept, the overflow cut), Zoom (half way
 *     between the two scales); a button on the overlay steps through them, the choice is the app's setting
 *     "videoScale" (the kit keeps settings across restarts). The cut is the renderer's: op 19 with a rect larger
 *     than the surface (tests/render_video.test.js shows mgu-render doing it).
 *
 * Here: video.js (the rects, the controls' state machine), screens.js and nav.js (the overlay, its button), the app
 * against the fake service, and the app on the kit's own display as in the car (tests/lib/kit_display.js).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const { kitApp } = require('./lib/kit_display');
const G = require('./lib/staged_gpu');
const themes = require('../kit/runtime/themes');
const { createFakeService, defaultState, VIDEO } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const P = require('../apps/cmocan_tidal/pages');
const V = require('../apps/cmocan_tidal/video');
const decodeJpeg = require('../apps/cmocan_tidal/jpeg');
const { createApp } = require('../apps/cmocan_tidal/tidal');

const theme = themes.theme('m_tricolour');
const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8'));
const FILE = '/dev/shm/mgu-video-cmocan-tidal';
const PICTURE = { file: FILE, width: 1280, height: 720 };
const SCREEN = { x: 0, y: 0, w: 1920, h: 720 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + (what || fn.toString()));
}
const r1 = (v) => Math.round(v * 10) / 10 + 0;      // (+ 0: never -0)
const round = (r) => ({ x: r1(r.x), y: r1(r.y), w: r1(r.w), h: r1(r.h) });
const playing = (o) => Object.assign({ state: 'playing', track: VIDEO, position: 30, duration: 175, queueIndex: 0, queueLength: 2, quality: 'HIGH', error: null, skipped: [], video: PICTURE }, o || {});
function tmpSock() { return path.join(os.tmpdir(), 'cmocan-view-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock'); }

/* ================= (b) the rects ================= */

test('the three modes, in the order the button steps through them: Best fit, Fill, Zoom, and round again; anything else counts as Best fit', () => {
    assert.deepStrictEqual(V.MODES, ['fit', 'fill', 'zoom']);
    assert.deepStrictEqual(V.MODES.map((m) => V.MODE_LABELS[m]), ['Best fit', 'Fill', 'Zoom']);
    assert.deepStrictEqual(['fit', 'fill', 'zoom'].map(V.nextMode), ['fill', 'zoom', 'fit']);
    [undefined, null, '', 'stretch', 5, {}, 'FILL'].forEach((v) => { assert.strictEqual(V.mode(v), 'fit', String(v)); assert.strictEqual(V.nextMode(v), 'fill', String(v)); });
    assert.strictEqual(V.mode('zoom'), 'zoom');
});

// the picture's rect on the 1920 x 720 screen, per source and mode (aspect kept in every one, centred)
const RECTS = [
    ['16:9, 1280 x 720', 1280, 720, {
        fit: { x: 320, y: 0, w: 1280, h: 720 },             // all of it, bars left and right
        fill: { x: 0, y: -180, w: 1920, h: 1080 },          // the width filled: 360 of 1080 rows (a third) cut
        zoom: { x: 160, y: -90, w: 1600, h: 900 },          // scale 1.25, half way between 1 and 1.5
    }],
    ['4:3, 640 x 480', 640, 480, {
        fit: { x: 480, y: 0, w: 960, h: 720 },
        fill: { x: 0, y: -360, w: 1920, h: 1440 },
        zoom: { x: 240, y: -180, w: 1440, h: 1080 },        // scale 2.25, between 1.5 and 3
    }],
    ['692 x 480', 692, 480, {
        fit: { x: 441, y: 0, w: 1038, h: 720 },
        fill: { x: 0, y: -305.9, w: 1920, h: 1331.8 },
        zoom: { x: 220.5, y: -152.9, w: 1479, h: 1025.9 },
    }],
];
RECTS.forEach((row) => {
    ['fit', 'fill', 'zoom'].forEach((m) => {
        const want = row[3][m];
        test('rect on 1920 x 720, ' + row[0] + ', ' + m + ': ' + want.w + ' x ' + want.h + ' at ' + want.x + ', ' + want.y, () => {
            const r = V.rect(row[1], row[2], SCREEN, m);
            assert.deepStrictEqual(round(r), want);
            assert.ok(Math.abs(r.w / r.h - row[1] / row[2]) < 1e-9, 'the aspect is kept (not stretched)');
            assert.ok(Math.abs((r.x + r.w / 2) - 960) < 1e-9 && Math.abs((r.y + r.h / 2) - 360) < 1e-9, 'centred');
            if (m === 'fit') assert.ok(r.x >= 0 && r.y >= 0 && r.w <= 1920 && r.h <= 720, 'all of the picture is on the screen');
            if (m === 'fill') assert.ok(r.x <= 0 && r.y <= 0 && r.x + r.w >= 1920 && r.y + r.h >= 720, 'the screen is covered');
        });
    });
});

test('rect: Fill of a 16:9 picture on 1920 x 720 loses a third of its height; a picture wider than the screen is cut left and right instead; fit() is the Best fit rect', () => {
    const r = V.rect(1280, 720, SCREEN, 'fill');
    assert.ok(Math.abs((r.h - 720) / r.h - 1 / 3) < 1e-9);
    const wide = V.rect(2048, 512, SCREEN, 'fill');
    assert.deepStrictEqual(round(wide), { x: -480, y: 0, w: 2880, h: 720 });
    assert.deepStrictEqual(round(V.rect(2048, 512, SCREEN, 'fit')), { x: 0, y: 120, w: 1920, h: 480 });
    assert.deepStrictEqual(V.rect(1280, 720, { x: 0, y: 0, w: 1600, h: 520 }, 'fit'), V.fit(1280, 720, { x: 0, y: 0, w: 1600, h: 520 }));
    assert.deepStrictEqual(V.rect(1280, 720, SCREEN), V.rect(1280, 720, SCREEN, 'fit'), 'no mode: Best fit');
});

test('viewBox: the renderer\'s whole surface in the page\'s own units (the car: 1920 x 720, scale 1.164, the page at 70, 51); a rect in it lands on the screen\'s pixels', () => {
    const place = { x: 0, y: 0, w: 1920, h: 720, full: true, scale: 1.164, ox: 85, oy: 51 };
    const box = V.viewBox(place);
    const dev = (r) => round({ x: r.x * place.scale + place.ox, y: r.y * place.scale + place.oy, w: r.w * place.scale, h: r.h * place.scale });
    assert.deepStrictEqual(dev(box), { x: 0, y: 0, w: 1920, h: 720 });
    assert.deepStrictEqual(dev(V.rect(1280, 720, box, 'fill')), { x: 0, y: -180, w: 1920, h: 1080 });
    assert.deepStrictEqual(dev(V.rect(1280, 720, box, 'fit')), { x: 320, y: 0, w: 1280, h: 720 });
    // no placement, or garbage: the page
    [null, undefined, {}, { w: 1920, h: 720, scale: 0, ox: 0, oy: 0 }, { w: NaN, h: 720, scale: 1, ox: 0, oy: 0 }, 'x'].forEach((p) => {
        assert.deepStrictEqual(V.viewBox(p), { x: 0, y: 0, w: 1600, h: 520 }, JSON.stringify(p));
    });
});

/* ================= (a) the controls' state machine ================= */

function machine() {
    let t = 50000;
    const c = V.createControls(() => t);
    return { c: c, add: (ms) => { t += ms; }, play: { picture: true, playing: true, seeking: false } };
}

test('controls: they show for 4 s after the picture came, then hide; hidden stays hidden without input', () => {
    const { c, add, play } = machine();
    assert.strictEqual(c.update({ picture: false, playing: true, seeking: false }), true, 'no picture: nothing to hide for');
    assert.strictEqual(c.update(play), true, 'the picture came');
    add(3900);
    assert.strictEqual(c.update(play), true, 'still there at 3.9 s');
    add(200);
    assert.strictEqual(c.update(play), false, 'gone after 4 s');
    add(60000);
    assert.strictEqual(c.update(play), false);
    assert.strictEqual(c.shown(), false);
    assert.strictEqual(V.OVERLAY_MS, 4000);
});

test('controls: a touch or a controller step while hidden brings them back and is swallowed (it presses nothing); the next one acts', () => {
    const { c, add, play } = machine();
    c.update(play); add(4100); c.update(play);
    assert.strictEqual(c.input(), true, 'the first touch: swallowed');
    assert.strictEqual(c.input(), true, 'another before they are drawn: swallowed too (still nothing to aim at)');
    assert.strictEqual(c.update(play), true, 'they show');
    assert.strictEqual(c.input(), false, 'now a touch presses what is under the finger');
    add(3900);
    assert.strictEqual(c.update(play), true);
    assert.strictEqual(c.input(), false, 'each input starts the 4 s again');
    add(3900);
    assert.strictEqual(c.update(play), true, '3.9 s after the last input');
    add(200);
    assert.strictEqual(c.update(play), false);
});

test('controls: an input while they show is never swallowed, also when their time ran out but the frame without them is not drawn yet', () => {
    const { c, add, play } = machine();
    c.update(play);
    add(4100);          // (no update: the screen still shows them)
    assert.strictEqual(c.input(), false);
    assert.strictEqual(c.update(play), true);
});

test('controls: they stay while paused, loading or seeking, however long, and 4 s more once it plays again', () => {
    const { c, add, play } = machine();
    const paused = { picture: true, playing: false, seeking: false }, seeking = { picture: true, playing: true, seeking: true };
    c.update(play); add(4100);
    assert.strictEqual(c.update(play), false);
    assert.strictEqual(c.update(paused), true, 'paused (the wheel, another client): they come back by themselves');
    add(600000);
    assert.strictEqual(c.update(paused), true, 'ten minutes paused');
    assert.strictEqual(c.input(), false, 'not swallowed: they show');
    assert.strictEqual(c.update(play), true, 'playing again');
    add(3900);
    assert.strictEqual(c.update(play), true);
    add(200);
    assert.strictEqual(c.update(play), false, '4 s after it played again');
    assert.strictEqual(c.update(seeking), true, 'seeking (the wheel held)');
    add(30000);
    assert.strictEqual(c.update(seeking), true);
    add(100);
    assert.strictEqual(c.update(play), true, 'the seek done: 4 s more');
    add(4100);
    assert.strictEqual(c.update(play), false);
});

test('controls: wake() shows them for 4 s without swallowing anything; until() says when they go', () => {
    const { c, add, play } = machine();
    c.update(play); add(4100); c.update(play);
    c.wake();
    assert.strictEqual(c.until(), 50000 + 4100 + 4000);
    assert.strictEqual(c.update(play), true);
    add(4100);
    assert.strictEqual(c.update(play), false);
});

/* ================= the screen ================= */

function status(player) {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    if (player) st.player = player;
    return { type: 'status', state: st };
}
function videoOn(o) {
    let s = M.reduce(M.initial(), status(playing(o)));
    s = M.reduce(s, { type: 'open-now-playing' });
    return s;
}
function drawn(s, video, ui) {
    const cv = spyCanvas(), calls = [];
    const v = Object.assign({ w: 1280, h: 720, overlay: false, mode: 'fit', draw: (c, x, y, w, h) => calls.push({ x: x, y: y, w: w, h: h }) }, video || {});
    const info = S.draw(cv, theme, s, Object.assign({ now: 0, act() {}, position: 30, duration: 175, video: v }, ui || {}));
    return { cv: cv, info: info, calls: calls };
}
// the car's surface in the page's units (scale 1.164, the page's origin at 85, 51 on the screen)
const VIEW = V.viewBox({ x: 0, y: 0, w: 1920, h: 720, full: true, scale: 1.164, ox: 85, oy: 51 });

test('screen, controls hidden: black over the whole view and the picture in its mode\'s rect, nothing else: no text, one target (the whole view)', () => {
    ['fit', 'fill', 'zoom'].forEach((m) => {
        const d = drawn(videoOn(), { view: VIEW, mode: m });
        assert.deepStrictEqual(d.calls, [V.rect(1280, 720, VIEW, m)], m);
        assert.deepStrictEqual(d.info.video, V.rect(1280, 720, VIEW, m));
        assert.deepStrictEqual(d.cv.texts, [], 'no text');
        assert.ok(d.cv.rects.some((q) => q.x === VIEW.x && q.y === VIEW.y && q.w === VIEW.w && q.h === VIEW.h && /^#000000/.test(q.c)), 'black over the view');
        assert.deepStrictEqual(d.info.hits.map((h) => h.key), ['np-video']);
        assert.deepStrictEqual(d.cv.targets.map((t) => [t.key, t.x, t.y, t.w, t.h]), [['np-video', VIEW.x, VIEW.y, VIEW.w, VIEW.h]], 'a touch anywhere is the picture\'s');
        assert.strictEqual(d.info.focus, null);
    });
});

test('screen, no view given (the HMI\'s own layout, a test): the page is the view, the mode still counts', () => {
    const d = drawn(videoOn(), { mode: 'fill' });
    assert.deepStrictEqual(round(d.calls[0]), { x: 0, y: -190, w: 1600, h: 900 });
    const z = drawn(videoOn(), { mode: 'zoom' });
    assert.deepStrictEqual(round(z.calls[0]), { x: 168.9, y: -95, w: 1262.2, h: 710 });
});

test('screen, controls shown: the picture stays where it was (it does not jump), title, artists, seek bar and the scale button with the mode\'s name over it', () => {
    const hidden = drawn(videoOn(), { view: VIEW, mode: 'fill' });
    const shown = drawn(videoOn(), { view: VIEW, mode: 'fill', overlay: true });
    assert.deepStrictEqual(shown.calls, hidden.calls, 'the same rect with and without the controls');
    assert.ok(shown.cv.has('Around the World') && shown.cv.has('Daft Punk') && shown.cv.has('0:30') && shown.cv.has('2:55'), shown.cv.all());
    assert.ok(shown.cv.has('Fill'), 'the button says the mode: ' + shown.cv.all());
    assert.ok(drawn(videoOn(), { overlay: true, mode: 'fit' }).cv.has('Best fit'));
    assert.ok(drawn(videoOn(), { overlay: true, mode: 'zoom' }).cv.has('Zoom'));
    const b = shown.info.hits.filter((h) => h.key === 'np-scale')[0];
    assert.ok(b, 'the scale button: ' + JSON.stringify(shown.info.hits.map((h) => h.key)));
    assert.deepStrictEqual(b.act, { type: 'video-scale' });
    assert.ok(b.w >= 120 && b.h >= 44, 'big enough for a finger in a car: ' + JSON.stringify(b));
    assert.ok(b.x >= 0 && b.x + b.w <= 1600 && b.y >= 0 && b.y + b.h <= 520, 'on the page');
    assert.ok(shown.info.hits.some((h) => h.bar), 'the seek bar');
    // under the finger: the app takes the last hit (nav.js hitAt), the kit the first target: both must find the button
    assert.strictEqual(N.hitAt(shown.info, { x: b.x + b.w / 2, y: b.y + b.h / 2 }).key, 'np-scale');
    const kitFirst = shown.cv.targets.filter((t) => b.x + 5 >= t.x && b.x + 5 < t.x + t.w && b.y + 5 >= t.y && b.y + 5 < t.y + t.h)[0];
    assert.strictEqual(kitFirst.key, 'np-scale', 'the kit\'s first target there');
    assert.strictEqual(N.hitAt(shown.info, { x: 800, y: 150 }).key, 'np-video', 'elsewhere: the picture');
});

test('screen, controls shown where the kit keeps the HMI\'s back column: black and picture are drawn inside the clip given, the picture\'s rect is still the whole view\'s', () => {
    const clip = { x: VIEW.x + 72, y: VIEW.y, w: VIEW.w - 72, h: VIEW.h };
    const d = drawn(videoOn(), { view: VIEW, clip: clip, mode: 'fill', overlay: true });
    assert.deepStrictEqual(d.calls, [V.rect(1280, 720, VIEW, 'fill')]);
    assert.ok(d.cv.rects.some((q) => q.x === clip.x && q.w === clip.w && /^#000000/.test(q.c)), 'black inside the clip');
    assert.ok(!d.cv.rects.some((q) => q.x < clip.x), 'nothing left of it: ' + JSON.stringify(d.cv.rects.filter((q) => q.x < clip.x)));
    // hidden: the clip does not count (the picture has the whole screen)
    const h = drawn(videoOn(), { view: VIEW, clip: clip, mode: 'fill' });
    assert.ok(h.cv.rects.some((q) => q.x === VIEW.x && q.w === VIEW.w));
});

/* ================= the controller ================= */

test('controller: from the progress line up is the scale button (while the picture shows), a press there steps the mode, down goes back, up again the tabs', () => {
    let s = M.reduce(videoOn(), { type: 'focus', area: 'progress' });
    const info = drawn(s, { overlay: true }).info;
    assert.deepStrictEqual(N.input(s, info, { tilt: 'N' }), [{ type: 'focus', area: 'scale' }]);
    s = M.reduce(s, { type: 'focus', area: 'scale' });
    assert.strictEqual(P.area(s), 'scale');
    assert.strictEqual(P.pageKey(s), 'np-scale');
    assert.deepStrictEqual(P.kitPlace(s), { k: 'tgt:np-scale' }, 'the kit lights nothing of its own');
    const d = drawn(s, { overlay: true });
    assert.strictEqual(d.info.focus && d.info.focus.key, 'np-scale', 'the one highlight is on the button');
    assert.deepStrictEqual(N.input(s, d.info, { press: true }), [{ type: 'video-scale' }]);
    assert.deepStrictEqual(N.input(s, d.info, { knob: 1 }), [], 'turning does nothing there');
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'S' }), [{ type: 'focus', area: 'progress' }]);
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'N' }), [{ type: 'focus', area: 'tabs', tab: 1 }]);
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'W' }), [{ type: 'back' }], 'left is back, as everywhere');
});

test('controller: without the picture (a track, or a video shown as its cover) up from the progress line is the tabs as before, and a focus left on the button counts as the bar', () => {
    let s = M.reduce(videoOn(), { type: 'focus', area: 'progress' });
    const cover = S.draw(spyCanvas(), theme, s, { now: 0, position: 30, duration: 175, video: null });
    assert.deepStrictEqual(N.input(s, cover, { tilt: 'N' }), [{ type: 'focus', area: 'tabs', tab: 1 }]);
    s = M.reduce(s, { type: 'focus', area: 'scale' });
    const gone = M.reduce(s, status(playing({ video: null })));
    assert.strictEqual(P.area(gone), 'bar', 'no video in the status: no such place');
    assert.strictEqual(P.pageKey(gone), null);
    const lib = M.reduce(s, { type: 'show-library' });
    assert.notStrictEqual(P.area(lib), 'scale');
});

/* ================= the app against the fake service ================= */

function fakeCtx(o) {
    const handlers = {}, loops = {}, frames = [], logs = [], setL = [];
    const values = {};
    SPEC.settings.forEach((x) => { values[x.key] = x.default; });
    Object.assign(values, (o && o.sets) || {});
    const ctx = {
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-data-')), handlers, loops, frames, logs, values, kicks: 0,
        log: { info() {}, debug() {}, warn(m) { logs.push('warn ' + m); }, error(m, e) { logs.push('error ' + m + (e ? ' ' + (e.stack || e) : '')); } },
        ui: { onClick: (n, fn) => { handlers[n] = fn; }, image: (n, cv) => { frames.push(cv); return Promise.resolve(); }, isVisible: () => true, onVisible() {}, close() {} },
        settings: { get: (k) => values[k], onChange: (fn) => setL.push(fn), set(k, v) { values[k] = v; setL.forEach((f) => f(k, v)); } },
        theme: () => theme,
        canvas: (w, h) => spyCanvas(w, h),
        loop: (name, fps, fn) => { loops[name] = fn; return { stop() {}, kick() { ctx.kicks++; } }; },
        signals: { watch: () => Promise.resolve({ available: false }), proxy: () => Promise.reject(new Error('none')), call: () => Promise.reject(new Error('none')), on: () => Promise.reject(new Error('none')), onAvailable: () => {} },
        controller: { grab() {}, onInput() {} },
        onTap(fn) { ctx.tap = fn; },
        display: { gpu: { ready: true, native: true, info: { touch: true, controller: true, video: true } }, active: () => true },
    };
    return ctx;
}
async function started(o) {
    const sock = tmpSock();
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = playing(o && o.player);
    const svc = await createFakeService({ socketPath: sock, state: st });
    const ctx = fakeCtx(o);
    const ops = [];
    let t = 1000000;
    const app = createApp(ctx, { socketPath: sock, pollMs: 100, setImage() {}, decodeJpeg: decodeJpeg, now: () => t,
        video: { setVideo() {}, videoOp: (cv, id, x, y, w, h) => { ops.push({ x: x, y: y, w: w, h: h }); } } });
    const h = { ctx: ctx, app: app, svc: svc, ops: ops, add: (ms) => { t += ms; } };
    h.frame = async () => { await ctx.loops.MAIN(); return ctx.frames[ctx.frames.length - 1]; };
    h.done = async () => { app.stop(); await svc.close(); };
    h.sent = (cmd) => svc.requests.filter((r) => r.cmd === cmd);
    await waitFor(() => app.state().player && app.state().player.video, 3000, 'the video');
    app.act({ type: 'open-now-playing' });
    return h;
}
const noErrors = (ctx) => assert.deepStrictEqual(ctx.logs.filter((l) => /^error|^warn draw/.test(l)), []);
const hiddenFrame = (cv) => cv.texts.length === 0;

test('app: the picture comes with the controls for 4 s; then only the picture', async () => {
    const h = await started();
    try {
        let cv = await h.frame();
        assert.ok(cv.has('Around the World') && cv.has('Best fit'), 'title and the scale button at first: ' + cv.all());
        h.add(3900);
        assert.ok(!hiddenFrame(await h.frame()), 'still there at 3.9 s');
        h.add(200);
        cv = await h.frame();
        assert.ok(hiddenFrame(cv), 'nothing but the picture after 4 s: ' + cv.all());
        assert.deepStrictEqual(h.app.info().hits.map((x) => x.key), ['np-video']);
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: the first tap on the hidden controls only shows them (no seek, though the finger is where the seek bar comes); the second tap there seeks', async () => {
    const h = await started();
    try {
        await h.frame();
        const bar = h.app.info().hits.filter((x) => x.bar)[0];
        const at = { x: bar.bar.x + bar.bar.w / 2, y: bar.y + bar.h / 2 };
        h.add(4100);
        assert.ok(hiddenFrame(await h.frame()));
        h.ctx.tap(at.x, at.y);
        await sleep(300);
        assert.deepStrictEqual(h.sent('seek'), [], 'the first tap seeks nothing');
        assert.ok(!hiddenFrame(await h.frame()), 'the controls are back');
        h.ctx.tap(at.x, at.y);
        await waitFor(() => h.sent('seek').length === 1, 3000, 'the second tap seeks');
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: the first controller press on the hidden controls only shows them (PAUSE is not pressed); the second pauses; a turn or a push is swallowed the same way', async () => {
    const h = await started();
    try {
        await h.frame();
        h.add(4100);
        assert.ok(hiddenFrame(await h.frame()));
        h.app.input({ press: true });
        await sleep(300);
        assert.deepStrictEqual(h.sent('pause'), [], 'nothing pressed');
        assert.ok(!hiddenFrame(await h.frame()));
        h.app.input({ press: true });
        await waitFor(() => h.sent('pause').length === 1, 3000, 'pause');
        h.add(4100);
        assert.ok(hiddenFrame(await h.frame()));
        const focus = JSON.stringify(h.app.state().focus);
        h.app.input({ knob: 1 });
        assert.strictEqual(JSON.stringify(h.app.state().focus), focus, 'the turn moved nothing');
        assert.ok(!hiddenFrame(await h.frame()));
        h.add(4100);
        await h.frame();
        h.app.input({ tilt: 'W' });
        assert.strictEqual(h.app.state().screen, 'NOW_PLAYING', 'the push left did not leave the page');
        await h.frame();
        h.app.input({ tilt: 'W' });
        assert.notStrictEqual(h.app.state().screen, 'NOW_PLAYING', 'the second one does');
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: paused, the controls stay however long; playing again they go after 4 s', async () => {
    const h = await started({ player: { state: 'paused' } });
    try {
        await h.frame();
        h.add(120000);
        const cv = await h.frame();
        assert.ok(cv.has('Around the World') && cv.has('Paused'), cv.all());
        h.svc.state.player = playing();
        await waitFor(() => h.app.state().player.state === 'playing', 3000, 'playing');
        assert.ok(!hiddenFrame(await h.frame()));
        h.add(4100);
        assert.ok(hiddenFrame(await h.frame()));
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: while a seek is under way (the controller winding on the progress line) the controls come back and stay', async () => {
    const h = await started();
    try {
        await h.frame();
        h.add(4100);
        assert.ok(hiddenFrame(await h.frame()));
        h.app.act({ type: 'focus', area: 'progress' });
        h.app.act({ type: 'seek-step', steps: 3 });
        const cv = await h.frame();
        assert.ok(cv.has('Around the World'), 'the target shows: ' + cv.all());
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: the scale button steps Best fit -> Fill -> Zoom -> Best fit, the picture\'s rect follows at once, the choice is the setting "videoScale"', async () => {
    const h = await started();
    try {
        await h.frame();
        assert.deepStrictEqual(round(h.ops.pop()), { x: 337.8, y: 0, w: 924.4, h: 520 }, 'Best fit by default');
        const press = async () => {
            const b = h.app.info().hits.filter((x) => x.key === 'np-scale')[0];
            h.ctx.tap(b.x + b.w / 2, b.y + b.h / 2);
            return h.frame();
        };
        let cv = await press();
        assert.strictEqual(h.ctx.values.videoScale, 'fill');
        assert.deepStrictEqual(round(h.ops.pop()), { x: 0, y: -190, w: 1600, h: 900 });
        assert.ok(cv.has('Fill'), cv.all());
        cv = await press();
        assert.strictEqual(h.ctx.values.videoScale, 'zoom');
        assert.deepStrictEqual(round(h.ops.pop()), { x: 168.9, y: -95, w: 1262.2, h: 710 });
        assert.ok(cv.has('Zoom'));
        cv = await press();
        assert.strictEqual(h.ctx.values.videoScale, 'fit');
        assert.ok(cv.has('Best fit'));
        // the controller: up from the progress line, press
        h.app.input({ tilt: 'N' });         // the bar -> the progress line
        h.app.input({ tilt: 'N' });         // -> the scale button
        assert.strictEqual(P.area(h.app.state()), 'scale');
        h.app.input({ press: true });
        assert.strictEqual(h.ctx.values.videoScale, 'fill');
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: the choice is remembered: started with the setting "videoScale" zoom, the first picture is drawn zoomed; changed in the settings, the picture follows', async () => {
    const def = SPEC.settings.filter((x) => x.key === 'videoScale')[0];
    assert.ok(def, 'app.json has the setting');
    assert.strictEqual(def.default, 'fit');
    assert.deepStrictEqual(def.options.map((o) => o[0]), ['fit', 'fill', 'zoom']);
    const h = await started({ sets: { videoScale: 'zoom' } });
    try {
        const cv = await h.frame();
        assert.deepStrictEqual(round(h.ops.pop()), { x: 168.9, y: -95, w: 1262.2, h: 710 });
        assert.ok(cv.has('Zoom'));
        h.ctx.settings.set('videoScale', 'fill');
        await h.frame();
        assert.deepStrictEqual(round(h.ops.pop()), { x: 0, y: -190, w: 1600, h: 900 });
        h.ctx.settings.set('videoScale', 'garbage');
        await h.frame();
        assert.deepStrictEqual(round(h.ops.pop()), { x: 337.8, y: 0, w: 924.4, h: 520 }, 'garbage: Best fit');
        noErrors(h.ctx);
    } finally { await h.done(); }
});

test('app: the picture gone (the next track is music) while the controller was on the scale button: it is on the progress line, nothing breaks', async () => {
    const h = await started();
    try {
        await h.frame();
        h.app.act({ type: 'focus', area: 'scale' });
        await h.frame();
        assert.strictEqual(h.app.info().focus.key, 'np-scale');
        h.svc.state.player = playing({ video: null });
        await waitFor(() => h.app.state().player.video === null, 3000, 'no video');
        h.add(10000);
        const cv = await h.frame();
        assert.ok(cv.has('Around the World'), 'the cover view, with its texts, however long ago the last input: ' + cv.all());
        assert.strictEqual(P.area(h.app.state()), 'progress', 'the place under the button');
        noErrors(h.ctx);
    } finally { await h.done(); }
});

/* ================= the app on the kit's display, as in the car ================= */

const OP_XF = 17, CLAIM = 9, FRAME = 7, PLACE = 2;
/** the stream the app sent so far: the placement, the last frame's words, the last claims */
function sentTo(h) {
    const msgs = G.messages(fs.readFileSync(h.stream));
    const pl = msgs.filter((m) => m.type === PLACE).pop().p;
    const place = { w: pl.readInt32LE(8), h: pl.readInt32LE(12), scale: pl.readFloatLE(16), ox: pl.readFloatLE(20), oy: pl.readFloatLE(24) };
    const frame = msgs.filter((m) => m.type === FRAME).pop().p;
    const cl = msgs.filter((m) => m.type === CLAIM).pop().p, claims = [];
    for (let i = 0; i < cl.readUInt32LE(0); i++) claims.push({ x: cl.readFloatLE(4 + i * 16), y: cl.readFloatLE(8 + i * 16), w: cl.readFloatLE(12 + i * 16), h: cl.readFloatLE(16 + i * 16) });
    const dev = (r) => ({ x: Math.round(r.x * place.scale + place.ox) + 0, y: Math.round(r.y * place.scale + place.oy) + 0, w: Math.round(r.w * place.scale), h: Math.round(r.h * place.scale) });     // (+ 0: never -0)
    return { place: place, video: G.videoOps(frame).map(dev), chrome: G.ops(frame).some((o) => o.op === OP_XF), claims: claims.map(dev) };
}
async function onKit(o) {
    const sock = tmpSock();
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = playing(o && o.player);
    const svc = await createFakeService({ socketPath: sock, state: st });
    let t = 2000000;
    const h = await kitApp({ socketPath: sock, video: true, settings: (o && o.settings) || {}, kit: { now: () => t } });
    h.svc = svc;
    h.add = (ms) => { t += ms; };
    h.done = async () => { h.close(); await svc.close(); };
    h.sent = (cmd) => svc.requests.filter((r) => r.cmd === cmd);
    /** a finger down and up at a place on the screen (px) */
    h.touch = (sx, sy) => { const pl = h.disp.place, x = (sx - pl.ox) / pl.scale, y = (sy - pl.oy) / pl.scale; h.disp.gpu.emit('touch', 1, x, y); h.disp.gpu.emit('touch', 3, x, y); };
    await waitFor(() => h.app.state().player && h.app.state().player.video, 3000, 'the video');
    h.app.act({ type: 'open-now-playing' });
    await h.frame();
    return h;
}
const noKitErrors = (h) => assert.deepStrictEqual(h.logs.filter((l) => /^error|^warn (draw|display)/.test(l)), []);

test('in the car, controls shown: the kit\'s header and bar are in the frame, the picture is where it will stay (16:9 Best fit: 1280 x 720 at 320, 0), the HMI\'s back column and status corner are not claimed', async () => {
    const h = await onKit();
    try {
        assert.ok(h.disp.own(), 'the kit runs the screen');
        const s = sentTo(h);
        assert.deepStrictEqual([s.place.w, s.place.h], [1920, 720]);
        assert.strictEqual(s.chrome, true, 'header and bar drawn');
        assert.deepStrictEqual(s.video, [{ x: 320, y: 0, w: 1280, h: 720 }]);
        assert.ok(s.claims.length === 2 && s.claims.every((c) => c.x >= 80), 'the back column stays the HMI\'s: ' + JSON.stringify(s.claims));
        noKitErrors(h);
    } finally { await h.done(); }
});

test('in the car, after 4 s of playing: the frame is the picture alone (no header, no tabs, no bar, nothing in surface pixels), and the whole 1920 x 720 is claimed for touch', async () => {
    const h = await onKit();
    try {
        h.add(4100);
        await h.frame();
        const s = sentTo(h);
        assert.strictEqual(s.chrome, false, 'no header and no bar in the frame');
        assert.deepStrictEqual(s.video, [{ x: 320, y: 0, w: 1280, h: 720 }], 'the picture did not move');
        assert.deepStrictEqual(s.claims, [{ x: 0, y: 0, w: 1920, h: 720 }], 'a touch anywhere comes to the app (none goes to the HMI under it)');
        assert.deepStrictEqual(h.disp.tabs, [], 'no tab under a finger');
        noKitErrors(h);
    } finally { await h.done(); }
});

test('in the car, Fill and Zoom: op 19\'s rect is larger than the surface (16:9: 1920 x 1080 at 0, -180; 1600 x 900 at 160, -90), 4:3 and 692 x 480 likewise', async () => {
    const cases = [
        [{ videoScale: 'fill' }, PICTURE, { x: 0, y: -180, w: 1920, h: 1080 }],
        [{ videoScale: 'zoom' }, PICTURE, { x: 160, y: -90, w: 1600, h: 900 }],
        [{ videoScale: 'fill' }, { file: FILE, width: 640, height: 480 }, { x: 0, y: -360, w: 1920, h: 1440 }],
        [{ videoScale: 'fit' }, { file: FILE, width: 692, height: 480 }, { x: 441, y: 0, w: 1038, h: 720 }],
        [{ videoScale: 'zoom' }, { file: FILE, width: 692, height: 480 }, { x: 221, y: -153, w: 1479, h: 1026 }],
    ];
    for (let i = 0; i < cases.length; i++) {
        const h = await onKit({ settings: cases[i][0], player: { video: cases[i][1] } });
        try {
            h.add(4100);
            await h.frame();
            const s = sentTo(h);
            assert.strictEqual(s.chrome, false);
            assert.strictEqual(s.video.length, 1);
            ['x', 'y', 'w', 'h'].forEach((k) => assert.ok(Math.abs(s.video[0][k] - cases[i][2][k]) <= 1, JSON.stringify(cases[i]) + ' drew ' + JSON.stringify(s.video[0])));
            noKitErrors(h);
        } finally { await h.done(); }
    }
}, { timeout: 60000 });

test('in the car, hidden: a finger on where PAUSE is only brings the controls back (nothing pressed, no tab opened); the next one there pauses', async () => {
    const h = await onKit();
    try {
        const pl = h.disp.place, b = h.disp.buttons().filter((x) => x.id === 'BTN_PLAY')[0];
        const bx = b.x + b.w / 2, by = pl.h - 20;
        h.add(4100);
        await h.frame();
        assert.strictEqual(sentTo(h).chrome, false);
        h.touch(bx, by);
        await sleep(300);
        assert.deepStrictEqual(h.sent('pause'), [], 'PAUSE was not pressed');
        assert.deepStrictEqual(h.clicked, []);
        await h.frame();
        const s = sentTo(h);
        assert.strictEqual(s.chrome, true, 'header and bar are back');
        assert.strictEqual(s.claims.length, 2, 'and the HMI\'s corners are the HMI\'s again');
        h.touch(bx, by);
        await waitFor(() => h.sent('pause').length === 1, 3000, 'the second touch pauses');
        // hidden again: a finger on a tab does not open it
        h.add(4100);
        await h.frame();
        assert.strictEqual(sentTo(h).chrome, false);
        h.touch(300, 40);
        await sleep(100);
        assert.strictEqual(h.app.state().screen, 'NOW_PLAYING');
        noKitErrors(h);
    } finally { await h.done(); }
});

test('in the car, hidden: a controller step only brings the controls back; the scale button is reached with the controller and steps the mode', async () => {
    const h = await onKit();
    try {
        h.add(4100);
        await h.frame();
        h.ccu({ press: true });
        await sleep(300);
        assert.deepStrictEqual(h.sent('pause'), [], 'the press pressed nothing');
        await h.frame();
        assert.strictEqual(sentTo(h).chrome, true);
        h.ccu({ tilt: 'N' });
        await h.frame();
        h.ccu({ tilt: 'N' });
        await h.frame();
        assert.strictEqual(h.disp.focusKey, 'tgt:np-scale');
        assert.strictEqual(h.app.info().focus.key, 'np-scale');
        h.ccu({ press: true });
        await h.frame();
        assert.deepStrictEqual(sentTo(h).video, [{ x: 0, y: -180, w: 1920, h: 1080 }], 'Fill');
        noKitErrors(h);
    } finally { await h.done(); }
});

test('in the car, paused: header, bar and overlay stay; while a sheet of the kit is open (the settings) nothing hides, and after it the controls are there for 4 s', async () => {
    const h = await onKit({ player: { state: 'paused' } });
    try {
        h.add(60000);
        await h.frame();
        assert.strictEqual(sentTo(h).chrome, true);
        h.svc.state.player = playing();
        await waitFor(() => h.app.state().player.state === 'playing', 3000, 'playing');
        await h.frame();
        assert.ok(h.disp.openSheet({ settings: true, draw: () => [], move() {}, press() {}, back: () => 'close' }));
        h.add(60000);
        await h.frame();
        h.disp.closeSheet();
        await h.frame();
        assert.strictEqual(sentTo(h).chrome, true, 'back from the settings: the controls show');
        h.add(4100);
        await h.frame();
        assert.strictEqual(sentTo(h).chrome, false);
        noKitErrors(h);
    } finally { await h.done(); }
});

run();

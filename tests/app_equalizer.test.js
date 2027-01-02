'use strict';
/**
 * The app's ten-band equalizer (equalizer.js): its page under Settings by touch and with the controller, through the kit's own
 * display and settings sheet; what is kept of it; and what the service is sent (contract 10, prefs {eq: [ten levels]}): once at
 * start when it differs, and while a slider moves; never to a service without an equalizer. Against the fake service; the app's
 * stand-ins are app_evenvolume.test.js's.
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
const E = require('../apps/cmocan_tidal/equalizer');
const M = require('../apps/cmocan_tidal/model');
const { createCleaner } = require('../native/cmocan-tidal/debugclean');
const { Display } = require('../kit/runtime/display');
const { listSheet } = require('../kit/runtime/sheet');
const { Recorder } = require('../kit/runtime/record');
const DIR = { N: 1, S: 7, W: 10 };     // the controller's pushes, as the renderer gives them

const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8'));
const item = (k) => SPEC.settings.filter((x) => x.key === k)[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
async function withApp(sets, prefs, fn, opts) {
    const o = opts || {};
    const sock = path.join(os.tmpdir(), 'cmocan-eq-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: Object.assign({ login: 'logged-in', prefs: prefs }, o.service ? { version: o.service } : {}) });
    const seen = { visible: true, ahead: 0 };
    const values = {}, setL = [], errors = [], rows = [];
    SPEC.settings.forEach((x) => { values[x.key] = x.default; });
    Object.assign(values, sets);
    const none = () => Promise.reject(new Error('none in the test'));
    const ctx = {
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-data-')),
        log: { info() {}, debug() {}, warn() {}, error(m, e) { errors.push(m + ' ' + ((e && e.stack) || e || '')); } },
        ui: { onClick() {}, image: () => Promise.resolve(), isVisible: () => seen.visible, onVisible() {}, close() {} },
        settings: { get: (k) => values[k], onChange: (f) => setL.push(f), set(k, v) { values[k] = v; setL.forEach((f) => f(k, v)); } },
        theme: () => themes.theme('m_tricolour'), canvas: (w, h) => (seen.cv = spyCanvas(w, h)), loop: () => ({ stop() {}, kick() {} }),
        signals: { watch: () => Promise.resolve({ available: true }), proxy: none, call: none, on: none, onAvailable() {} },
        controller: { grab() {}, onInput() {} }, onTap() {}, settingsRow(r) { rows.push(r); },
        spec: o.app ? { id: SPEC.id, version: o.app } : undefined,
    };
    const app = createApp(ctx, { socketPath: sock, pollMs: 100, now: () => Date.now() + seen.ahead, parked: parkedKit.watch(ctx, ctx.log), setImage() {}, decodeJpeg: decodeJpeg });
    const sent = () => svc.requests.filter((r) => r.cmd === 'prefs' && r.eq !== undefined);
    try { await waitFor(() => app.state().screen === 'LIBRARY', 3000, 'the library'); await fn({ ctx: ctx, sent: sent, svc: svc, rows: rows, values: values, app: app, seen: seen }); assert.deepStrictEqual(errors, []); } finally { app.stop(); await svc.close(); }
}
const PREFS = (eq) => Object.assign({ quality: 'HIGH', videoHeight: 720, normalize: false }, eq ? { eq: eq } : {});

let kept = null;
const OFF = E.BANDS.map(() => 0), text = (l) => l.join(' ');
const first = function () { const a = Array.from(arguments); return a.concat(OFF.slice(a.length)); };

test('app.json: the levels and the switch are kept out of the settings\' own rows; off and all at 0 by default', () => {
    assert.deepStrictEqual(['eq', 'eqOn'].map((k) => [item(k).hidden, item(k).default]), [[true, text(OFF)], [true, false]]);
});

test('parse: ten whole numbers from -12 to 12, valid for the service; anything else is all 0', () => {
    const l = [12, -12, 1, 0, -1, 2, 3, 4, 5, 6];
    assert.deepStrictEqual(E.parse(text(l)), l);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'prefs', eq: E.parse(text(l)) }), []);
    [undefined, null, 5, '', text(OFF.slice(1)), text(OFF.concat(0)), text(first(13)), text(first(-13)), text(first('x')), text(first('1.5')), text(first('')), l].forEach((v) =>
        assert.deepStrictEqual(E.parse(v), OFF, String(v)));
    assert.ok(Object.is(E.parse(text(first('-0')))[0], 0));
});

/**
 * The page as the car shows it: the kit's display (touch and controller, the page's own pixels) with its settings sheet open
 * and the row "Equalizer" opened. -> { d, eq, sent, values, page(): what is drawn: { texts, targets } }
 */
function open(values, opts) {
    const o = Object.assign({}, opts), sent = [], writes = [], rec = new Recorder(1600, 520), L = [];
    const v = Object.assign({ eq: text(OFF), eqOn: false }, values);
    const settings = { schema: [], get: (k) => v[k], set(k, x, by) { v[k] = x; writes.push([k, x, by]); L.forEach((f) => f(k)); } };
    const told = [];
    const eq = E.createEqualizer({ settings: settings, send: (l) => sent.push(l), sendMs: o.sendMs || 30, keepMs: o.keepMs || 60, note: o.note, event: (n, f) => told.push([n, f]) });
    L.push((k) => eq.changed(k));
    const d = Object.create(Display.prototype);
    let targets = [];
    Object.assign(d, {
        place: { scale: 1, ox: 0, oy: 0, x: 0, full: true }, barOff: 0, tabs: [], ccuLast: null, sheetHead: false, log: { error(m, e) { throw e; } },
        own: () => true, barTop: () => 1e9, buttons: () => [], _tabList: () => ({ tabs: ['a', 'b'], sel: 0, settings: 1 }), _focus() {},
        closeSheet() { d.sheet = null; },
        _paintSheet() { rec.reset(); rec.extra = o.extra || 0; if (d.sheet) targets = d.sheetTargets = d.sheet.draw(rec, themes.theme('m_tricolour')); },
        sheet: listSheet(settings, null, { extra: () => [eq.row] }),
    });
    let knob = 0;
    const ccu = (x) => d._ccu(Object.assign({ frontRotaryEncoderOperation: knob, frontRotaryEncoderPushButton: 0, frontRotaryEncoderDeflection: 0 }, x));
    const h = {
        d: d, eq: eq, sent: sent, told: told, values: v, writes: writes, settings: settings,
        // (a tap's and a press's result is handled a moment later, as in the car)
        later: () => sleep(1),
        down: (x, y) => d._touch(1, x, y), to: (x, y) => d._touch(2, x, y), up: (x, y) => d._touch(3, x, y),
        tap(x, y) { h.down(x, y); h.up(x, y); return h.later(); },
        turn(n) { knob += n; ccu({}); }, press() { ccu({ frontRotaryEncoderPushButton: 1 }); ccu({}); return h.later(); },
        push(x) { ccu({ frontRotaryEncoderDeflection: DIR[x] }); ccu({}); return h.later(); },
        slider: (i) => targets[3 + i], texts() {
            const out = [], real = rec.text;
            rec.text = function (s) { out.push(String(s)); return real.apply(rec, arguments); };
            try { d._paintSheet(); } finally { rec.text = real; }
            return out;
        },
        /** the levels written over the sliders */
        shown: () => h.texts().slice(7).filter((x, i) => i % 2 === 0),
    };
    ccu({}); d._paintSheet();
    if (o.closed) return Promise.resolve(h);
    const row = targets[1];
    return h.tap(row.x + 50, row.y + 20).then(() => { assert.ok(d.sheet.child, 'the page is open'); return h; });
}
const mid = (q) => q.x + q.w / 2;

test('by touch: a slider goes where the finger taps, and with it while it moves; the others stay; it is on then', async () => {
    const h = await open();
    assert.deepStrictEqual(h.shown(), OFF.map(String));
    assert.deepStrictEqual(h.texts().filter((t) => E.BANDS.indexOf(t) >= 0), E.BANDS);
    // the slider's ends are 16 px inside what can be touched
    const q = h.slider(2), top = q.y + 16, foot = q.y + q.h - 16, at = (db) => top + (12 - db) / 24 * (foot - top);
    await h.tap(mid(q), at(6));
    assert.deepStrictEqual([h.eq.levels(), h.shown()[2], h.eq.row.value()], [first(0, 0, 6), '+6', 'On']);
    await h.tap(mid(q), q.y + q.h - 1);
    assert.deepStrictEqual(h.eq.levels(), first(0, 0, -12), 'not past its end');
    h.down(mid(q), at(-12)); h.to(mid(q), at(-10)); h.to(mid(q) + 300, at(3)); h.to(mid(q) + 300, at(4));
    assert.deepStrictEqual(h.eq.levels(), first(0, 0, 4), 'the slider it began on');
    h.to(mid(q), at(40)); h.up(mid(q), at(40));
    assert.deepStrictEqual(h.eq.levels(), first(0, 0, 12));
    h.down(mid(h.slider(9)), at(0)); h.to(mid(h.slider(9)), at(-5)); h.up(mid(h.slider(9)), at(-5));
    assert.deepStrictEqual(h.eq.levels(), [0, 0, 12, 0, 0, 0, 0, 0, 0, -5], 'the next finger, another slider');
    // one that comes down on the buttons moves none
    h.down(mid(q), 60); h.to(mid(q), at(0)); h.up(mid(q), at(0));
    assert.deepStrictEqual(h.eq.levels(), [0, 0, 12, 0, 0, 0, 0, 0, 0, -5]);
    h.eq.stop();
});

test('the buttons: Off keeps the sliders and sends all 0, On brings them back, Flat puts them all to 0, Back goes to the settings', async () => {
    const own = first(3, 0, -4), h = await open({ eq: text(own), eqOn: true }), b = (i) => h.d.sheetTargets[i], tap = (i) => h.tap(mid(b(i)), b(i).y + 20);
    assert.deepStrictEqual([h.eq.levels(), h.texts().slice(0, 4)], [own, ['Equalizer', 'On', 'Flat', 'Back']]);
    await tap(0);
    assert.deepStrictEqual([h.eq.levels(), h.shown(), h.texts()[1]], [OFF, own.map((v) => (v > 0 ? '+' : '') + v), 'Off']);
    await tap(0);
    assert.deepStrictEqual(h.eq.levels(), own);
    await tap(1);
    assert.deepStrictEqual([h.eq.levels(), h.shown(), h.eq.row.value()], [OFF, OFF.map(String), 'On']);
    await tap(2);
    assert.strictEqual(h.d.sheet.child, null);
    assert.ok(h.d.sheet, 'the settings are still open');
    h.eq.stop();
});

test('with the controller: turned along the buttons and the bands; pressed, a turn or a push up raises the band; left goes one step back', async () => {
    const h = await open();
    h.turn(1); await h.press();      // (it begins on the first band)
    h.turn(5); h.turn(-1); await h.push('N');
    assert.deepStrictEqual(h.eq.levels(), first(0, 5));
    await h.push('S'); h.turn(-20);
    assert.deepStrictEqual(h.eq.levels(), first(0, -12), 'not past its end');
    await h.push('W');
    assert.ok(h.d.sheet.child, 'left: done with the band');
    h.turn(1);
    assert.deepStrictEqual(h.eq.levels(), first(0, -12), 'a turn goes along again');
    await h.press(); h.turn(2); await h.press();
    assert.deepStrictEqual(h.eq.levels(), first(0, -12, 2));
    await h.push('N'); await h.press();
    assert.deepStrictEqual(h.eq.levels(), OFF, 'pushed up: on the buttons, and the first is pressed');
    await h.push('N');
    assert.strictEqual(h.d.sheetHead, true, 'up again: the header');
    await h.push('S'); await h.push('S'); h.turn(20); await h.press(); h.turn(1); await h.press();
    assert.deepStrictEqual(h.eq.levels(), [0, -12, 2, 0, 0, 0, 0, 0, 0, 1], 'the last band, no further');
    await h.push('W');
    assert.strictEqual(h.d.sheet.child, null, 'left on the page: back to the settings');
    h.eq.stop();
});

test('touch after the controller: the band it held is let go, a turn goes on from the one touched, and moves none', async () => {
    const tap = [(h) => h.tap(mid(h.slider(5)), h.slider(5).y + 16), (h) => { const b = h.d.sheetTargets[1]; return h.tap(mid(b), b.y + 20); }];
    for (const t of tap) {
        const h = await open();
        await h.press(); h.turn(3);
        assert.deepStrictEqual(h.eq.levels(), first(3));
        await t(h);
        const was = h.eq.levels();
        h.turn(1);
        assert.deepStrictEqual(h.eq.levels(), was);
        if (t === tap[0]) { await h.press(); h.turn(-2); assert.deepStrictEqual(h.eq.levels(), [3, 0, 0, 0, 0, 12, -2, 0, 0, 0], 'the next one'); }
        h.eq.stop();
    }
});

test('Settings history: a whole tuning is one change there, and the driver\'s others stay', async () => {
    // the kit's own class, cut from its file (as tests/app_language does): it needs the app's whole start otherwise
    const src = fs.readFileSync(path.join(__dirname, '..', 'kit', 'runtime', 'mgu.js'), 'utf8'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-hist-'));
    const cut = src.slice(src.indexOf('class Settings {'), src.indexOf('\n}\n', src.indexOf('class Settings {')) + 2);
    const Settings = new Function('fs', 'path', 'DATA_DIR', 'log', cut + '; return Settings;')(fs, path, dir, { warn() {}, error(e) { throw e; } });
    const st = new Settings(SPEC.settings);
    st.set('normalize', true, 'user');
    const eq = E.createEqualizer({ settings: st, send() {}, sendMs: 1, keepMs: 5 }), page = eq.row.open();
    page.press();
    for (let i = 0; i < 12; i++) { page.move(1); await sleep(15); }
    assert.strictEqual(st.get('eq'), text(first(12)));
    const keys = st.history().map((h) => h.changes[0].key);
    assert.ok(keys.length <= 4 && keys[keys.length - 1] === 'normalize', keys.join());
    eq.stop();
});

test('a page that reaches lower on the screen has longer sliders, the finger still where the slider is', async () => {
    const h = await open({}, { extra: 80 }), q = h.slider(0), low = (await open()).slider(0);
    assert.strictEqual(q.h, low.h + 80);
    await h.tap(mid(q), q.y + q.h / 2);
    await h.tap(mid(q), q.y + 16);
    assert.deepStrictEqual(h.eq.levels(), first(12));
    h.eq.stop();
});

test('while a slider moves it is sent now and then, its last place always; kept once when it is still, and at the app\'s end', async () => {
    const h = await open({}, { sendMs: 80, keepMs: 200 }), q = h.slider(0), y = (i) => q.y + 16 + i * 10;
    h.down(mid(q), y(0));
    for (let i = 2; i < 22; i++) { h.to(mid(q), y(i)); await sleep(10); }
    h.up(mid(q), y(21));
    assert.ok(h.sent.length >= 2 && h.sent.length < 8, h.sent.length + ' sent');
    assert.deepStrictEqual(h.writes, [], 'nothing written yet');
    await waitFor(() => h.writes.length === 2, 3000, 'kept');
    const last = h.eq.levels();
    assert.ok(last[0] < 0, String(last));
    assert.deepStrictEqual(h.sent[h.sent.length - 1], last);
    assert.deepStrictEqual(h.writes, [['eq', text(last), 'app'], ['eqOn', true, 'app']]);
    const n = h.sent.length;
    await sleep(300);
    assert.deepStrictEqual([h.writes.length, h.sent.length], [2, n], 'keeping it sends nothing more');
    await h.tap(mid(q), y(0)); h.eq.stop();
    assert.strictEqual(h.values.eq, text(first(12)), 'the app ends');
    await sleep(300);
    assert.strictEqual(h.writes.length, 3, 'and no more after');
});

test('settings put back from outside (Reset settings, their history) are taken over and sent; the page shows them', async () => {
    const h = await open({ eq: text(first(5)), eqOn: true });
    h.settings.set('eqOn', false); h.settings.set('eq', text(OFF));
    assert.deepStrictEqual([h.sent, h.shown(), h.eq.row.value()], [[OFF, OFF], OFF.map(String), 'Off']);
    assert.deepStrictEqual(h.told.slice(1), [['equalizer', { equalizer: 'off' }], ['equalizer', { equalizer: 'off' }]], 'for the debug log');
    assert.strictEqual(h.eq.changed('wheel'), false);
});

test('the service: sent once at start when it has another, and at a change; the same as the service\'s: nothing', () => Promise.all([
    withApp({ eq: text(first(6)), eqOn: true }, PREFS(OFF), async (x) => {
        await waitFor(() => x.sent().length, 3000, 'prefs eq');
        await sleep(400);
        assert.deepStrictEqual(x.sent().map((r) => r.eq), [first(6)], 'once');
        assert.deepStrictEqual(x.rows.map((r) => r.label), ['Equalizer'], 'its row in Settings');
        x.ctx.settings.set('eqOn', false);
        await waitFor(() => x.sent().length === 2, 3000, 'the change');
        assert.deepStrictEqual(x.svc.state.prefs.eq, OFF);
        x.ctx.settings.set('wheel', false);
        await sleep(200);
        assert.strictEqual(x.sent().length, 2, 'another setting sends nothing of it');
        const p = x.rows[0].open(); p.press(); p.move(2);
        await waitFor(() => x.sent().length === 3, 3000, 'from the page');
        assert.deepStrictEqual(x.svc.state.prefs.eq, first(8));
        kept = x.values;
    }).then(() => assert.strictEqual(kept.eq, text(first(8)), 'the app ended before it was written: it is now')),
    withApp({ eq: text(first(0, 6)), eqOn: true }, PREFS(first(0, 6)), async (x) => { await sleep(500); assert.deepStrictEqual(x.sent(), []); }),
    withApp({ eq: text(first(0, 6)) }, PREFS(OFF), async (x) => { await sleep(500); assert.deepStrictEqual(x.sent(), [], 'off'); }),
]));

test('a change the service did not get (it was ending) is sent again until it has it', () => withApp({ eq: text(first(6)), eqOn: true }, PREFS(OFF), async (x) => {
    await waitFor(() => String(x.svc.state.prefs.eq) === String(first(6)), 3000, 'the start');
    x.ctx.settings.set('eqOn', false);
    await waitFor(() => String(x.svc.state.prefs.eq) === String(OFF), 3000, 'the change');
    x.svc.state.prefs.eq = first(6);      // as if it had never come, or the service had begun anew
    await waitFor(() => String(x.svc.state.prefs.eq) === String(OFF), 5000, 'sent again');
    const n = x.sent().length;
    await sleep(2500);
    assert.strictEqual(x.sent().length, n, 'and no more once it has it');
}));

test('a service without an equalizer is never sent one', () => withApp({ eq: text(first(6)), eqOn: true }, PREFS(null), async (x) => {
    await sleep(400); x.ctx.settings.set('eqOn', false); await sleep(300);
    assert.deepStrictEqual(x.sent(), []);
}));

test('the page says what the app has to say about the service for as long as it is so, then its title again', async () => {
    let note = M.TOO_OLD_TEXT;
    const h = await open({ eq: text(first(5)), eqOn: true }, { note: () => note });
    assert.deepStrictEqual([h.texts().slice(0, 2), h.texts().indexOf('Equalizer'), h.shown()[0]], [[M.TOO_OLD_TEXT, 'On'], -1, '+5']);
    note = null;
    assert.deepStrictEqual([h.texts()[0], h.texts().indexOf(M.TOO_OLD_TEXT)], ['Equalizer', -1]);
});

test('for the debug log: the page opened, with its levels; then the levels once they rest, not each step on the way', async () => {
    const h = await open({ eq: text(first(5)) });
    assert.deepStrictEqual(h.told, [['screen', { screen: 'EQUALIZER', equalizer: 'off' }]]);
    await h.press(); h.turn(1); h.turn(1); h.turn(1);
    assert.strictEqual(h.told.length, 1, 'while it moves');
    await waitFor(() => h.told.length > 1, 2000, 'the levels');
    await sleep(100);
    assert.deepStrictEqual(h.told.slice(1), [['equalizer', { equalizer: text(h.eq.levels()) }]]);
    assert.notDeepStrictEqual(h.eq.levels(), OFF);
    // (what the service lets through: its debugclean.js)
    const c = createCleaner({ sessionFile: path.join(os.tmpdir(), 'cmocan-none.json') });
    h.told.forEach((x) => assert.deepStrictEqual(c.fields(x[1]), x[1]));
});

test('with the debug log on the service gets the page\'s event from the app itself', () => withApp({ debugShown: true, debugLog: true }, Object.assign(PREFS(OFF), { debugLog: true }), async (x) => {
    const lines = () => x.svc.requests.filter((r) => r.cmd === 'debug').reduce((l, r) => l.concat(r.lines), []).filter((l) => l.data && l.data.screen === 'EQUALIZER');
    await waitFor(() => x.app.state().service.prefs, 3000, 'the service\'s settings');
    x.rows[0].open();
    await waitFor(() => lines().length > 0, 3000, 'the event');
    assert.deepStrictEqual(lines().map((l) => [l.text, l.data.equalizer]), [['screen', 'off']]);
}));

test('a version before another: number by number; what is no version is not older', () => {
    [['0.1.9', '0.1.11'], ['0.1.11', '0.2.0'], ['0.9.9', '1.0.0']].forEach((v) => assert.deepStrictEqual([M.older(v[0], v[1]), M.older(v[1], v[0])], [true, false], v.join()));
    [['0.1.11', '0.1.11'], [null, '0.1.11'], ['0.1.9', undefined], ['0.0.0-fake', '0.1.11'], ['', '']].forEach((v) => assert.strictEqual(M.older(v[0], v[1]), false, String(v)));
});

const TELLS = { service: '0.1.9', app: '0.1.11' };
test('a service older than the app: said each time the app is opened, not again and again, and on the equalizer\'s page; no more once it is the new one', () => withApp({}, PREFS(null), async (x) => {
    const said = () => x.app.state().message === M.TOO_OLD_TEXT, page = () => { const r = new Recorder(1600, 520), out = []; r.text = (s) => { out.push(String(s)); }; x.rows[0].open().draw(r, themes.theme('m_tricolour')); return out[0]; };
    await waitFor(said, 3000, 'the warning');
    assert.strictEqual(page(), M.TOO_OLD_TEXT);
    x.app.act({ type: 'dismiss' });
    await sleep(350);
    assert.ok(!said(), 'once while it is open');
    x.seen.visible = false; await sleep(350);
    assert.ok(!said(), 'nobody looks');
    x.seen.visible = true;
    await waitFor(said, 3000, 'opened again');
    // it is there for some seconds; opened again after them, the same words are shown anew
    const drawn = () => { x.app.draw(); return x.seen.cv.has(M.TOO_OLD_TEXT); };
    assert.ok(drawn(), 'on the screen');
    x.seen.visible = false; x.seen.ahead = 6000; await sleep(350);
    assert.ok(!drawn(), 'its time is over');
    x.seen.visible = true;
    await waitFor(drawn, 3000, 'said anew');
    x.svc.state.version = '0.1.11'; x.app.act({ type: 'dismiss' });
    x.seen.visible = false; await sleep(350); x.seen.visible = true; await sleep(350);
    assert.deepStrictEqual([said(), page()], [false, 'Equalizer']);
}, TELLS));

test('opened on a page that shows no messages (no internet, an error, nothing playing): said at the next page that does, and the page stays as it is', () => withApp({}, PREFS(null), async (x) => {
    const screen = () => x.app.state().screen, drawn = (w) => { x.app.draw(); return x.seen.cv.has(w); };
    const again = async () => { x.seen.visible = false; await sleep(350); x.seen.visible = true; await sleep(350); };
    await waitFor(() => drawn(M.TOO_OLD_TEXT), 3000, 'the warning');
    x.seen.visible = false; x.svc.state.online = false;
    await waitFor(() => screen() === 'OFFLINE', 3000, 'offline');
    await again();
    assert.deepStrictEqual([screen(), drawn('No internet'), drawn(M.TOO_OLD_TEXT)], ['OFFLINE', true, false]);
    x.svc.state.online = true;
    await waitFor(() => screen() === 'LIBRARY' && drawn(M.TOO_OLD_TEXT), 3000, 'said once online');
    x.app.act({ type: 'error', code: 'tidal-error' });
    await again(); await again();
    assert.deepStrictEqual([screen(), drawn('TIDAL error'), drawn(M.TOO_OLD_TEXT)], ['ERROR', true, false]);
    x.app.act({ type: 'back' });
    await waitFor(() => screen() === 'LIBRARY' && drawn(M.TOO_OLD_TEXT), 3000, 'said after the error');
    x.app.act({ type: 'open-now-playing' });
    await again();
    assert.deepStrictEqual([screen(), x.app.state().message === M.TOO_OLD_TEXT], ['NOW_PLAYING', false]);
}, TELLS));

test('a service as new as the app, newer, or one that does not say: no warning', () => Promise.all(['0.1.11', '0.1.12', '0.0.0-fake'].map((v) => withApp({}, PREFS(OFF), async (x) => {
    await sleep(500);
    assert.notStrictEqual(x.app.state().message, M.TOO_OLD_TEXT, v);
}, { service: v, app: '0.1.11' }))));

run();

'use strict';
/**
 * Contract 9 in the app (apps/cmocan_tidal/debuglog.js): the setting "Debug log" is off and not in Settings until its word is
 * typed into the search, which TIDAL then never sees; sent as prefs {debugLog}; the app's own log lines, screens and presses go
 * to the service while it is on, and only then. A service with nowhere to send it to has no such setting. Against the fake service.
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
const { FIELDS } = require('../native/cmocan-tidal/debugclean');
const decodeJpeg = require('../apps/cmocan_tidal/jpeg');
const { createApp } = require('../apps/cmocan_tidal/tidal');
const D = require('../apps/cmocan_tidal/debuglog');

const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what) {
    const end = Date.now() + 4000;
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + (what || fn.toString()));
}
function fakeCtx(sets) {
    const setL = [], logs = [], values = {}, shown = [];
    SPEC.settings.forEach((x) => { values[x.key] = x.default; });
    Object.assign(values, sets || {});
    return {
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-data-')), values, logs, shows: (v) => shown.forEach((f) => f('MAIN', v)),
        log: { info(m) { logs.push(m); }, debug() {}, warn(m) { logs.push(m); }, error(m) { logs.push(m); } },
        ui: { onClick() {}, image: () => Promise.resolve(), isVisible: () => true, onVisible(fn) { shown.push(fn); }, close() {} },
        settings: { get: (k) => values[k], onChange: (fn) => setL.push(fn), set(k, v) { if (values[k] === v) return; values[k] = v; setL.forEach((f) => f(k, v)); } },
        theme: () => themes.theme('m_tricolour'), canvas: (w, h) => spyCanvas(w, h), loop: () => ({ stop() {}, kick() {} }),
        signals: { watch: () => Promise.resolve({ available: true }), proxy: () => Promise.reject(new Error('none')), call: () => Promise.reject(new Error('none')), on: () => Promise.reject(new Error('none')), onAvailable() {} },
        controller: { grab() {}, onInput() {} }, onTap() {}, spec: { id: SPEC.id, version: SPEC.version },
    };
}
/** the app against a service whose prefs are given; type(text): on the search page, as the keyboard does */
async function start(prefs, sets) {
    const sock = path.join(os.tmpdir(), 'cmocan-dbg-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in', prefs: Object.assign({ quality: 'HIGH' }, prefs) } });
    const ctx = fakeCtx(sets);
    const app = createApp(ctx, { socketPath: sock, pollMs: 60, searchMs: 40, perfMs: 1000, parked: parkedKit.watch(ctx, ctx.log), setImage() {}, decodeJpeg: decodeJpeg });
    await waitFor(() => app.state().service.login === 'logged-in');
    return { svc, ctx, app,
        type: (text) => { app.act({ type: 'open-search' }); Array.from(text).forEach((c) => app.act({ type: 'key', key: c })); },
        searched: () => svc.requests.filter((r) => r.cmd === 'search').map((r) => r.query),
        sent: () => svc.requests.filter((r) => r.cmd === 'prefs' && r.debugLog !== undefined).map((r) => r.debugLog),
        lines: () => svc.requests.filter((r) => r.cmd === 'debug').reduce((l, r) => l.concat(r.lines), []),
        end: () => { app.stop(); return svc.close(); } };
}
/** whether Settings offers it (the kit's rule: not hidden, and its `when` holds) */
const offered = (ctx, key) => { const s = SPEC.settings.filter((x) => x.key === key)[0]; return !s.hidden && Object.keys(s.when || {}).every((k) => [].concat(s.when[k]).indexOf(ctx.values[k]) >= 0); };

test('what the app requires is there in the car: of apps/cmocan_tidal only the .js files are installed, no app.json', () => {
    const dir = path.join(__dirname, '..', 'apps', 'cmocan_tidal'), files = fs.readdirSync(dir).filter((f) => /\.js$/.test(f));
    const missing = [];
    files.forEach((f) => (fs.readFileSync(path.join(dir, f), 'utf8').match(/require\('\.\/(?!kit\/)[^']+'\)/g) || []).forEach((r) => {
        const name = r.slice(11, -2);
        if (files.indexOf(name.replace(/\.js$/, '') + '.js') < 0) missing.push(f + ': ' + r);
    }));
    assert.deepStrictEqual(missing, []);
});

test('off and not offered; its label says what is sent and to whom', () => {
    const by = (k) => SPEC.settings.filter((s) => s.key === k)[0];
    assert.deepStrictEqual([by('debugLog').default, by('debugShown').default, by('debugShown').hidden], [false, false, true]);
    [/what you play and search/, /data about the car/, /developer/, /sentry\.io/].forEach((re) => assert.ok(re.test(by('debugLog').label), String(re)));
    assert.deepStrictEqual([offered(fakeCtx(), 'debugLog'), offered(fakeCtx(), 'debugShown'), offered(fakeCtx(), 'keepSongs')], [false, false, true]);
});

test('the word typed in the search shows it, and is never searched for; other words are; ticked, it goes to the service with the app\'s lines, screens and presses', async () => {
    const t = await start({ debugLog: false });
    try {
        t.type('debuglogs');
        await waitFor(() => t.searched().length === 1);
        assert.deepStrictEqual([t.searched(), t.ctx.values.debugShown], [['debuglogs'], false]);
        t.app.act({ type: 'key', key: 'CLEAR' });
        t.type(D.WORD);
        await waitFor(() => t.ctx.values.debugShown === true);
        await sleep(200);
        assert.deepStrictEqual([t.searched(), t.app.state().search.query, t.app.state().message], [['debuglogs'], '', 'Debug log is now in Settings']);
        assert.ok(offered(t.ctx, 'debugLog'));
        assert.deepStrictEqual([t.sent().filter((v) => v), t.lines()], [[], []], 'shown is not on');
        t.ctx.settings.set('debugLog', true);
        await waitFor(() => t.sent().indexOf(true) >= 0 && t.app.state().service.prefs.debugLog === true);
        t.app.input({ knob: 2 }); t.app.input({ tilt: 'W' });
        t.app.draw(); t.app.draw();
        t.app.act({ type: 'open-library' });
        t.svc.conns.slice().forEach((c) => c.destroy());   // the app logs that
        const said = (text, k, v) => t.lines().some((l) => l.text.indexOf(text) >= 0 && (!k || (l.data && (v === undefined ? l.data[k] !== undefined : l.data[k] === v))));
        await waitFor(() => said('the service closed the connection'), 'the app\'s line');
        assert.ok(said('app about', 'renderer', 'none') && said('app sample', 'app_mb') && said('screen', 'screen', 'LIBRARY') && said('act', 'act', 'open-library') && said('input', 'id', 'W') && said('input', 'turns', 2), JSON.stringify(t.lines()));
        const perf = (what) => t.lines().filter((l) => l.text === 'perf' && l.data.what === what).map((l) => l.data)[0];
        await waitFor(() => ['draw', 'press to picture', 'ask status', 'app late'].every(perf), 'how long things took: ' + JSON.stringify(t.lines().filter((l) => l.text === 'perf')));
        assert.deepStrictEqual([perf('draw').n, perf('press to picture').n, perf('draw').version], [2, 1, SPEC.version], 'one picture for the two presses');
        assert.ok(said('app about', 'started_ms') && said('app about', 'first_status_ms') && said('app about', 'version', SPEC.version) && said('app sample', 'version', SPEC.version));
        t.lines().forEach((l) => Object.keys(l.data || {}).forEach((k) => assert.ok(FIELDS.indexOf(k) >= 0, k + ' is a name the service takes')));
        assert.ok(!said('act', 'act', 'key'), 'no single letters');
        assert.strictEqual(t.svc.requests.filter((x) => x.cmd === 'debug')[0].app, SPEC.version);
        assert.ok(t.ctx.logs.some((l) => /the service closed the connection/.test(l)), 'the app\'s own log has it as before');
        t.ctx.settings.set('debugLog', false);
        await waitFor(() => t.sent().slice(-1)[0] === false && t.app.state().service.prefs.debugLog === false);
        const n = t.lines().length;
        t.app.act({ type: 'open-now-playing' });
        t.svc.conns.slice().forEach((c) => c.destroy());
        await sleep(400);
        assert.strictEqual(t.lines().length, n);
    } finally { await t.end(); }
});

test('a service with nowhere to send it to (or an older one): the word is a search like any other, the setting never shows and does not stay on', async () => {
    const t = await start({}, { debugShown: true, debugLog: true });
    try {
        await waitFor(() => t.ctx.values.debugShown === false && t.ctx.values.debugLog === false);
        t.type(D.WORD);
        await waitFor(() => t.searched().length === 1);
        assert.deepStrictEqual([t.searched(), t.ctx.values.debugShown, t.sent(), t.lines()], [[D.WORD], false, [], []]);
    } finally { await t.end(); }
});

test('on in the app and off in the service (its state was lost): sent once', async () => {
    const t = await start({ debugLog: false }, { debugShown: true, debugLog: true });
    try { await waitFor(() => t.sent().length); await sleep(200); assert.deepStrictEqual(t.sent(), [true]); } finally { await t.end(); }
});

test('the setting and the service differ: sent again until they agree, both ways, not with every status', async () => {
    const v = { debugShown: true, debugLog: false }, asked = [];
    let clock = 1000;
    const d = D.createDebugLog({ log: { info() {}, warn() {}, error() {}, debug() {} }, settings: { get: (k) => v[k], set(k, x) { v[k] = x; } }, now: () => clock });
    const lost = (cmd, p) => { if (cmd === 'prefs') asked.push(p.debugLog); return Promise.resolve({ ok: false, error: 'no-service' }); };
    const minute = (service) => { for (let i = 0; i < 120; i++) { clock += 500; d.poll({ debugLog: service }, lost); } };
    for (const way of [false, true]) {
        v.debugLog = way; asked.length = 0;
        d.changed('debugLog', { debugLog: !way }, lost);
        assert.deepStrictEqual(asked, [way]);
        d.poll({ debugLog: !way }, lost);
        assert.strictEqual(asked.length, 1, 'not at once again');
        minute(!way);
        assert.ok(asked.length >= 6 && asked.length <= 31 && asked.every((x) => x === way), JSON.stringify(asked));
        asked.length = 0;
        minute(way);
        assert.deepStrictEqual(asked, [], 'they agree');
    }
});

test('lines the service did not get (the connection broke) are sent again, in their order; not ones it refused, nor after it was turned off', async () => {
    const v = { debugShown: true, debugLog: true }, got = [], on = { debugLog: true };
    const d = D.createDebugLog({ log: { info() {}, warn() {}, error() {}, debug() {} }, settings: { get: (k) => v[k], set(k, x) { v[k] = x; } }, now: () => 1000 });
    const poll = async (answer, prefs) => { d.poll(prefs || on, (cmd, p) => { if (cmd === 'debug') got.push(p.lines.map((l) => l.text)); return Promise.resolve(answer); }); await sleep(0); };
    const lost = { ok: false, error: 'no-service' }, fine = { ok: true };
    d.log.info('one'); d.log.info('two');
    await poll(lost);
    d.log.info('three');
    await poll(fine); await poll(fine);
    const first = ['one', 'two', 'app about', 'app sample'];
    assert.deepStrictEqual(got.splice(0), [first, first.concat('three')]);
    d.log.info('refused');
    await poll({ ok: false, error: 'bad-request' }); await poll(fine);
    assert.deepStrictEqual(got.splice(0), [['refused']]);
    // off and on again before the answer: what was kept before is gone
    d.log.info('before');
    let answer;
    d.poll(on, () => new Promise((r) => { answer = r; }));
    const quiet = () => Promise.resolve(fine);
    v.debugLog = false; d.changed('debugLog', on, quiet); v.debugLog = true; d.changed('debugLog', on, quiet);
    answer(lost); await sleep(0);
    d.log.info('after');
    await poll(fine);
    assert.ok(got.length === 1 && got[0].indexOf('after') >= 0 && got[0].indexOf('before') < 0, JSON.stringify(got));
});

test('ticked off just as the service restarts: the service hears it', async () => {
    const t = await start({ debugLog: false }, { debugShown: true, debugLog: true });
    try {
        await waitFor(() => t.app.state().service.prefs.debugLog === true);
        t.svc.conns.slice().forEach((c) => c.destroy());
        t.ctx.settings.set('debugLog', false);
        await waitFor(() => t.app.state().service.prefs.debugLog === false, 'off in the service');
        assert.strictEqual(t.sent().slice(-1)[0], false);
    } finally { await t.end(); }
});

test('how long things take: nothing of the time it was off, whether never on or turned off and on again', async () => {
    const t = await start({ debugLog: false }, { debugShown: true });
    const perf = (what) => t.lines().filter((l) => l.text === 'perf' && l.data.what === what).map((l) => l.data.n);
    const turn = async (v) => { t.ctx.settings.set('debugLog', v); await waitFor(() => t.app.state().service.prefs.debugLog === v, 'the service has it'); };
    try {
        for (let i = 0; i < 40; i++) { t.app.input({ tilt: 'W' }); t.app.draw(); }
        await sleep(1100);
        await turn(true);
        for (let i = 0; i < 3; i++) { t.app.input({ tilt: 'W' }); t.app.draw(); }
        await waitFor(() => perf('draw').length && perf('press to picture').length, 'the first ones');
        assert.deepStrictEqual([perf('draw')[0], perf('press to picture')[0]], [3, 3]);
        const n = perf('draw').length;
        t.app.draw(); t.app.draw();
        await turn(false);
        for (let i = 0; i < 40; i++) t.app.draw();
        await turn(true);
        t.app.draw();
        await waitFor(() => perf('draw').length > n, 'after it was off');
        assert.deepStrictEqual(perf('draw').slice(n), [1]);
    } finally { await t.end(); }
});

test('from a press to its picture: not when the screen was left without one, nor after ten seconds', async () => {
    const t = await start({ debugLog: true }, { debugShown: true, debugLog: true }), real = process.hrtime;
    const perf = () => t.lines().filter((l) => l.text === 'perf' && l.data.what === 'press to picture').map((l) => l.data);
    try {
        t.app.input({ tilt: 'W' }); t.ctx.shows(false); t.ctx.shows(true); t.app.draw();
        t.app.input({ tilt: 'W' });
        process.hrtime = (from) => { const x = real(); x[0] += 11; if (!from) return x; const d = (x[0] - from[0]) * 1e9 + x[1] - from[1]; return [Math.floor(d / 1e9), d % 1e9]; };
        t.app.draw();
        t.app.input({ tilt: 'W' }); t.app.draw();
        await waitFor(() => perf().length, 'the one that counts');
        assert.strictEqual(perf()[0].n, 1);
        assert.ok(perf()[0].max_ms < 2000, JSON.stringify(perf()[0]));
    } finally { process.hrtime = real; await t.end(); }
});

test('off: no line, act or screen is kept for later; on: of what the audio manager answers only the numbers and states', () => {
    const v = { debugShown: true, debugLog: false }, asked = [], out = [];
    const d = D.createDebugLog({ log: { info(m) { out.push(m); }, warn(m) { out.push(m); }, error(m) { out.push(m); }, debug() {} }, settings: { get: (k) => v[k], set(k, x) { v[k] = x; } }, now: () => 1000 });
    ['info', 'warn', 'error'].forEach((k) => d.log[k]('while off ' + k));
    d.event('act', { act: 'while off' }); d.screen({ screen: 'while off' }); d.input({ tilt: 'W' });
    v.debugLog = true;
    d.log.info('while on');
    const lists = ['car volume: not in the list of sinks: {"listMainSinks":[{"sinkID":1024,"name":"iPhone von Ana","volume":7,"muteState":"MS_UNMUTED","sinkClassID":3},{"sinkID":7,"name":"Ana\'s Bud...', 'car audio: connect {"amError":"E_OK","mainConnectionID":7,"displayName":"Ana iPhone"}',
        'car audio: 287 is in use (5) and claimed by no app (the car brought it back): ending it [{"mainConnectionID":5,"sourceID":287,"sourceName":"Ana"}]'];
    lists.forEach((l) => d.log.info(l));
    d.poll({ debugLog: true }, (cmd, p) => { asked.push([cmd, p]); return Promise.resolve({ ok: true }); });
    const lines = asked.filter((a) => a[0] === 'debug')[0][1].lines, text = lines.map((l) => l.text);
    assert.ok(JSON.stringify(lines).indexOf('while off') < 0 && lines.every((l) => l.text !== 'input'), JSON.stringify(lines));
    assert.deepStrictEqual(text.filter((x) => !/^app /.test(x)), ['while on', 'car volume: not in the list of sinks: sinkID=1024 volume=7 muteState=MS_UNMUTED sinkID=7', 'car audio: connect amError=E_OK mainConnectionID=7',
        'car audio: 287 is in use (5) and claimed by no app (the car brought it back): ending it mainConnectionID=5 sourceID=287']);
    assert.deepStrictEqual(out.slice(-3), lists, 'the app\'s own log has them as before');
});

test('turned off and on again with no status between: the processor\'s share is not told for the time it was off', () => {
    const v = { debugShown: true, debugLog: true }, sent = [];
    let clock = 1e12;
    const dl = D.createDebugLog({ log: { info() {}, warn() {}, error() {} }, settings: { get: (k) => v[k] }, version: '1.0.0', now: () => clock });
    const ask = (cmd, p) => { if (cmd === 'debug') sent.push.apply(sent, p.lines); return Promise.resolve({ ok: true }); };
    const minute = () => { clock += 60001; dl.poll({ debugLog: true }, ask); return sent.filter((l) => l.text === 'app sample').map((l) => l.data.app_cpu_pct !== undefined); };
    assert.deepStrictEqual(minute(), [false]);
    assert.deepStrictEqual(minute(), [false, true]);
    v.debugLog = false; dl.changed('debugLog', { debugLog: true }, ask);
    v.debugLog = true; dl.changed('debugLog', { debugLog: true }, ask);
    assert.deepStrictEqual(minute(), [false, true, false]);
    assert.deepStrictEqual(minute(), [false, true, false, true]);
});

test('the lines kept: the last 60, cut, none of the service\'s own; what one request cannot take goes with the next', () => {
    const v = { debugShown: true, debugLog: true }, out = [], asked = [];
    let clock = 1000;
    const d = D.createDebugLog({ log: { info(m) { out.push(m); }, warn() {}, error() {}, debug() {} }, settings: { get: (k) => v[k], set(k, x) { v[k] = x; } }, version: '1.2.3', now: () => clock });
    const poll = () => { const n = asked.length; d.poll({ debugLog: true }, (cmd, p) => { asked.push([cmd, p]); return Promise.resolve({ ok: true }); }); return asked.length > n ? asked[n][1].lines : null; };
    assert.deepStrictEqual(poll().map((l) => l.text), ['app about', 'app sample']);
    for (let i = 0; i < 80; i++) d.log.info('line ' + i);
    d.log.info('svc: 12:00:00 play');
    d.log.error('draw', new Error('x'.repeat(2000)));
    assert.strictEqual(out.length, 81);
    const l = poll();
    assert.deepStrictEqual([l.length, l[0].text, l[59].level, l[59].text.length], [60, 'line 21', 'error', 900]);
    assert.strictEqual(poll(), null, 'nothing left');
    clock += 61000;
    assert.deepStrictEqual(poll().map((x) => x.text), ['app sample'], 'once a minute');
    for (let i = 0; i < 60; i++) d.log.warn('\u0001'.repeat(900));
    let n = 0;
    for (let x = poll(); x; x = poll()) { n += x.length; assert.ok(JSON.stringify(x).length < 60000, String(JSON.stringify(x).length)); }
    assert.strictEqual(n, 60);
});

run();

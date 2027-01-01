'use strict';
/**
 * Contract 9: what the debug log can tell of a song that sounds wrong after the car slept: the player's device counters told
 * and summed (native/cmocan-tidal/debugsound.js), the sleep seen, and our connection to the speakers from the app
 * (apps/cmocan_tidal/routelog.js). That it only looks: car_audio.js asks and does the same with it as without.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until } = require('./fakes/service_harness');
const { createFileServer, track, rmrf } = require('./fakes/fake_tidal_module');
const { createSound, createWake } = require('../native/cmocan-tidal/debugsound');
const { createCleaner, FIELDS } = require('../native/cmocan-tidal/debugclean');
const { createRouteLog } = require('../apps/cmocan_tidal/routelog');
const { createAudio } = require('../apps/cmocan_tidal/audio');

const tick = (x) => Object.assign({ ev: 'tick', pos: 1, state: 'playing', buffered: 3, dropped: 0, xruns: 0, taken: 24000, taken_ms: 500, again: 0, part: 1, late_ms: 0.3, delay_min_ms: 40, delay_max_ms: 60 }, x);

test('the device as it should be: nothing told, the song summed; xruns, a late thread, an empty device, a wrong rate: each told, with the load', () => {
    let clock = 0;
    const got = [], s = createSound({ event: (n, f) => got.push(Object.assign({ n }, f)), load: () => ({ load1: 3, freq_mhz: 800 }), mono: () => clock });
    const run1 = (x, n) => { for (let i = 0; i < (n || 1); i++) { clock += 500; const t = tick(x); assert.deepStrictEqual(P.validatePlayerEvent ? P.validatePlayerEvent(t) : [], []); s.tick(t); } };
    run1({ delay_min_ms: 0, state: 'buffering', taken: 0 }, 3); run1({}, 50);
    assert.deepStrictEqual(got, []);
    assert.deepStrictEqual(s.end(), { xruns: 0, dropped: 0, again: 0, part: 50, late_ms: 0.3, ticks: 50, delay_min_ms: 40, delay_max_ms: 60, abnormal: 0, rate_hz: 48000 });
    assert.strictEqual(s.end(), null, 'none played');
    run1({}, 10);
    run1({ xruns: 3 });
    assert.deepStrictEqual([got.length, got[0].n, got[0].xruns, got[0].load1, got[0].freq_mhz], [1, 'sound', 3, 3, 800]);
    run1({ xruns: 4 }); run1({ xruns: 6 });
    assert.strictEqual(got.length, 1, 'not again within 5 s');
    run1({ xruns: 6 }, 10);
    assert.deepStrictEqual([got.length, got[1].xruns, got[1].ticks], [2, 3, 2], 'the ones between, counted');
    run1({ xruns: 6, late_ms: 90 }, 1); run1({ xruns: 6 }, 11);
    assert.strictEqual(got[2].late_ms, 90);
    run1({ xruns: 6, delay_min_ms: 1 }, 1); run1({ xruns: 6 }, 11);
    assert.strictEqual(got[3].delay_min_ms, 1);
    run1({ xruns: 6, taken: 22050 }, 40);
    assert.ok(got.length >= 5 && got.slice(4).some((g) => Math.abs(g.rate_hz - 44100) < 1500), JSON.stringify(got.slice(4)));
    const sum = s.end();
    assert.deepStrictEqual([sum.xruns, sum.late_ms, sum.delay_min_ms], [6, 90, 1]);
    // the processor: of the player and of its equalizer, over the ticks that sounded; the equalizer told when it was the same all along
    const cost = (eqs) => { s.tick(tick({ taken: 0, taken_ms: 0, cpu_ms: 30, eq_ms: 1 }), eqs[0]); eqs.forEach((e) => s.tick(tick({ cpu_ms: 20, eq_ms: 2.5 }), e)); s.tick(tick({ state: 'paused', cpu_ms: 400, eq_ms: 0 }), eqs[0]); const x = s.end(); return [x.player_cpu_pct, x.eq_cpu_pct, x.equalizer]; };
    assert.deepStrictEqual([cost(['6 0', '6 0', '6 0']), cost(['off', 'off']), cost(['off', '6 0', '6 0'])], [[4, 0.5, '6 0'], [4, 0.5, 'off'], [4, 0.5, 'changed']]);
    // a song that is wrong all along: 60 lines at most
    const n = got.length;
    for (let i = 1; i < 1000; i++) run1({ xruns: i });
    assert.strictEqual(got.length - n, 60);
    s.end();
    s.tick({ ev: 'tick', pos: 1, state: 'playing', buffered: 1, dropped: 0 });
    assert.strictEqual(s.end(), null, 'an older player says nothing of it');
});

test('asleep: the boot clock went on and the monotonic one stood; not run; the time of day set; the route is the old one until it is made anew', () => {
    const c = { mono: 1000, boot: 5000, now: 1e12 }, got = [], lines = [];
    const w = createWake({ mono: () => c.mono, boot: () => c.boot, now: () => c.now, event: (n, f) => got.push([n, f]), log: (l) => lines.push(l) });
    const go = (mono, boot, now) => { c.mono += mono; c.boot += boot; c.now += now; w.check(); };
    w.check(); go(5000, 5000, 5000); go(5000, 5040, 5010);
    assert.deepStrictEqual([got, w.fields()], [[], {}]);
    go(5000, 5000 + 90 * 60000, 5000 + 90 * 60000);
    assert.deepStrictEqual([got, lines, w.fields()], [[['woke', { asleep_min: 90, jump_s: 0 }]], ['woke after 90 min asleep'], { awake_min: 0, old_route: true }]);
    go(60000, 60000, 60000); w.routed();
    assert.deepStrictEqual(w.fields(), { awake_min: 1, old_route: false });
    assert.strictEqual(w.slept(), 4040 + 90 * 60000);
    go(5000, 5000, 3605000);
    go(3600000, 3600000, 3600000);
    assert.deepStrictEqual(got.slice(1), [['time set', { jump_s: 3600 }], ['stood still', { gap_s: 3600, jump_s: 0 }]]);
    assert.strictEqual(w.fields().old_route, true);
    c.boot = null; w.check(); assert.strictEqual(w.slept(), null);
});

/** an audio manager: what was asked of it, in order */
function manager() {
    const m = { asked: [], list: [], next: 7 };
    m.signals = { proxy: (i) => Promise.resolve(i), onAvailable: (p, fn) => fn(true), call: (p, method, a) => {
        m.asked.push([method, a]);
        if (method === 'getListMainConnections') return Promise.resolve({ listConnectionID: m.list.slice() });
        if (method === 'connect') { const c = { mainConnectionID: m.next++, sourceID: a.sourceID, sinkID: a.sinkID, delay: 0, connectionState: 'CS_CONNECTED' }; m.list.push(c); return Promise.resolve({ amError: 'E_OK', mainConnectionID: c.mainConnectionID }); }
        if (method === 'disconnect') { m.list = m.list.filter((c) => c.mainConnectionID !== a.mainConnectionID); return Promise.resolve({ amError: 'E_OK' }); }
        return Promise.resolve({});
    } };
    return m;
}
/** a play, a pause, a play that the car's radio takes over; the time between moved by hand */
async function story(wrap) {
    const m = manager(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-287-')), real = Date.now;
    let ahead = 0;
    Date.now = () => real() + ahead;
    try {
        const a = createAudio({ signals: wrap ? wrap.wrap(m.signals) : m.signals, log: { info() {}, warn() {} }, file: path.join(dir, 'c.json'), claimDir: path.join(dir, 'claims'), bootId: () => 'b', send() {} });
        const go = async (state, ms) => { ahead += ms; a.update({ track: { id: 1 }, state: state }); await new Promise((r) => setTimeout(r, 30)); if (wrap) wrap.update(a.state()); };
        await go('playing', 0); await go('playing', 2500); await go('paused', 6000); await go('playing', 6000); await go('playing', 3600000);
        m.list = [{ mainConnectionID: 40, sourceID: 12, sinkID: 1024, delay: 0, connectionState: 'CS_CONNECTED' }];
        await go('playing', 2500);
    } finally { Date.now = real; rmrf(dir); }
    return m.asked;
}

test('the connection to the speakers: made, ended, lost, with its number and age, the whole list; car_audio.js asks the same with and without it', async () => {
    const got = [];
    const r = createRouteLog({ event: (n, f) => got.push(Object.assign({ n }, JSON.parse(JSON.stringify(f)))), now: () => Date.now() });
    const plain = await story(null), seen = await story(r);
    assert.deepStrictEqual(seen, plain, 'nothing asked, connected or ended because of it');
    const route = got.filter((g) => g.n === 'route');
    assert.deepStrictEqual(route.map((g) => [g.act, g.connection, g.ok]), [['connect', 7, true], ['disconnect', 7, true], ['connect', 8, true], ['lost', 8, undefined]]);
    assert.ok(Math.abs(route[1].age_min - 8.5 / 60) < 0.02 && route[3].age_min > 59, JSON.stringify(route));
    const lists = got.filter((g) => g.n === 'connections');
    assert.ok(lists.some((l) => l.connections === 'mainConnectionID=7 sourceID=287 sinkID=1024 delay=0 connectionState=CS_CONNECTED' && l.count === 1 && l.connection === 7), JSON.stringify(lists));
    assert.ok(lists.some((l) => l.others === '12' && /sourceID=12/.test(l.connections)), 'which source took over');
    assert.ok(lists.length < plain.filter((q) => q[0] === 'getListMainConnections').length + 1);
    // the same list again only when asked for
    const n = got.length, w = r.wrap(manager().signals);
    await w.call('p', 'getListMainConnections', {}); await w.call('p', 'getListMainConnections', {});
    const m = got.length;
    await w.call('p', 'getListMainConnections', {});
    assert.strictEqual(got.length, m); r.next('wake');
    await w.call('p', 'getListMainConnections', {});
    assert.deepStrictEqual([got.length - m, got[got.length - 1].why, m > n], [1, 'wake', true]);
    // of a connection only its numbers and its state: a field more may be a phone's name
    const odd = manager(), wo = createRouteLog({ event: (k, f) => got.push(Object.assign({ n: k }, JSON.parse(JSON.stringify(f)))), now: () => 1000 }), at = got.length;
    odd.list = [{ mainConnectionID: 5, sourceID: 12, sourceName: 'iPhone von Ana', sinkID: 'Ana', delay: 0, connectionState: 'Ana iPhone', owner: 'Ana', extra: 7 }];
    const so = odd.signals.call;
    odd.signals.call = (p, method, args) => (method === 'connect' ? Promise.resolve({ amError: 'E_NOT_POSSIBLE for Ana iPhone' }) : so(p, method, args));
    await wo.wrap(odd.signals).call('p', 'getListMainConnections', {});
    await wo.wrap(odd.signals).call('p', 'connect', { sourceID: 287 });
    assert.deepStrictEqual([got.length - at, got[at].connections, got[at + 1].error], [2, 'mainConnectionID=5 sourceID=12 delay=0', 'no answer']);
    const c = createCleaner({});
    got.forEach((g) => { const f = Object.assign({}, g); delete f.n; const out = c.fields(f); Object.keys(f).forEach((k) => assert.ok(FIELDS.indexOf(k) >= 0 && (f[k] === '' || (out[k] !== undefined && (typeof f[k] !== 'string' || out[k] === f[k]))), k + ': ' + f[k] + ' > ' + out[k])); });
});

test('the real service: the head unit slept, the next song sounds wrong on the old connection; then a new one is made: the log tells it', async () => {
    const got = [], srv = http.createServer((q, r) => { const b = []; q.on('data', (d) => b.push(d)); q.on('end', () => { JSON.parse(Buffer.concat(b).toString().split('\n')[2]).items.forEach((e) => got.push(e)); r.end('{}'); }); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-snd-')), player = path.join(dir, 'p.js');
    fs.writeFileSync(player, 'const s=(x)=>console.log("MGU "+JSON.stringify(x));process.stdin.resume();let n=0;s({ev:"open",codec:"aac",rate:44100,channels:2,duration:9});setInterval(()=>{n++;s({ev:"tick",pos:n/2,state:"playing",buffered:3,dropped:0,' +
        'cpu_ms:20,eq_ms:1,xruns:n*2,taken:21000,taken_ms:500,again:4,part:1,late_ms:1,delay_min_ms:2,delay_max_ms:9});if(n===30)s({ev:"end"});if(n>30)process.exit(0);},10);process.on("SIGTERM",()=>process.exit(0));');
    const files = await createFileServer({ size: 50000 });
    let slept = 0;
    const h = await startService({ client: true, files: { 'session.json': JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'aaaaaaaaaaaaaaaaaaaa', refreshToken: 'bbbbbbbbbbbbbbbbbbbb', expiresAt: 1795000000000, userId: 775533199, countryCode: 'RO' }), 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true, eq: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0] }) },
        tidal: { library: { search: [track(5, 'Slow One')] }, streamUrl: (id, q) => ({ url: files.url('t' + id), codec: 'aac', quality: q }) },
        service: { clientEnv: { CMOCAN_NETX: path.join(__dirname, '..', 'native', 'cmocan-tidal', 'lib', 'netx.js') }, debugDest: { url: 'http://127.0.0.1:' + srv.address().port + '/api/1/envelope/', key: '0123456789abcdef0123456789abcdef' },
            debugTimes: { sendMs: 20, moreMs: 20, firstMs: 20 }, debugClocks: { boot: () => process.hrtime()[0] * 1000 + 1e6 + slept }, tickMs: 20, playerArgs: [player], savedSpace: () => Promise.resolve({ kind: 'flash', avail: 5e9 }) } });
    const of = (body, f) => got.filter((e) => e.body === body && Object.keys(f || {}).every((k) => e.attributes[k] && e.attributes[k].value === f[k]))[0];
    const play = async () => { const n = h.spawns.length; await h.req({ cmd: 'play', tracks: [5], index: 0 }); await until(() => h.spawns.length > n && h.status().then((s) => s.player.state === 'idle'), 8000, 'over'); };
    try {
        await h.req({ cmd: 'search', query: 'x' });
        await h.sleep(60);
        slept = 100 * 60000;
        await until(() => of('woke after 100 min asleep') && of('woke'), 5000, 'the wake');
        await play();
        await until(() => of('sound of a song', { old_route: true }), 5000, 'the sum');
        const s = of('sound of a song').attributes, one = of('sound', { old_route: true }).attributes;
        assert.deepStrictEqual([s.title.value, s.xruns.value, s.rate_hz.value, s.abnormal.value > 0, !!s.awake_min, s.player_cpu_pct.value, s.eq_cpu_pct.value, s.equalizer.value], ['Slow One', 62, 42000, true, true, 4, 0.2, '3 0 0 0 0 0 0 0 0 0']);
        assert.ok(one.xruns.value > 0 && one.load1 && one.at_s, JSON.stringify(one));
        await h.req({ cmd: 'debug', app: '0.1.8', lines: [{ level: 'info', text: 'route', data: { act: 'connect', connection: 9, ok: true } }] });
        await play();
        await until(() => of('sound of a song', { old_route: false }) && of('route', { act: 'connect', connection: 9 }), 5000, 'the new route');
        assert.ok(of('start', { old_route: true }) && of('start', { old_route: false }));
        // the unit's processor since the last one that was told; after the log was off: not of that time
        const told = () => got.filter((e) => e.body === 'sound').map((e) => e.attributes.cpu_pct !== undefined);
        assert.deepStrictEqual(told(), [false, true]);
        await h.req({ cmd: 'prefs', debugLog: false });
        await h.req({ cmd: 'prefs', debugLog: true });
        await play();
        await until(() => told().length === 3, 5000, 'the third');
        assert.deepStrictEqual(told(), [false, true, false]);
    } finally { await h.close(); await files.close(); srv.close(); rmrf(dir); }
}, { timeout: 30000 });

run();

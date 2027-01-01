'use strict';
/**
 * The equalizer in the service (contract 10): prefs {eq: [ten levels]}, kept in prefs.json and shown in status.prefs; a
 * player starts with it (MGU_EQ), and the one playing is told of a change (`eq` on its fd 3). Off (all 0): no MGU_EQ. Runs the
 * real service with the fake TIDAL module and the fake player.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, FAKE_PLAYER } = require('./fakes/service_harness');
const { createFileServer, track } = require('./fakes/fake_tidal_module');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const OFF = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], SET = [6, 4, 0, 0, -3, 0, 0, 0, 2, -2], ENDS = [12, 0, 0, 0, 0, 0, 0, 0, 0, -12];
/** OFF with its first levels replaced */
const first = function () { const a = Array.from(arguments); return a.concat(OFF.slice(a.length)); };
const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
async function withService(prefs, fn) {
    const files = await createFileServer({ size: 2000 });
    const env = { FAKE_TICK_MS: '20', FAKE_SECONDS: '1000' };
    const h = await startService({ client: true, files: Object.assign({ 'session.json': SESSION }, prefs ? { 'prefs.json': JSON.stringify(Object.assign({ version: 1, quality: 'HIGH' }, prefs)) } : {}),
        tidal: { library: { search: [track(1, 'One'), track(2, 'Two')] }, streamUrl: (id, quality) => ({ url: files.url('t' + id), codec: 'aac', quality: quality, gain: null }) },
        service: { playerEnv: env, videoBin: process.execPath, videoArgs: [FAKE_PLAYER, '--video'] } });
    env.FAKE_CTL = path.join(h.stateDir, 'ctl');
    h.told = () => { try { return fs.readFileSync(env.FAKE_CTL, 'utf8').split('\n').filter((l) => /^eq/.test(l)); } catch (e) { return []; } };
    h.kept = () => JSON.parse(fs.readFileSync(path.join(h.stateDir, 'prefs.json'), 'utf8'));
    h.eqEnv = () => h.spawns.map((s) => s.env.MGU_EQ);
    h.playing = (i) => until(() => h.status().then((s) => s.player.state === 'playing' && s.player.queueIndex === i), 8000, 'item ' + i + ' playing');
    try { await fn(h); } finally { await h.close(); await files.close(); }
}

test('off by default; set, it is kept in prefs.json and in status; another setting keeps it', () => withService(null, async (h) => {
    assert.deepStrictEqual((await h.status()).prefs.eq, OFF);
    const a = await h.req({ id: 79, cmd: 'prefs', eq: SET });
    assert.deepStrictEqual(a, { id: 79, ok: true, prefs: { quality: 'HIGH', videoHeight: 720, normalize: false, keepSongs: false, eq: SET } }, 'the contract\'s example');
    await until(() => fs.existsSync(path.join(h.stateDir, 'prefs.json')), 4000, 'written down');
    assert.deepStrictEqual(h.kept().eq, SET);
    assert.deepStrictEqual(P.validateState('prefs', h.kept()), []);
    await h.req({ cmd: 'prefs', videoHeight: 480, normalize: true });
    await h.req({ cmd: 'mode', shuffle: true });
    const s = await h.status();
    assert.deepStrictEqual([s.prefs.eq, h.kept().eq], [SET, SET]);
    assert.deepStrictEqual(P.validateAnswer('status', { id: 1, ok: true, state: s }), []);
}));

test('anything but ten whole numbers from -12 to 12 is bad-request and changes nothing', () => withService({ eq: SET }, async (h) => {
    for (const v of [null, 5, SET.join(' '), [], [6, 0, -2], OFF.slice(1), OFF.concat(0), first(13), first(0, -13), first(0.5), first('6'), first(null), Object.assign({ length: 10 }, OFF)]) {
        assert.strictEqual((await h.req({ cmd: 'prefs', eq: v })).error, 'bad-request', JSON.stringify(v));
    }
    assert.deepStrictEqual([(await h.status()).prefs.eq, h.kept().eq], [SET, SET]);
}));

test('a prefs.json without it is off, its other settings kept; one that is not valid is replaced, as for the others', () => Promise.all([
    withService({ videoHeight: 1080 }, async (h) => { const p = (await h.status()).prefs; assert.deepStrictEqual([p.eq, p.videoHeight], [OFF, 1080]); }),
    withService({ videoHeight: 1080, eq: first(99) }, async (h) => { const p = (await h.status()).prefs; assert.deepStrictEqual([p.eq, p.videoHeight], [OFF, 720]); }),
]));

test('the players: none has MGU_EQ while it is off; a change goes to the one playing, once, and the next starts with it; off again: told, and none', () => withService(null, async (h) => {
    await h.req({ cmd: 'play', tracks: [1, 2], index: 0 });
    await h.playing(0);
    await h.req({ cmd: 'prefs', eq: OFF });
    await h.req({ cmd: 'prefs', eq: ENDS });
    await h.req({ cmd: 'prefs', eq: ENDS });
    await until(() => h.told().length, 4000, 'the player is told');
    await h.req({ cmd: 'next' });
    await h.playing(1);
    assert.deepStrictEqual(h.eqEnv(), [undefined, ENDS.join(' ')]);
    await h.req({ cmd: 'prefs', eq: OFF });
    await until(() => h.told().length > 1, 4000, 'off is told');
    assert.deepStrictEqual(h.told(), ['eq ' + ENDS.join(' '), 'eq ' + OFF.join(' ')]);
    await h.req({ cmd: 'prev' });
    await h.playing(0);
    assert.deepStrictEqual(h.eqEnv(), [undefined, ENDS.join(' '), undefined]);
}));

test('with nothing playing a change is only kept', () => withService(null, async (h) => {
    assert.strictEqual((await h.req({ cmd: 'prefs', eq: first(0, 3) })).ok, true);
    assert.deepStrictEqual([h.spawns.length, h.told()], [0, []]);
}));

test('a slider moving: each step is heard at once, one is written down; the service ending writes the last one', () => withService(null, async (h) => {
    await h.req({ cmd: 'play', tracks: [1], index: 0 });
    await h.playing(0);
    const wrote = [], real = fs.renameSync;
    fs.renameSync = function (a, b) { if (/prefs\.json$/.test(b)) wrote.push(JSON.parse(fs.readFileSync(a, 'utf8')).eq); return real.apply(fs, arguments); };
    try {
        for (let i = 1; i <= 8; i++) { await h.req({ cmd: 'prefs', eq: first(i) }); assert.deepStrictEqual((await h.status()).prefs.eq, first(i)); }
        await until(() => h.told().length === 8, 4000, 'the player is told each');
        assert.deepStrictEqual(wrote, [], 'nothing written while it moves');
        await until(() => wrote.length, 4000, 'written');
        await new Promise((r) => setTimeout(r, 300));
        assert.deepStrictEqual(wrote, [first(8)]);
        await h.req({ cmd: 'prefs', eq: first(-3) });
        await h.svc.stop(0);
        assert.deepStrictEqual(wrote.slice(-1), [first(-3)]);
    } finally { fs.renameSync = real; }
}));

run();

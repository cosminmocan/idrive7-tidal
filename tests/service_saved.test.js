'use strict';
/**
 * C1: no internet for a while, or none at all. The next two tracks are loaded into memory ahead of play; a track listened
 * to is kept in the car (prefs keepSongs), encrypted, and plays from there with no internet; when there is no more room the
 * ones listened to most, lately more than long ago, stay; at most 2 GB, and 1 GB of the storage always stays free. The real service, the real client child, the fake
 * player (it records what it was given) and a local file server for TIDAL's.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, sleep } = require('./fakes/service_harness');
const { createFileServer, pattern, track, rmrf } = require('./fakes/fake_tidal_module');
const SV = require('../native/cmocan-tidal/saved');
const { createTrackData } = require('../native/cmocan-tidal/trackdata');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const GB = 1024 * 1024 * 1024;
const session = (userId) => JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: userId, countryCode: 'RO' });
const PREFS = JSON.stringify({ version: 1, quality: 'HIGH', keepSongs: true });
const SIZE = 600001;
const roomy = () => Promise.resolve({ kind: 'flash', avail: 10 * GB });

function setup(files, x) {
    const o = x || {};
    return startService({ client: true, record: true, files: Object.assign({ 'session.json': session(1), 'prefs.json': PREFS }, o.files || {}),
        tidal: Object.assign({ library: { search: [1, 2, 3, 4, 5].map((i) => track(i, 'T' + i)) }, streamUrl: (id, q) => ({ url: files.url('t' + id), codec: 'aac', quality: q }) }, o.tidal || {}),
        service: Object.assign({ savedSpace: roomy, localSkipMs: 200, playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: o.seconds || '0.5' } }, o.service || {}) })
        .then((h) => (o.offline ? h : h.req({ cmd: 'search', query: 'x' }).then(() => h)));
}
const st = (h) => h.status().then((s) => { assert.deepStrictEqual(P.validateAnswer('status', { id: 1, ok: true, state: s }), []); return s.player; });
const cache = (h) => h.status().then((s) => s.cache);
const rec = (h, id) => path.join(h.dir, 'rec-' + id + '.bin');
const got = (h, id) => { try { return fs.readFileSync(rec(h, id)); } catch (e) { return Buffer.alloc(0); } };
const savedDir = (h) => path.join(h.stateDir, 'saved');
const bins = (h) => { try { return fs.readdirSync(savedDir(h)).filter((n) => /\.bin$/.test(n)).sort(); } catch (e) { return []; } };
const said = (h, re) => h.logs.some((l) => re.test(l));
const ids = (a) => a.items.map((t) => t.id);
/** the track played to its end, n times */
async function playOut(h, id, n) {
    for (let i = 0; i < n; i++) {
        const ends = h.spawns.length;
        await h.req({ cmd: 'play', tracks: [id], index: 0 });
        await until(() => h.spawns.length > ends && st(h).then((p) => p.state === 'idle'), 8000, 'track ' + id + ' over');
    }
}
test('the next two tracks are loaded ahead, one after the other; with the internet gone they play, byte for byte', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { seconds: '100' });
    try {
        await h.req({ cmd: 'play', tracks: [1, 2, 3, 4], index: 0 });
        const c = await until(() => cache(h).then((x) => x.ahead.length === 2 && x.ahead.every((d) => d.complete) && x), 8000, 'two ahead');
        assert.deepStrictEqual(c.ahead.map((d) => [d.id, d.bytes]), [[2, SIZE], [3, SIZE]]);
        await sleep(200);
        assert.deepStrictEqual(files.requests.map((r) => r.url), ['/t1', '/t2', '/t3'], 'in turn, and not the fourth');
        h.online(false);
        await h.req({ cmd: 'next' });
        await until(() => got(h, 2).length === SIZE, 8000, 'track 2 at the player');
        assert.ok(got(h, 2).equals(pattern(0, SIZE)));
        await h.req({ cmd: 'jump', index: 2 });
        await until(() => got(h, 3).length === SIZE, 8000, 'track 3 at the player');
        assert.strictEqual(files.requests.length, 3, 'nothing asked again');
    } finally { await h.close(); await files.close(); }
});

test('ahead: a break is continued from its byte; next while it loads takes it over; shuffle and repeat one change what is wanted', async () => {
    const files = await createFileServer({ size: SIZE, cuts: [SIZE - 5, 200000] });
    const h = await setup(files, { seconds: '100', service: { random: () => 0.99 } });
    try {
        await h.req({ cmd: 'play', tracks: [1, 2, 3, 4, 5], index: 0 });
        await until(() => cache(h).then((x) => x.ahead.length === 2 && x.ahead[1].complete), 8000, 'two ahead');
        assert.ok(files.requests.some((r) => r.range), 'continued');
        await h.req({ cmd: 'mode', repeat: 'one' });
        assert.deepStrictEqual((await cache(h)).ahead, [], 'repeat one: nothing comes after');
        await h.req({ cmd: 'mode', repeat: 'all' });
        await h.req({ cmd: 'jump', index: 4 });
        await until(() => cache(h).then((x) => x.ahead.map((d) => d.id).join() === '1,2' && x.ahead[1].complete), 8000, 'the queue\'s start after its end');
        await h.req({ cmd: 'next' });
        await until(() => got(h, 1).length === SIZE, 8000, 'track 1');
        assert.ok(got(h, 1).equals(pattern(0, SIZE)));
        await h.req({ cmd: 'stop' });
        assert.deepStrictEqual((await cache(h)).ahead.filter((d) => !d.complete), [], 'nothing goes on loading');
    } finally { await h.close(); await files.close(); }
});

test('a track too long to hold whole plays through a window, byte for byte, also after a seek; it is not kept', async () => {
    const size = 20 * 1024 * 1024;
    const files = await createFileServer({ size: size, cuts: [15000000] });
    const h = await setup(files, { seconds: '100', service: { maxTrack: 1024 * 1024 } });
    try {
        await h.req({ cmd: 'play', tracks: [1, 2], index: 0 });
        await until(() => got(h, 1).length === size, 20000, 'all of it');
        assert.ok(got(h, 1).equals(pattern(0, size)));
        fs.unlinkSync(rec(h, 1));
        await h.req({ cmd: 'seek', position: 40 });
        await until(() => got(h, 1).length === size, 20000, 'all of it again');
        assert.ok(got(h, 1).equals(pattern(0, size)));
        assert.ok((await cache(h)).ahead.every((d) => d.bytes <= 1024 * 1024));
    } finally { await h.close(); await files.close(); }
});

test('a track listened to is kept: encrypted, listed, marked; then it plays with no request and no internet', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { seconds: '10' });
    try {
        await playOut(h, 1, 1);
        await until(() => said(h, /track 1 kept/), 8000, 'kept');
        assert.deepStrictEqual(bins(h), ['1.bin']);
        const file = fs.readFileSync(path.join(savedDir(h), '1.bin'));
        assert.strictEqual(file.length, SIZE + 28);
        assert.ok(file.indexOf(pattern(0, 64)) < 0 && file.indexOf(pattern(5000, 5064)) < 0, 'not the song\'s own bytes');
        assert.strictEqual(fs.statSync(path.join(savedDir(h), '1.bin')).mode & 0o777, 0o600);
        assert.strictEqual(fs.statSync(savedDir(h)).mode & 0o777, 0o700);
        const list = await h.req({ cmd: 'search', query: 'x' });
        assert.deepStrictEqual(P.validateAnswer('search', list), []);
        assert.deepStrictEqual(list.items.map((t) => t.saved), [true, undefined, undefined, undefined, undefined]);
        assert.deepStrictEqual([(await cache(h)).keptBytes, (await cache(h)).keptLimit], [SIZE, 2 * GB]);

        const n = files.requests.length;
        fs.unlinkSync(rec(h, 1));
        h.online(false);
        const a = await h.req({ cmd: 'saved' });
        assert.deepStrictEqual(P.validateAnswer('saved', a), []);
        assert.deepStrictEqual([a.total, ids(a), a.items[0].title], [1, [1], 'T1']);
        await playOut(h, 1, 1);
        assert.ok(got(h, 1).equals(pattern(0, SIZE)), 'byte for byte');
        assert.strictEqual(files.requests.length, n);
        // a seek has it too
        await h.req({ cmd: 'play', tracks: [1], index: 0 });
        await until(() => st(h).then((p) => p.state === 'playing'), 5000, 'playing');
        await h.req({ cmd: 'seek', position: 1 });
        await until(() => st(h).then((p) => p.state === 'idle'), 5000, 'over');
        assert.strictEqual((await st(h)).error, null);
    } finally { await h.close(); await files.close(); }
});

test('no internet: the queue goes on with its next track that is here; one the user chose says offline; nothing here: offline', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { service: { aheadTracks: 0, savedSpace: roomy, localSkipMs: 200, playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: '10' } } });
    try {
        await playOut(h, 1, 2); await playOut(h, 4, 2);
        await until(() => bins(h).length === 2, 8000, 'two kept');
        h.online(false);
        await h.req({ cmd: 'play', tracks: [1, 2, 3, 4, 5], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 3 && p.state === 'playing'), 8000, 'past 2 and 3 to 4');
        const p = await until(() => st(h).then((x) => x.state === 'error' && x), 8000, 'the end of what is here');
        assert.deepStrictEqual([p.queueIndex, p.error, p.skipped], [4, 'offline', []]);
        await h.req({ cmd: 'jump', index: 1 });
        assert.deepStrictEqual(await until(() => st(h).then((x) => x.state === 'error' && [x.queueIndex, x.error]), 5000, 'an answer'), [1, 'offline']);
    } finally { await h.close(); await files.close(); }
});

test('the connection dies in the middle of a track: once the player ran dry, on to one that is kept', async () => {
    let dead = false;
    const files = await createFileServer({ size: SIZE, cuts: [], status: () => (dead ? 503 : null) });
    const cut = await createFileServer({ size: SIZE, cuts: [300000], status: (req) => (req.headers.range ? 503 : null) });
    const h = await setup(files, { seconds: '10', tidal: { streamUrl: (id, q) => ({ url: id === 2 ? cut.url('t2') : files.url('t' + id), codec: 'aac', quality: q }) } });
    try {
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept');
        dead = true;
        await h.req({ cmd: 'play', tracks: [2, 3, 1], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 2 && p.state === 'playing'), 8000, 'on to track 1');
        assert.ok(said(h, /track 2: no internet, on to track 1/));
    } finally { await h.close(); await files.close(); await cut.close(); }
});

/** a server that takes the request and says nothing (a lease, but no real connection), or stops after `bytes` */
async function silent(bytes) {
    const srv = require('http').createServer((req, res) => { if (bytes && !req.headers.range) { res.writeHead(200, { 'Content-Length': String(SIZE) }); res.write(pattern(0, bytes)); } });
    const socks = [];
    srv.on('connection', (c) => socks.push(c));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { url: 'http://127.0.0.1:' + srv.address().port + '/x', close: () => { socks.forEach((c) => c.destroy()); return new Promise((r) => srv.close(r)); } };
}

test('a connection that hangs without breaking: on to a kept track after localSkipMs, not after the stream\'s own time limit', async () => {
    const files = await createFileServer({ size: SIZE }), dead = await silent(100000);
    const h = await setup(files, { tidal: { streamUrl: (id, q) => ({ url: id === 2 ? dead.url : files.url('t' + id), codec: 'aac', quality: q }) } });
    try {
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept');
        await h.req({ cmd: 'play', tracks: [2, 3, 1], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 2), 4000, 'on to track 1');
    } finally { await h.close(); await files.close(); await dead.close(); }
});

test('the next track\'s address does not come: on to a kept one as soon', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { service: { aheadTracks: 0 }, tidal: { streamUrl: (id, q) => (id === 2 ? new Promise(() => {}) : { url: files.url('t' + id), codec: 'aac', quality: q }) } });
    try {
        await playOut(h, 1, 2); await playOut(h, 3, 2);
        await until(() => bins(h).length === 2, 8000, 'kept');
        await h.req({ cmd: 'play', tracks: [1, 2, 3], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 2), 4000, 'on to track 3');
    } finally { await h.close(); await files.close(); }
});

test('paused stays paused with no internet: a track that ran dry waits, and goes on to a kept one only after resume; one with no address moves on paused', async () => {
    const files = await createFileServer({ size: SIZE }), dead = await silent(100000);
    let say = null;
    const h = await setup(files, { service: { aheadTracks: 0, localSkipMs: 600 }, tidal: { streamUrl: (id, q) => (id === 3 ? new Promise((r, j) => { say = () => j(Object.assign(new Error('x'), { code: 'offline' })); }) : { url: id === 2 ? dead.url : files.url('t' + id), codec: 'aac', quality: q }) } });
    try {
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept');
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        await until(() => h.spawns.length === 3, 5000, 'its player');
        await h.req({ cmd: 'pause' });
        await sleep(1500);
        let p = await st(h);
        assert.deepStrictEqual([p.queueIndex, p.state, h.spawns.length], [0, 'paused', 3]);
        await h.req({ cmd: 'resume' });
        await until(() => st(h).then((x) => x.queueIndex === 1), 4000, 'on after resume');

        await h.req({ cmd: 'play', tracks: [1, 3, 1], index: 0 });
        await h.req({ cmd: 'next' });
        await until(() => say, 5000, 'asked');
        await h.req({ cmd: 'pause' });
        say();
        p = await until(() => st(h).then((x) => x.queueIndex === 2 && x), 4000, 'moved on');
        assert.strictEqual(p.state, 'paused');
        await sleep(400);
        assert.strictEqual((await st(h)).state, 'paused', 'and stays so');
    } finally { await h.close(); await files.close(); await dead.close(); }
});

/** a player with a queue, as the real one: sound taken in and played in its own time, `buffering` once it is out (1000 bytes: 0.1 s) */
const QUEUED = ['-e', `const S = 10000; let got = 0, pos = 0, over = false, paused = false;
    const say = (x) => process.stdout.write('MGU ' + JSON.stringify(x) + '\\n');
    process.stdin.on('data', (d) => { got += d.length; }); process.stdin.on('end', () => { over = true; });
    const c = new (require('net').Socket)({ fd: 3, readable: true, writable: false });
    c.on('data', (d) => { d = String(d); if (/quit/.test(d)) process.exit(0); if (/pause/.test(d)) paused = true; if (/resume/.test(d)) paused = false; }); c.on('end', () => process.exit(0));
    setInterval(() => { if (paused) return say({ ev: 'tick', pos: pos, state: 'paused' });
        if (pos + 0.05 <= got / S) { pos += 0.05; return say({ ev: 'tick', pos: pos, state: 'playing' }); }
        if (over) { say({ ev: 'end' }); return setTimeout(() => process.exit(0), 20); }
        say({ ev: 'tick', pos: pos, state: 'buffering' }); }, 50);`];
/** 20000 bytes (2 s of QUEUED's sound), nothing for `ms`, the rest (1 s), on one connection */
async function stalling(ms) {
    const srv = require('http').createServer((req, res) => { res.writeHead(200, { 'Content-Length': '30000' }); res.write(pattern(0, 20000)); setTimeout(() => res.end(pattern(20000, 30000)), ms); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { url: 'http://127.0.0.1:' + srv.address().port + '/x', close: () => new Promise((r) => srv.close(r)) };
}
/** track 1 kept in the state folder of a service that plays with `player` (QUEUED); track 2 from `slow` */
async function withKept(slow, skipMs, fn, player) {
    const files = await createFileServer({ size: 5000 });
    const h = await setup(files, { service: { playerArgs: ['-e', player || QUEUED[1]], playerBin: process.execPath, localSkipMs: skipMs }, tidal: { streamUrl: (id, q) => ({ url: id === 2 ? slow.url : files.url('t' + id), codec: 'aac', quality: q }) } });
    try {
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept');
        await fn(h);
    } finally { await h.close(); await files.close(); await slow.close(); }
}

test('a stall the player\'s own queue covers, longer than localSkipMs, is no reason to leave the song', async () => {
    await withKept(await stalling(1600), 500, async (h) => {
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 1), 8000, 'the next track');
        assert.ok(!said(h, /no internet/), 'played to its end');
    });
});

test('once the sound is out: on after localSkipMs; a pause does not count, resume gives it the whole time again', async () => {
    await withKept(await stalling(60000), 1000, async (h) => {
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        await until(() => st(h).then((p) => p.position >= 1), 5000, 'half of what there is');
        await h.req({ cmd: 'pause' });
        await sleep(1500);
        await h.req({ cmd: 'resume' });
        const t0 = Date.now();
        await until(() => st(h).then((p) => p.queueIndex === 1), 8000, 'on to track 1');
        const t = Date.now() - t0;
        assert.ok(t > 1700 && t < 4500, 'about 1 s of sound and 1 s of silence: ' + t);
        assert.ok(said(h, /track 2: no internet, on to track 1/));
    });
});

test('paused once the sound is out: resume gives it the whole time again', async () => {
    await withKept(await stalling(60000), 1000, async (h) => {
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        await until(() => st(h).then((p) => p.state === 'buffering' && p.position >= 1.9), 8000, 'the sound is out');
        await h.req({ cmd: 'pause' });
        await sleep(2500);
        await h.req({ cmd: 'resume' });
        const t0 = Date.now();
        await until(() => st(h).then((p) => p.queueIndex === 1), 8000, 'on to track 1');
        assert.ok(Date.now() - t0 > 900, 'after ' + (Date.now() - t0));
    });
});

test('an address that does not come, paused meanwhile: resume gives it the whole time again', async () => {
    const files = await createFileServer({ size: 5000 });
    const h = await setup(files, { service: { aheadTracks: 0, localSkipMs: 1000 }, tidal: { streamUrl: (id, q) => (id === 2 ? new Promise(() => {}) : { url: files.url('t' + id), codec: 'aac', quality: q }) } });
    try {
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept');
        await h.req({ cmd: 'play', tracks: [3, 2, 1], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 1), 8000, 'track 2');
        await h.req({ cmd: 'pause' });
        await sleep(1700);   // (1.7 s: a wait that ran on through the pause would end soon after resume)
        await h.req({ cmd: 'resume' });
        const t0 = Date.now();
        await until(() => st(h).then((p) => p.queueIndex === 2), 8000, 'on to track 1');
        assert.ok(Date.now() - t0 > 900, 'after ' + (Date.now() - t0));
    } finally { await h.close(); await files.close(); }
});

test('chosen with next, its first byte comes late: it is waited for three times as long', async () => {
    const late = require('http').createServer((req, res) => { setTimeout(() => { res.writeHead(200, { 'Content-Length': '5000' }); res.end(pattern(0, 5000)); }, 1500); });
    await new Promise((r) => late.listen(0, '127.0.0.1', r));
    await withKept({ url: 'http://127.0.0.1:' + late.address().port + '/x', close: () => new Promise((r) => late.close(r)) }, 700, async (h) => {
        await h.req({ cmd: 'play', tracks: [3, 2, 1], index: 0 });
        await h.req({ cmd: 'next' });
        await until(() => st(h).then((p) => p.queueIndex === 1 && p.state === 'playing'), 8000, 'track 2 plays');
        assert.ok(!said(h, /no internet/), 'not left');
    });
});

/** a server that sends 100 bytes every 100 ms, a tenth of what QUEUED plays; or, with `ms`, nothing for so long, then 5000 bytes and 0.4 s later the rest */
async function trickling(ms) {
    const srv = require('http').createServer((req, res) => {
        let n = 0;
        const t = setInterval(() => { if (n === 0) res.writeHead(200, { 'Content-Length': '30000' }); res.write(pattern(n, n + 100)); n += 100; }, 100);
        if (ms) { clearInterval(t); setTimeout(() => { res.writeHead(200, { 'Content-Length': '30000' }); res.write(pattern(0, 5000)); setTimeout(() => res.end(pattern(5000, 30000)), 400); }, ms); }
        res.on('close', () => clearInterval(t));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { url: 'http://127.0.0.1:' + srv.address().port + '/x', close: () => new Promise((r) => srv.close(r)) };
}
/** as the real player: nothing is heard before `prebuffer` seconds are there (QUEUED plays every byte at once) */
const PREBUFFER = QUEUED[1].replace('if (pos + 0.05 <= got / S)', 'if (pos + 0.05 <= got / S && (pos > 0 || over || got / S >= 1.5))');

test('a signal so weak that only a trickle comes: on to a kept track after localSkipMs of silence', async () => {
    await withKept(await trickling(0), 1000, async (h) => {
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        const t0 = Date.now();
        await until(() => st(h).then((p) => p.queueIndex === 1), 8000, 'on to track 1');
        const t = Date.now() - t0;
        assert.ok(t > 900 && t < 4000, 'after ' + t);
        assert.ok(said(h, /track 2: no internet, on to track 1/));
    }, PREBUFFER);
});

test('a first byte that comes late, the rest soon after: the song chosen is not left', async () => {
    await withKept(await trickling(1600), 1000, async (h) => {
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        await until(() => st(h).then((p) => p.queueIndex === 0 && p.state === 'playing' && p.position > 0.5), 8000, 'track 2 plays');
        assert.ok(!said(h, /no internet/), 'not left');
    }, PREBUFFER);
});

test('a slow connection that does load the song is not left, though nothing is heard for longer than localSkipMs', async () => {
    // 200 kB a second, the sound begins at 400 kB: 2 s of silence, 1 s allowed
    const srv = require('http').createServer((req, res) => {
        res.writeHead(200, { 'Content-Length': '600000' });
        let n = 0;
        const t = setInterval(() => { res.write(pattern(n, n + 20000)); n += 20000; if (n === 600000) { clearInterval(t); res.end(); } }, 100);
        res.on('close', () => clearInterval(t));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    await withKept({ url: 'http://127.0.0.1:' + srv.address().port + '/x', close: () => new Promise((r) => srv.close(r)) }, 1000, async (h) => {
        await h.req({ cmd: 'play', tracks: [2, 1], index: 0 });
        const t0 = Date.now();
        await until(() => st(h).then((p) => p.queueIndex === 0 && p.state === 'playing'), 8000, 'track 2 plays');
        assert.ok(Date.now() - t0 > 1500, 'silent for longer than localSkipMs: ' + (Date.now() - t0));
        assert.ok(!said(h, /no internet/), 'not left');
    }, PREBUFFER.replace('>= 1.5', '>= 40'));
});

test('a long mix and a player that reads slowly: only the window is in memory; the tracks after it are still loaded ahead', async () => {
    const size = 160 * 1024 * 1024, small = await createFileServer({ size: SIZE });
    // (a server of its own process: its buffers are not the service's)
    const srv = require('child_process').spawn(process.execPath, ['-e', `const B = Buffer.alloc(65536, 5), S = ${size};
        require('http').createServer((q, r) => { let p = 0; r.writeHead(200, { 'Content-Length': String(S) });
            const go = () => { while (p < S) { p += 65536; if (!r.write(B)) return r.once('drain', go); } r.end(); }; r.on('error', () => {}); go(); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`]);
    const port = await new Promise((r) => srv.stdout.once('data', (d) => r(Number(d))));
    const SLOW = ['-e', 'const s = process.stdin; s.on("data", () => { s.pause(); setTimeout(() => s.resume(), 3); }); s.on("end", () => {}); setInterval(() => {}, 1000)'];
    const h = await setup(small, { service: { playerArgs: SLOW }, tidal: { streamUrl: (id, q) => ({ url: id === 1 ? 'http://127.0.0.1:' + port + '/' : small.url('t' + id), codec: 'aac', quality: q }) } });
    // the blocks made (trackdata.js makes nothing else this way)
    const make = Buffer.allocUnsafeSlow;
    let made = 0;
    Buffer.allocUnsafeSlow = (n) => { made += n; return make(n); };
    try {
        await h.req({ cmd: 'play', tracks: [1, 2, 3], index: 0 });
        await until(() => cache(h).then((c) => c.ahead.length === 2 && c.ahead[1].complete), 50000, 'the mix loaded, and two after it');
        assert.ok(made <= 40 * 1024 * 1024, 'made ' + Math.round(made / 1048576) + ' MB of blocks for a mix of 160');
    } finally { Buffer.allocUnsafeSlow = make; await h.close(); srv.kill(); await small.close(); }
}, { timeout: 60000 });

test('how long it was listened to counts, wherever in it, a seek or a pause between; the part jumped over does not; next too early: not kept', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { seconds: '300', service: { savedSpace: roomy, localSkipMs: 200, playerEnv: { FAKE_TICK_MS: '10', FAKE_SECONDS: '300' } } });
    const at = (s) => until(() => st(h).then((p) => p.state === 'playing' && p.position >= s), 8000, 'at ' + s + ' s');
    const score = (id) => { const j = JSON.parse(fs.readFileSync(path.join(savedDir(h), 'index.json'), 'utf8')), s = j.songs.filter((x) => x.id === id)[0]; return s ? Math.pow(2, s.score) : (j.others.filter((x) => x[0] === id)[0] || [0, null])[1]; };
    try {
        await h.req({ cmd: 'play', tracks: [1, 2, 3], index: 0 });
        await at(5);
        await h.req({ cmd: 'seek', position: 280 });      // 5 s and then some: 275 s of it never heard
        await at(282);
        await h.req({ cmd: 'next' });
        await at(20);
        await h.req({ cmd: 'pause' }); await h.req({ cmd: 'resume' });
        await h.req({ cmd: 'seek', position: 100 });      // 20 s, and 20 more
        await at(120);
        await h.req({ cmd: 'next' });
        await until(() => said(h, /track 2 kept/), 8000, 'kept');
        await h.req({ cmd: 'stop' });
        assert.deepStrictEqual([bins(h), score(1), said(h, /track 1 kept/)], [['2.bin'], null, false]);
        // (40 s at least; exactly 40 s too, as the index keeps it: log2, four decimals)
        assert.ok(score(2) >= Math.pow(2, Math.round(Math.log2(40 / 150) * 1e4) / 1e4) && score(2) < 0.8, 'its part of a point: ' + score(2));
    } finally { await h.close(); await files.close(); }
});

test('the service stops in the middle of a song: its points are written, and no kept song goes for one that is not kept any more', async () => {
    const files = await createFileServer({ size: SIZE });
    let dir = null;      // (room for two)
    const h = await setup(files, { service: { savedSpace: () => Promise.resolve({ kind: 'flash', avail: GB + 2 * SIZE + 100 - (dir ? bins({ stateDir: dir }).length : 0) * SIZE }), localSkipMs: 200, playerEnv: { FAKE_TICK_MS: '10', FAKE_SECONDS: '300' } } });
    dir = h.stateDir;
    try {
        for (const id of [1, 2]) {
            await h.req({ cmd: 'play', tracks: [id], index: 0 });
            await until(() => st(h).then((p) => p.position >= 40), 8000, '40 s');
            await h.req({ cmd: 'stop' });
            await until(() => said(h, new RegExp('track ' + id + ' kept')), 8000, 'kept');
        }
        await h.req({ cmd: 'play', tracks: [3], index: 0 });
        await until(() => st(h).then((p) => p.position >= 160), 8000, '160 s');
        await h.svc.stop(0);
        assert.deepStrictEqual(bins(h), ['1.bin', '2.bin']);
        const j = JSON.parse(fs.readFileSync(path.join(savedDir(h), 'index.json'), 'utf8'));
        assert.deepStrictEqual(j.others.map((x) => x[0]), [3]);
    } finally { await h.close(); await files.close(); }
});

test('a seek and next at once: the song is kept though the new player had nothing yet', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { service: { savedSpace: roomy, localSkipMs: 200, playerEnv: { FAKE_TICK_MS: '10', FAKE_SECONDS: '300' } } });
    try {
        await h.req({ cmd: 'play', tracks: [1, 2], index: 0 });
        await until(() => st(h).then((p) => p.position >= 160), 8000, '160 s');
        await h.ask([{ id: 1, cmd: 'seek', position: 200 }, { id: 2, cmd: 'next' }], 2);
        await until(() => said(h, /track 1 kept/), 5000, 'kept');
    } finally { await h.close(); await files.close(); }
});

test('logout, keepSongs off, another account: every kept song is gone; off by default nothing is kept', async () => {
    const files = await createFileServer({ size: SIZE });
    const h = await setup(files, { files: { 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH' }) }, tidal: { login: ['authorized'] } });
    try {
        await playOut(h, 1, 3);
        assert.ok(!fs.existsSync(savedDir(h)), 'off by default');
        const on = await h.req({ cmd: 'prefs', keepSongs: true });
        assert.strictEqual(on.prefs.keepSongs, true);
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept');
        await h.req({ cmd: 'prefs', keepSongs: false });
        assert.ok(!fs.existsSync(savedDir(h)), 'turned off');
        assert.deepStrictEqual((await h.req({ cmd: 'saved' })).items, []);
        await h.req({ cmd: 'prefs', keepSongs: true });
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept again');
        await h.req({ cmd: 'logout' });
        assert.ok(!fs.existsSync(savedDir(h)), 'logged out');
        assert.strictEqual((await h.req({ cmd: 'saved' })).error, 'not-logged-in');
        await h.req({ cmd: 'login-start' });
        await until(() => h.status().then((s) => s.login === 'logged-in'), 5000, 'logged in');
        assert.deepStrictEqual((await h.req({ cmd: 'saved' })).items, []);
        await playOut(h, 1, 2);
        await until(() => bins(h).length === 1, 8000, 'kept for the new login');
    } finally { await h.close(); await files.close(); }
});

/* ---------- saved.js alone: the room, a restart, what is wrong on the storage ---------- */
function withDir(fn) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-saved-')); return Promise.resolve(fn(path.join(d, 'saved'))).then(() => rmrf(d), (e) => { rmrf(d); throw e; }); }
function store(dir, x) {
    const o = Object.assign({ dir: dir, on: true, owner: 1, logs: [], avail: 10 * GB, kind: 'flash' }, x || {});
    o.log = (l) => o.logs.push(l);
    // the storage: what the folder holds is not free
    const used = () => { try { return fs.readdirSync(dir).filter((n) => /\.bin$/.test(n)).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size - 28, 0); } catch (e) { return 0; } };
    o.space = o.space || (() => Promise.resolve({ kind: o.kind, avail: o.avail - used() }));
    o.sv = SV.createSaved(o);
    o.song = (id, size, seconds) => { const d = createTrackData.empty(id, { quality: 'HIGH' }); d.append(pattern(0, size || 1000)); d.done(); o.sv.heard(id, { seconds: seconds || 200, duration: 200 }, d, track(id, 'T' + id)); return o.sv.check(); };
    o.ids = () => o.sv.items().map((t) => t.id);
    return o;
}

test('the room: 2 GB at most and 1 GB left free, exactly; too little: nothing kept, and the log says so', () => withDir(async (dir) => {
    assert.deepStrictEqual([SV.MAX_BYTES, SV.FREE_BYTES], [2 * GB, GB]);
    for (const c of [[10 * GB, 2 * GB], [3 * GB, 2 * GB], [2.5 * GB, 1.5 * GB], [GB + 1000, 1000], [GB, 0], [0, 0]]) {
        const s = store(dir, { avail: c[0] });
        await s.sv.check();
        assert.strictEqual(s.sv.limit(), c[1], c[0] / GB + ' GB free');
        await s.song(7);
        assert.deepStrictEqual(s.ids(), c[1] >= 1000 ? [7] : [], c[0] + ' free');
        assert.strictEqual(s.logs.some((l) => /not enough storage available/.test(l)), c[1] < 1000);
        s.sv.logout();
    }
    for (const x of [{ kind: 'ram' }, { space: () => Promise.resolve(null) }, { space: () => Promise.reject(new Error('df')) }]) {
        const s = store(dir, x);
        await s.song(7);
        assert.deepStrictEqual([s.ids(), s.sv.limit()], [[], null], JSON.stringify(x));
        s.sv.logout();
    }
}));

const DAY = 86400000, T0 = Date.UTC(2027, 0, 1);
/** a store whose time of day is s.t; s.on(days later, id, size, seconds): a listen then */
function dated(dir, x) {
    let s = { t: T0 };
    s = store(dir, Object.assign({ maxBytes: 3000, now: () => s.t, t: T0 }, x || {}));
    s.later = (days, id, size, seconds) => { s.t += days * DAY; s.sv.confirmed(); return s.song(id, size, seconds); };
    s.kept = () => s.ids().sort();
    return s;
}

test('a listen: a whole point from half the song on, less for less, none under 30 s (a song under a minute: under half of it)', () => {
    const p = (s, d) => Math.round(SV.points(s, d) * 100) / 100;
    assert.deepStrictEqual([p(200, 200), p(100, 200), p(50, 200), p(30, 200), p(29.9, 200), p(0, 200)], [1, 1, 0.5, 0.3, 0, 0]);
    assert.deepStrictEqual([p(20, 40), p(19, 40), p(0.5, 0.5), p(60, null), p(400, null), p(29, null), p(NaN, 200)], [1, 0, 1, 0.5, 1, 0, 0]);
});

test('full: a song comes in when it was listened to more than the one that goes, lately more than long ago; else all stay', () => withDir(async (dir) => {
    const s = dated(dir);
    await s.song(1); await s.song(2); await s.later(1, 3); await s.song(1); await s.song(2); await s.song(3);
    await s.song(4);
    assert.deepStrictEqual(s.kept(), [1, 2, 3], 'once against twice');
    assert.ok(s.logs.some((l) => /track 4 not kept, the ones here are listened to more/.test(l)));
    await s.song(4); await s.song(4);
    assert.deepStrictEqual(s.kept(), [2, 3, 4], 'its listens before it was kept count: three against two, the older two go first');
    // a song that went is remembered too: one more listen and it is back
    await s.later(1, 1);
    assert.deepStrictEqual(s.kept(), [1, 3, 4]);
    // months later the favourites of then are worth less than one listen now
    await s.later(30, 50, 9999); await s.later(30, 5);
    assert.deepStrictEqual(s.kept(), [1, 4, 5]);
    // a listen cut short counts for less: no reason to throw one out that was just heard whole
    await s.later(30, 50, 9999); await s.later(30, 6); await s.song(7); await s.song(8);
    assert.deepStrictEqual(s.kept(), [6, 7, 8]);
    await s.song(9, 1000, 40);
    assert.deepStrictEqual(s.kept(), [6, 7, 8]);
}));

test('two weeks halve a listen: what it is worth then, exactly', () => withDir(async (dir) => {
    for (const c of [[13.5, [1, 2]], [14.5, [2, 3]]]) {   // 1: two listens long ago; 2: two now; 3: one now
        const s = dated(dir, { maxBytes: 2000 });
        await s.song(1); await s.song(1); await s.later(c[0], 2); await s.song(2); await s.song(3);
        assert.deepStrictEqual(s.kept(), c[1], c[0] + ' days');
        s.sv.logout();
    }
}));

test('a big song: all that go for it were listened to less, or none goes; one that never fits pushes none out', () => withDir(async (dir) => {
    const s = dated(dir);
    await s.song(1); await s.later(1, 2); await s.later(1, 3); await s.song(3);
    await s.later(1, 4, 3000);
    assert.deepStrictEqual([s.kept(), s.sv.bytes()], [[1, 2, 3], 3000], '3 was listened to twice: 1 and 2 stay as well');
    await s.song(4, 2000);
    assert.deepStrictEqual(s.kept(), [3, 4]);
    for (let i = 0; i < 5; i++) await s.song(5, 3001);
    assert.deepStrictEqual(s.kept(), [3, 4]);
}));

test('a storage that fills up gets room back: the fewest points first', () => withDir(async (dir) => {
    const s = dated(dir);
    await s.song(1); await s.song(1); await s.song(2); await s.song(3);   // (1 is the one not played for longest)
    s.avail = GB + 1500;   // (with the songs in it: 1500 for them)
    await s.sv.check();
    assert.deepStrictEqual(s.ids(), [1]);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['1.bin', 'index.json', 'key']);
}));

test('the date: not known at the start of each drive, or wrong by years for once: the songs\' order stays right', () => withDir(async (dir) => {
    const s = dated(dir);
    await s.song(1); await s.song(1); await s.song(1);
    for (const t of [0, T0 + DAY, 1000, T0 + 2 * DAY, 5000, T0 + 3 * DAY]) { s.t = t; await s.song(2); }
    await s.song(3);
    await s.song(4);
    assert.deepStrictEqual(s.kept(), [1, 2, 3], 'three days went by, not fifty years three times: 1 is worth more than one listen');
    s.t = T0 + 4000 * DAY; s.sv.confirmed(); await s.song(5);
    s.t = T0 + 4 * DAY; s.sv.confirmed();
    for (let i = 0; i < 4; i++) await s.song(6);
    await s.song(7); await s.song(7); await s.song(7); await s.song(7); await s.song(7);
    assert.ok(s.kept().indexOf(6) >= 0 && s.kept().indexOf(7) >= 0, 'what is heard after a date far ahead is not worth less for ever: ' + s.kept());
}));

test('a wrong date at the start of every drive, behind or ahead: each day counts once', () => withDir(async (dir) => {
    for (const wrong of [Date.UTC(2026, 0, 1, 1), Date.UTC(2020, 0, 1), T0 + DAY / 2, T0 + 5000 * DAY, T0 + 20 * DAY]) {
        const s = dated(dir, { maxBytes: 1000 });
        for (let i = 0; i < 4; i++) await s.song(1);
        for (let d = 1; d <= 5; d++) {
            // (three listens before the date is right, minutes apart)
            for (let i = 0; i < 3; i++) { s.t = wrong + d * 1000 + i * 240000; s.sv.confirmed(); await s.song(100 + 10 * d + i); }
            s.t = T0 + d * DAY; s.sv.confirmed(); await s.song(200 + d);
        }
        const j = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
        // (20 days ahead is no leap: those days are not counted again when they come)
        const days = wrong === T0 + 20 * DAY ? 20 : 5;
        assert.ok(Math.abs(j.clock / DAY - days) < 0.1, new Date(wrong).toISOString() + ': ' + j.clock / DAY + ' days');
        assert.strictEqual(s.ids()[0], 1, 'the favourite is still there');
        s.sv.logout();
    }
    // the very first date is wrong by years, ahead or behind
    const b = dated(dir, { t: Date.UTC(2020, 0, 1) });
    await b.song(1);
    for (let d = 0; d <= 3; d++) { b.t = Date.UTC(2020, 0, 1) + d * 1000; await b.song(3); b.t = T0 + d * DAY; await b.song(2); }
    assert.ok(Math.abs(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).clock / DAY - 3) < 0.1);
    b.sv.logout();
    const s = dated(dir, { t: T0 + 5000 * DAY });
    await s.song(1);
    for (let d = 0; d <= 3; d++) { s.t = T0 + d * DAY; await s.song(2); }
    assert.ok(Math.abs(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).clock / DAY - 3) < 0.1);
    s.sv.logout();
    // ahead, further ahead, then right: both are taken back
    const w = dated(dir);
    await w.song(1);
    for (const t of [T0 + 1000 * DAY, T0 + 4000 * DAY, T0 + 2 * DAY]) { w.t = t; await w.song(2); }
    assert.ok(Math.abs(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).clock / DAY - 2) < 0.1);
    w.sv.logout();
    // a holiday of two months is no mistake: it goes on from there (and is no time itself)
    const h = dated(dir);
    await h.song(1); await h.later(60, 2);
    for (let d = 0; d < 35; d++) await h.later(1, 3);
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    assert.deepStrictEqual([Math.round(j.clock / DAY), j.leap], [35, null]);
}));

test('on its way to the storage: at most two songs wait in memory; none for another account; a song forgotten meanwhile has its points', () => withDir(async (dir) => {
    let go = null;
    const s = store(dir, { space: () => new Promise((r) => { go = () => r({ kind: 'flash', avail: 10 * GB }); }) });
    const pins = [], hear = (id) => { const d = createTrackData.empty(id, { quality: 'HIGH' }), p = d.pin; d.pin = () => { pins.push(id); p(); }; d.append(pattern(0, 1000)); d.done(); s.sv.heard(id, { seconds: 200, duration: 200 }, d, track(id, 'T' + id)); };
    [1, 2, 3].forEach(hear);
    assert.deepStrictEqual(pins, [1, 2]);
    assert.ok(s.logs.some((l) => /track 3 not kept, the ones before it are still being written/.test(l)));
    await until(() => go, 1000, 'asked for the room');
    s.sv.logout(); s.sv.setOwner(2);
    const first = go; go = null; first();
    await until(() => go, 1000, 'the next look'); go();
    await s.sv.close();
    assert.deepStrictEqual(fs.readdirSync(dir).filter((n) => /bin/.test(n)), [], 'what account 1 heard is not in the folder of account 2');
}));

test('a file that is gone or cut: the song goes, its points stay', () => withDir(async (dir) => {
    const s = dated(dir, { maxBytes: 1000 });
    await s.song(1); await s.song(1); await s.song(1);
    await s.sv.close();
    fs.unlinkSync(path.join(dir, '1.bin'));
    const b = dated(dir, { maxBytes: 1000 });
    assert.deepStrictEqual(b.ids(), []);
    await b.song(2); await b.song(2); await b.song(2); await b.song(1);
    assert.deepStrictEqual(b.ids(), [1], 'four against three');
}));

test('a date far ahead for once takes nothing off the points: a favourite stays', () => withDir(async (dir) => {
    const s = dated(dir, { maxBytes: 1000 });
    await s.song(1); await s.song(1);
    await s.later(4000, 2);
    assert.deepStrictEqual(s.kept(), [1]);
    await s.song(2); await s.song(2);
    assert.deepStrictEqual(s.kept(), [2], 'three against two');
}));

test('only so many songs not kept are remembered: the ones with the fewest points are forgotten', () => withDir(async (dir) => {
    const s = dated(dir, { maxBytes: 0 });
    for (let i = 1; i <= 5; i++) s.sv.heard(i, { seconds: 200, duration: 200 }, null, null);
    const f = path.join(dir, 'index.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (let i = 0; i < SV.OTHERS; i++) j.others.push([1000 + i, 5]);
    fs.writeFileSync(f, JSON.stringify(j));
    await s.sv.close();
    const b = dated(dir, { maxBytes: 0 });
    b.sv.heard(6, { seconds: 200, duration: 200 }, null, null);
    const o = JSON.parse(fs.readFileSync(f, 'utf8')).others.map((x) => x[0]);
    assert.strictEqual(o.length, SV.OTHERS);
    assert.ok(o.indexOf(1000) >= 0 && [1, 2, 3, 4, 5, 6].every((i) => o.indexOf(i) < 0));
    await b.sv.close();
    const c = dated(dir);
    await c.song(7);
    const k = JSON.parse(fs.readFileSync(f, 'utf8')).songs;
    assert.ok(k.length === 1 && typeof k[0].score === 'number' && Math.abs(k[0].score) < 0.01, 'forgotten at once, and kept with its one point: ' + JSON.stringify(k));
}));

test('the songs kept by 0.1.10 stay, its counts too; and it could read the folder again', () => withDir(async (dir) => {
    const a = dated(dir);
    await a.song(1); await a.song(2); await a.song(3);
    await a.sv.close();
    const f = path.join(dir, 'index.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
    ['clock', 'at', 'others'].forEach((k) => { delete j[k]; });
    j.songs.forEach((s) => { delete s.score; s.use = [0, 7, 9, 8][s.id]; });
    j.use = 9; j.heard = [[4, 1], [5, 3]];
    fs.writeFileSync(f, JSON.stringify(j));
    const b = dated(dir);
    assert.deepStrictEqual(b.ids(), [2, 3, 1], 'the last played first, as before');
    await b.song(6);
    assert.deepStrictEqual(b.kept(), [1, 2, 3], 'each was played twice');
    await b.song(4); await b.song(4);
    assert.deepStrictEqual(b.kept(), [2, 3, 4], 'once before and twice now; the one not played for longest went');
    await b.song(5);
    assert.deepStrictEqual(b.kept(), [2, 4, 5], 'three times before, once now');
    const now = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.ok(now.version === 1 && Array.isArray(now.heard) && Number.isInteger(now.use) && now.songs.every((s) => Number.isInteger(s.use)), 'what 0.1.10 looks for');
}));

test('after a restart the songs are there for the same account, gone for another; a damaged, cut or half-written file is dropped', () => withDir(async (dir) => {
    const a = store(dir);
    for (const id of [1, 2, 3, 4]) await a.song(id, 700000);
    await a.sv.close();
    const b2 = fs.readFileSync(path.join(dir, '2.bin')); b2[400000] ^= 1; fs.writeFileSync(path.join(dir, '2.bin'), b2);
    fs.writeFileSync(path.join(dir, '3.bin'), b2.slice(0, 1000));
    fs.renameSync(path.join(dir, '4.bin'), path.join(dir, '4.bin.tmp'));
    const b = store(dir);
    assert.deepStrictEqual(b.ids(), [2, 1]);
    assert.ok(!fs.existsSync(path.join(dir, '4.bin.tmp')) && !fs.existsSync(path.join(dir, '3.bin')));
    const d = await b.sv.load(1), out = [];
    for (let p = 0, x; (x = d.read(p)); p += x.length) out.push(x);
    assert.ok(Buffer.concat(out).equals(pattern(0, 700000)));
    assert.strictEqual(await b.sv.load(2), null, 'one bit changed');
    assert.deepStrictEqual([b.sv.has(2), b.sv.has(1)], [false, true]);
    // one song's file in another's place
    await b.song(5, 700000);
    fs.writeFileSync(path.join(dir, '5.bin'), fs.readFileSync(path.join(dir, '1.bin')));
    assert.strictEqual(await b.sv.load(5), null);
    await b.sv.close();
    const c = store(dir, { owner: 2 });
    assert.deepStrictEqual([c.ids(), fs.readdirSync(dir).sort()], [[], ['index.json', 'key']]);
    fs.writeFileSync(path.join(dir, 'index.json'), '{"version":1,');
    assert.deepStrictEqual(store(dir, { owner: 2 }).ids(), []);
}));

test('30 days after TIDAL last confirmed the account the songs wait for it; a clock that is behind changes nothing', () => withDir(async (dir) => {
    let t = 1800000000000;
    const s = store(dir, { now: () => t });
    await s.song(1);
    t += 29 * DAY; assert.strictEqual(s.sv.has(1), true);
    t += 2 * DAY; assert.deepStrictEqual([s.sv.has(1), s.ids()], [false, []]);
    s.sv.confirmed(); assert.strictEqual(s.sv.has(1), true);
    t = 0; assert.strictEqual(s.sv.has(1), true);
}));

test('memory is used again only once nobody needs it: a song let go while it is being written is kept right', () => withDir(async (dir) => {
    const s = store(dir), size = 5 * 1024 * 1024 + 3, d = createTrackData.empty(1, {});
    d.append(pattern(0, size)); d.done();
    s.sv.heard(1, { seconds: 200, duration: 200 }, d, track(1, 'T'));
    d.close();
    const other = createTrackData.empty(2, {});
    other.append(Buffer.alloc(size, 7)); other.done();
    await s.sv.check();
    assert.strictEqual(d.read(0), null, 'gone once it is written');
    const back = await s.sv.load(1), out = [];
    for (let p = 0, x; (x = back.read(p)); p += x.length) out.push(x);
    assert.ok(Buffer.concat(out).equals(pattern(0, size)));
}));

test('cleared while a song is being written: nothing of it stays', () => withDir(async (dir) => {
    const s = store(dir);
    const p = s.song(1, 30 * 1024 * 1024);
    await until(() => fs.existsSync(path.join(dir, '1.bin.tmp')), 5000, 'being written');
    s.sv.logout();
    await p; await s.sv.close();
    assert.ok(!fs.existsSync(dir));
}));

run();

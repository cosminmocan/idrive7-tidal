'use strict';
/**
 * O1: the skip wait. next and prev move the queue at once (status names the new item, state loading), but the
 * service starts fetching and playing only when no further next or prev came for SKIP_WAIT_MS (400 ms,
 * native/cmocan-tidal/playback.js). During the wait:
 *   pause   holds: status paused at the new item, nothing fetched, no player; resume starts it at once
 *   resume  (not paused) changes nothing: the wait goes on
 *   seek    starts the new item at once, at the position
 *   play    replaces the queue and starts at once; the waiting item never starts
 *   stop    ends the wait: idle, the queue at the new item; resume plays it
 *   next/prev  move again and start the wait again; prev during the wait goes back one more (the new item has
 *           played 0 s), so prev, prev past 3 s goes to the previous track
 * Runs the real service and client.js child, the fake player and the fake TIDAL module (real time, no fake timers).
 */
const assert = require('assert');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, alive, sleep } = require('./fakes/service_harness');
const { createFileServer, track } = require('./fakes/fake_tidal_module');
const { SKIP_WAIT_MS } = require('../native/cmocan-tidal/playback');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const IDS = [1, 2, 3, 4, 5, 6, 7, 8];

function setup(files, seconds) {
    const tidal = {
        library: { search: IDS.map((i) => track(i, 'T' + i)) },
        streamUrl: (id, quality) => ({ url: files.url('t' + id), codec: 'aac', quality: quality }),
    };
    return startService({ client: true, record: true, files: { 'session.json': SESSION }, tidal: tidal,
        // (nothing loaded ahead of play here: what is fetched is the item's own; tests/service_saved.test.js has the rest)
        service: { aheadTracks: 0, playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: seconds || '100' } } })
        .then((h) => h.req({ cmd: 'search', query: 'x' }).then(() => h));   // the service learns the titles
}
const st = (h) => h.status().then((s) => s.player);
const livePlayers = (h) => h.pids.player.filter(alive);
/** the track id each player was started for (record: the fake player's FAKE_RECORD names it) */
const spawnId = (s) => Number(/rec-(\d+)\.bin$/.exec(path.basename(s.env.FAKE_RECORD))[1]);
const spawnsSince = (h, k) => h.spawns.slice(k).map(spawnId);
const streamCalls = (h) => h.cfg.calls.filter((c) => c.method === 'streamUrl').map((c) => c.args[0]);
function checkStatus(s) { assert.deepStrictEqual(P.validateAnswer('status', { id: 1, ok: true, state: s }), [], JSON.stringify(s)); }
function playingAt(h, i) { return until(() => st(h).then((x) => x.state === 'playing' && x.queueIndex === i && x), 8000, 'playing at ' + i); }

test('the wait is one constant of 400 ms', () => {
    assert.strictEqual(SKIP_WAIT_MS, 400);
});

test('five next presses within 2 s start exactly one player, for the fifth item after it', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length, calls = streamCalls(h).length;
        const t0 = Date.now();
        for (let i = 0; i < 5; i++) { await h.req({ id: 20 + i, cmd: 'next' }); if (i < 4) await sleep(250); }
        assert.ok(Date.now() - t0 < 2000, 'the presses took ' + (Date.now() - t0) + ' ms');
        const p = await playingAt(h, 5);
        assert.strictEqual(p.track.id, 6);
        await sleep(SKIP_WAIT_MS + 400);
        assert.deepStrictEqual(spawnsSince(h, k), [6], 'one player, for track 6');
        assert.deepStrictEqual(streamCalls(h).slice(calls), [6], 'one stream address asked, for track 6');
        assert.strictEqual(livePlayers(h).length, 1);
    } finally { await h.close(); await files.close(); }
});

test('one next press starts the next item after about 400 ms; status names it at once, loading', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        const t0 = Date.now();
        await h.req({ cmd: 'next' });
        const s = await h.status();
        checkStatus(s);
        assert.strictEqual(s.player.queueIndex, 1);
        assert.strictEqual(s.player.state, 'loading');
        assert.strictEqual(s.player.track && s.player.track.id, 2, 'the new item, at once');
        assert.strictEqual(s.player.track.title, 'T2');
        assert.strictEqual(s.player.position, 0);
        assert.strictEqual(s.player.video, null);
        await until(() => livePlayers(h).length === 0, 1000, 'the old player ended at the press');
        await sleep(SKIP_WAIT_MS - 150 - (Date.now() - t0));
        assert.strictEqual(h.spawns.length, k, 'no player within the wait');
        assert.ok(streamCalls(h).indexOf(2) < 0, 'nothing fetched within the wait');
        await until(() => h.spawns.length > k, 3000, 'a player');
        const after = h.spawns[k].at - t0;
        assert.ok(after >= SKIP_WAIT_MS && after < SKIP_WAIT_MS + 1500, 'started ' + after + ' ms after the press');
        assert.deepStrictEqual(spawnsSince(h, k), [2]);
        await playingAt(h, 1);
    } finally { await h.close(); await files.close(); }
});

test('status during the wait names each target as the presses go; mixed next and prev land on the last one', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 2 });
        await playingAt(h, 2);
        const k = h.spawns.length;
        const seen = [];
        for (const cmd of ['next', 'next', 'prev', 'next', 'next']) {
            await h.req({ cmd: cmd });
            const p = await st(h);
            seen.push(p.queueIndex + ':' + p.state + ':' + (p.track && p.track.id));
        }
        assert.deepStrictEqual(seen, ['3:loading:4', '4:loading:5', '3:loading:4', '4:loading:5', '5:loading:6']);
        await playingAt(h, 5);
        await sleep(200);
        assert.deepStrictEqual(spawnsSince(h, k), [6]);
    } finally { await h.close(); await files.close(); }
});

test('prev past 3 s still restarts the track (after the wait); prev, prev goes back one', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 3 });
        await until(() => st(h).then((x) => x.queueIndex === 3 && x.position > 3), 8000, 'past 3 s');
        let k = h.spawns.length;
        await h.req({ cmd: 'prev' });
        let p = await st(h);
        assert.strictEqual(p.queueIndex, 3); assert.strictEqual(p.state, 'loading'); assert.strictEqual(p.position, 0);
        await until(() => h.spawns.length > k, 3000, 'a player');
        assert.deepStrictEqual(spawnsSince(h, k), [4], 'the same track again');
        await until(() => st(h).then((x) => x.queueIndex === 3 && x.position > 3), 8000, 'past 3 s again');
        k = h.spawns.length;
        await h.req({ cmd: 'prev' });
        await h.req({ cmd: 'prev' });
        p = await st(h);
        assert.strictEqual(p.queueIndex, 2); assert.strictEqual(p.track.id, 3);
        await playingAt(h, 2);
        await sleep(200);
        assert.deepStrictEqual(spawnsSince(h, k), [3], 'one player, for the track before');
        // at the first item prev during the wait stays there
        await h.req({ cmd: 'play', tracks: IDS, index: 1 });
        await playingAt(h, 1);
        k = h.spawns.length;
        await h.req({ cmd: 'prev' }); await h.req({ cmd: 'prev' }); await h.req({ cmd: 'prev' });
        assert.strictEqual((await st(h)).queueIndex, 0);
        await playingAt(h, 0);
        await sleep(200);
        assert.deepStrictEqual(spawnsSince(h, k), [1]);
    } finally { await h.close(); await files.close(); }
});

test('pause during the wait holds: paused at the new item, nothing fetched; resume starts it at once', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length, calls = streamCalls(h).length;
        await h.req({ cmd: 'next' });
        await h.req({ cmd: 'pause' });
        let s = await h.status();
        checkStatus(s);
        assert.strictEqual(s.player.state, 'paused'); assert.strictEqual(s.player.queueIndex, 1); assert.strictEqual(s.player.track.id, 2);
        await sleep(SKIP_WAIT_MS + 400);
        s = await h.status();
        assert.strictEqual(s.player.state, 'paused');
        assert.strictEqual(h.spawns.length, k, 'no player while paused');
        assert.strictEqual(streamCalls(h).length, calls, 'nothing fetched while paused');
        assert.strictEqual(h.svc.status().player.state, 'paused');
        const t0 = Date.now();
        await h.req({ cmd: 'resume' });
        assert.strictEqual((await st(h)).state, 'loading');
        await until(() => h.spawns.length > k, 3000, 'a player');
        assert.ok(h.spawns[k].at - t0 < SKIP_WAIT_MS, 'at once: ' + (h.spawns[k].at - t0) + ' ms');
        assert.deepStrictEqual(spawnsSince(h, k), [2]);
        await playingAt(h, 1);
    } finally { await h.close(); await files.close(); }
});

test('resume during the wait (not paused) changes nothing: the wait goes on, one player', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        const t0 = Date.now();
        await h.req({ cmd: 'next' });
        await h.req({ cmd: 'resume' });
        assert.strictEqual((await st(h)).state, 'loading');
        await until(() => h.spawns.length > k, 3000, 'a player');
        assert.ok(h.spawns[k].at - t0 >= SKIP_WAIT_MS, 'after the wait: ' + (h.spawns[k].at - t0) + ' ms');
        await playingAt(h, 1);
        await sleep(200);
        assert.deepStrictEqual(spawnsSince(h, k), [2]);
    } finally { await h.close(); await files.close(); }
});

test('seek during the wait starts the new item at once, at the position', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        await h.req({ cmd: 'next' });
        await h.req({ cmd: 'next' });
        const t0 = Date.now();
        assert.strictEqual((await h.req({ cmd: 'seek', position: 30 })).ok, true);
        await until(() => h.spawns.length > k, 3000, 'a player');
        assert.ok(h.spawns[k].at - t0 < SKIP_WAIT_MS, 'at once: ' + (h.spawns[k].at - t0) + ' ms');
        assert.strictEqual(h.spawns[k].env.MGU_START_MS, '30000');
        const p = await until(() => st(h).then((x) => x.state === 'playing' && x.position >= 30 && x), 8000, 'playing from 30 s');
        assert.strictEqual(p.queueIndex, 2); assert.strictEqual(p.track.id, 3);
        await sleep(SKIP_WAIT_MS + 200);
        assert.deepStrictEqual(spawnsSince(h, k), [3], 'one player');
    } finally { await h.close(); await files.close(); }
});

test('play during the wait replaces the queue and starts at once; the waiting item never starts', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        await h.req({ cmd: 'next' });
        const t0 = Date.now();
        await h.req({ cmd: 'play', tracks: [7, 8], index: 1 });
        await until(() => h.spawns.length > k, 3000, 'a player');
        assert.ok(h.spawns[k].at - t0 < SKIP_WAIT_MS, 'at once: ' + (h.spawns[k].at - t0) + ' ms');
        await playingAt(h, 1);
        await sleep(SKIP_WAIT_MS + 200);
        assert.deepStrictEqual(spawnsSince(h, k), [8]);
        assert.ok(streamCalls(h).indexOf(2) < 0, 'track 2 never fetched');
    } finally { await h.close(); await files.close(); }
});

test('stop during the wait: idle at the new item, nothing starts; resume plays it', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        await h.req({ cmd: 'next' });
        await h.req({ cmd: 'stop' });
        let p = await st(h);
        assert.strictEqual(p.state, 'idle'); assert.strictEqual(p.queueIndex, 1);
        await sleep(SKIP_WAIT_MS + 400);
        assert.strictEqual(h.spawns.length, k, 'no player after stop');
        assert.strictEqual(livePlayers(h).length, 0);
        assert.strictEqual((await st(h)).state, 'idle');
        await h.req({ cmd: 'resume' });
        await playingAt(h, 1);
        assert.deepStrictEqual(spawnsSince(h, k), [2]);
    } finally { await h.close(); await files.close(); }
});

test('queue.json has the new position at the press', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        await h.req({ cmd: 'next' }); await h.req({ cmd: 'next' });
        const q = JSON.parse(require('fs').readFileSync(path.join(h.stateDir, 'queue.json'), 'utf8'));
        assert.strictEqual(q.index, 2);
        assert.strictEqual(q.position, 0);
    } finally { await h.close(); await files.close(); }
});

run();

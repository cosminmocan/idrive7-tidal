'use strict';
/**
 * F3: the queue (contract 5, docs/PROTOCOL.md "queue", "jump", "playNext") in the real service.
 *   queue {offset, limit}  the queue in play order, paged: total, index (the item playing; -1 empty), offset, items as
 *                          the service holds them (an item it does not know: "Track <id>" / "Video <id>"); never asks
 *                          TIDAL for anything
 *   jump {index}           plays that position at once (no skip wait: one deliberate choice), the queue stays;
 *                          past the end or an empty queue: bad-request
 *   playNext {itemId, kind} right after the item playing, the newest first; an empty queue (or one played to its end)
 *                          becomes [item] and plays; a full queue (1000): bad-request; TIDAL has no such item: not-found
 * Runs the real service and client.js child, the fake player and the fake TIDAL module.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, sleep } = require('./fakes/service_harness');
const { createFileServer, track, video } = require('./fakes/fake_tidal_module');
const { SKIP_WAIT_MS, createPlayback } = require('../native/cmocan-tidal/playback');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const IDS = [1, 2, 3, 4, 5];

function setup(files, extra) {
    const x = extra || {};
    const tidal = Object.assign({
        library: { search: IDS.map((i) => track(i, 'T' + i)), tracks: { 7: track(7, 'Seven'), 8: track(8, 'Eight'), 9: track(9, 'Nine') }, videos: { 70: video(70, 'Clip') } },
        streamUrl: (id, quality) => ({ url: files.url('t' + id), codec: 'aac', quality: quality }),
    }, x.tidal || {});
    return startService({ client: true, record: true, files: Object.assign({ 'session.json': SESSION }, x.files || {}), tidal: tidal,
        service: { playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: x.seconds || '100' } } })
        .then((h) => (x.noSearch ? h : h.req({ cmd: 'search', query: 'x' }).then(() => h)));   // the service learns the titles
}
const st = (h) => h.status().then((s) => s.player);
const spawnId = (s) => Number(/rec-(\d+)\.bin$/.exec(path.basename(s.env.FAKE_RECORD))[1]);
const lookups = (h) => h.cfg.calls.filter((c) => c.method === 'track' || c.method === 'video').length;
function playingAt(h, i) { return until(() => st(h).then((x) => x.state === 'playing' && x.queueIndex === i && x), 8000, 'playing at ' + i); }
function valid(cmd, a) { assert.deepStrictEqual(P.validateAnswer(cmd, a), [], JSON.stringify(a)); return a; }
const ids = (a) => a.items.map((t) => (t.kind === 'video' ? 'v' : '') + t.id);

test('queue: an empty queue has total 0, index -1 and no items', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        const a = valid('queue', await h.req({ cmd: 'queue', offset: 0, limit: 50 }));
        assert.strictEqual(a.total, 0); assert.strictEqual(a.index, -1); assert.strictEqual(a.offset, 0); assert.deepStrictEqual(a.items, []);
    } finally { await h.close(); await files.close(); }
});

test('queue pages the queue in play order: total, the playing index, offset, the service\'s own track objects', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 2 });
        await playingAt(h, 2);
        const all = valid('queue', await h.req({ cmd: 'queue' }));
        assert.strictEqual(all.total, 5); assert.strictEqual(all.index, 2); assert.strictEqual(all.offset, 0);
        assert.deepStrictEqual(ids(all), ['1', '2', '3', '4', '5']);
        assert.strictEqual(all.items[3].title, 'T4', 'the title the lists gave');
        assert.deepStrictEqual(all.items[3].artists, ['Daft Punk']);
        const page = valid('queue', await h.req({ cmd: 'queue', offset: 3, limit: 1 }));
        assert.strictEqual(page.total, 5); assert.strictEqual(page.index, 2); assert.strictEqual(page.offset, 3);
        assert.deepStrictEqual(ids(page), ['4']);
        const past = valid('queue', await h.req({ cmd: 'queue', offset: 9, limit: 10 }));
        assert.strictEqual(past.total, 5); assert.deepStrictEqual(past.items, [], 'past the end: no items');
    } finally { await h.close(); await files.close(); }
});

test('queue: an item the service does not know is "Track <id>" / "Video <id>" and TIDAL is not asked', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: [1, 444, 555], kinds: ['track', 'track', 'video'], index: 0 });
        await playingAt(h, 0);
        const before = lookups(h);
        const a = valid('queue', await h.req({ cmd: 'queue', offset: 0, limit: 50 }));
        assert.strictEqual(lookups(h), before, 'no TIDAL request for the queue');
        assert.strictEqual(a.items[0].title, 'T1');
        assert.deepStrictEqual(a.items[1], { id: 444, title: 'Track 444', artists: [], album: null, coverId: null, duration: 0, streamReady: true, explicit: false });
        assert.strictEqual(a.items[2].kind, 'video'); assert.strictEqual(a.items[2].title, 'Video 555');
    } finally { await h.close(); await files.close(); }
});

test('jump plays the item at that position at once (no skip wait); the queue stays', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length, t0 = Date.now();
        assert.deepStrictEqual(valid('jump', await h.req({ cmd: 'jump', index: 3 })), { id: 1, ok: true });
        const p = await st(h);
        assert.strictEqual(p.queueIndex, 3); assert.strictEqual(p.track.id, 4); assert.strictEqual(p.queueLength, 5);
        await until(() => h.spawns.length > k, 3000, 'a player for the jump');
        assert.ok(h.spawns[k].at - t0 < SKIP_WAIT_MS, 'started ' + (h.spawns[k].at - t0) + ' ms after the jump: no skip wait');
        assert.strictEqual(spawnId(h.spawns[k]), 4);
        await playingAt(h, 3);
        await sleep(SKIP_WAIT_MS + 100);
        assert.strictEqual(h.spawns.length, k + 1, 'one player, no second start after the wait');
        const q = await h.req({ cmd: 'queue' });
        assert.deepStrictEqual(ids(q), ['1', '2', '3', '4', '5']); assert.strictEqual(q.index, 3);
        // to the item playing: it starts again from its start
        await h.req({ cmd: 'jump', index: 3 });
        await until(() => h.spawns.length > k + 1, 3000, 'the same item again');
        assert.strictEqual(spawnId(h.spawns[k + 1]), 4);
    } finally { await h.close(); await files.close(); }
});

test('jump past the queue\'s end, or with an empty queue: bad-request, nothing changes', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        assert.strictEqual((await h.req({ cmd: 'jump', index: 0 })).error, 'bad-request', 'an empty queue');
        await h.req({ cmd: 'play', tracks: IDS, index: 1 });
        await playingAt(h, 1);
        const a = await h.req({ cmd: 'jump', index: 5 });
        assert.strictEqual(a.ok, false); assert.strictEqual(a.error, 'bad-request');
        assert.strictEqual((await h.req({ cmd: 'jump', index: -1 })).error, 'bad-request');
        assert.strictEqual((await h.req({ cmd: 'jump' })).error, 'bad-request');
        assert.strictEqual((await st(h)).queueIndex, 1);
    } finally { await h.close(); await files.close(); }
});

test('playNext puts the item right after the one playing, the newest first; the answer is the new length', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: [1, 2, 3], index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        assert.deepStrictEqual(valid('playNext', await h.req({ cmd: 'playNext', itemId: 7 })), { id: 1, ok: true, queueLength: 4 });
        assert.deepStrictEqual(valid('playNext', await h.req({ cmd: 'playNext', itemId: 70, kind: 'video' })), { id: 1, ok: true, queueLength: 5 });
        assert.deepStrictEqual(valid('playNext', await h.req({ cmd: 'playNext', itemId: 8, kind: 'track' })), { id: 1, ok: true, queueLength: 6 });
        const q = valid('queue', await h.req({ cmd: 'queue' }));
        assert.deepStrictEqual(ids(q), ['1', '8', 'v70', '7', '2', '3']);
        assert.strictEqual(q.index, 0);
        assert.strictEqual(q.items[1].title, 'Eight', 'looked up at TIDAL: the item is known');
        assert.strictEqual(q.items[2].title, 'Clip');
        const p = await st(h);
        assert.strictEqual(p.queueLength, 6); assert.strictEqual(p.queueIndex, 0); assert.strictEqual(p.track.id, 1, 'the item playing plays on');
        assert.strictEqual(h.spawns.length, k, 'no player started');
        // next goes to the newest
        await h.req({ cmd: 'next' });
        assert.strictEqual((await st(h)).track.id, 8);
        // kept for a restart (queue.json, with the kinds)
        const saved = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'queue.json'), 'utf8'));
        assert.deepStrictEqual(saved.tracks, [1, 8, 70, 7, 2, 3]);
        assert.deepStrictEqual(saved.kinds, ['track', 'track', 'video', 'track', 'track', 'track']);
    } finally { await h.close(); await files.close(); }
});

test('playLast puts the item at the queue\'s end; empty, full and unknown as for playNext', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        assert.deepStrictEqual(valid('playLast', await h.req({ cmd: 'playLast', itemId: 7 })), { id: 1, ok: true, queueLength: 1 });
        assert.strictEqual((await playingAt(h, 0)).track.id, 7, 'an empty queue: it plays');
        await h.req({ cmd: 'play', tracks: [1, 2, 3], index: 0 });
        await playingAt(h, 0);
        const k = h.spawns.length;
        assert.deepStrictEqual(valid('playLast', await h.req({ cmd: 'playLast', itemId: 7 })), { id: 1, ok: true, queueLength: 4 });
        assert.deepStrictEqual(valid('playLast', await h.req({ cmd: 'playLast', itemId: 70, kind: 'video' })), { id: 1, ok: true, queueLength: 5 });
        const q = valid('queue', await h.req({ cmd: 'queue' }));
        assert.deepStrictEqual([ids(q), q.index, h.spawns.length], [['1', '2', '3', '7', 'v70'], 0, k]);
        assert.strictEqual((await h.req({ cmd: 'playLast', itemId: 99999 })).error, 'not-found');
        assert.strictEqual((await h.req({ cmd: 'playLast', itemId: 5, kind: 'album' })).error, 'bad-request');
        const many = [];
        for (let i = 1; i <= 1000; i++) many.push(i);
        await h.req({ cmd: 'play', tracks: many, index: 0 });
        assert.strictEqual((await h.req({ cmd: 'playLast', itemId: 7 })).error, 'bad-request');
    } finally { await h.close(); await files.close(); }
});

test('playNext after a jump goes after the item jumped to', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await playingAt(h, 0);
        await h.req({ cmd: 'jump', index: 3 });
        await h.req({ cmd: 'playNext', itemId: 9 });
        assert.deepStrictEqual(ids(await h.req({ cmd: 'queue' })), ['1', '2', '3', '4', '9', '5']);
    } finally { await h.close(); await files.close(); }
});

test('playNext with an empty queue: the item becomes the queue and plays', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        assert.deepStrictEqual(valid('playNext', await h.req({ cmd: 'playNext', itemId: 7 })), { id: 1, ok: true, queueLength: 1 });
        const p = await playingAt(h, 0);
        assert.strictEqual(p.track.id, 7); assert.strictEqual(p.track.title, 'Seven'); assert.strictEqual(p.queueLength, 1);
    } finally { await h.close(); await files.close(); }
});

test('playNext after the queue was played to its end: the item becomes the queue and plays', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files, { seconds: '0.3' });
    try {
        await h.req({ cmd: 'play', tracks: [1, 2], index: 1 });
        await until(() => st(h).then((x) => x.state === 'idle'), 8000, 'the queue played to its end');
        const k = h.spawns.length;
        assert.deepStrictEqual(await h.req({ cmd: 'playNext', itemId: 8 }), { id: 1, ok: true, queueLength: 1 });
        await until(() => h.spawns.length > k, 3000, 'a player');
        assert.strictEqual(spawnId(h.spawns[k]), 8);
        const q = await h.req({ cmd: 'queue' });
        assert.deepStrictEqual(ids(q), ['8']); assert.strictEqual(q.index, 0);
    } finally { await h.close(); await files.close(); }
});

test('playNext into a stopped queue: put after the item it stopped at, nothing starts', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: [1, 2, 3], index: 1 });
        await playingAt(h, 1);
        await h.req({ cmd: 'stop' });
        const k = h.spawns.length;
        assert.strictEqual((await h.req({ cmd: 'playNext', itemId: 7 })).queueLength, 4);
        assert.deepStrictEqual(ids(await h.req({ cmd: 'queue' })), ['1', '2', '7', '3']);
        await sleep(200);
        assert.strictEqual((await st(h)).state, 'idle'); assert.strictEqual(h.spawns.length, k);
    } finally { await h.close(); await files.close(); }
});

test('playNext of an item TIDAL does not have: not-found, the queue unchanged', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: [1, 2], index: 0 });
        await playingAt(h, 0);
        const a = await h.req({ cmd: 'playNext', itemId: 99999 });
        assert.strictEqual(a.ok, false); assert.strictEqual(a.error, 'not-found');
        assert.strictEqual((await h.req({ cmd: 'playNext', itemId: 99999, kind: 'video' })).error, 'not-found');
        assert.deepStrictEqual(ids(await h.req({ cmd: 'queue' })), ['1', '2']);
        assert.strictEqual((await h.req({ cmd: 'playNext', itemId: 5, kind: 'album' })).error, 'bad-request', 'not a kind');
    } finally { await h.close(); await files.close(); }
});

test('playNext into a queue of 1000: bad-request', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        const many = [];
        for (let i = 1; i <= 1000; i++) many.push(i);
        await h.req({ cmd: 'play', tracks: many, index: 0 });
        const a = await h.req({ cmd: 'playNext', itemId: 7 });
        assert.strictEqual(a.ok, false); assert.strictEqual(a.error, 'bad-request');
        assert.strictEqual((await st(h)).queueLength, 1000);
    } finally { await h.close(); await files.close(); }
});

/* ---------- playback.js: the play order (F2's playOrder; the shuffled cases are in service_modes.test.js) ---------- */
test('playOrder() and page(): the queue in play order and the playing position', () => {
    const pb = createPlayback({ tidal: {}, netx: {}, startPlayer: () => { throw new Error('not here'); } });
    assert.deepStrictEqual(pb.playOrder(), { tracks: [], kinds: [], index: -1 });
    pb.restore({ tracks: [11, 12, 13], index: 1 });
    assert.deepStrictEqual(pb.playOrder(), { tracks: [11, 12, 13], kinds: ['track', 'track', 'track'], index: 1 });
    assert.deepStrictEqual(pb.page(1, 5), { total: 3, index: 1, offset: 1, items: [{ id: 12, kind: 'track' }, { id: 13, kind: 'track' }] });
});

run();

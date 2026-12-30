'use strict';
/**
 * F6 (phase 5): the service's `radio {trackId}` (docs/PROTOCOL.md, contract 5). The queue is replaced by TIDAL's
 * track radio (tidal.radio, the track itself first) and its first item plays, as `play` would; the answer is the new
 * queue's length. When the track asked for is the one playing (the now-playing button), it plays on, not started
 * again, and the radio's other tracks follow it. not-available (no radio) and not-found leave the queue as it was.
 * Runs the real service with the real client.js child, the fake player and the fake TIDAL module.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, alive } = require('./fakes/service_harness');
const { createFileServer, track } = require('./fakes/fake_tidal_module');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const ROOT = path.join(__dirname, '..');
const TOOL = path.join(ROOT, 'native', 'cmocan-tidal');

/** a logged-in service; track 1's radio is 1, 2, 3, 4 (One, Two, ...); tracks 1..9 are served by `files` */
function setup(files, extra) {
    const x = extra || {};
    const radio = { 1: [track(1, 'One'), track(2, 'Two'), track(3, 'Three'), track(4, 'Four')] };
    const tidal = Object.assign({
        library: { search: [track(1, 'One'), track(5, 'Five'), track(6, 'Six')], radio: Object.assign(radio, x.radio || {}) },
        streamUrl: (id, quality) => ({ url: files.url('t' + id), codec: 'flac', quality: quality }),
    }, x.tidal || {});
    return startService({ client: true, files: { 'session.json': SESSION }, tidal: tidal,
        service: { playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: x.seconds || '100' } } });
}
const st = (h) => h.status().then((s) => s.player);
const livePlayers = (h) => h.pids.player.filter(alive);
const streamCalls = (h, id) => h.cfg.calls.filter((c) => c.method === 'streamUrl' && c.args[0] === id).length;
const queueFile = (h) => JSON.parse(fs.readFileSync(path.join(h.stateDir, 'queue.json'), 'utf8'));
function valid(a) { assert.deepStrictEqual(P.validateAnswer('radio', a), [], JSON.stringify(a)); return a; }

test('radio fills the queue in order and plays its first item (the track itself): answer {queueLength}; next goes along the radio', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        const a = valid(await h.req({ id: 48, cmd: 'radio', trackId: 1 }));
        assert.deepStrictEqual(a, { id: 48, ok: true, queueLength: 4 });
        let p = await until(() => st(h).then((x) => x.state === 'playing' && x), 8000, 'playing');
        assert.deepStrictEqual([p.track.id, p.track.title, p.queueIndex, p.queueLength], [1, 'One', 0, 4]);
        assert.deepStrictEqual(queueFile(h).tracks, [1, 2, 3, 4], 'queue.json: the radio, in order');
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'radio').map((c) => c.args), [[1]]);
        await h.req({ cmd: 'next' });
        p = await until(() => st(h).then((x) => x.state === 'playing' && x.queueIndex === 1 && x), 8000, 'the second');
        assert.deepStrictEqual([p.track.id, p.track.title], [2, 'Two'], 'the radio\'s tracks are known to status (titles)');
        await until(() => livePlayers(h).length === 1, 5000, 'one player');
    } finally { await h.close(); await files.close(); }
});

test('seed is playing: it plays on (no new player, no new stream, the position kept); the radio\'s other tracks follow it', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: [5, 1, 6], index: 1 });
        await until(() => st(h).then((x) => x.state === 'playing' && x.position > 2), 8000, 'track 1 playing past 2 s');
        const spawns = h.spawns.length, pid = livePlayers(h)[0];
        const before = (await st(h)).position;
        const a = valid(await h.req({ cmd: 'radio', trackId: 1 }));
        assert.strictEqual(a.queueLength, 4);
        const p = await st(h);
        assert.deepStrictEqual([p.state, p.track.id, p.queueIndex, p.queueLength], ['playing', 1, 0, 4]);
        assert.ok(p.position >= before, 'not started again: ' + p.position + ' < ' + before);
        await h.sleep(300);
        assert.strictEqual(h.spawns.length, spawns, 'no new player');
        assert.deepStrictEqual(livePlayers(h), [pid], 'the same player');
        assert.strictEqual(streamCalls(h, 1), 1, 'the stream not asked for again');
        assert.deepStrictEqual(queueFile(h).tracks, [1, 2, 3, 4]);
        assert.strictEqual(queueFile(h).index, 0);
        await h.req({ cmd: 'next' });
        const n = await until(() => st(h).then((x) => x.state === 'playing' && x.queueIndex === 1 && x), 8000, 'the radio\'s second');
        assert.strictEqual(n.track.id, 2);
    } finally { await h.close(); await files.close(); }
});

test('seed is paused: it stays paused where it was, the queue is the radio', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'play', tracks: [1], index: 0 });
        await until(() => st(h).then((x) => x.state === 'playing' && x.position > 1), 8000, 'playing');
        await h.req({ cmd: 'pause' });
        const before = await until(() => st(h).then((x) => x.state === 'paused' && x), 3000, 'paused');
        const spawns = h.spawns.length;
        assert.strictEqual(valid(await h.req({ cmd: 'radio', trackId: 1 })).queueLength, 4);
        const p = await st(h);
        assert.deepStrictEqual([p.state, p.track.id, p.queueIndex, p.queueLength, p.position], ['paused', 1, 0, 4, before.position]);
        assert.strictEqual(h.spawns.length, spawns);
    } finally { await h.close(); await files.close(); }
});

test('another track is playing (a list row\'s radio): the radio replaces the queue and its first item starts', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'search', query: 'x' });   // the service learns the tracks' titles from the lists
        await h.req({ cmd: 'play', tracks: [5, 6], index: 0 });
        await until(() => st(h).then((x) => x.state === 'playing' && x.track && x.track.id === 5), 8000, 'track 5 playing');
        assert.strictEqual(valid(await h.req({ cmd: 'radio', trackId: 1 })).queueLength, 4);
        const p = await until(() => st(h).then((x) => x.state === 'playing' && x.track && x.track.id === 1 && x), 8000, 'the radio playing');
        assert.deepStrictEqual([p.queueIndex, p.queueLength, p.position < 5], [0, 4, true]);
        await until(() => livePlayers(h).length === 1, 5000, 'one player');
        assert.deepStrictEqual(queueFile(h).tracks, [1, 2, 3, 4]);
    } finally { await h.close(); await files.close(); }
});

test('the queue: the track itself first even when TIDAL\'s list has it elsewhere or not at all; twice is once; tracks that cannot be streamed are left out', async () => {
    const files = await createFileServer({ size: 50000 });
    const off = Object.assign(track(8, 'Off'), { streamReady: false });
    const h = await setup(files, { radio: { 5: [track(2, 'Two'), track(5, 'Five'), track(2, 'Two'), off, track(3, 'Three')], 6: [track(2, 'Two'), track(3, 'Three')] } });
    try {
        await h.req({ cmd: 'search', query: 'x' });
        assert.strictEqual(valid(await h.req({ cmd: 'radio', trackId: 5 })).queueLength, 3);
        assert.deepStrictEqual(queueFile(h).tracks, [5, 2, 3]);
        assert.strictEqual(valid(await h.req({ cmd: 'radio', trackId: 6 })).queueLength, 3);
        assert.deepStrictEqual(queueFile(h).tracks, [6, 2, 3]);
        const p = await until(() => st(h).then((x) => x.state === 'playing' && x.track && x.track.id === 6 && x), 8000, 'track 6 playing');
        assert.strictEqual(p.track.title, 'Six');
    } finally { await h.close(); await files.close(); }
});

test('not-available keeps the queue: no radio for the track, the playing track plays on, the queue as it was', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files, { radio: { 6: { error: 'not-found' }, 9: [] } });
    try {
        await h.req({ cmd: 'search', query: 'x' });   // the service learns the tracks' titles from the lists
        await h.req({ cmd: 'play', tracks: [5, 6], index: 0 });
        await until(() => st(h).then((x) => x.state === 'playing'), 8000, 'playing');
        const spawns = h.spawns.length;
        const a = valid(await h.req({ id: 49, cmd: 'radio', trackId: 7 }));
        assert.deepStrictEqual([a.id, a.ok, a.error], [49, false, 'not-available']);
        const b = valid(await h.req({ cmd: 'radio', trackId: 9 }));
        assert.deepStrictEqual([b.ok, b.error], [false, 'not-available'], 'an empty radio is none');
        const c = valid(await h.req({ cmd: 'radio', trackId: 6 }));
        assert.deepStrictEqual([c.ok, c.error], [false, 'not-found']);
        const p = await st(h);
        assert.deepStrictEqual([p.state, p.track.id, p.queueIndex, p.queueLength], ['playing', 5, 0, 2]);
        assert.deepStrictEqual(queueFile(h).tracks, [5, 6]);
        assert.strictEqual(h.spawns.length, spawns);
    } finally { await h.close(); await files.close(); }
});

test('radio needs a login and a whole positive trackId; offline is passed on', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        for (const r of [{ cmd: 'radio' }, { cmd: 'radio', trackId: 0 }, { cmd: 'radio', trackId: '1' }, { cmd: 'radio', trackId: 1.5 }, { cmd: 'radio', trackId: -3 }]) {
            const a = await h.req(r);
            assert.deepStrictEqual([a.ok, a.error], [false, 'bad-request'], JSON.stringify(r));
        }
        assert.strictEqual(h.cfg.calls.filter((c) => c.method === 'radio').length, 0);
        h.online(false);
        const off = valid(await h.req({ cmd: 'radio', trackId: 1 }));
        assert.deepStrictEqual([off.ok, off.error], [false, 'offline']);
        h.online(true);
        await h.req({ cmd: 'logout' });
        const out = await h.req({ cmd: 'radio', trackId: 1 });
        assert.deepStrictEqual([out.ok, out.error], [false, 'not-logged-in']);
    } finally { await h.close(); await files.close(); }
});

/* ---------- the package: the new module ships ---------- */
/** the local modules a file requires, and theirs (relative paths from the tool's folder) */
function localRequires(file, seen) {
    const s = seen || {};
    const text = fs.readFileSync(file, 'utf8');
    const re = /require\('(\.{1,2}\/[^']+)'\)/g;
    let m;
    while ((m = re.exec(text))) {
        let f = path.resolve(path.dirname(file), m[1]);
        if (!/\.js$/.test(f)) f += '.js';
        const rel = path.relative(TOOL, f);
        if (s[rel]) continue;
        s[rel] = true;
        localRequires(f, s);
    }
    return s;
}
test('component.json ships every local module service.js requires (radio.js, lib/tidal/radio.js among them)', () => {
    const comp = JSON.parse(fs.readFileSync(path.join(TOOL, 'component.json'), 'utf8'));
    const shipped = comp.files.map((f) => f.path);
    const need = Object.keys(localRequires(path.join(TOOL, 'service.js')));
    assert.ok(need.indexOf('radio.js') >= 0 && need.indexOf('lib/tidal/radio.js') >= 0, need.join(' '));
    need.forEach((f) => assert.ok(shipped.indexOf(f) >= 0, f + ' is not in component.json'));
});

test('an artist\'s radio (contract 7): the queue is TIDAL\'s order without what cannot be streamed; none: not-available, the queue stays', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files);
    try {
        h.cfg.library.artistRadio = { 8847: [track(2, 'Two'), Object.assign(track(9, 'Nine'), { streamReady: false }), track(3, 'Three')] };
        const a = valid(await h.req({ cmd: 'radio', artistId: 8847 }));
        assert.strictEqual(a.queueLength, 2);
        const p = await until(() => st(h).then((x) => x.state === 'playing' && x), 8000, 'playing');
        assert.deepStrictEqual([p.track.title, p.queueLength], ['Two', 2]);
        assert.strictEqual(valid(await h.req({ cmd: 'radio', artistId: 5 })).error, 'not-available');
        assert.deepStrictEqual(queueFile(h).tracks, [2, 3]);
        for (const bad of [{}, { artistId: 0 }, { artistId: '8847' }, { artistId: 8847, trackId: 1 }]) assert.strictEqual((await h.req(Object.assign({ cmd: 'radio' }, bad))).error, 'bad-request', JSON.stringify(bad));
    } finally { await h.close(); await files.close(); }
});

run();

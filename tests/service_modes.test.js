'use strict';
/**
 * F2: shuffle and repeat (docs/PROTOCOL.md, contract 5, `mode`). Shuffle is a play order over the queue: the item
 * playing stays current (first), the rest in a random order (the random source injected); shuffle off brings back
 * the order the queue was made in, at the item playing; a new play with shuffle on keeps the chosen item first.
 * Previous goes back through what was played. Repeat off / all / one at the end of an item and on next at the end of
 * the queue. Kept in prefs.json (old files without the fields are valid); shown in status.player.shuffle/repeat.
 * The skip wait (O1) still starts one player for quick presses.
 *
 * Two halves: playback.js alone with a fake player (fast, every order checked), then the real service with its
 * client.js child, the fake player and the fake TIDAL module.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, alive, sleep, ROOT } = require('./fakes/service_harness');
const { createFileServer, track, rmrf } = require('./fakes/fake_tidal_module');
const { createPlayback, SKIP_WAIT_MS } = require('../native/cmocan-tidal/playback');
const { createState } = require(path.join(ROOT, 'native', 'cmocan-tidal', 'state.js'));

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

/* ---------- playback.js alone ---------- */
/** a seeded random source in [0, 1) (a small LCG): the same seed, the same order */
function seeded(seed) {
    let x = seed >>> 0;
    return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}
const tick = () => new Promise((r) => setImmediate(r));
async function settle() { for (let i = 0; i < 5; i++) await tick(); }
/** playback with a fake player: rig.players (each { id, end(), at(pos) }), rig.pb; a stream that never sends a byte */
function rig(extra) {
    const players = [];
    const modes = [];
    const pb = createPlayback(Object.assign({
        tidal: { streamUrl: (id, q) => (extra && extra.missing && extra.missing.indexOf(id) >= 0
            ? Promise.reject(Object.assign(new Error('not-available'), { code: 'not-available' })) : Promise.resolve({ url: 'http://x/' + id, quality: q })) },
        netx: { openStream: () => new Promise(() => {}) },
        trackInfo: (id) => ({ id: id, title: 'T' + id, duration: 100 }),
        startPlayer: (id, onEvent) => {
            let done;
            const exited = new Promise((r) => { done = r; });
            const p = { id: id, exited: exited, ctl: () => {}, kill: () => { done({ code: 0 }); return exited; },
                stdin: { write: () => true, once: () => {}, end: () => {} },
                at: (pos) => onEvent({ ev: 'tick', pos: pos, state: 'playing' }),
                end: () => { onEvent({ ev: 'end' }); done({ code: 0 }); } };
            players.push(p);
            return p;
        },
        random: seeded(7),
        onMode: (m) => modes.push(m),
    }, extra || {}));
    return { pb: pb, players: players, modes: modes, last: () => players[players.length - 1] };
}
const order = (pb) => pb.playOrder().tracks;
const playing = (pb) => (pb.status().track || {}).id;
const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

test('playOrder: the queue in play order and the index playing (-1 with none); without shuffle the order it was made in', async () => {
    const r = rig();
    try {
        assert.deepStrictEqual(r.pb.playOrder(), { tracks: [], kinds: [], index: -1 });
        r.pb.play([5, 6, 7], 1, ['track', 'video', 'track']);
        assert.deepStrictEqual(r.pb.playOrder(), { tracks: [5, 6, 7], kinds: ['track', 'video', 'track'], index: 1 });
    } finally { await r.pb.close(); }
});

test('shuffle keeps current item: it stays playing (no new player), first in the play order, the rest after it', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 3);
        await settle();
        r.last().at(20);
        assert.strictEqual(r.players.length, 1);
        assert.deepStrictEqual(r.pb.mode({ shuffle: true }), { shuffle: true, repeat: 'off' });
        await settle();
        const po = r.pb.playOrder();
        assert.strictEqual(po.index, 0);
        assert.strictEqual(po.tracks[0], 4, 'the item playing first');
        assert.strictEqual(playing(r.pb), 4);
        assert.strictEqual(r.players.length, 1, 'no new player: it plays on');
        assert.strictEqual(r.pb.status().state, 'playing');
        assert.ok(r.pb.status().position >= 20, 'at its position');
        assert.deepStrictEqual(po.tracks.slice().sort((a, b) => a - b), TEN, 'every item still there, once');
        assert.notDeepStrictEqual(po.tracks, [4, 1, 2, 3, 5, 6, 7, 8, 9, 10], 'shuffled (seed 7)');
        assert.strictEqual(r.pb.status().queueIndex, 0, 'queueIndex: the place in the play order');
    } finally { await r.pb.close(); }
});

test('shuffle covers every item once: next from the first visits each other item exactly once, then next does nothing', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        r.pb.mode({ shuffle: true });
        const seen = [playing(r.pb)];
        for (let i = 1; i < TEN.length; i++) { r.pb.next(); seen.push(playing(r.pb)); }
        assert.deepStrictEqual(seen, order(r.pb), 'the play order, followed');
        assert.deepStrictEqual(seen.slice().sort((a, b) => a - b), TEN, 'each item once');
        r.pb.next();
        assert.strictEqual(playing(r.pb), seen[9], 'next on the last (repeat off) is harmless');
    } finally { await r.pb.close(); }
});

test('shuffle off restores order: the order the queue was made in, at the item playing, which plays on', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        await settle();
        r.pb.mode({ shuffle: true });
        r.pb.next(); r.pb.next();
        await sleep(SKIP_WAIT_MS + 100);
        await settle();
        const now = playing(r.pb);
        const k = r.players.length;
        r.pb.mode({ shuffle: false });
        assert.deepStrictEqual(order(r.pb), TEN);
        assert.strictEqual(r.pb.playOrder().index, TEN.indexOf(now));
        assert.strictEqual(playing(r.pb), now);
        assert.strictEqual(r.players.length, k, 'no new player');
        r.pb.next();
        assert.strictEqual(playing(r.pb), now === 10 ? now : now + 1, 'next follows the made order again');
    } finally { await r.pb.close(); }
});

test('shuffle: kinds move with their ids (a video stays a video)', async () => {
    const r = rig();
    try {
        const kinds = TEN.map((t) => (t % 3 === 0 ? 'video' : 'track'));
        r.pb.play(TEN, 0, kinds);
        r.pb.mode({ shuffle: true });
        const po = r.pb.playOrder();
        po.tracks.forEach((t, i) => assert.strictEqual(po.kinds[i], t % 3 === 0 ? 'video' : 'track', 'item ' + t));
    } finally { await r.pb.close(); }
});

test('a new play with shuffle on shuffles the new queue, the chosen item first', async () => {
    const r = rig({ mode: { shuffle: true, repeat: 'off' } });
    try {
        r.pb.play(TEN, 6);
        const po = r.pb.playOrder();
        assert.strictEqual(po.index, 0);
        assert.strictEqual(po.tracks[0], 7);
        assert.strictEqual(playing(r.pb), 7);
        assert.deepStrictEqual(po.tracks.slice().sort((a, b) => a - b), TEN);
        await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [7], 'the chosen item starts at once');
        r.pb.mode({ shuffle: false });
        assert.deepStrictEqual(order(r.pb), TEN, 'off: the order it was made in');
        assert.strictEqual(r.pb.playOrder().index, 6);
    } finally { await r.pb.close(); }
});

test('the random source is injected: the same source gives the same order, another source another one', async () => {
    const a = rig({ random: seeded(1) }), b = rig({ random: seeded(1) }), c = rig({ random: seeded(99) });
    try {
        [a, b, c].forEach((x) => { x.pb.play(TEN, 0); x.pb.mode({ shuffle: true }); });
        assert.deepStrictEqual(order(a.pb), order(b.pb));
        assert.notDeepStrictEqual(order(a.pb), order(c.pb));
    } finally { await a.pb.close(); await b.pb.close(); await c.pb.close(); }
});

test('previous walks history: back through what was played, across shuffle on and off', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        r.pb.next(); r.pb.next();               // played 1, 2; at 3
        r.pb.mode({ shuffle: true });           // 3 first, the rest shuffled
        r.pb.next(); r.pb.next();               // two shuffled items
        const a = order(r.pb)[1], b = order(r.pb)[2];
        assert.strictEqual(playing(r.pb), b);
        r.pb.mode({ shuffle: false });          // the made order, at b
        r.pb.prev(); assert.strictEqual(playing(r.pb), a, 'back to the item played before (not b - 1)');
        r.pb.prev(); assert.strictEqual(playing(r.pb), 3);
        r.pb.prev(); assert.strictEqual(playing(r.pb), 2);
        r.pb.prev(); assert.strictEqual(playing(r.pb), 1);
        r.pb.prev(); assert.strictEqual(playing(r.pb), 1, 'the first: stays (harmless)');
        r.pb.next(); assert.strictEqual(playing(r.pb), 2, 'next after going back: the play order on from there');
    } finally { await r.pb.close(); }
});

test('previous with shuffle on and nothing played before: the item starts again (not an unplayed item)', async () => {
    const r = rig({ mode: { shuffle: true, repeat: 'off' } });
    try {
        r.pb.play(TEN, 4);
        r.pb.next(); r.pb.next();
        const third = playing(r.pb);
        r.pb.prev(); r.pb.prev();
        assert.strictEqual(playing(r.pb), 5);
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 5);
        assert.strictEqual(r.pb.playOrder().index, 0);
        r.pb.next(); r.pb.next();
        assert.strictEqual(playing(r.pb), third, 'forward again through the same order');
    } finally { await r.pb.close(); }
});

test('previous without history (a play from the middle, shuffle off) goes to the item before, as before F2', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 5);
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 5);
    } finally { await r.pb.close(); }
});

test('previous after more than 3 s of an item starts it again; the history is kept for the next previous', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        r.pb.next(); r.pb.next();
        await sleep(SKIP_WAIT_MS + 100); await settle();
        r.last().at(10);
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 3, 'restarted');
        assert.strictEqual(r.pb.status().position, 0);
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 2);
    } finally { await r.pb.close(); }
});

test('repeat one at end: the item starts again (a new player for it); next still moves on and the new one repeats', async () => {
    const r = rig({ mode: { shuffle: false, repeat: 'one' } });
    try {
        r.pb.play([1, 2, 3], 0);
        await settle();
        r.last().end(); await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [1, 1]);
        assert.strictEqual(r.pb.status().queueIndex, 0);
        assert.strictEqual(r.pb.status().state, 'loading');
        r.pb.next();
        assert.strictEqual(playing(r.pb), 2, 'next moves on');
        await sleep(SKIP_WAIT_MS + 100); await settle();
        r.last().end(); await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [1, 1, 2, 2], 'the new one repeats');
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 1, 'prev still moves (back through what was played)');
    } finally { await r.pb.close(); }
});

test('repeat one on the last item: it repeats at its end; next on it (repeat one) does nothing', async () => {
    const r = rig({ mode: { shuffle: false, repeat: 'one' } });
    try {
        r.pb.play([1, 2], 1);
        await settle();
        r.last().end(); await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [2, 2]);
        r.pb.next();
        assert.strictEqual(playing(r.pb), 2);
        assert.strictEqual(r.pb.status().queueIndex, 1);
    } finally { await r.pb.close(); }
});

test('repeat all at end: after the last item the first; next on the last goes to the first; prev then goes back to the last', async () => {
    const r = rig({ mode: { shuffle: false, repeat: 'all' } });
    try {
        r.pb.play([1, 2, 3], 2);
        await settle();
        r.last().end(); await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [3, 1]);
        assert.strictEqual(r.pb.status().queueIndex, 0);
        r.pb.next(); r.pb.next();
        assert.strictEqual(playing(r.pb), 3);
        r.pb.next();
        assert.strictEqual(playing(r.pb), 1, 'next on the last wraps');
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 3, 'prev: back to what was played');
    } finally { await r.pb.close(); }
});

test('repeat all with shuffle: the wrap goes to the first of the play order', async () => {
    const r = rig({ mode: { shuffle: true, repeat: 'all' } });
    try {
        r.pb.play(TEN, 0);
        for (let i = 1; i < TEN.length; i++) r.pb.next();
        r.pb.next();
        assert.strictEqual(playing(r.pb), 1);
        assert.strictEqual(r.pb.playOrder().index, 0);
    } finally { await r.pb.close(); }
});

test('repeat off at end: after the last item idle, the queue at it; next on the last changes nothing', async () => {
    const r = rig();
    try {
        r.pb.play([1, 2], 1);
        r.pb.next();
        assert.strictEqual(playing(r.pb), 2);
        await settle();
        r.last().end(); await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [2]);
        assert.strictEqual(r.pb.status().state, 'idle');
        assert.strictEqual(r.pb.status().queueIndex, 1);
    } finally { await r.pb.close(); }
});

test('repeat one with an item not available: it is skipped, not tried again for ever', async () => {
    const r = rig({ mode: { shuffle: false, repeat: 'one' }, missing: [1] });
    try {
        r.pb.play([1, 2], 0);
        await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [2]);
    } finally { await r.pb.close(); }
});

test('repeat all with every item not available: one round of skips, then idle (no endless loop)', async () => {
    const r = rig({ mode: { shuffle: false, repeat: 'all' }, missing: [1, 2, 3] });
    try {
        r.pb.play([1, 2, 3], 0);
        for (let i = 0; i < 20; i++) await settle();
        assert.strictEqual(r.pb.status().state, 'idle');
        assert.strictEqual(r.players.length, 0);
        assert.ok(r.pb.status().skipped.length <= 4, 'skipped ' + r.pb.status().skipped.length);
    } finally { await r.pb.close(); }
});

test('mode: each field optional (none: only reads), answers both; onMode only on a change; status.player has both', async () => {
    const r = rig();
    try {
        assert.deepStrictEqual(r.pb.mode({}), { shuffle: false, repeat: 'off' });
        assert.deepStrictEqual(r.pb.status().shuffle, false);
        assert.deepStrictEqual(r.pb.status().repeat, 'off');
        assert.deepStrictEqual(r.pb.mode({ repeat: 'all' }), { shuffle: false, repeat: 'all' });
        assert.deepStrictEqual(r.pb.mode({ shuffle: true }), { shuffle: true, repeat: 'all' });
        assert.deepStrictEqual(r.pb.mode({ shuffle: true, repeat: 'all' }), { shuffle: true, repeat: 'all' });
        assert.deepStrictEqual(r.modes, [{ shuffle: false, repeat: 'all' }, { shuffle: true, repeat: 'all' }]);
        const s = r.pb.status();
        assert.strictEqual(s.shuffle, true); assert.strictEqual(s.repeat, 'all');
    } finally { await r.pb.close(); }
});

test('the queue saved (queue.json) is in play order', async () => {
    const saved = [];
    const r = rig({ onQueue: (q) => saved.push(q) });
    try {
        r.pb.play(TEN, 2);
        r.pb.mode({ shuffle: true });
        const q = saved[saved.length - 1];
        assert.deepStrictEqual(q.tracks, order(r.pb));
        assert.strictEqual(q.index, 0);
    } finally { await r.pb.close(); }
});

/* ---------- F2 with F3 (wave A merge): the queue view, jump and playNext over the play order ---------- */
test('F2+F3: page() lists the shuffled play order, the item playing at index 0', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 3);
        r.pb.mode({ shuffle: true });
        const pg = r.pb.page(0, 50);
        assert.strictEqual(pg.total, 10);
        assert.strictEqual(pg.index, 0);
        assert.deepStrictEqual(pg.items.map((it) => it.id), order(r.pb));
        assert.strictEqual(pg.items[0].id, 4);
        const tail = r.pb.page(8, 5);
        assert.deepStrictEqual(tail.items.map((it) => it.id), order(r.pb).slice(8), 'a later page of the same order');
    } finally { await r.pb.close(); }
});

test('F2+F3: playNext with shuffle on goes right after the item playing; shuffle off then keeps it after that item in the made order', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        r.pb.mode({ shuffle: true });
        r.pb.next(); r.pb.next();
        const x = playing(r.pb);
        assert.strictEqual(r.pb.playNext(99, 'track'), 11);
        assert.strictEqual(order(r.pb)[3], 99, 'right after the item playing (place 2)');
        assert.strictEqual(r.pb.playOrder().index, 2, 'the item playing keeps its place');
        assert.strictEqual(playing(r.pb), x);
        r.pb.mode({ shuffle: false });
        const made = order(r.pb);
        assert.strictEqual(made.length, 11);
        assert.strictEqual(made[made.indexOf(x) + 1], 99, 'in the made order: right after the item it was put after');
        assert.strictEqual(playing(r.pb), x);
        r.pb.next();
        assert.strictEqual(playing(r.pb), 99, 'next plays it');
    } finally { await r.pb.close(); }
});

test('playLast with shuffle on: last in the play order, and last in the made order once shuffle is off', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        r.pb.mode({ shuffle: true });
        r.pb.next(); r.pb.next();
        const x = playing(r.pb);
        assert.strictEqual(r.pb.playLast(99, 'track'), 11);
        assert.strictEqual(r.pb.playLast(98, 'video'), 12);
        assert.deepStrictEqual([order(r.pb).slice(10), r.pb.playOrder().index, playing(r.pb)], [[99, 98], 2, x]);
        r.pb.mode({ shuffle: false });
        assert.deepStrictEqual(order(r.pb), TEN.concat([99, 98]));
        assert.strictEqual(playing(r.pb), x);
    } finally { await r.pb.close(); }
});

test('F2+F3: jump starts at once (no skip wait) and goes into the history: prev comes back to the item left', async () => {
    const r = rig();
    try {
        r.pb.play(TEN, 0);
        await settle();
        assert.strictEqual(r.pb.jump(5), true);
        await settle();
        assert.deepStrictEqual(r.players.map((p) => p.id), [1, 6], 'item 6 started at once, without the skip wait');
        assert.strictEqual(r.pb.jump(10), false, 'past the end');
        r.pb.prev();
        assert.strictEqual(playing(r.pb), 1, 'prev: back to the item jumped from (not 5)');
    } finally { await r.pb.close(); }
});

test('F2+F6: a radio with shuffle on is shuffled inside play(), on the keep path too (the seed plays on, first)', async () => {
    const r = rig({ mode: { shuffle: true, repeat: 'off' } });
    try {
        const RADIO = [4, 11, 12, 13, 14, 15, 16, 17, 18, 19];
        r.pb.play(TEN, 3);
        await settle();
        r.last().at(20);
        assert.strictEqual(playing(r.pb), 4);
        assert.strictEqual(r.pb.play(RADIO, 0, undefined, { keep: true }), true, 'kept');
        await settle();
        assert.strictEqual(r.players.length, 1, 'no new player: the seed plays on');
        const po = r.pb.playOrder();
        assert.strictEqual(po.index, 0);
        assert.strictEqual(po.tracks[0], 4);
        assert.deepStrictEqual(po.tracks.slice().sort((a, b) => a - b), RADIO);
        assert.notDeepStrictEqual(po.tracks, RADIO, 'the rest shuffled');
        r.pb.mode({ shuffle: false });
        assert.deepStrictEqual(order(r.pb), RADIO, 'off: the radio\'s own order');
        // not the one on: the new queue is shuffled and its chosen item started
        r.pb.mode({ shuffle: true });
        assert.strictEqual(r.pb.play([30, 31, 32, 33], 2, undefined, { keep: true }), false);
        assert.strictEqual(r.pb.playOrder().tracks[0], 32);
        assert.strictEqual(playing(r.pb), 32);
    } finally { await r.pb.close(); }
});

/* ---------- state.js: prefs.json with the modes ---------- */
test('prefs.json: an old file without shuffle and repeat is valid; with them valid; another word or type makes it invalid', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-f2-'));
    const put = (o) => fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify(Object.assign({ version: 1, quality: 'HIGH' }, o)));
    try {
        const st = createState(dir);
        put({ videoHeight: 1080 });
        assert.deepStrictEqual(st.read('prefs'), { version: 1, quality: 'HIGH', videoHeight: 1080 });
        put({ shuffle: true, repeat: 'one' });
        assert.deepStrictEqual(st.read('prefs'), { version: 1, quality: 'HIGH', shuffle: true, repeat: 'one' });
        [{ shuffle: 'yes' }, { shuffle: 1 }, { repeat: 'track' }, { repeat: true }, { repeat: null }].forEach((o) => { put(o); assert.strictEqual(st.read('prefs'), null, JSON.stringify(o)); });
    } finally { rmrf(dir); }
});

/* ---------- the real service ---------- */
const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const IDS = [1, 2, 3, 4, 5, 6, 7, 8];
function setup(files, extra) {
    const x = extra || {};
    const tidal = {
        library: { search: IDS.map((i) => track(i, 'T' + i)) },
        streamUrl: (id, quality) => ({ url: files.url('t' + id), codec: 'aac', quality: quality }),
    };
    const fl = Object.assign({ 'session.json': SESSION }, x.files || {});
    return startService({ client: true, record: true, files: fl, tidal: tidal,
        service: Object.assign({ playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: x.seconds || '100' } }, x.service || {}) })
        .then((h) => h.req({ cmd: 'search', query: 'x' }).then(() => h));
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const pst = (h) => h.status().then((s) => s.player);
const spawnId = (s) => Number(/rec-(\d+)\.bin$/.exec(path.basename(s.env.FAKE_RECORD))[1]);
function checkStatus(s) { assert.deepStrictEqual(P.validateAnswer('status', { id: 1, ok: true, state: s }), [], JSON.stringify(s)); }

test('the mode command: answers both, status.player follows, prefs.json keeps them with quality and videoHeight', async () => {
    const files = await createFileServer({ size: 20000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'prefs', videoHeight: 1080 });
        let s = await h.status();
        checkStatus(s);
        assert.strictEqual(s.player.shuffle, false); assert.strictEqual(s.player.repeat, 'off');
        const a = await h.req({ id: 42, cmd: 'mode', shuffle: true });
        assert.deepStrictEqual(a, { id: 42, ok: true, shuffle: true, repeat: 'off' });
        assert.deepStrictEqual(P.validateAnswer('mode', a), []);
        assert.deepStrictEqual(await h.req({ id: 43, cmd: 'mode', repeat: 'one' }), { id: 43, ok: true, shuffle: true, repeat: 'one' });
        assert.deepStrictEqual(await h.req({ id: 44, cmd: 'mode' }), { id: 44, ok: true, shuffle: true, repeat: 'one' }, 'none: only reads');
        s = await h.status();
        checkStatus(s);
        assert.strictEqual(s.player.shuffle, true); assert.strictEqual(s.player.repeat, 'one');
        const pf = readJson(path.join(h.stateDir, 'prefs.json'));
        assert.deepStrictEqual(pf, { version: 1, quality: 'HIGH', videoHeight: 1080, shuffle: true, repeat: 'one' });
        assert.deepStrictEqual(P.validateState('prefs', pf), []);
        // a prefs command afterwards keeps the modes in the file
        await h.req({ cmd: 'prefs', videoHeight: 480 });
        assert.deepStrictEqual(readJson(path.join(h.stateDir, 'prefs.json')), { version: 1, quality: 'HIGH', videoHeight: 480, shuffle: true, repeat: 'one' });
        // F4 with F2 (wave A): even volume joins them, and a mode change afterwards keeps it
        await h.req({ cmd: 'prefs', normalize: true });
        await h.req({ cmd: 'mode', repeat: 'all' });
        const all = readJson(path.join(h.stateDir, 'prefs.json'));
        assert.deepStrictEqual(all, { version: 1, quality: 'HIGH', videoHeight: 480, shuffle: true, repeat: 'all', normalize: true });
        assert.deepStrictEqual(P.validateState('prefs', all), []);
    } finally { await h.close(); await files.close(); }
});

test('mode with a bad field gets bad-request and changes nothing', async () => {
    const files = await createFileServer({ size: 20000 });
    const h = await setup(files);
    try {
        for (const p of [{ shuffle: 1 }, { repeat: 'track' }, { repeat: true }, { shuffle: true, repeat: null }]) {
            const a = await h.req(Object.assign({ cmd: 'mode' }, p));
            assert.strictEqual(a.error, 'bad-request', JSON.stringify(p));
        }
        const s = await pst(h);
        assert.strictEqual(s.shuffle, false); assert.strictEqual(s.repeat, 'off');
    } finally { await h.close(); await files.close(); }
});

test('prefs kept across a restart: a prefs.json with shuffle and repeat is what status says at start', async () => {
    const files = await createFileServer({ size: 20000 });
    const h = await setup(files, { files: { 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', videoHeight: 480, shuffle: true, repeat: 'all' }) } });
    try {
        const s = await h.status();
        assert.strictEqual(s.player.shuffle, true); assert.strictEqual(s.player.repeat, 'all');
        assert.strictEqual(s.prefs.videoHeight, 480);
        await h.req({ cmd: 'play', tracks: IDS, index: 3 });
        const p = await pst(h);
        assert.strictEqual(p.track.id, 4, 'shuffle on from the file: the chosen item first');
        assert.strictEqual(p.queueIndex, 0);
    } finally { await h.close(); await files.close(); }
});

test('prefs: an old prefs.json without the modes is valid (videoHeight kept, the file not replaced): shuffle and repeat off', async () => {
    const files = await createFileServer({ size: 20000 });
    const old = JSON.stringify({ version: 1, quality: 'HIGH', videoHeight: 1080 });
    const h = await setup(files, { files: { 'prefs.json': old } });
    try {
        const s = await h.status();
        assert.strictEqual(s.player.shuffle, false); assert.strictEqual(s.player.repeat, 'off');
        assert.strictEqual(s.prefs.videoHeight, 1080);
        assert.strictEqual(fs.readFileSync(path.join(h.stateDir, 'prefs.json'), 'utf8'), old);
    } finally { await h.close(); await files.close(); }
});

test('repeat one in the service: a track that ends is played again by a new player', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files, { seconds: '0.3' });
    try {
        await h.req({ cmd: 'mode', repeat: 'one' });
        await h.req({ cmd: 'play', tracks: [1, 2], index: 0 });
        await until(() => h.spawns.length >= 3, 8000, 'three players');
        assert.deepStrictEqual(h.spawns.slice(0, 3).map(spawnId), [1, 1, 1]);
        const p = await pst(h);
        assert.strictEqual(p.queueIndex, 0);
        await h.req({ cmd: 'stop' });
    } finally { await h.close(); await files.close(); }
});

test('skip wait still one player: with shuffle on, five quick next presses start one player, for the fifth item in play order', async () => {
    const files = await createFileServer({ size: 50000 });
    const h = await setup(files, { service: { random: seeded(3) } });
    try {
        await h.req({ cmd: 'mode', shuffle: true });
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await until(() => pst(h).then((x) => x.state === 'playing'), 8000, 'playing');
        const k = h.spawns.length;
        const seen = [];
        for (let i = 0; i < 5; i++) { await h.req({ cmd: 'next' }); seen.push((await pst(h)).track.id); await sleep(150); }
        const p = await until(() => pst(h).then((x) => x.state === 'playing' && x), 8000, 'playing the fifth');
        assert.strictEqual(p.queueIndex, 5);
        assert.strictEqual(p.track.id, seen[4]);
        assert.deepStrictEqual(seen.slice().sort().filter((v, i, a) => a.indexOf(v) === i).length, 5, 'five different items');
        assert.ok(seen.indexOf(1) < 0, 'none of them the first');
        await sleep(SKIP_WAIT_MS + 300);
        assert.deepStrictEqual(h.spawns.slice(k).map(spawnId), [seen[4]], 'one player, for the fifth');
        assert.strictEqual(h.pids.player.filter(alive).length, 1);
    } finally { await h.close(); await files.close(); }
});

run();

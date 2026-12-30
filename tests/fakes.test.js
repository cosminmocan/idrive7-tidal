'use strict';
/**
 * S3: the fake service and the fake player speak the contract (docs/PROTOCOL.md). Streams A, B, C and D are
 * built against these, so they must be checked with the same validator as the real parts.
 */
const assert = require('assert');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const childProcess = require('child_process');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { createFakeService } = require('./fakes/fake_service');

const FAKE_PLAYER = path.join(__dirname, 'fakes', 'fake_player.js');

function tmpSock() { return path.join(os.tmpdir(), 'cmocan-test-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock'); }

/** send one request line per element, collect the same number of answer lines */
function ask(sock, requests) {
    return new Promise((resolve, reject) => {
        const c = net.connect(sock);
        let buf = '';
        const got = [];
        c.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
            if (got.length >= requests.length) { c.end(); resolve(got); }
        });
        c.on('error', reject);
        c.on('connect', () => requests.forEach((r) => c.write((typeof r === 'string' ? r : JSON.stringify(r)) + '\n')));
    });
}

test('fake service: status answers with a valid state', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock });
    try {
        const [a] = await ask(sock, [{ id: 1, cmd: 'status' }]);
        assert.deepStrictEqual(P.validateAnswer('status', a), []);
        assert.strictEqual(a.id, 1);
        assert.strictEqual(a.state.login, 'logged-out');
    } finally { await svc.close(); }
    assert.ok(!fs.existsSync(sock), 'socket removed on close');
});

test('fake service: answers carry the request id; bad lines get bad-request and the connection stays usable', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock });
    try {
        const got = await ask(sock, ['{not json', { id: 9, cmd: 'reboot' }, { id: 4, cmd: 'status' }]);
        assert.strictEqual(got[0].ok, false); assert.strictEqual(got[0].error, 'bad-request');
        assert.strictEqual(got[1].id, 9); assert.strictEqual(got[1].error, 'bad-request');
        assert.strictEqual(got[2].id, 4); assert.strictEqual(got[2].ok, true);
        got.forEach((a, i) => assert.deepStrictEqual(P.validateAnswer('status', a), [], 'answer ' + i));
    } finally { await svc.close(); }
});

test('fake service: every command gets a valid answer', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock });
    svc.folders.push({ id: 'f1', title: 'Car', numberOfPlaylists: 2 });
    try {
        const reqs = P.COMMANDS.filter((c) => c !== 'exit').map((cmd, i) => Object.assign({ id: i + 1, cmd: cmd }, P.sampleParams(cmd)));
        reqs.forEach((r) => assert.deepStrictEqual(P.validateRequest(r), [], 'sample request ' + r.cmd));
        const got = await ask(sock, reqs);
        got.forEach((a, i) => assert.deepStrictEqual(P.validateAnswer(reqs[i].cmd, a), [], reqs[i].cmd + ': ' + JSON.stringify(a)));
    } finally { await svc.close(); }
});

test('fake service: search answers the kind asked for (tracks when none), an artist answers tracks', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock });
    try {
        const kinds = [undefined].concat(P.SEARCH_KINDS);
        const reqs = kinds.map((k, i) => Object.assign({ id: i + 1, cmd: 'search', query: 'daft' }, k ? { kind: k } : {})).concat([{ id: 20, cmd: 'artist', artistId: 8847 }]);
        const got = await ask(sock, reqs);
        got.forEach((a, i) => assert.deepStrictEqual(P.validateAnswer(reqs[i].cmd, a), [], JSON.stringify(a)));
        const first = (i) => got[i].items[0];
        assert.ok(first(0).duration > 0 && first(0).kind === undefined, 'no kind: a track');
        assert.ok(first(1).duration > 0 && first(1).kind === undefined, 'tracks');
        assert.ok(first(2).numberOfTracks > 0 && Array.isArray(first(2).artists), 'albums');
        assert.ok(typeof first(3).name === 'string' && first(3).title === undefined, 'artists');
        assert.ok(typeof first(4).uuid === 'string', 'playlists');
        assert.strictEqual(first(5).kind, 'video', 'videos');
        assert.ok(first(6).duration > 0, 'an artist: tracks');
    } finally { await svc.close(); }
});

function runPlayer(bytes, opts) {
    const o = opts || {};
    return new Promise((resolve) => {
        const child = childProcess.spawn(process.execPath, [FAKE_PLAYER], {
            stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
            env: Object.assign({}, process.env, { MGU_AUDIO: 'null', FAKE_SECONDS: String(o.seconds || 1), FAKE_TICK_MS: '20' }, o.env || {}),
        });
        const events = [];
        let buf = '';
        child.stdout.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const ev = P.parsePlayerLine(buf.slice(0, i)); buf = buf.slice(i + 1);
                if (ev) { events.push(ev); if (o.onEvent) o.onEvent(ev, child); }
            }
        });
        child.on('exit', (code) => resolve({ code: code, events: events }));
        child.stdin.end(bytes);
    });
}

test('fake player: a track plays to the end with valid events in order', async () => {
    const r = await runPlayer(Buffer.from('fLaC0000'), { seconds: 0.2 });
    assert.strictEqual(r.code, 0);
    r.events.forEach((e) => assert.deepStrictEqual(P.validatePlayerEvent(e), [], JSON.stringify(e)));
    const names = r.events.map((e) => e.ev);
    assert.strictEqual(names[0], 'open');
    assert.ok(names.indexOf('tick') > 0, 'ticks after open');
    assert.strictEqual(names[names.length - 1], 'end');
});

test('fake player: quit on fd 3 ends it early with exit code 0', async () => {
    let sent = false;
    const r = await runPlayer(Buffer.from('fLaC0000'), { seconds: 30, onEvent: (ev, child) => { if (ev.ev === 'tick' && !sent) { sent = true; child.stdio[3].write('quit\n'); } } });
    assert.strictEqual(r.code, 0);
    assert.ok(r.events.length < 50, 'ended long before 30 s');
});

test('fake player: fd 3 closing means quit, as the real player (a player never outlives its service)', async () => {
    let closed = false;
    const r = await runPlayer(Buffer.from('fLaC0000'), { seconds: 30, onEvent: (ev, child) => { if (ev.ev === 'tick' && !closed) { closed = true; child.stdio[3].on('error', () => {}); child.stdio[3].destroy(); } } });
    assert.strictEqual(r.code, 0);
    assert.ok(r.events.length < 50, 'ended long before 30 s');
    assert.notStrictEqual(r.events[r.events.length - 1].ev, 'end', 'quit, not played to the end');
});

test('fake player: MGU_START_MS starts the position there', async () => {
    const r = await runPlayer(Buffer.from('fLaC0000'), { seconds: 3, env: { MGU_START_MS: '2000' } });
    assert.strictEqual(r.code, 0);
    const ticks = r.events.filter((e) => e.ev === 'tick');
    assert.ok(ticks.length >= 1 && ticks[0].pos >= 2, 'the first tick is at or after 2 s: ' + JSON.stringify(ticks[0]));
    assert.strictEqual(r.events[r.events.length - 1].ev, 'end');
});

test('fake service: seek moves the position of a playing track; with nothing playing it is bad-request', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock });
    try {
        const [idle] = await ask(sock, [{ id: 1, cmd: 'seek', position: 10 }]);
        assert.strictEqual(idle.ok, false); assert.strictEqual(idle.error, 'bad-request');
        Object.assign(svc.state.player, { state: 'playing', track: require('./fakes/fake_service').TRACK, duration: 320, queueIndex: 0, queueLength: 1, quality: 'HIGH' });
        const got = await ask(sock, [{ id: 2, cmd: 'play', tracks: [17927864], index: 0 }, { id: 3, cmd: 'seek', position: 42 }, { id: 4, cmd: 'status' }, { id: 5, cmd: 'log', lines: 10 }]);
        assert.strictEqual(got[1].ok, true);
        assert.strictEqual(got[2].state.player.position, 42);
        got.forEach((a, i) => assert.deepStrictEqual(P.validateAnswer(['play', 'seek', 'status', 'log'][i], a), [], JSON.stringify(a)));
        assert.ok(Array.isArray(got[3].lines));
    } finally { await svc.close(); }
});

test('fake player: with MGU_VIDEO it reports a picture (open.video, a video event, pictures counted) and MGU_BASE_MS moves the position', async () => {
    const r = await runPlayer(Buffer.from('G@\u0000\u0010'), { seconds: 2, env: { MGU_VIDEO: 'shm:test-fake', MGU_BASE_MS: '12000' } });
    assert.strictEqual(r.code, 0);
    r.events.forEach((e) => assert.deepStrictEqual(P.validatePlayerEvent(e), [], JSON.stringify(e)));
    const open = r.events.filter((e) => e.ev === 'open')[0];
    assert.ok(open.video && open.video.codec === 'h264', JSON.stringify(open));
    const v = r.events.filter((e) => e.ev === 'video')[0];
    assert.ok(v && v.state === 'open' && v.file === '/dev/shm/mgu-video-test-fake', JSON.stringify(v));
    const ticks = r.events.filter((e) => e.ev === 'tick');
    assert.ok(ticks[0].pos >= 12 && ticks[ticks.length - 1].vframes > 0, JSON.stringify(ticks[0]));
});

test('fake service: favourite videos are video items; every answer stays valid', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock });
    try {
        const got = await ask(sock, [{ id: 1, cmd: 'favorites', kind: 'videos' }, { id: 2, cmd: 'prefs', videoHeight: 1080 }, { id: 3, cmd: 'status' }]);
        assert.deepStrictEqual(P.validateAnswer('favorites', got[0]), []);
        assert.strictEqual(got[0].items[0].kind, 'video');
        assert.strictEqual(got[1].prefs.videoHeight, 1080);
        assert.strictEqual(got[2].state.prefs.videoHeight, 1080);
        assert.deepStrictEqual(P.validateAnswer('status', got[2]), []);
    } finally { await svc.close(); }
});

/* ---------- Q5: the fake service answers contract 5's commands with simple behaviour (the app's tests drive it) ---------- */
async function withFake(fn, state) {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock, state: state });
    let n = 0;
    const one = (cmd, params) => ask(sock, [Object.assign({ id: ++n, cmd: cmd }, params || {})]).then((got) => {
        assert.deepStrictEqual(P.validateAnswer(cmd, got[0]), [], cmd + ': ' + JSON.stringify(got[0]));
        return got[0];
    });
    try { await fn(svc, one); } finally { await svc.close(); }
}
const fs5 = require('./fakes/fake_service');

test('fake service Q5: play fills the queue it answers (play order, playing index); jump moves to an item and status follows', () => withFake(async (svc, one) => {
    let q = await one('queue');
    assert.deepStrictEqual([q.total, q.index, q.items.length], [0, -1, 0], 'empty before any play');
    await one('play', { tracks: [fs5.TRACK.id, 17927865, fs5.VIDEO.id], kinds: ['track', 'track', 'video'], index: 1 });
    q = await one('queue', { offset: 0, limit: 2 });
    assert.strictEqual(q.total, 3); assert.strictEqual(q.index, 1); assert.strictEqual(q.offset, 0);
    assert.deepStrictEqual(q.items.map((t) => t.id), [fs5.TRACK.id, 17927865], 'paged');
    assert.strictEqual(q.items[0].title, fs5.TRACK.title, 'a known item as it is');
    const st = (await one('status')).state.player;
    assert.deepStrictEqual([st.state, st.queueIndex, st.queueLength, st.track.id], ['playing', 1, 3, 17927865]);
    const rest = await one('queue', { offset: 2, limit: 50 });
    assert.strictEqual(rest.items[0].kind, 'video');
    assert.strictEqual((await one('jump', { index: 2 })).ok, true);
    const p = (await one('status')).state.player;
    assert.deepStrictEqual([p.queueIndex, p.track.id, p.track.kind], [2, fs5.VIDEO.id, 'video']);
    const bad = await one('jump', { index: 3 });
    assert.deepStrictEqual([bad.ok, bad.error], [false, 'bad-request'], 'past the end');
}));

test('fake service Q5: playNext goes right after the playing item (an empty queue: it plays); its answer is the new length', () => withFake(async (svc, one) => {
    let a = await one('playNext', { itemId: fs5.TRACK.id });
    assert.strictEqual(a.queueLength, 1);
    assert.strictEqual((await one('status')).state.player.track.id, fs5.TRACK.id, 'an empty queue: it plays');
    await one('play', { tracks: [1001, 1002, 1003], index: 0 });
    a = await one('playNext', { itemId: fs5.VIDEO.id, kind: 'video' });
    assert.strictEqual(a.queueLength, 4);
    const q = await one('queue');
    assert.deepStrictEqual(q.items.map((t) => t.id), [1001, fs5.VIDEO.id, 1002, 1003]);
    assert.strictEqual(q.items[1].kind, 'video');
}));

test('fake service Q5: favorite sets status.player.favorite for the item playing and is remembered per item', () => withFake(async (svc, one) => {
    await one('play', { tracks: [fs5.TRACK.id], index: 0 });
    assert.strictEqual((await one('status')).state.player.favorite, false, 'not a favourite yet');
    const a = await one('favorite', { kind: 'track', itemId: fs5.TRACK.id, on: true });
    assert.strictEqual(a.favorite, true);
    assert.strictEqual((await one('status')).state.player.favorite, true);
    await one('favorite', { kind: 'video', itemId: fs5.TRACK.id, on: true });
    await one('favorite', { kind: 'track', itemId: fs5.TRACK.id, on: false });
    assert.strictEqual((await one('status')).state.player.favorite, false, 'a video with the same id is another item');
    assert.ok(svc.favorites['video:' + fs5.TRACK.id], 'kept by kind and id');
}));

test('fake service Q5: mode sets shuffle and repeat (each alone too), status and prefs-like reading follow', () => withFake(async (svc, one) => {
    let a = await one('mode');
    assert.deepStrictEqual([a.shuffle, a.repeat], [false, 'off']);
    a = await one('mode', { shuffle: true });
    assert.deepStrictEqual([a.shuffle, a.repeat], [true, 'off']);
    a = await one('mode', { repeat: 'one' });
    assert.deepStrictEqual([a.shuffle, a.repeat], [true, 'one']);
    const p = (await one('status')).state.player;
    assert.deepStrictEqual([p.shuffle, p.repeat], [true, 'one']);
}));

test('fake service Q5: radio replaces the queue with the track and its radio and plays the first; lyrics timed, plain or none', () => withFake(async (svc, one) => {
    const a = await one('radio', { trackId: fs5.TRACK.id });
    assert.ok(a.queueLength > 1);
    const q = await one('queue');
    assert.strictEqual(q.items[0].id, fs5.TRACK.id, 'the track first');
    assert.strictEqual(q.index, 0);
    assert.strictEqual((await one('status')).state.player.track.id, fs5.TRACK.id);
    const timed = await one('lyrics', { trackId: fs5.TRACK.id });
    assert.ok(Array.isArray(timed.lines) && timed.lines.length > 2 && typeof timed.plain === 'string');
    const plain = await one('lyrics', { trackId: fs5.LYRICS_PLAIN_ID });
    assert.deepStrictEqual([plain.lines, typeof plain.plain], [null, 'string']);
    const none = await one('lyrics', { trackId: 424242 });
    assert.deepStrictEqual([none.lines, none.plain], [null, null]);
    svc.lyrics[424242] = { lines: [{ ms: 0, text: 'set by a test' }], plain: null };
    assert.strictEqual((await one('lyrics', { trackId: 424242 })).lines[0].text, 'set by a test');
}, { login: 'logged-in' }));

test('fake service Q5: prefs.normalize is kept and shown in status.prefs', () => withFake(async (svc, one) => {
    assert.strictEqual((await one('status')).state.prefs.normalize, false, 'off by default');
    assert.strictEqual((await one('prefs', { normalize: true })).prefs.normalize, true);
    assert.strictEqual((await one('status')).state.prefs.normalize, true);
}));

test('fake player: empty input is an input error with exit code 4', async () => {
    const r = await runPlayer(Buffer.alloc(0));
    assert.strictEqual(r.code, 4);
    const last = r.events[r.events.length - 1];
    assert.strictEqual(last.ev, 'error'); assert.strictEqual(last.code, 'input');
});

run();

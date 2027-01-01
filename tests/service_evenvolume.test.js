'use strict';
/**
 * F4 (phase 5): even volume. The `prefs` command's `normalize` (off by default, kept in prefs.json, shown in
 * status.prefs); with it on, the gain TIDAL gives with a track's address (tidal.streamUrl's `gain`, from
 * playbackinfopostpaywall) goes to the player as MGU_GAIN_DB (docs/PROTOCOL.md section 2): trackReplayGain, lowered
 * so that trackPeakAmplitude times the gain is at most 1.0, within -30..+12 dB. Off, or no gain known (a video, the
 * urlpostpaywall fallback): no MGU_GAIN_DB at all, so the player plays as before.
 * The dB itself: native/cmocan-tidal/gain.js. Runs the real service with the fake TIDAL module and the fake player.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, FAKE_PLAYER } = require('./fakes/service_harness');
const { createFileServer, createHlsServer, track, video } = require('./fakes/fake_tidal_module');
const G = require('../native/cmocan-tidal/gain');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const V = 143792065;
// the live check's track (docs/live-check-results.md L5), a quiet one TIDAL would raise, and one without a gain
const GAINS = { 1: { trackReplayGain: -6.23, trackPeakAmplitude: 0.990757 }, 2: { trackReplayGain: 4.5, trackPeakAmplitude: 0.8 }, 3: null };

/* ---------- the dB ---------- */

test('gainDb: TIDAL\'s trackReplayGain when the peak allows it (the live check\'s track: -6.23 dB)', () => {
    assert.strictEqual(G.gainDb({ trackReplayGain: -6.23, trackPeakAmplitude: 0.990757 }), -6.23);
    assert.strictEqual(G.gainDb({ trackReplayGain: 0, trackPeakAmplitude: 0.5 }), 0);
    assert.strictEqual(G.gainDb({ trackReplayGain: 3, trackPeakAmplitude: 0.5 }), 3, 'a peak of 0.5 leaves room for +6 dB');
});

test('gainDb: lowered so that the peak times the gain is at most 1.0 (never above full scale), in 0.01 dB, rounded down', () => {
    // a peak of 0.8 leaves room for +1.938 dB: +1.93
    assert.strictEqual(G.gainDb({ trackReplayGain: 4.5, trackPeakAmplitude: 0.8 }), 1.93);
    // a peak of 1.0 leaves none; one above full scale is lowered below 0
    assert.strictEqual(G.gainDb({ trackReplayGain: 2, trackPeakAmplitude: 1 }), 0);
    assert.strictEqual(G.gainDb({ trackReplayGain: 2, trackPeakAmplitude: 1.2 }), -1.59);
    // every gain it gives keeps the peak at or under full scale
    for (let g = -20; g <= 15; g += 0.37) {
        for (let p = 0.05; p <= 1.5; p += 0.0731) {
            const db = G.gainDb({ trackReplayGain: g, trackPeakAmplitude: p });
            assert.ok(p * Math.pow(10, db / 20) <= 1 + 1e-12, g + ' dB, peak ' + p + ': ' + db);
            assert.ok(db <= g + 1e-9, 'never more than TIDAL\'s gain');
            assert.strictEqual(Math.round(db * 100) / 100, db, 'in 0.01 dB');
        }
    }
});

test('gainDb: within the player\'s range, -30..+12 dB', () => {
    assert.strictEqual(G.gainDb({ trackReplayGain: 20, trackPeakAmplitude: 0.01 }), 12);
    assert.strictEqual(G.gainDb({ trackReplayGain: -45, trackPeakAmplitude: 0.99 }), -30);
});

test('gainDb: no gain known (null, not an object, not numbers, a peak of 0 or less, not finite): null', () => {
    [null, undefined, 'x', 5, [], {}, { trackReplayGain: -6 }, { trackPeakAmplitude: 0.9 }, { trackReplayGain: '-6', trackPeakAmplitude: 0.9 },
        { trackReplayGain: -6, trackPeakAmplitude: 0 }, { trackReplayGain: -6, trackPeakAmplitude: -1 }, { trackReplayGain: NaN, trackPeakAmplitude: 0.9 },
        { trackReplayGain: Infinity, trackPeakAmplitude: 0.9 }, { trackReplayGain: -6, trackPeakAmplitude: Infinity }]
        .forEach((g) => assert.strictEqual(G.gainDb(g), null, JSON.stringify(g)));
});

test('envValue: the dB as MGU_GAIN_DB wants it (a decimal number, two places), null for 0 dB or none (left out)', () => {
    assert.strictEqual(G.envValue(-6.23), '-6.23');
    assert.strictEqual(G.envValue(1.93), '1.93');
    assert.strictEqual(G.envValue(12), '12.00');
    assert.strictEqual(G.envValue(0), null);
    assert.strictEqual(G.envValue(null), null);
});

/* ---------- the service ---------- */

/** a logged-in service; tracks 1..3 from `files` with GAINS; a video from `hls`; each player's environment in h.spawns */
function setup(files, hls, extra) {
    const x = extra || {};
    return startService({ client: true, files: x.files || { 'session.json': SESSION },
        tidal: {
            library: { search: [track(1, 'One'), track(2, 'Two'), track(3, 'Three')], videos: { [V]: video(V) } },
            streamUrl: (id, quality) => ({ url: files.url('t' + id), codec: 'aac', quality: quality, gain: GAINS[id] === undefined ? null : GAINS[id] }),
            videoUrl: () => ({ url: hls ? hls.masterUrl : 'http://127.0.0.1:1/none', quality: 'HIGH' }),
        },
        service: { playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: x.seconds || '0.3' }, videoBin: process.execPath, videoArgs: [FAKE_PLAYER, '--video'] },
    });
}
const st = (h) => h.status().then((s) => s.player);
const gainEnv = (h) => h.spawns.map((s) => (s.env.MGU_GAIN_DB === undefined ? null : s.env.MGU_GAIN_DB));
/** plays the queue to its end: every player has run */
async function playAll(h, ids, n) {
    await h.req({ cmd: 'play', tracks: ids, index: 0 });
    await until(() => h.spawns.length >= n && st(h).then((p) => p.state === 'idle'), 15000, n + ' players, then idle');
}

test('prefs.normalize: off by default in status.prefs and the prefs answer; prefs {normalize: true} turns it on, kept in prefs.json', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files);
    try {
        const s = await h.status();
        assert.strictEqual(s.prefs.normalize, false, 'off by default');
        assert.deepStrictEqual(P.validateAnswer('status', { id: 1, ok: true, state: s }), []);
        const a = await h.req({ id: 53, cmd: 'prefs', normalize: true });
        assert.deepStrictEqual(a, { id: 53, ok: true, prefs: { quality: 'HIGH', videoHeight: 720, normalize: true, keepSongs: false, eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } }, 'the contract\'s example');
        assert.deepStrictEqual(P.validateAnswer('prefs', a), []);
        assert.strictEqual((await h.status()).prefs.normalize, true);
        const saved = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'prefs.json'), 'utf8'));
        assert.strictEqual(saved.normalize, true);
        assert.deepStrictEqual(P.validateState('prefs', saved), []);
        // another setting keeps it; reading changes nothing
        assert.strictEqual((await h.req({ cmd: 'prefs', videoHeight: 480 })).prefs.normalize, true);
        assert.deepStrictEqual((await h.req({ cmd: 'prefs' })).prefs, { quality: 'HIGH', videoHeight: 480, normalize: true, keepSongs: false, eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
        assert.strictEqual((await h.req({ cmd: 'prefs', normalize: false })).prefs.normalize, false);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h.stateDir, 'prefs.json'), 'utf8')).normalize, false);
    } finally { await h.close(); await files.close(); }
});

test('prefs.normalize: not a boolean is bad-request and changes nothing', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files);
    try {
        for (const v of ['yes', 1, null, 'true']) assert.strictEqual((await h.req({ cmd: 'prefs', normalize: v })).error, 'bad-request', JSON.stringify(v));
        assert.strictEqual((await h.status()).prefs.normalize, false);
    } finally { await h.close(); await files.close(); }
});

test('prefs.normalize survives a restart; a prefs.json without it is off; one with a normalize that is no boolean is replaced by the default', async () => {
    const files = await createFileServer({ size: 2000 });
    let saved;
    const h = await setup(files);
    try {
        await h.req({ cmd: 'prefs', normalize: true });
        saved = fs.readFileSync(path.join(h.stateDir, 'prefs.json'), 'utf8');
    } finally { await h.close(); }
    const cases = [[saved, true], [JSON.stringify({ version: 1, quality: 'HIGH', videoHeight: 1080 }), false], [JSON.stringify({ version: 1, quality: 'HIGH', videoHeight: 1080, normalize: 'on' }), false]];
    try {
        for (const c of cases) {
            const h2 = await setup(files, null, { files: { 'session.json': SESSION, 'prefs.json': c[0] } });
            try { assert.strictEqual((await h2.status()).prefs.normalize, c[1], c[0]); } finally { await h2.close(); }
        }
    } finally { await files.close(); }
});

test('even volume off (the default): no MGU_GAIN_DB for any track, even with TIDAL\'s gain known', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files);
    try {
        await playAll(h, [1, 2, 3], 3);
        assert.deepStrictEqual(gainEnv(h), [null, null, null]);
    } finally { await h.close(); await files.close(); }
});

test('even volume on: MGU_GAIN_DB is TIDAL\'s gain capped by the peak (-6.23; +4.5 with a peak of 0.8: 1.93); a track without a gain: none', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files);
    try {
        await h.req({ cmd: 'prefs', normalize: true });
        await playAll(h, [1, 2, 3], 3);
        assert.deepStrictEqual(gainEnv(h), ['-6.23', '1.93', null]);
    } finally { await h.close(); await files.close(); }
});

test('even volume turned on while a track plays: from the next track on (the one playing keeps its player)', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files, null, { seconds: '1000' });
    try {
        await h.req({ cmd: 'play', tracks: [1, 2], index: 0 });
        await until(() => st(h).then((p) => p.state === 'playing'), 8000, 'playing');
        await h.req({ cmd: 'prefs', normalize: true });
        await h.req({ cmd: 'next' });
        await until(() => h.spawns.length === 2 && st(h).then((p) => p.state === 'playing' && p.queueIndex === 1), 8000, 'the next track playing');
        assert.deepStrictEqual(gainEnv(h), [null, '1.93']);
    } finally { await h.close(); await files.close(); }
});

test('even volume on, a seek: the new player of the same track gets the same MGU_GAIN_DB (with MGU_START_MS)', async () => {
    const files = await createFileServer({ size: 2000 });
    const h = await setup(files, null, { seconds: '1000' });
    try {
        await h.req({ cmd: 'prefs', normalize: true });
        await h.req({ cmd: 'search', query: 'x' });
        await h.req({ cmd: 'play', tracks: [1], index: 0 });
        await until(() => st(h).then((p) => p.state === 'playing'), 8000, 'playing');
        assert.deepStrictEqual((await h.req({ cmd: 'seek', position: 300 })).ok, true);
        await until(() => h.spawns.length === 2 && st(h).then((p) => p.state === 'playing' && p.position >= 300), 8000, 'playing after the seek');
        assert.deepStrictEqual(gainEnv(h), ['-6.23', '-6.23']);
        assert.strictEqual(h.spawns[1].env.MGU_START_MS, '300000');
        assert.strictEqual(h.cfg.calls.filter((c) => c.method === 'streamUrl').length, 1, 'the seek plays the address (and gain) it has');
    } finally { await h.close(); await files.close(); }
});

test('even volume on, a video: TIDAL gives it no gain, so the video player gets no MGU_GAIN_DB', async () => {
    const files = await createFileServer({ size: 2000 });
    const hls = await createHlsServer();
    const h = await setup(files, hls);
    try {
        await h.req({ cmd: 'prefs', normalize: true });
        await h.req({ cmd: 'play', tracks: [V, 1], kinds: ['video', 'track'], index: 0 });
        await until(() => h.spawns.length >= 2, 20000, 'the video, then the track');
        assert.strictEqual(h.spawns[0].env.MGU_VIDEO, 'shm:cmocan-tidal', 'the first is the video player');
        assert.deepStrictEqual(gainEnv(h).slice(0, 2), [null, '-6.23']);
    } finally { await h.close(); await hls.close(); await files.close(); }
});

run();

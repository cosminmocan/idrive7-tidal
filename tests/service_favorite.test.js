'use strict';
/**
 * F1 (phase 5): the service's `favorite {kind, itemId, on}` command and status.player.favorite (docs/PROTOCOL.md,
 * "Contract 5"). The command reaches the TIDAL module's setFavorite; the answer says what it is now; the item
 * playing's heart follows; the favourites lists are asked from TIDAL again (not from the service's cache);
 * TIDAL refusing the change is not-available. status.player.favorite: true / false for the item playing, looked up
 * with isFavorite in the background (null until known, with nothing playing, or when the lookup fails).
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, FAKE_PLAYER } = require('./fakes/service_harness');
const { track, video, createFileServer, createHlsServer } = require('./fakes/fake_tidal_module');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const ONE = track(1, 'One'), TWO = track(2, 'Two'), VID = video(7, 'Clip');
function library() {
    return { favorites: { tracks: [TWO], albums: [], videos: [] }, search: [ONE, TWO], tracks: { 1: ONE, 2: TWO }, videos: { 7: VID } };
}
/** a logged-in service whose tracks and video play (long enough) from local servers; h.close() ends those too */
async function setup(extra) {
    const x = extra || {};
    const files = await createFileServer({ size: 64 * 1024 });
    const hls = await createHlsServer({});
    const h = await startService({ files: { 'session.json': SESSION },
        tidal: Object.assign({ library: library(), streamUrl: (id, q) => ({ url: files.url('t' + id), codec: 'aac', quality: q }),
            videoUrl: () => ({ url: hls.masterUrl, quality: 'HIGH' }) }, x.tidal || {}),
        service: Object.assign({ playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: '60' }, videoBin: process.execPath, videoArgs: [FAKE_PLAYER, '--video'] }, x.service || {}) });
    const close = h.close;
    h.close = () => close().then(() => Promise.all([files.close(), hls.close()]));
    return h;
}
const calls = (h, m) => h.cfg.calls.filter((c) => c.method === m);
const player = (h) => h.status().then((s) => { assert.deepStrictEqual(P.validateAnswer('status', { id: 1, ok: true, state: s }), [], JSON.stringify(s)); return s.player; });
const valid = (cmd, a) => { assert.deepStrictEqual(P.validateAnswer(cmd, a), [], JSON.stringify(a)); return a; };
async function playing(h, ids, kinds) {
    await h.req({ cmd: 'search', query: 'x' });
    const r = { cmd: 'play', tracks: ids, index: 0 };
    if (kinds) r.kinds = kinds;
    assert.ok((await h.req(r)).ok);
    await until(() => player(h).then((p) => p.track && p.track.id === ids[0]), 5000, 'the item playing');
}

test('favorite on: reaches TIDAL as setFavorite(track, id, true); the answer is {favorite: true} (a valid contract-5 answer)', async () => {
    const h = await setup();
    try {
        const a = valid('favorite', await h.req({ id: 40, cmd: 'favorite', kind: 'track', itemId: 1, on: true }));
        assert.deepStrictEqual(a, { id: 40, ok: true, favorite: true });
        assert.deepStrictEqual(calls(h, 'setFavorite').map((c) => c.args), [['track', 1, true]]);
        assert.deepStrictEqual(h.cfg.library.favorites.tracks.map((t) => t.id), [1, 2]);
        const off = valid('favorite', await h.req({ id: 41, cmd: 'favorite', kind: 'video', itemId: 7, on: false }));
        assert.deepStrictEqual(off, { id: 41, ok: true, favorite: false });
        assert.deepStrictEqual(calls(h, 'setFavorite')[1].args, ['video', 7, false]);
    } finally { await h.close(); }
});

test('contract 6: albums and artists too, their lists asked again; without `on` it only reads', async () => {
    const h = await setup();
    try {
        const list = (kind) => h.req({ cmd: 'favorites', kind: kind }).then((a) => valid('favorites', a).items.map((x) => x.id));
        assert.deepStrictEqual([await list('albums'), await list('artists')], [[], []]);
        assert.strictEqual(valid('favorite', await h.req({ cmd: 'favorite', kind: 'album', itemId: 5, on: true })).favorite, true);
        assert.strictEqual(valid('favorite', await h.req({ cmd: 'favorite', kind: 'artist', itemId: 6, on: true })).favorite, true);
        assert.deepStrictEqual(calls(h, 'setFavorite').map((c) => c.args), [['album', 5, true], ['artist', 6, true]]);
        assert.deepStrictEqual([await list('albums'), await list('artists')], [[5], [6]], 'not from the cache');
        assert.strictEqual(valid('favorite', await h.req({ cmd: 'favorite', kind: 'album', itemId: 5 })).favorite, true);
        assert.strictEqual(valid('favorite', await h.req({ cmd: 'favorite', kind: 'track', itemId: 1 })).favorite, false);
        assert.strictEqual(calls(h, 'setFavorite').length, 2, 'reading changes nothing');
    } finally { await h.close(); }
});

test('favorite: bad requests (kind, itemId, on missing or wrong) are bad-request and reach TIDAL never; logged out is not-logged-in', async () => {
    const h = await setup();
    try {
        const bad = [{ kind: 'mix', itemId: 1, on: true }, { kind: 'track', itemId: 0, on: true }, { kind: 'track', itemId: 1.5, on: true },
            { kind: 'track', itemId: 1, on: null }, { kind: 'track', itemId: 1, on: 'yes' }, { itemId: 1, on: true }, { kind: 'track', id: 1, on: true }];
        for (let i = 0; i < bad.length; i++) {
            const a = await h.req(Object.assign({ id: 50 + i, cmd: 'favorite' }, bad[i]));
            assert.deepStrictEqual([a.ok, a.error], [false, 'bad-request'], JSON.stringify(bad[i]));
        }
        assert.strictEqual(calls(h, 'setFavorite').length, 0);
        await h.req({ cmd: 'logout' });
        const a = await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: true });
        assert.deepStrictEqual([a.ok, a.error], [false, 'not-logged-in']);
    } finally { await h.close(); }
});

test('refused: TIDAL refusing the change answers not-available (valid); logged for the QR log; the heart stays as it was', async () => {
    const h = await setup({ tidal: { fail: { setFavorite: 'not-available' } } });
    try {
        await playing(h, [1]);
        await until(() => player(h).then((p) => p.favorite === false), 3000, 'the heart known');
        const a = valid('favorite', await h.req({ id: 41, cmd: 'favorite', kind: 'track', itemId: 1, on: true }));
        assert.deepStrictEqual([a.id, a.ok, a.error], [41, false, 'not-available']);
        assert.strictEqual((await player(h)).favorite, false);
        assert.ok(h.logs.some((l) => /favourite/.test(l) && /not-available/.test(l)), h.logs.join('\n'));
    } finally { await h.close(); }
});

test('other errors pass through as the contract says: offline, rate-limited (retryAfter), tidal-error, not-found', async () => {
    for (const code of ['offline', 'rate-limited', 'tidal-error', 'not-found']) {
        const h = await setup({ tidal: { fail: { setFavorite: code, retryAfter: 9 } } });
        try {
            const a = valid('favorite', await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: true }));
            assert.deepStrictEqual([a.ok, a.error], [false, code]);
            if (code === 'rate-limited') assert.strictEqual(a.retryAfter, 9);
        } finally { await h.close(); }
    }
});

test('status.player.favorite: null with nothing playing; false / true for the item playing (looked up with isFavorite, once); a video by its own kind', async () => {
    const h = await setup();
    try {
        assert.strictEqual((await player(h)).favorite, null, 'nothing playing');
        await playing(h, [1, 2]);
        await until(() => player(h).then((p) => p.favorite === false), 3000, 'track 1: not a favourite');
        await h.req({ cmd: 'next' });
        await until(() => player(h).then((p) => p.track && p.track.id === 2 && p.favorite === true), 3000, 'track 2: a favourite');
        for (let i = 0; i < 5; i++) await player(h);
        assert.deepStrictEqual(calls(h, 'isFavorite').map((c) => c.args), [['track', 1], ['track', 2]], 'each looked up once');
        h.cfg.library.favorites.videos = [VID];
        await h.req({ cmd: 'play', tracks: [7], index: 0, kinds: ['video'] });
        await until(() => player(h).then((p) => p.track && p.track.id === 7 && p.favorite === true), 3000, 'the video: a favourite');
        assert.deepStrictEqual(calls(h, 'isFavorite')[2].args, ['video', 7]);
    } finally { await h.close(); }
});

test('status.player.favorite follows the command for the item playing at once (on, then off)', async () => {
    const h = await setup();
    try {
        await playing(h, [1]);
        await until(() => player(h).then((p) => p.favorite === false), 3000, 'known');
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: true });
        assert.strictEqual((await player(h)).favorite, true);
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: false });
        assert.strictEqual((await player(h)).favorite, false);
        // another item's change leaves the playing one's heart alone
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 2, on: false });
        assert.strictEqual((await player(h)).favorite, false);
        await h.req({ cmd: 'favorite', kind: 'video', itemId: 1, on: true });
        assert.strictEqual((await player(h)).favorite, false, 'video 1 is not track 1');
    } finally { await h.close(); }
});

test('status.player.favorite: a lookup that fails (no internet) is null, asked again later (not at every status)', async () => {
    const h = await setup({ tidal: { fail: { isFavorite: 'offline' } } });
    try {
        await playing(h, [1]);
        await until(() => calls(h, 'isFavorite').length >= 1, 3000, 'looked up');
        for (let i = 0; i < 5; i++) assert.strictEqual((await player(h)).favorite, null);
        assert.strictEqual(calls(h, 'isFavorite').length, 1, 'not asked at every status');
        delete h.cfg.fail.isFavorite;
        assert.strictEqual((await player(h)).favorite, null);
    } finally { await h.close(); }
});

test('the favourites lists follow: after a change, favorites tracks / videos are asked from TIDAL again and show it (not the cached list)', async () => {
    const h = await setup();
    try {
        const first = await h.req({ cmd: 'favorites', kind: 'tracks' });
        assert.deepStrictEqual(first.items.map((t) => t.id), [2]);
        await h.req({ cmd: 'favorites', kind: 'tracks' });
        assert.strictEqual(calls(h, 'favorites').length, 1, 'cached');
        await h.req({ cmd: 'favorites', kind: 'albums' });
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: true });
        const after = await h.req({ cmd: 'favorites', kind: 'tracks' });
        assert.deepStrictEqual(after.items.map((t) => t.id), [1, 2], 'the new one first');
        assert.strictEqual(calls(h, 'favorites').filter((c) => c.args[0] === 'tracks').length, 2, 'asked again');
        await h.req({ cmd: 'favorites', kind: 'albums' });
        assert.strictEqual(calls(h, 'favorites').filter((c) => c.args[0] === 'albums').length, 1, 'the albums stay cached');
        await h.req({ cmd: 'favorites', kind: 'videos' });
        await h.req({ cmd: 'favorite', kind: 'video', itemId: 7, on: true });
        const v = await h.req({ cmd: 'favorites', kind: 'videos' });
        assert.deepStrictEqual(v.items.map((t) => t.id), [7]);
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: false });
        assert.deepStrictEqual((await h.req({ cmd: 'favorites', kind: 'tracks' })).items.map((t) => t.id), [2], 'taken out');
    } finally { await h.close(); }
});

test('the favourites lists after a change with no internet: the list fetched before comes back stale (not offline)', async () => {
    const h = await setup();
    try {
        await h.req({ cmd: 'favorites', kind: 'tracks' });
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 1, on: true });
        h.online(false);
        const a = await h.req({ cmd: 'favorites', kind: 'tracks' });
        assert.deepStrictEqual([a.ok, a.stale], [true, true]);
    } finally { await h.close(); }
});

run();

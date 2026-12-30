'use strict';
/**
 * C4: the library commands, their cache and the offline case. Each list is what (fake) TIDAL holds; a second call
 * inside the cache time asks TIDAL nothing; with no uplink lease the last list comes back marked stale, or
 * offline when there is none; status.online follows the lease file.
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService } = require('./fakes/service_harness');
const { track } = require('./fakes/fake_tidal_module');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const ALBUM = { id: 17927863, title: 'Discovery', artists: ['Daft Punk'], coverId: null, numberOfTracks: 14 };
const PL = '36ea71a8-445e-41a4-82ab-6628c581535d';
const MIX = '0123456789abcdef0123456789abcd';
function library() {
    const many = [];
    for (let i = 1; i <= 120; i++) many.push(track(1000 + i));
    return {
        favorites: { tracks: many, albums: [ALBUM] },
        playlists: [{ uuid: PL, title: 'Road trip', numberOfTracks: 2, coverId: null }],
        playlist: { [PL]: [track(1), track(2)] },
        album: { 17927863: [track(3)] },
        mixes: [{ id: MIX, title: 'My Mix 1', subTitle: 'Daft Punk', coverId: null }],
        mix: { [MIX]: [track(4), track(5)] },
        search: [track(6)],
    };
}
const loggedIn = (extra) => Object.assign({ files: { 'session.json': SESSION }, tidal: { library: library() } }, extra || {});
const count = (cfg, m) => cfg.calls.filter((c) => c.method === m).length;

test('each list command returns what TIDAL holds', async () => {
    const h = await startService(loggedIn());
    try {
        const reqs = [
            { cmd: 'favorites', kind: 'tracks', offset: 100, limit: 50 }, { cmd: 'favorites', kind: 'albums' }, { cmd: 'playlists' },
            { cmd: 'playlist', uuid: PL }, { cmd: 'album', albumId: 17927863 }, { cmd: 'mixes' }, { cmd: 'mix', mixId: MIX },
            { cmd: 'search', query: 'daft punk' },
        ].map((r, i) => Object.assign({ id: i + 1 }, r));
        const got = await h.ask(reqs);
        const by = {};
        got.forEach((a) => { by[a.id] = a; });
        reqs.forEach((r) => assert.deepStrictEqual(P.validateAnswer(r.cmd, by[r.id]), [], r.cmd + ': ' + JSON.stringify(by[r.id])));
        const lib = library();
        assert.deepStrictEqual(by[1].items, lib.favorites.tracks.slice(100, 150)); assert.strictEqual(by[1].total, 120);
        assert.deepStrictEqual(by[2].items, [ALBUM]);
        assert.deepStrictEqual(by[3].items, lib.playlists);
        assert.deepStrictEqual(by[4].items, lib.playlist[PL]);
        assert.deepStrictEqual(by[5].items, lib.album[17927863]);
        assert.deepStrictEqual(by[6].items, lib.mixes);
        assert.deepStrictEqual(by[7].items, lib.mix[MIX]);
        assert.deepStrictEqual(by[8].items, lib.search);
        reqs.forEach((r) => assert.ok(!by[r.id].stale, 'not stale'));
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'favorites')[0].args, ['tracks', 100, 50]);
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'search')[0].args, ['daft punk', 0, 50, 'tracks'], 'default paging, tracks when no kind is given');
    } finally { await h.close(); }
});

// S3 (phase 4): search by kind, and an artist's tracks
const S3_LIB = () => Object.assign(library(), {
    search: { tracks: [track(6)], albums: [ALBUM], artists: [{ id: 8847, name: 'Daft Punk', coverId: null }], playlists: [{ uuid: PL, title: 'Road trip', numberOfTracks: 2, coverId: null }],
        videos: [Object.assign(track(9, 'A video'), { kind: 'video', album: null })] },
    artist: { 8847: [track(7), track(8)] },
});
test('search by kind (S3): each kind reaches TIDAL as asked and comes back as its objects; each kind is cached on its own', async () => {
    const h = await startService(loggedIn({ tidal: { library: S3_LIB() } }));
    try {
        const lib = S3_LIB();
        const kinds = ['tracks', 'albums', 'artists', 'playlists', 'videos'];
        for (let i = 0; i < kinds.length; i++) {
            const a = await h.req({ cmd: 'search', query: 'daft', kind: kinds[i], offset: 0, limit: 20 });
            assert.deepStrictEqual(P.validateAnswer('search', a), [], kinds[i] + ': ' + JSON.stringify(a));
            assert.deepStrictEqual(a.items, lib.search[kinds[i]], kinds[i]);
        }
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'search').map((c) => c.args), kinds.map((k) => ['daft', 0, 20, k]));
        await h.req({ cmd: 'search', query: 'daft', kind: 'albums', offset: 0, limit: 20 });
        assert.strictEqual(count(h.cfg, 'search'), 5, 'the same search again inside the cache time asks TIDAL nothing');
        const bad = await h.req({ cmd: 'search', query: 'daft', kind: 'mixes' });
        assert.strictEqual(bad.error, 'bad-request');
        assert.strictEqual(count(h.cfg, 'search'), 5);
    } finally { await h.close(); }
});

test('favorites sorted (contract 7): each order is its own list in the cache; a changed favourite makes every order fresh', async () => {
    const h = await startService(loggedIn());
    try {
        const ask = (order) => h.req(Object.assign({ cmd: 'favorites', kind: 'tracks' }, order ? { order: order } : {}));
        const asked = () => h.cfg.calls.filter((c) => c.method === 'favorites').map((c) => c.args[3]);
        await ask('NAME'); await ask('ARTIST'); await ask(); await ask('NAME');
        assert.deepStrictEqual(asked(), ['NAME', 'ARTIST', undefined], 'three lists, the fourth from the cache');
        await h.req({ cmd: 'favorite', kind: 'track', itemId: 9000, on: true });
        const a = await ask('NAME');
        assert.deepStrictEqual([asked().length, a.items[0].id], [4, 9000], 'the list fetched with an order too');
        assert.deepStrictEqual([(await ask('NAME')).order, (await ask('NAME')).order, (await ask()).order], ['NAME', 'NAME', undefined], 'the answer says which order it is in, from the cache too');
        for (const bad of [{ kind: 'tracks', order: 'RELEASE_DATE' }, { kind: 'artists', order: 'ALBUM' }, { kind: 'tracks', order: 1 }]) assert.strictEqual((await h.req(Object.assign({ cmd: 'favorites' }, bad))).error, 'bad-request', JSON.stringify(bad));
    } finally { await h.close(); }
});

test('artist (S3): the artist\'s tracks, paged; an unknown artist is not-found; a bad id is bad-request', async () => {
    const h = await startService(loggedIn({ tidal: { library: S3_LIB() } }));
    try {
        const a = await h.req({ cmd: 'artist', artistId: 8847, offset: 1, limit: 1 });
        assert.deepStrictEqual(P.validateAnswer('artist', a), [], JSON.stringify(a));
        assert.deepStrictEqual([a.items, a.total], [[track(8)], 2]);
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'artist')[0].args, [8847, 1, 1]);
        const all = await h.req({ cmd: 'artist', artistId: 8847 });
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'artist')[1].args, [8847, 0, 50], 'default paging');
        assert.strictEqual(all.items.length, 2);
        assert.strictEqual((await h.req({ cmd: 'artist', artistId: 5 })).error, 'not-found');
        assert.strictEqual((await h.req({ cmd: 'artist', artistId: 'x' })).error, 'bad-request');
        assert.strictEqual((await h.req({ cmd: 'artist' })).error, 'bad-request');
    } finally { await h.close(); }
});

test('contract 7: an artist\'s albums, singles, videos and what is like one: each its own list, also in the cache; bad ones refused', async () => {
    const VID = Object.assign(track(9, 'A video'), { kind: 'video', album: null });
    const h = await startService(loggedIn({ tidal: { library: Object.assign(library(), { artistAlbums: { 8847: [ALBUM] }, artistSingles: { 8847: [Object.assign({}, ALBUM, { id: 2, title: 'Single' })] },
        artistVideos: { 8847: [VID] }, similar: { 'album:5': [ALBUM], 'artist:5': [{ id: 7, name: 'Air', coverId: null }] } }) } }));
    try {
        const reqs = [{ cmd: 'artistAlbums', artistId: 8847 }, { cmd: 'artistAlbums', artistId: 8847, filter: 'EPSANDSINGLES' }, { cmd: 'artistVideos', artistId: 8847 }, { cmd: 'similar', kind: 'album', itemId: 5 }, { cmd: 'similar', kind: 'artist', itemId: 5 }, { cmd: 'similar', kind: 'artist', itemId: 6 }];
        for (let round = 0; round < 2; round++) {
            const got = [];
            for (const r of reqs) { const a = await h.req(r); assert.deepStrictEqual(P.validateAnswer(r.cmd, a), [], JSON.stringify(a)); got.push(a.items.map((x) => x.title || x.name)); }
            assert.deepStrictEqual(got, [[ALBUM.title], ['Single'], ['A video'], [ALBUM.title], ['Air'], []]);
        }
        assert.deepStrictEqual(['artistAlbums', 'artistVideos', 'similar'].map((m) => count(h.cfg, m)), [2, 1, 3], 'the second round from the cache');
        for (const bad of [{ cmd: 'artistAlbums' }, { cmd: 'artistAlbums', artistId: 1, filter: 'x' }, { cmd: 'artistVideos', artistId: -1 }, { cmd: 'similar', kind: 'track', itemId: 1 }, { cmd: 'similar', kind: 'album' }]) assert.strictEqual((await h.req(bad)).error, 'bad-request', JSON.stringify(bad));
    } finally { await h.close(); }
});

test('album, mixes and mix are paged as the other lists: offset and limit reach TIDAL (defaults 0 and 50), total given', async () => {
    const h = await startService(loggedIn());
    try {
        const reqs = [
            { cmd: 'album', albumId: 17927863, offset: 0, limit: 1 }, { cmd: 'mixes', offset: 0, limit: 1 }, { cmd: 'mix', mixId: MIX, offset: 1, limit: 1 },
            { cmd: 'mixes' }, { cmd: 'mix', mixId: MIX },
        ].map((r, i) => Object.assign({ id: i + 1 }, r));
        const got = await h.ask(reqs);
        const by = {};
        got.forEach((a) => { by[a.id] = a; });
        reqs.forEach((r) => assert.deepStrictEqual(P.validateAnswer(r.cmd, by[r.id]), [], r.cmd + ': ' + JSON.stringify(by[r.id])));
        const lib = library();
        assert.deepStrictEqual(by[3].items, [lib.mix[MIX][1]]); assert.strictEqual(by[3].total, 2);
        assert.strictEqual(by[2].total, 1);
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'album').map((c) => c.args), [[17927863, 0, 1]]);
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'mixes').map((c) => c.args), [[0, 1], [0, 50]]);
        assert.deepStrictEqual(h.cfg.calls.filter((c) => c.method === 'mix').map((c) => c.args), [[MIX, 1, 1], [MIX, 0, 50]]);
        const bad = await h.ask([{ id: 1, cmd: 'mixes', limit: 101 }, { id: 2, cmd: 'mix', mixId: MIX, offset: -1 }]);
        bad.forEach((a) => assert.strictEqual(a.error, 'bad-request', JSON.stringify(a)));
    } finally { await h.close(); }
});

test('a second call inside the cache time makes no request; after it, one', async () => {
    const h = await startService(loggedIn({ service: { cacheMs: 300 } }));
    try {
        await h.req({ cmd: 'playlists' });
        const a = await h.req({ cmd: 'playlists' });
        assert.strictEqual(count(h.cfg, 'playlists'), 1);
        assert.ok(!a.stale);
        await h.req({ cmd: 'playlists', offset: 0, limit: 10 });
        assert.strictEqual(count(h.cfg, 'playlists'), 2, 'another page is another list');
        await h.sleep(400);
        await h.req({ cmd: 'playlists' });
        assert.strictEqual(count(h.cfg, 'playlists'), 3);
    } finally { await h.close(); }
});

test('two calls at once for the same list make one request', async () => {
    const h = await startService(loggedIn());
    try {
        const got = await h.ask([{ id: 1, cmd: 'mixes' }, { id: 2, cmd: 'mixes' }]);
        assert.strictEqual(count(h.cfg, 'mixes'), 1);
        got.forEach((a) => assert.strictEqual(a.ok, true));
    } finally { await h.close(); }
});

test('with no uplink lease the last list comes back stale; with none fetched before, offline', async () => {
    const h = await startService(loggedIn({ service: { cacheMs: 1 } }));
    try {
        const fresh = await h.req({ cmd: 'favorites', kind: 'albums' });
        h.online(false);
        await h.sleep(20);
        const a = await h.req({ id: 7, cmd: 'favorites', kind: 'albums' });
        assert.deepStrictEqual(P.validateAnswer('favorites', a), []);
        assert.strictEqual(a.stale, true);
        assert.deepStrictEqual(a.items, fresh.items);
        assert.strictEqual(count(h.cfg, 'favorites'), 1, 'TIDAL not asked while offline');
        const b = await h.req({ id: 8, cmd: 'playlists' });
        assert.deepStrictEqual(b, { id: 8, ok: false, error: 'offline' });
    } finally { await h.close(); }
});

test('TIDAL unreachable with a lease: the last list stale, else offline', async () => {
    const h = await startService(loggedIn({ service: { cacheMs: 1 } }));
    try {
        await h.req({ cmd: 'mixes' });
        h.cfg.fail = { mixes: 'offline', search: 'offline' };
        await h.sleep(20);
        const a = await h.req({ cmd: 'mixes' });
        assert.strictEqual(a.ok, true); assert.strictEqual(a.stale, true);
        const b = await h.req({ cmd: 'search', query: 'x' });
        assert.strictEqual(b.error, 'offline');
    } finally { await h.close(); }
});

test('TIDAL\'s errors are passed on: not-found, rate-limited with retryAfter, others as tidal-error', async () => {
    const h = await startService(loggedIn());
    try {
        const a = await h.req({ cmd: 'playlist', uuid: 'nope' });
        assert.strictEqual(a.error, 'not-found');
        h.cfg.fail = { search: 'rate-limited', retryAfter: 30 };
        const b = await h.req({ id: 15, cmd: 'search', query: 'q' });
        assert.deepStrictEqual(P.validateAnswer('search', b), []);
        assert.strictEqual(b.error, 'rate-limited'); assert.strictEqual(b.retryAfter, 30);
        h.cfg.fail = { mixes: 'EWEIRD' };
        const c = await h.req({ cmd: 'mixes' });
        assert.strictEqual(c.error, 'tidal-error');
    } finally { await h.close(); }
});

test('lists need a login', async () => {
    const h = await startService({ tidal: { library: library() } });
    try {
        const a = await h.req({ cmd: 'mixes' });
        assert.strictEqual(a.error, 'not-logged-in');
        assert.strictEqual(count(h.cfg, 'mixes'), 0);
    } finally { await h.close(); }
});

test('status.online follows the lease file appearing and disappearing', async () => {
    const h = await startService(loggedIn({ online: false }));
    try {
        assert.strictEqual((await h.status()).online, false);
        h.online(true);
        assert.strictEqual((await h.status()).online, true);
        h.online(false);
        assert.strictEqual((await h.status()).online, false);
    } finally { await h.close(); }
});

test('logout forgets the cached lists', async () => {
    const h = await startService(loggedIn());
    try {
        await h.req({ cmd: 'playlists' });
        await h.req({ cmd: 'logout' });
        h.online(false);
        const a = await h.req({ cmd: 'playlists' });
        assert.strictEqual(a.error, 'not-logged-in');
    } finally { await h.close(); }
});

run();

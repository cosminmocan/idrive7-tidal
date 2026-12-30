'use strict';
/**
 * Contract 7, release B, over the control socket: `playlistAdd`, `playlists` with `own`, and `favorite` for playlists and
 * mixes. The real service with the real TIDAL client against the fake TIDAL (nothing in between is made up), which removes
 * whatever playlist or folder it is told to, as TIDAL does: so what is still there at the end was protected here.
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');
const H = require('./fakes/service_harness');
const P = require('./fakes/protocol');

const UID = 192837465;
const OWN = '11111111-2222-4333-8444-555555555555', THEIRS = '66666666-7777-4888-9999-aaaaaaaaaaaa', FOLDER = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const UNKNOWN = '4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e', ARTISTS = 'cccccccc-7777-4888-9999-aaaaaaaaaaaa';
const pl = (uuid, title, creator, n) => ({ uuid: uuid, title: title, numberOfTracks: n, numberOfVideos: 0, creator: { id: creator }, type: 'USER', squareImage: null });

async function withService(fn) {
    const env = await F.startTidal({ loggedIn: true }), d = env.fake.data;
    d.playlists.push(pl(OWN, 'Mine', UID, 1), pl(THEIRS, 'Of a friend', 777, 3));
    d.playlistTracks[OWN] = [17927864];
    d.folders = [{ id: FOLDER, name: 'Car', playlists: [OWN] }];
    d.otherMixes = [{ id: 'aaaabbbbcccc', title: 'Artist radio', images: {} }];
    const h = await H.startService({ service: { createTidal: () => env.tidal } });
    /** a request and its answer, both as the contract says */
    const ask = async (r) => {
        const q = Object.assign({ id: 7 }, r), a = await h.req(q);
        if (a.error !== 'bad-request') assert.deepStrictEqual(P.validateRequest(q), [], JSON.stringify(q));
        assert.deepStrictEqual(P.validateAnswer(r.cmd, a), [], JSON.stringify(a));
        return a;
    };
    try { await fn(ask, env, d, h); } finally { await h.close(); await env.close(); }
}
const titles = (a) => a.items.map((x) => x.title);

test('playlistAdd: added, and "in it already"; the playlists\' counts and the playlist itself are asked from TIDAL again', () => withService(async (ask, env, d, h) => {
    const own = () => ask({ cmd: 'playlists', own: true });
    assert.deepStrictEqual((await own()).items.map((p) => [p.title, p.numberOfTracks, p.own]), [['Mine', 1, true]]);
    assert.deepStrictEqual(titles(await ask({ cmd: 'playlists' })), ['Road trip', 'Favourited editorial', 'Mine', 'Of a friend'], 'its own list in the cache');
    assert.strictEqual((await ask({ cmd: 'playlist', uuid: OWN })).items.length, 1);
    assert.deepStrictEqual(await ask({ cmd: 'playlistAdd', uuid: OWN, trackId: 17927865 }), { id: 7, ok: true, added: true });
    assert.deepStrictEqual(await ask({ cmd: 'playlistAdd', uuid: OWN, trackId: 17927865 }), { id: 7, ok: true, added: false });
    assert.deepStrictEqual([(await own()).items[0].numberOfTracks, (await ask({ cmd: 'playlist', uuid: OWN })).items.length], [2, 2]);
    assert.ok(h.logs.some((l) => /playlist: track 17927865 added/.test(l)));
    for (const bad of [{ uuid: OWN }, { uuid: OWN, trackId: 0 }, { uuid: 'x/../y', trackId: 1 }, { uuid: OWN, trackId: '1' }, { trackId: 1 }]) assert.strictEqual((await ask(Object.assign({ cmd: 'playlistAdd' }, bad))).error, 'bad-request', JSON.stringify(bad));
    assert.strictEqual((await ask({ cmd: 'playlists', own: 'yes' })).error, 'bad-request');
    assert.strictEqual((await ask({ cmd: 'playlistAdd', uuid: THEIRS, trackId: 17927865 })).error, 'not-available');
}));

test('TIDAL asks to wait when the own playlists are asked for: said with the wait, not kept: asked again after it they come', () => withService(async (ask, env) => {
    env.fake.fault({ path: /playlists$/, status: 429, headers: { 'Retry-After': '9' }, body: '' });
    const own = () => ask({ cmd: 'playlists', own: true }), a = await own();
    assert.deepStrictEqual([a.error, a.retryAfter], ['rate-limited', 9]);
    env.clock.t += 10000;
    assert.deepStrictEqual(titles(await own()), ['Mine']);
}));

test('favorite off NEVER removes the user\'s own playlist, a folder or a playlist of an unknown owner', () => withService(async (ask, env, d) => {
    // a type nobody told us about; the user's own as an artist (its creator's id is the artist's)
    d.playlists.filter((p) => p.uuid === UNKNOWN)[0].type = 'NEW_KIND';
    d.playlists.push(Object.assign(pl(ARTISTS, 'My artist playlist', 5551234, 0), { type: 'ARTIST' }));
    d.listedAs = {};
    d.listedAs[ARTISTS] = 'USER_CREATED';
    const before = d.playlists.map((p) => p.uuid);
    for (const id of [OWN, FOLDER, UNKNOWN, ARTISTS, '36ea71a8-445e-41a4-82ab-6628c581535d']) assert.strictEqual((await ask({ cmd: 'favorite', kind: 'playlist', itemId: id, on: false })).error, 'not-available', id);
    for (const id of ['trn:folder:' + FOLDER, THEIRS + ',' + OWN, 'root', '', 5]) assert.strictEqual((await ask({ cmd: 'favorite', kind: 'playlist', itemId: id, on: false })).error, 'bad-request', String(id));
    assert.deepStrictEqual([env.fake.removed, d.playlists.map((p) => p.uuid), d.folders.length], [[], before, 1]);
    assert.strictEqual(env.fake.log.filter((e) => e.method === 'PUT').length, 0, 'not even asked');
}));

test('favorite: somebody else\'s playlist and a mix, out and in again; read without `on`; their lists follow', () => withService(async (ask) => {
    const fav = (kind, id, on) => ask(Object.assign({ cmd: 'favorite', kind: kind, itemId: id }, on === undefined ? {} : { on: on })).then((a) => a.favorite);
    const lists = async () => [titles(await ask({ cmd: 'playlists' })).length, titles(await ask({ cmd: 'mixes' })).length];
    assert.deepStrictEqual([await lists(), await fav('playlist', THEIRS), await fav('mix', 'aaaabbbbcccc')], [[4, 2], true, false]);
    assert.deepStrictEqual([await fav('playlist', THEIRS, false), await fav('mix', 'aaaabbbbcccc', true), await lists()], [false, true, [3, 3]]);
    assert.deepStrictEqual([await fav('playlist', THEIRS), await fav('mix', 'aaaabbbbcccc')], [false, true]);
    assert.deepStrictEqual([await fav('playlist', THEIRS, true), await fav('mix', 'aaaabbbbcccc', false), await lists()], [true, false, [4, 2]]);
    for (const bad of [{ kind: 'mix', itemId: 1 }, { kind: 'mix', itemId: 'a,b' }, { kind: 'track', itemId: OWN }]) assert.strictEqual((await ask(Object.assign({ cmd: 'favorite', on: true }, bad))).error, 'bad-request', JSON.stringify(bad));
}));

test('the login lost and another account\'s, while a list of the first one is on its way: it is not answered with, nor kept', () => withService(async (ask, env, d) => {
    assert.strictEqual(titles(await ask({ cmd: 'mixes' })).length, 2);
    env.fake.fault({ path: /playlistsAndFavoritePlaylists/, delayMs: 3500, status: 200, body: { totalNumberOfItems: 1, items: [{ type: 'USER_CREATED', playlist: pl(OWN, 'Secret of A', UID, 1) }] } });
    const late = ask({ cmd: 'playlists' });
    env.fake.fault({ path: /albums/, status: 401, body: { status: 401, subStatus: 11003 } });
    env.fake.fault({ path: '/auth/v1/oauth2/token', status: 400, body: { error: 'invalid_grant' } });
    assert.strictEqual((await ask({ cmd: 'album', albumId: 17927863 })).error, 'login-expired');
    assert.strictEqual((await ask({ cmd: 'mixes' })).error, 'not-logged-in', 'what was kept is not for nobody either');
    Object.assign(d, { userId: 555, savedMixes: d.otherMixes });
    await ask({ cmd: 'login-start' });
    env.fake.approve();
    const login = async () => (await ask({ cmd: 'status' })).state.login;
    for (const end = Date.now() + 8000; (await login()) !== 'logged-in'; await new Promise((r) => setTimeout(r, 50))) { env.clock.t += 5000; assert.ok(Date.now() < end, 'not logged in'); }
    const both = await Promise.all([ask({ cmd: 'playlists' }), late]);
    assert.deepStrictEqual([titles(both[0])[0], both[1].error], ['Road trip', 'not-logged-in']);
    assert.deepStrictEqual([titles(await ask({ cmd: 'playlists' }))[0], titles(await ask({ cmd: 'mixes' })).length], ['Road trip', 3]);
}), { timeout: 20000 });

test('a login cancelled when TIDAL had already let it in: the last account\'s lists are not used', () => withService(async (ask, env, d) => {
    assert.strictEqual(titles(await ask({ cmd: 'mixes' })).length, 2);
    env.fake.fault({ path: /albums/, status: 401, body: { status: 401, subStatus: 11003 } });
    env.fake.fault({ path: '/auth/v1/oauth2/token', status: 400, body: { error: 'invalid_grant' } });
    await ask({ cmd: 'album', albumId: 17927863 });
    Object.assign(d, { userId: 555, savedMixes: d.otherMixes });
    await ask({ cmd: 'login-start' });
    env.fake.approve();
    env.clock.t += 5000;
    env.fake.fault({ path: /\/sessions$/, delayMs: 600, status: 200, body: { userId: 555, countryCode: d.countryCode } });
    const n = env.fake.requests('/api/v1/sessions').length, until = async (ok, what) => { for (const end = Date.now() + 8000; !(await ok()); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, what); };
    await until(() => env.fake.requests('/api/v1/sessions').length > n, 'the last poll');
    await ask({ cmd: 'login-cancel' });
    await until(async () => (await ask({ cmd: 'status' })).state.login === 'logged-in', 'logged in all the same');
    assert.strictEqual(titles(await ask({ cmd: 'mixes' })).length, 3);
}), { timeout: 20000 });

test('mixes: the saved ones did not come in time: the daily ones, and the next question asks TIDAL again; without internet the last whole list', () => withService(async (ask, env, d, h) => {
    d.savedMixes = d.otherMixes;
    const mixes = () => ask({ cmd: 'mixes' }), slow = () => env.fake.fault({ path: '/api/v2/favorites/mixes', status: 500 });
    env.fake.fault({ path: '/api/v2/favorites/mixes', status: 500 });
    const part = await mixes(), whole = await mixes();
    assert.deepStrictEqual([titles(part), part.partial], [['My Mix 1', 'Daily Discovery'], true]);
    assert.deepStrictEqual([titles(whole), whole.partial], [['My Mix 1', 'Daily Discovery', 'Artist radio'], undefined]);
    const n = env.fake.log.length;
    await mixes();
    assert.strictEqual(env.fake.log.length, n, 'the whole list is kept');
    await ask({ cmd: 'favorite', kind: 'mix', itemId: 'aaaabbbbcccc', on: true });
    slow();
    assert.strictEqual(titles(await mixes()).length, 2);
    h.online(false);
    const a = await mixes();
    assert.deepStrictEqual([a.stale, titles(a).length], [true, 3]);
}));

run();

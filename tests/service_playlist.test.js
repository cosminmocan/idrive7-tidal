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

test('a playlist that lies in a folder is never added again (TIDAL would put it at the top): it counts as a favourite, also when the account\'s listing leaves it out', () => withService(async (ask, env, d) => {
    const NESTED = 'dddddddd-7777-4888-9999-bbbbbbbbbbbb', FREE = 'dddddddd-7777-4888-9999-cccccccccccc', fav = (id, on) => ask(Object.assign({ cmd: 'favorite', kind: 'playlist', itemId: id }, on === undefined ? {} : { on: on }));
    const theirs = d.playlists.filter((p) => p.uuid === THEIRS)[0];
    d.playlists = d.playlists.filter((p) => p !== theirs);
    d.folderPlaylists = [theirs, pl(NESTED, 'Deep', 777, 1)];
    d.otherPlaylists = [pl(FREE, 'New', 777, 1)];
    d.folders = [{ id: FOLDER, name: 'Car', playlists: [THEIRS] }, { id: 'inner', name: 'In it', parent: FOLDER, playlists: [NESTED] }, { id: 'empty', name: 'Empty', playlists: [] }];
    const writes = () => env.fake.log.filter((e) => e.method !== 'GET');
    for (const id of [THEIRS, NESTED]) {
        assert.strictEqual((await fav(id)).favorite, true, id);
        assert.strictEqual((await fav(id, true)).error, 'not-available', id);
    }
    // the folders cannot be read: not known, not sent
    env.fake.fault({ path: /playlists\/folders$/, status: 403 });
    assert.strictEqual((await fav(FREE, true)).error, 'not-available');
    env.fake.fault({ path: /playlists\/folders$/, skip: 1, status: 500, times: 9 });
    assert.strictEqual((await fav(FREE, true)).error, 'tidal-error');
    env.fake.faults.length = 0;
    // fewer folders and playlists came than TIDAL counts there: at the top, in a folder
    const some = (n, of) => ({ items: Array.from({ length: n }, (_, i) => ({ data: { uuid: OWN, id: 'f' + i, totalNumberOfItems: 0 } })), totalNumberOfItems: of, cursor: null });
    for (const skip of [0, 2]) {
        env.fake.fault({ path: /playlists\/folders$/, skip: skip, status: 200, body: some(2, 99) });
        assert.strictEqual((await fav(FREE, true)).error, 'not-available', 'cut short: ' + skip);
        env.fake.faults.length = 0;
    }
    // TIDAL does not say how many there are; the same ones twice are not as many as it counts
    const twice = some(1, 2), none = (of) => ({ items: [], totalNumberOfItems: of, cursor: null });
    twice.items.push(twice.items[0]);
    for (const both of [[none(undefined), none(undefined)], [none(2), twice]]) {
        both.forEach((body) => env.fake.fault({ path: /playlists\/folders$/, status: 200, body: body }));
        assert.strictEqual((await fav(FREE, true)).error, 'not-available', JSON.stringify(both[1]).slice(0, 60));
        env.fake.faults.length = 0;
    }
    assert.deepStrictEqual(writes(), []);
    assert.deepStrictEqual([(await fav(FREE)).favorite, (await fav(FREE, true)).favorite], [false, true]);
    assert.deepStrictEqual(writes().map((e) => [e.path, e.query.uuids]), [['/api/v2/my-collection/playlists/folders/add-favorites', FREE]]);
    // a page without folders is not the end of them
    const list = env.fake.pageMax;
    env.fake.fault({ path: /playlists\/folders$/, status: 200, body: { items: [], totalNumberOfItems: 9, cursor: 'MA==' } });
    assert.strictEqual((await ask({ cmd: 'folders', limit: 1 })).total, 2);
    env.fake.pageMax = list;
    // an account without folders: two questions more, not two for each
    d.folders = [];
    d.otherPlaylists = [theirs];
    const n = env.fake.log.length;
    assert.strictEqual((await fav(THEIRS, true)).favorite, true);
    assert.strictEqual(env.fake.log.length - n, 3);
}));

test('many folders are read a few at a time, for the menu and the adding together: the rest of TIDAL does not wait behind them', () => withService(async (ask, env, d) => {
    d.folders = Array.from({ length: 12 }, (_, i) => ({ id: 'f' + i, name: 'F' + i, playlists: [] }));
    const inside = () => env.fake.log.filter((e) => /playlists\/folders$/.test(e.path) && e.query.folderId !== 'root').length;
    env.fake.fault({ path: /playlists\/folders$/, skip: 4, stall: true, times: 99 });
    const fav = (o) => ask(Object.assign({ cmd: 'favorite', kind: 'playlist', itemId: THEIRS }, o)).catch(() => null);
    fav({});
    fav({ on: true });
    for (const end = Date.now() + 3000; !inside() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 400));
    assert.strictEqual(inside(), 3);
    assert.strictEqual((await ask({ cmd: 'album', albumId: 17927863 })).ok, true);
}));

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

test('folders: read through all of TIDAL\'s pages, their playlists too; a folder that is gone; nothing but reading', () => withService(async (ask, env, d) => {
    assert.deepStrictEqual(await ask({ cmd: 'folders' }), { id: 7, ok: true, total: 1, items: [{ id: FOLDER, title: 'Car', numberOfPlaylists: 1 }] });
    d.folders = [];
    env.fake.pageMax = 2;
    assert.strictEqual((await ask({ cmd: 'folders', limit: 1 })).total, 0, 'playlists alone: no Folders button');
    d.folders = [{ id: FOLDER, name: 'Car', playlists: [OWN] }];
    env.fake.pageMax = 100;
    for (let i = 0; i < 70; i++) { d.folders.push({ id: 'f' + i, name: 'F' + i, playlists: [] }); d.playlists.push(pl('99999999-2222-4333-8444-' + String(100000000000 + i), 'In it ' + i, 777, 1)); }
    d.folders[1].playlists = d.playlists.slice(-70).map((p) => p.uuid);
    d.folders.push({ id: 'nameless', name: '', playlists: [] });
    env.fake.pageMax = 30;
    assert.deepStrictEqual([(await ask({ cmd: 'folders', limit: 20 })).total, (await ask({ cmd: 'folder', folderId: 'f0', limit: 20 })).total], [72, 70], 'counted, not TIDAL\'s number for both');
    const a = await ask({ cmd: 'folders', offset: 50, limit: 50 }), b = await ask({ cmd: 'folder', folderId: 'f0', limit: 100 });
    assert.deepStrictEqual([a.total, a.items.length, b.total, b.items.length, b.items[69].title, b.items[0].own], [72, 22, 70, 70, 'In it 69', false]);
    assert.strictEqual(a.items[21].title, 'Untitled');
    assert.strictEqual((await ask({ cmd: 'folder', folderId: 'gone' })).error, 'not-found');
    for (const bad of [{ cmd: 'folder' }, { cmd: 'folder', folderId: '../x' }, { cmd: 'folder', folderId: 5 }, { cmd: 'folders', limit: 0 }]) assert.strictEqual((await ask(bad)).error, 'bad-request', JSON.stringify(bad));
    assert.ok(env.fake.log.every((e) => e.method === 'GET'));
    // a cursor that leads nowhere new: what came
    env.fake.fault({ path: /playlists\/folders$/, status: 200, times: 9, body: { items: [{ trn: 'trn:folder:x', name: 'Same', data: { id: 'x', totalNumberOfItems: 2 } }, null, { data: null }], cursor: 'again' } });
    const c = await ask({ cmd: 'folders', limit: 3 });
    assert.deepStrictEqual([c.items[0], c.total], [{ id: 'x', title: 'Same', numberOfPlaylists: 2 }, 2]);
}));

test('a playlist found in a folder: the user\'s own, an artist one or one the account lists as created is NEVER removed, whatever the folder says of it; nor the folder', () => withService(async (ask, env, d) => {
    const LISTED = 'dddddddd-7777-4888-9999-aaaaaaaaaaaa';
    d.playlists.push(Object.assign(pl(ARTISTS, 'My artist playlist', 5551234, 0), { type: 'ARTIST' }), pl(LISTED, 'Says 777', 777, 0));
    d.listedAs = {};
    d.listedAs[ARTISTS] = d.listedAs[LISTED] = 'USER_CREATED';
    d.folders[0].playlists = [OWN, ARTISTS, LISTED, THEIRS];
    const inIt = async () => (await ask({ cmd: 'folder', folderId: FOLDER })).items.map((p) => [p.title, p.own]);
    // (the folder's list has no word of who created it: LISTED passes for somebody else's there, not for the removal)
    assert.deepStrictEqual(await inIt(), [['Mine', true], ['Of a friend', false], ['My artist playlist', undefined], ['Says 777', false]]);
    for (const id of [OWN, ARTISTS, LISTED, FOLDER]) assert.strictEqual((await ask({ cmd: 'favorite', kind: 'playlist', itemId: id, on: false })).error, 'not-available', id);
    assert.deepStrictEqual([env.fake.removed, env.fake.log.filter((e) => e.method !== 'GET').length, d.folders.length], [[], 0, 1]);
    // somebody else's can be taken out, and the folder's list follows
    assert.strictEqual((await ask({ cmd: 'favorite', kind: 'playlist', itemId: THEIRS, on: false })).favorite, false);
    assert.deepStrictEqual([env.fake.removed, (await inIt()).length], [['trn:playlist:' + THEIRS], 3]);
    await ask({ cmd: 'playlistAdd', uuid: OWN, trackId: 17927865 });
    assert.strictEqual((await ask({ cmd: 'folder', folderId: FOLDER })).items[0].numberOfTracks, 2);
}));

run();

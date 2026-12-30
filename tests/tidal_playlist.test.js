'use strict';
/**
 * Contract 7, release B: a track into one of the account's own playlists (playlistAdd), and playlists and mixes saved or
 * taken out (setFavorite, isFavorite with 'playlist' and 'mix'), in the TIDAL module against the fake TIDAL.
 *
 * TIDAL's call that takes a saved playlist out also deletes the user's own playlists and folders. So the module asks whose
 * a playlist is first, and sends nothing unless TIDAL says it is somebody else's. The fake removes whatever it is told to.
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');

const UID = 192837465;
const OWN = '11111111-2222-4333-8444-555555555555', THEIRS = '66666666-7777-4888-9999-aaaaaaaaaaaa', EDITORIAL = '4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e', FOLDER = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const T1 = 17927864, T2 = 17927865, T3 = 17927866;
const pl = (uuid, title, creator, n, extra) => Object.assign({ uuid: uuid, title: title, numberOfTracks: n, numberOfVideos: 0, creator: creator, type: 'USER', squareImage: null }, extra);
function withEnv(fn) {
    return F.startTidal({ loggedIn: true }).then((env) => {
        const d = env.fake.data;
        d.playlists.push(pl(OWN, 'Mine', { id: UID }, 2), pl(THEIRS, 'Of a friend', { id: 777 }, 3));
        d.playlistTracks[OWN] = [T1, T2];
        d.folders = [{ id: FOLDER, name: 'Car', playlists: [OWN] }];
        d.otherMixes = [{ id: 'aaaabbbbcccc', title: 'Artist radio', subTitle: 'Justice', images: {} }];
        return Promise.resolve().then(() => fn(env, d)).then((v) => env.close().then(() => v), (e) => env.close().then(() => { throw e; }));
    });
}
const rejects = (p, code) => p.then((v) => { throw new Error('expected ' + code + ', got ' + JSON.stringify(v)); }, (e) => { assert.strictEqual(e.code, code, e.code + ': ' + e.message); return e; });
const writes = (env) => env.fake.log.filter((e) => e.method !== 'GET' && !/oauth2/.test(e.path));
const ITEMS = '/api/v1/playlists/' + OWN + '/items', REMOVE = '/api/v2/my-collection/playlists/folders/remove';

/* ---------- a track into a playlist ---------- */
test('playlistAdd: at the end, with the ETag just read, duplicates skipped; true, and false for one that is in it already', () => withEnv((env, d) =>
    env.tidal.playlistAdd(OWN, T3).then((v) => {
        assert.strictEqual(v, true);
        const w = writes(env);
        assert.deepStrictEqual(w.map((e) => [e.method, e.path]), [['POST', ITEMS]]);
        assert.deepStrictEqual(w[0].form, { onArtifactNotFound: 'SKIP', trackIds: String(T3), toIndex: '2', onDupes: 'SKIP' });
        assert.deepStrictEqual([w[0].query.countryCode, w[0].query.limit], ['RO', '100']);
        assert.deepStrictEqual(d.playlistTracks[OWN], [T1, T2, T3]);
        return env.tidal.playlistAdd(OWN, T1);
    }).then((v) => {
        assert.strictEqual(v, false);
        assert.deepStrictEqual(d.playlistTracks[OWN], [T1, T2, T3], 'not twice');
    })));

test('playlistAdd: a playlist with videos in it: the end is after those too', () => withEnv((env, d) => {
    d.playlists.filter((p) => p.uuid === OWN)[0].numberOfVideos = 1;
    d.playlistItems = {}; d.playlistItems[OWN] = [{ type: 'track', id: T1 }, { type: 'track', id: T2 }, { type: 'video', id: 143792065 }];
    return env.tidal.playlistAdd(OWN, T3).then((v) => {
        assert.strictEqual(v, true);
        assert.deepStrictEqual(d.playlistItems[OWN].map((x) => x.id), [T1, T2, 143792065, T3]);
    });
}));

test('playlistAdd: changed on the phone meanwhile (412): read again and sent once more, never a third time', () => withEnv((env, d) => {
    const stale = { path: ITEMS, method: 'POST', status: 412 };
    env.fake.fault(stale);
    return env.tidal.playlistAdd(OWN, T3).then((v) => {
        assert.strictEqual(v, true);
        assert.strictEqual(writes(env).length, 2);
        assert.deepStrictEqual(d.playlistTracks[OWN], [T1, T2, T3]);
        env.fake.fault(Object.assign({}, stale, { times: 9 }));
        return rejects(env.tidal.playlistAdd(OWN, 17927870), 'tidal-error');
    }).then(() => assert.strictEqual(writes(env).length, 4, 'two more, then it gives up'));
}));

test('playlistAdd: TIDAL took it but its answer never came: added, once; not taken: the error', () => withEnv((env, d) => {
    // (a kept-alive connection that breaks: netx sends the request a second time by itself; both answers are lost)
    env.fake.fault({ path: ITEMS, method: 'POST', taken: true, drop: true, times: 2 });
    return env.tidal.playlistAdd(OWN, T3).then((v) => {
        assert.strictEqual(v, true, 'both answers lost');
        env.fake.fault({ path: ITEMS, method: 'POST', taken: true, drop: true });
        d.tracks.push(Object.assign({}, d.tracks[0], { id: 5001 }));
        return env.tidal.playlistAdd(OWN, 5001);
    }).then((v) => {
        assert.strictEqual(v, true, 'the first answer lost, the second one a 412');
        assert.deepStrictEqual(d.playlistTracks[OWN], [T1, T2, T3, 5001]);
        env.fake.fault({ path: ITEMS, method: 'POST', taken: true, status: 504 });
        d.tracks.push(Object.assign({}, d.tracks[0], { id: 5002 }));
        return env.tidal.playlistAdd(OWN, 5002);
    }).then((v) => {
        assert.strictEqual(v, true, 'a gateway gave up waiting');
        env.fake.fault({ path: ITEMS, method: 'POST', drop: true, times: 2 });
        return rejects(env.tidal.playlistAdd(OWN, 17927870), 'offline');
    }).then(() => assert.deepStrictEqual(d.playlistTracks[OWN], [T1, T2, T3, 5001, 5002]));
}));

test('playlistAdd: TIDAL added nothing: "in it already" only when the track is there, however far down; else not-available', () => withEnv(async (env, d) => {
    await rejects(env.tidal.playlistAdd(OWN, 99999999), 'not-available');
    assert.deepStrictEqual(d.playlistTracks[OWN], [T1, T2]);
    for (let i = 0; i < 240; i++) { d.tracks.push(Object.assign({}, d.tracks[0], { id: 6000 + i })); d.playlistTracks[OWN].push(6000 + i); }
    d.playlists.filter((p) => p.uuid === OWN)[0].numberOfTracks = 242;
    assert.strictEqual(await env.tidal.playlistAdd(OWN, 6239), false, 'on the third page');
    const n = env.fake.requests(ITEMS).length;
    assert.strictEqual(await env.tidal.playlistAdd(OWN, T1), false);
    assert.strictEqual(env.fake.requests(ITEMS).length - n, 2, 'the POST, and only the page it is on');
    // looking for it fails: not told as "in it already"
    env.fake.fault({ path: ITEMS, method: 'GET', status: 500 });
    await rejects(env.tidal.playlistAdd(OWN, T1), 'tidal-error');
    // (sent twice by itself: the second answer says "nothing added", the track is there since)
    d.tracks.push(Object.assign({}, d.tracks[0], { id: 7001 }));
    env.fake.fault({ path: ITEMS, method: 'POST', taken: true, status: 200, body: { addedItemIds: [] } });
    assert.strictEqual(await env.tidal.playlistAdd(OWN, 7001), true);
}));

test('playlistAdd: refusals: not one of the account\'s own (nothing sent), TIDAL\'s 403, no such playlist, bad ids, logged out', () => withEnv((env) =>
    rejects(env.tidal.playlistAdd(THEIRS, T3), 'not-available')
        .then(() => assert.strictEqual(writes(env).length, 0))
        .then(() => { env.fake.fault({ path: ITEMS, method: 'POST', status: 403 }); return rejects(env.tidal.playlistAdd(OWN, T3), 'not-available'); })
        .then(() => rejects(env.tidal.playlistAdd(FOLDER, T3), 'not-found'))
        .then(() => rejects(env.tidal.playlistAdd('../users', T3), 'bad-request'))
        .then(() => rejects(env.tidal.playlistAdd(OWN, 0), 'bad-request'))
        .then(() => env.tidal.logout()).then(() => rejects(env.tidal.playlistAdd(OWN, T3), 'not-logged-in'))));

/* ---------- playlists saved and taken out ---------- */
test('taking a playlist out: somebody else\'s goes, by its trn alone; it can be saved again', () => withEnv((env, d) =>
    env.tidal.isFavorite('playlist', THEIRS).then((v) => {
        assert.strictEqual(v, true);
        return env.tidal.setFavorite('playlist', THEIRS, false);
    }).then((v) => {
        assert.strictEqual(v, false);
        const w = writes(env);
        assert.deepStrictEqual(w.map((e) => [e.method, e.path, e.query.trns]), [['PUT', REMOVE, 'trn:playlist:' + THEIRS]]);
        assert.deepStrictEqual(env.fake.removed, ['trn:playlist:' + THEIRS]);
        return env.tidal.isFavorite('playlist', THEIRS);
    }).then((v) => {
        assert.strictEqual(v, false);
        return env.tidal.setFavorite('playlist', THEIRS, true);
    }).then((v) => {
        assert.strictEqual(v, true);
        const q = writes(env)[1].query;
        assert.deepStrictEqual([q.folderId, q.uuids], ['root', THEIRS]);
        assert.ok(d.playlists.some((p) => p.uuid === THEIRS));
        return env.tidal.setFavorite('playlist', EDITORIAL, false);
    }).then((v) => {
        assert.strictEqual(v, false, 'TIDAL\'s own (EDITORIAL, listed as a favourite): it has no creator');
        assert.deepStrictEqual(env.fake.removed, ['trn:playlist:' + THEIRS, 'trn:playlist:' + EDITORIAL]);
    })));

test('NEVER removed: the user\'s own playlist, a folder, a playlist whose owner TIDAL does not say; nothing is sent', () => withEnv((env, d) => {
    const mine = d.playlists.filter((p) => p.uuid === OWN)[0], at = d.playlists.length, body = (o) => Object.assign({}, mine, o);
    const refuse = (id, code) => rejects(env.tidal.setFavorite('playlist', id, false), code);
    const answered = (json) => { env.fake.fault({ path: '/api/v1/playlists/' + OWN, method: 'GET', status: 200, body: json }); return refuse(OWN, 'not-available'); };
    return refuse(OWN, 'not-available')
        .then(() => refuse(FOLDER, 'not-available'))
        .then(() => [body({ creator: undefined }), body({ creator: null }), body({ creator: {} }), body({ creator: { id: 0 } }), body({ creator: { id: String(UID) } }), body({ creator: { id: '777' } }),
            body({ creator: { id: 777 }, uuid: THEIRS }), [], {}].reduce((p, j) => p.then(() => answered(j)), Promise.resolve()))
        // whose it is cannot be asked
        .then(() => { env.fake.fault({ path: '/api/v1/playlists/' + THEIRS, status: 500 }); return refuse(THEIRS, 'tidal-error'); })
        .then(() => { env.fake.fault({ path: '/api/v1/playlists/' + THEIRS, drop: true, times: 2 }); return refuse(THEIRS, 'offline'); })
        // ids that would name something else in TIDAL's list of trns
        .then(() => ['trn:folder:' + FOLDER, THEIRS + ',trn:playlist:' + OWN, THEIRS + ',' + OWN, '', 7, 'root'].reduce((p, id) => p.then(() => refuse(id, 'bad-request')), Promise.resolve()))
        .then(() => {
            assert.deepStrictEqual([writes(env).length, env.fake.removed, d.playlists.length, d.folders.length], [0, [], at, 1]);
        });
}));

test('taken out only when type, creator and the account\'s listing all say somebody else\'s; `own` false in the list exactly then', () => withEnv(async (env, d) => {
    const X = '77777777-2222-4333-8444-555555555555', wrong = [];
    for (const type of ['USER', 'EDITORIAL', 'ARTIST', 'PODCAST', undefined]) {
        for (const creator of [{ id: UID }, { id: 777 }, { id: 0 }, { id: '777' }, {}, undefined]) {
            for (const listed of ['USER_CREATED', 'USER_FAVORITE', 'SOMETHING', undefined]) {
                d.playlists = d.playlists.slice(0, 1).concat(pl(X, 'X', creator, 1, { type: type }));
                d.listedAs = {};
                d.listedAs[X] = listed;
                env.fake.removed.length = 0;
                const said = (await env.tidal.playlists(0, 50)).items[1].own;
                const code = await env.tidal.setFavorite('playlist', X, false).then(() => 'gone', (e) => e.code);
                const id = creator && creator.id, theirs = listed === 'USER_FAVORITE' && ((type === 'USER' && id === 777) || (type === 'EDITORIAL' && (id === 777 || id === 0 || id === undefined)));
                const own = theirs ? false : listed === 'USER_CREATED' || id === UID ? true : undefined;
                if (code !== (theirs ? 'gone' : 'not-available') || env.fake.removed.length !== (theirs ? 1 : 0) || said !== own) wrong.push([type, creator, listed, said, code]);
            }
        }
    }
    assert.deepStrictEqual(wrong, []);
}));

test('the account\'s listing is read before a removal, all of it and fresh: created by the user on its second page, not in it, not readable to its end: nothing is sent', () => withEnv(async (env, d) => {
    const LIST = '/api/v1/users/' + UID + '/playlistsAndFavoritePlaylists', refuse = (code) => rejects(env.tidal.setFavorite('playlist', THEIRS, false), code);
    for (let i = 0; i < 60; i++) d.playlists.splice(1, 0, pl('99999999-2222-4333-8444-' + String(100000000000 + i), 'Other ' + i, { id: 777 }, 1));
    assert.strictEqual(await env.tidal.isFavorite('playlist', THEIRS), true, 'known from now on');
    d.listedAs = {};
    d.listedAs[THEIRS] = 'USER_CREATED';
    await refuse('not-available');
    d.listedAs = {};
    env.fake.fault({ path: LIST, skip: 1, status: 500 });
    await refuse('tidal-error');
    env.fake.fault({ path: LIST, status: 404 });
    await refuse('not-available');
    env.fake.fault({ path: LIST, skip: 1, status: 200, body: { totalNumberOfItems: 64, items: [] } });
    await refuse('not-available');
    env.fake.fault({ path: LIST, status: 200, body: { items: [{ type: 'USER_FAVORITE', playlist: d.playlists.filter((p) => p.uuid === THEIRS)[0] }] } });
    await refuse('not-available');
    const kept = d.playlists;
    env.fake.fault({ path: '/api/v1/playlists/' + THEIRS, status: 200, body: kept.filter((p) => p.uuid === THEIRS)[0] });
    d.playlists = kept.filter((p) => p.uuid !== THEIRS);
    await refuse('not-available');
    d.playlists = kept;
    assert.strictEqual(writes(env).length, 0);
    assert.strictEqual(await env.tidal.setFavorite('playlist', THEIRS, false), false);
    assert.deepStrictEqual(env.fake.removed, ['trn:playlist:' + THEIRS]);
}));

test('playlists say whose they are: own true, false, or nothing when TIDAL does not say; own ones alone with `own`', () => withEnv((env) =>
    env.tidal.playlists(0, 50).then((r) => {
        const own = {};
        r.items.forEach((p) => { own[p.title] = p.own; });
        // (Road trip: creator 0, but TIDAL lists it as USER_CREATED)
        assert.deepStrictEqual(own, { 'Road trip': true, 'Favourited editorial': false, Mine: true, 'Of a friend': false });
        return env.tidal.playlists(0, 50, true);
    }).then((r) => {
        assert.deepStrictEqual(r.items.map((p) => [p.title, p.own]), [['Mine', true]]);
        assert.strictEqual(env.fake.requests('/api/v1/users/' + UID + '/playlists').length, 1);
    })));

/* ---------- mixes ---------- */
test('a mix saved and taken out (v2); one that was not saved: false; no such mix: not-found', () => withEnv((env, d) =>
    env.tidal.isFavorite('mix', 'aaaabbbbcccc').then((v) => {
        assert.strictEqual(v, false);
        return env.tidal.setFavorite('mix', 'aaaabbbbcccc', true);
    }).then((v) => {
        assert.strictEqual(v, true);
        const w = writes(env)[0];
        assert.deepStrictEqual([w.method, w.path, w.query.mixIds, w.query.onArtifactNotFound], ['PUT', '/api/v2/favorites/mixes/add', 'aaaabbbbcccc', 'FAIL']);
        return env.tidal.mixes(0, 50);
    }).then((r) => {
        assert.deepStrictEqual(r.items.map((m) => m.title), ['My Mix 1', 'Daily Discovery', 'Artist radio'], 'after the daily ones');
        assert.strictEqual(r.total, 3);
        return env.tidal.isFavorite('mix', 'aaaabbbbcccc');
    }).then((v) => {
        assert.strictEqual(v, true);
        return env.tidal.setFavorite('mix', 'aaaabbbbcccc', false);
    }).then((v) => {
        assert.deepStrictEqual([v, d.savedMixes], [false, []]);
        return env.tidal.setFavorite('mix', 'aaaabbbbcccc', false);
    }).then((v) => { assert.strictEqual(v, false); return rejects(env.tidal.setFavorite('mix', 'dddd', true), 'not-found'); })));

test('mixes: a saved one that is a daily one too comes once; other shapes of a saved mix are read; TIDAL refusing the saved ones: the daily ones', () => withEnv((env, d) => {
    d.savedMixes = [d.mixes[0], { id: 'eeee', titleTextInfo: { text: 'Track radio' }, subTitleTextInfo: { text: 'One More Time' }, mixImages: [{ size: 'SMALL', url: 'https://resources.tidal.com/images/b1c2d3e4/f5a6/4b7c/8d9e/0f1a2b3c4d5e/320x320.jpg' }] }, null, { title: 'no id' }];
    return env.tidal.mixes(0, 50).then((r) => {
        assert.deepStrictEqual(r.items.map((m) => m.title), ['My Mix 1', 'Daily Discovery', 'Track radio']);
        assert.deepStrictEqual([r.items[2].subTitle, r.items[2].coverId], ['One More Time', 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e']);
        env.fake.fault({ path: '/api/v2/favorites/mixes', status: 403 });
        return env.tidal.mixes(0, 50);
    }).then((r) => assert.deepStrictEqual([r.items.length, r.total, r.partial], [2, 2, undefined], 'an answer: nothing more to come'));
}));

test('mixes: the saved ones too slow, on whichever page: what came, well inside the app\'s 15 s, said to be a part; the next time all of them', () => withEnv(async (env, d) => {
    d.savedMixes = [];
    for (let i = 0; i < 60; i++) d.savedMixes.push({ id: 'dead' + i, title: 'S' + i });
    const MIXES = '/api/v2/favorites/mixes', asked = () => env.fake.requests(MIXES).length;
    // the second page comes after 9 s: the first one is shown; the next question reads all of it anew
    env.fake.fault({ path: MIXES, skip: 1, delayMs: 9000, status: 200, body: { totalNumberOfItems: 60, items: d.savedMixes.slice(50) } });
    const from = Date.now(), r = await env.tidal.mixes(0, 100);
    assert.ok(Date.now() - from < 10000, (Date.now() - from) + ' ms');
    assert.deepStrictEqual([r.items.slice(0, 3).map((m) => m.title), r.total, r.partial], [['My Mix 1', 'Daily Discovery', 'S0'], 52, true]);
    const whole = await env.tidal.mixes(0, 100);
    assert.deepStrictEqual([whole.total, whole.partial, asked()], [62, undefined, 4]);
    // a page that fails or is refused: the ones before it, and all of them the next time
    for (const status of [500, 403, 404]) {
        env.fake.fault({ path: MIXES, skip: 1, status: status });
        const some = await env.tidal.mixes(0, 100), all = await env.tidal.mixes(0, 100);
        assert.deepStrictEqual([some.total, some.partial, all.total, all.partial], [52, true, 62, undefined], String(status));
    }
    // the login lost on the second page: that is said, nothing else
    env.fake.fault({ path: MIXES, skip: 1, status: 401, body: { status: 401, subStatus: 11003 } });
    env.fake.fault({ path: '/auth/v1/oauth2/token', status: 400, body: { error: 'invalid_grant' } });
    await rejects(env.tidal.mixes(0, 100), 'login-expired');
    assert.strictEqual(env.tidal.loggedIn(), false);
}), { timeout: 30000 });

/** the login lost (TIDAL refuses it, or a logout) and another account logged in, on its phone's approval */
async function anotherLogin(env, how) {
    if (how === 'logout') await env.tidal.logout();
    else {
        env.fake.fault({ path: /albums/, status: 401, body: { status: 401, subStatus: 11003 } });
        env.fake.fault({ path: '/auth/v1/oauth2/token', status: 400, body: { error: 'invalid_grant' } });
        await rejects(env.tidal.album(17927863, 0, 5), 'login-expired');
    }
    env.fake.data.userId = 555;
    await env.tidal.loginStart();
    env.fake.approve();
    env.clock.t += 20000;
    assert.strictEqual((await env.tidal.loginPoll()).state, 'authorized');
}
// (a few held at a time: the service has six connections, and the request that loses the login needs one)
for (const how of ['refused', 'logout']) for (const part of [[0, 4], [4, 7]]) test('another account logs in while an answer for the last one is on its way (' + how + ', ' + part + '): it never comes, whatever was asked; what was kept is not used', () => withEnv(async (env, d) => {
    d.savedMixes = [{ id: 'aaaa', title: 'Of A' }];
    assert.strictEqual(await env.tidal.isFavorite('mix', 'aaaa'), true);
    const SLOW = [[/favorites\/mixes$/, () => env.tidal.mixes(0, 50)], [/playlistsAndFavoritePlaylists/, () => env.tidal.playlists(0, 50)], [/favorites\/tracks/, () => env.tidal.favorites('tracks', 0, 50)],
        [/pages\/moods/, () => env.tidal.browse(undefined, 0, 50)], [/playlists\/folders$/, () => env.tidal.folders(0, 50)], [/mixes\/add/, () => env.tidal.setFavorite('mix', 'aaaabbbbcccc', true)], [/tracks\/17927864$/, () => env.tidal.track(17927864)]];
    const held = SLOW.slice(part[0], part[1]);
    const late = held.map((x) => { env.fake.fault({ path: x[0], delayMs: 900, status: 200, body: { totalNumberOfItems: 0, items: [], id: 17927864, title: 'x' } }); return x[1]().then(() => 'an answer', (e) => e.code); });
    await new Promise((r) => setTimeout(r, 100));
    await anotherLogin(env, how);
    assert.deepStrictEqual(await Promise.all(late), held.map(() => 'not-logged-in'));
    d.savedMixes = [{ id: 'bbbb', title: 'Of B' }];
    assert.deepStrictEqual((await env.tidal.mixes(0, 50)).items.map((m) => m.title).slice(2), ['Of B']);
    assert.deepStrictEqual([await env.tidal.isFavorite('mix', 'aaaa'), await env.tidal.isFavorite('mix', 'bbbb')], [false, true]);
}), { timeout: 20000 });

run();

'use strict';
/**
 * F1 (phase 5): the TIDAL module's setFavorite(kind, id, on) and isFavorite(kind, id) (docs/INTERNAL-API.md,
 * "Contract 5") against the fake TIDAL. A favourite is added with POST users/<uid>/favorites/tracks|videos (form
 * trackIds / videoIds, onArtifactNotFound FAIL: tidalapi user.py Favorites.add_track / add_video) and taken out with
 * DELETE users/<uid>/favorites/tracks|videos/<id>. TIDAL refusing the write (401 after the refresh, 403: the device
 * login may not be allowed to write) is not-available. isFavorite answers from the favourites' ids the module reads
 * once (paged) and keeps for 5 minutes; a change made here is in them at once.
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');

const NOT_FAV = 17927870;     // added to the catalogue here: every track of the fixture is a favourite
function withEnv(opts, fn) {
    return F.startTidal(Object.assign({ loggedIn: true }, opts)).then((env) => {
        env.fake.data.tracks.push(Object.assign({}, env.fake.data.tracks[0], { id: NOT_FAV, title: 'Not a favourite' }));
        return env;
    }).then((env) => Promise.resolve().then(() => fn(env)).then(
        (v) => env.close().then(() => v),
        (e) => env.close().then(() => { throw e; })));
}
function rejects(p, code) {
    return p.then((v) => { throw new Error('expected ' + code + ', got ' + JSON.stringify(v)); }, (e) => { assert.strictEqual(e.code, code, e.code + ': ' + e.message); return e; });
}
const UID = 192837465;
const FAV = '/api/v1/users/' + UID + '/favorites/';
const writes = (env) => env.fake.log.filter((e) => e.method === 'POST' || e.method === 'DELETE').filter((e) => e.path.indexOf(FAV) === 0);
const reads = (env, kind) => env.fake.log.filter((e) => e.method === 'GET' && e.path === FAV + kind);
const NEW_TRACK = 17927865;   // in the catalogue, a favourite already

test('setFavorite track on: POST users/<uid>/favorites/tracks with trackIds and onArtifactNotFound FAIL, countryCode; resolves true; the favourites list has it first', () => withEnv({}, (env) => {
    const before = env.fake.data.favoriteTracks.slice();
    const id = env.fake.data.tracks.map((t) => t.id).filter((x) => before.indexOf(x) < 0)[0];
    assert.ok(id, 'a catalogue track not yet a favourite');
    return env.tidal.setFavorite('track', id, true).then((v) => {
        assert.strictEqual(v, true);
        const w = writes(env);
        assert.strictEqual(w.length, 1);
        assert.deepStrictEqual([w[0].method, w[0].path], ['POST', FAV + 'tracks']);
        assert.deepStrictEqual(w[0].form, { trackIds: String(id), onArtifactNotFound: 'FAIL' });
        assert.strictEqual(w[0].query.countryCode, 'RO');
        assert.ok(/^Bearer /.test(w[0].headers.authorization), 'authenticated');
        return env.tidal.favorites('tracks', 0, 50);
    }).then((r) => assert.strictEqual(r.items[0].id, id, 'newest first'));
}));

test('setFavorite track off: DELETE users/<uid>/favorites/tracks/<id>; resolves false; gone from the list', () => withEnv({}, (env) =>
    env.tidal.setFavorite('track', NEW_TRACK, false).then((v) => {
        assert.strictEqual(v, false);
        const w = writes(env);
        assert.deepStrictEqual(w.map((e) => [e.method, e.path]), [['DELETE', FAV + 'tracks/' + NEW_TRACK]]);
        assert.strictEqual(w[0].query.countryCode, 'RO');
        return env.tidal.favorites('tracks', 0, 50);
    }).then((r) => assert.ok(r.items.every((t) => t.id !== NEW_TRACK)))));

test('setFavorite video on and off: favorites/videos with videoIds, and DELETE favorites/videos/<id>', () => withEnv({}, (env) => {
    env.fake.data.favoriteVideos = [];
    return env.tidal.setFavorite('video', 143792066, true).then((v) => {
        assert.strictEqual(v, true);
        assert.deepStrictEqual(writes(env)[0].form, { videoIds: '143792066', onArtifactNotFound: 'FAIL' });
        assert.deepStrictEqual(env.fake.data.favoriteVideos, [143792066]);
        return env.tidal.setFavorite('video', 143792066, false);
    }).then((v) => {
        assert.strictEqual(v, false);
        assert.deepStrictEqual(writes(env).map((e) => [e.method, e.path]), [['POST', FAV + 'videos'], ['DELETE', FAV + 'videos/143792066']]);
        assert.deepStrictEqual(env.fake.data.favoriteVideos, []);
    });
}));

test('setFavorite album and artist: favorites/albums with albumId and favorites/artists with artistId, nothing else in the form; DELETE takes them out', () => withEnv({}, (env) => {
    env.fake.data.favoriteAlbums = []; env.fake.data.favoriteArtists = [];
    return env.tidal.setFavorite('album', 17927863, true).then((v) => {
        assert.strictEqual(v, true);
        return env.tidal.setFavorite('artist', 8847, true);
    }).then((v) => {
        assert.strictEqual(v, true);
        assert.deepStrictEqual(writes(env).map((e) => [e.path, e.form]), [[FAV + 'albums', { albumId: '17927863' }], [FAV + 'artists', { artistId: '8847' }]]);
        assert.deepStrictEqual([env.fake.data.favoriteAlbums, env.fake.data.favoriteArtists], [[17927863], [8847]]);
        return Promise.all([env.tidal.isFavorite('album', 17927863), env.tidal.isFavorite('artist', 5555001)]);
    }).then((v) => {
        assert.deepStrictEqual(v, [true, false]);
        return env.tidal.setFavorite('album', 17927863, false).then(() => env.tidal.setFavorite('artist', 8847, false));
    }).then((v) => {
        assert.strictEqual(v, false);
        assert.deepStrictEqual(writes(env).slice(2).map((e) => [e.method, e.path]), [['DELETE', FAV + 'albums/17927863'], ['DELETE', FAV + 'artists/8847']]);
        assert.deepStrictEqual([env.fake.data.favoriteAlbums, env.fake.data.favoriteArtists], [[], []]);
    });
}));

test('refused: a 403 on the write is not-available (the QR login may not write), and so is a 401 after one refresh and one retry', () => withEnv({}, (env) => {
    env.fake.fault({ method: 'POST', path: FAV + 'tracks', status: 403, body: { status: 403, subStatus: 1001, userMessage: 'Not allowed' } });
    return rejects(env.tidal.setFavorite('track', NOT_FAV, true), 'not-available').then((e) => {
        assert.ok(/403/.test(e.message), e.message);
        assert.ok(e.message.indexOf(String(UID)) < 0 && /users\/<id>\/favorites\/tracks/.test(e.message), 'no account id in the message (it reaches the QR log): ' + e.message);
        env.fake.fault({ method: 'DELETE', status: 401, times: 2, body: { status: 401, subStatus: 11002, userMessage: 'Insufficient scope' } });
        const refreshes = env.fake.counts.refresh;
        return rejects(env.tidal.setFavorite('track', NEW_TRACK, false), 'not-available').then(() => {
            assert.strictEqual(env.fake.counts.refresh, refreshes + 1, 'one refresh');
            assert.strictEqual(writes(env).filter((x) => x.method === 'DELETE').length, 2, 'one retry');
            assert.ok(env.fake.data.favoriteTracks.indexOf(NEW_TRACK) >= 0, 'nothing changed');
        });
    });
}));

test('an expired access token: refreshed once, the write goes through', () => withEnv({}, (env) => {
    env.fake.expireAccessTokens();
    return env.tidal.setFavorite('track', NOT_FAV, true).then((v) => {
        assert.strictEqual(v, true);
        assert.strictEqual(env.fake.counts.refresh, 1);
        assert.ok(env.fake.data.favoriteTracks.indexOf(NOT_FAV) === 0);
    });
}));

test('errors: no such item (POST 404) is not-found; a 429 is rate-limited; a 500 is tidal-error; bad arguments are bad-request; logged out is not-logged-in', () => withEnv({}, (env) =>
    rejects(env.tidal.setFavorite('track', 99999999, true), 'not-found')
        .then(() => { env.fake.fault({ method: 'POST', status: 429, headers: { 'Retry-After': '7' }, body: '' }); return rejects(env.tidal.setFavorite('track', NOT_FAV, true), 'rate-limited'); })
        .then((e) => assert.strictEqual(e.retryAfter, 7))
        .then(() => { env.clock.t += 8000; env.fake.fault({ method: 'POST', status: 500 }); return rejects(env.tidal.setFavorite('track', NOT_FAV, true), 'tidal-error'); })
        .then(() => rejects(env.tidal.setFavorite('mix', 1, true), 'bad-request'))
        .then(() => rejects(env.tidal.setFavorite('track', -1, true), 'bad-request'))
        .then(() => rejects(env.tidal.setFavorite('track', NOT_FAV, 'yes'), 'bad-request'))
        .then(() => rejects(env.tidal.isFavorite('playlist', 1), 'bad-request'))
        .then(() => assert.strictEqual(writes(env).filter((e) => !e.fault).length, 1, 'only the 404 one reached the catalogue'))
        .then(() => env.tidal.logout())
        .then(() => rejects(env.tidal.setFavorite('track', NOT_FAV, true), 'not-logged-in'))));

test('taking out what is not a favourite is fine: a 404 on the DELETE resolves false', () => withEnv({}, (env) => {
    env.fake.fault({ method: 'DELETE', status: 404, body: { status: 404, subStatus: 2001, userMessage: 'not found' } });
    return env.tidal.setFavorite('track', NOT_FAV, false).then((v) => assert.strictEqual(v, false));
}));

test('isFavorite: true / false from one paged read of the favourites (limit 100 a page), kept: a second question reads nothing', () => withEnv({}, (env) => {
    env.fake.pageMax = 3;   // seven favourite tracks: three pages
    return Promise.all([env.tidal.isFavorite('track', NEW_TRACK), env.tidal.isFavorite('track', NOT_FAV), env.tidal.isFavorite('track', 17927866)]).then((v) => {
        assert.deepStrictEqual(v, [true, false, true]);
        const r = reads(env, 'tracks');
        assert.strictEqual(r.length, 3, 'one paged read for all three questions: ' + r.length);
        assert.deepStrictEqual(r.map((e) => e.query.offset), ['0', '3', '6']);
        return env.tidal.isFavorite('track', 77777701);
    }).then((v) => {
        assert.strictEqual(v, true);
        assert.strictEqual(reads(env, 'tracks').length, 3, 'kept');
        return env.tidal.isFavorite('video', 143792065);
    }).then((v) => {
        assert.strictEqual(v, true);
        assert.strictEqual(reads(env, 'videos').length, 1, 'videos have their own ids');
        return env.tidal.isFavorite('video', 17927865);
    }).then((v) => assert.strictEqual(v, false, 'a track\'s id is not a video\'s'));
}));

test('isFavorite follows setFavorite at once (no new read); after 5 minutes the ids are read again (a change made on the phone)', () => withEnv({}, (env) =>
    env.tidal.isFavorite('track', NOT_FAV).then((v) => {
        assert.strictEqual(v, false);
        return env.tidal.setFavorite('track', NOT_FAV, true);
    }).then(() => env.tidal.isFavorite('track', NOT_FAV)).then((v) => {
        assert.strictEqual(v, true);
        return env.tidal.setFavorite('track', NEW_TRACK, false);
    }).then(() => env.tidal.isFavorite('track', NEW_TRACK)).then((v) => {
        assert.strictEqual(v, false);
        assert.strictEqual(reads(env, 'tracks').length, 1);
        env.fake.data.favoriteTracks.unshift(NEW_TRACK);   // the phone adds it back
        env.clock.t += 4 * 60000;
        return env.tidal.isFavorite('track', NEW_TRACK);
    }).then((v) => {
        assert.strictEqual(v, false, 'inside 5 minutes: as kept');
        env.clock.t += 61000;
        return env.tidal.isFavorite('track', NEW_TRACK);
    }).then((v) => {
        assert.strictEqual(v, true, 'read again');
        assert.strictEqual(reads(env, 'tracks').length, 2);
    })));

test('isFavorite: a read that fails rejects with its code and is tried again at the next question', () => withEnv({}, (env) => {
    env.fake.fault({ method: 'GET', path: FAV + 'tracks', status: 500 });
    return rejects(env.tidal.isFavorite('track', NEW_TRACK), 'tidal-error')
        .then(() => env.tidal.isFavorite('track', NEW_TRACK))
        .then((v) => assert.strictEqual(v, true));
}));

run();

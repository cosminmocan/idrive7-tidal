'use strict';
/**
 * A4: the library (favourites, playlists, albums, mixes, search) against the fake TIDAL and its catalogue
 * tests/fixtures/tidal/library.json. Each call's address and parameters are those tidalapi 0.9.0 uses; the items
 * are the objects of docs/PROTOCOL.md, checked with the contract's validator.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');
const P = require('./fakes/protocol');

function withEnv(opts, fn) {
    return F.startTidal(Object.assign({ loggedIn: true }, opts)).then((env) => Promise.resolve().then(() => fn(env)).then(
        (v) => env.close().then(() => v),
        (e) => env.close().then(() => { throw e; })));
}
function rejects(p, code) {
    return p.then((v) => { throw new Error('expected ' + code + ', got ' + JSON.stringify(v)); }, (e) => { assert.strictEqual(e.code, code, e.code + ': ' + e.message); return e; });
}
/** the answer the service would send must follow the contract */
function valid(cmd, r) {
    assert.deepStrictEqual(P.validateAnswer(cmd, Object.assign({ id: 1, ok: true }, r)), []);
    return r;
}
const calls = (env, p) => env.fake.requests('/api/v1/' + p);
const UID = 192837465;
const COVER = '24f52ab0-e7d6-414d-a650-20a4c686aa57';
const ONE_MORE_TIME = { id: 17927864, title: 'One More Time', artists: ['Daft Punk'], artistId: 8847, album: { id: 17927863, title: 'Discovery' },
    coverId: COVER, duration: 320, streamReady: true, explicit: false };

test('the fixtures hold no account name, email or token', () => {
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'tidal', 'library.json'), 'utf8');
    assert.ok(!/@[a-z0-9-]+\.[a-z]/i.test(text), 'no email');
    assert.ok(!/"(username|email|firstName|lastName|accessToken|refreshToken|access_token|refresh_token)"/.test(text), 'no account fields');
    assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(text), 'no JWT');
});

/* ---------- favourites ---------- */

test('favorites tracks: address, parameters, and the contract\'s track objects, newest first', () => withEnv({}, (env) =>
    env.tidal.favorites('tracks', 0, 50).then((r) => {
        valid('favorites', r);
        const c = calls(env, 'users/' + UID + '/favorites/tracks');
        assert.strictEqual(c.length, 1);
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', offset: '0', limit: '50', order: 'DATE', orderDirection: 'DESC' });
        assert.strictEqual(r.total, 7);
        assert.deepStrictEqual(r.items.map((t) => t.id), [77777703, 17927864, 17927865, 58990486, 77777701, 77777702, 17927866]);
        assert.deepStrictEqual(r.items[1], ONE_MORE_TIME);
        assert.deepStrictEqual(r.items[0], { id: 77777703, title: 'Recently added', artists: ['Solo'], artistId: 42, album: { id: 77777700, title: 'Singles' },
            coverId: null, duration: 199, streamReady: true, explicit: false });
    })));

test('a track: version in the title, every artist, duration in whole seconds', () => withEnv({}, (env) =>
    env.tidal.favorites('tracks', 0, 50).then((r) => {
        const digital = r.items.filter((t) => t.id === 17927866)[0];
        assert.strictEqual(digital.title, 'Digital Love (Remastered)');
        assert.deepStrictEqual(digital.artists, ['Daft Punk', 'Guest']);
        const live = r.items.filter((t) => t.id === 58990486)[0];
        assert.strictEqual(live.duration, 345);
    })));

test('a track that cannot be streamed is marked, not dropped', () => withEnv({}, (env) =>
    env.tidal.favorites('tracks', 0, 50).then((r) => {
        const live = r.items.filter((t) => t.id === 58990486)[0];
        assert.ok(live, 'kept');
        assert.strictEqual(live.streamReady, false);
        assert.strictEqual(live.explicit, true);
        assert.strictEqual(live.coverId, 'a8c3e0f2-9c1e-4b8a-8f0e-2d7c1b6e5a40');
    })));

test('an item with missing fields does not break the list', () => withEnv({}, (env) => {
    env.fake.data.favoriteTracksItems = [env.fake.data.tracks[0]].concat(env.fake.data.brokenItems, [{ id: 'x' }, { id: -3 }, env.fake.data.tracks[1]]);
    return env.tidal.favorites('tracks', 0, 50).then((r) => {
        valid('favorites', r);
        assert.deepStrictEqual(r.items.map((t) => t.id), [17927864, 17927865]);
        return env.tidal.favorites('tracks', 0, 50);
    }).then(() => {
        delete env.fake.data.favoriteTracksItems;
        return env.tidal.favorites('tracks', 0, 50);
    }).then((r) => {
        const bare = r.items.filter((t) => t.id === 77777701)[0];
        assert.deepStrictEqual(bare, { id: 77777701, title: 'Untitled', artists: [], album: null, coverId: null, duration: 180, streamReady: true, explicit: false });
        const solo = r.items.filter((t) => t.id === 77777702)[0];
        assert.deepStrictEqual(solo.artists, ['Solo']);
        assert.strictEqual(solo.album, null);
        assert.strictEqual(solo.explicit, false);
    });
}));

test('favorites sorted (contract 7): the order TIDAL is asked for, dates newest first and the rest up; one it has not: bad-request, nothing sent', () => withEnv({}, (env) => {
    const asked = (kind) => calls(env, 'users/' + UID + '/favorites/' + kind).map((c) => [c.query.order, c.query.orderDirection]);
    return env.tidal.favorites('tracks', 0, 50, 'NAME').then((r) => {
        // (a track without a title is first at TIDAL)
        const names = r.items.map((t) => t.title.toLowerCase()).filter((t) => t !== 'untitled');
        assert.deepStrictEqual([r.total, names.length, names], [7, 6, names.slice().sort()]);
        return Promise.all([env.tidal.favorites('tracks', 0, 2, 'LENGTH'), env.tidal.favorites('albums', 0, 50, 'RELEASE_DATE'), env.tidal.favorites('artists', 0, 50, 'NAME'), env.tidal.favorites('videos', 0, 50, 'ARTIST')]);
    }).then(() => {
        assert.deepStrictEqual([asked('tracks'), asked('albums'), asked('artists'), asked('videos')], [[['NAME', 'ASC'], ['LENGTH', 'ASC']], [['RELEASE_DATE', 'DESC']], [['NAME', 'ASC']], [['ARTIST', 'ASC']]]);
        return Promise.all([['artists', 'LENGTH'], ['tracks', 'RELEASE_DATE'], ['tracks', 'name'], ['tracks', null]].map((x) => rejects(env.tidal.favorites(x[0], 0, 50, x[1]), 'bad-request')));
    }).then(() => assert.strictEqual(asked('tracks').length, 2));
}));

test('favorites albums: address and the contract\'s album objects', () => withEnv({}, (env) =>
    env.tidal.favorites('albums', 0, 20).then((r) => {
        valid('favorites', r);
        const c = calls(env, 'users/' + UID + '/favorites/albums');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', offset: '0', limit: '20', order: 'DATE', orderDirection: 'DESC' });
        assert.strictEqual(r.total, 3);
        assert.deepStrictEqual(r.items[0], { id: 17927863, title: 'Discovery', artists: ['Daft Punk'], coverId: COVER, numberOfTracks: 14, artistId: 8847 });
        assert.deepStrictEqual(r.items[2], { id: 77777700, title: 'Singles', artists: [], coverId: null, numberOfTracks: 0 });
    })));

test('favorites artists: address and the contract\'s artist objects, newest first', () => withEnv({}, (env) =>
    env.tidal.favorites('artists', 0, 20).then((r) => {
        valid('favorites', r);
        const c = calls(env, 'users/' + UID + '/favorites/artists');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', offset: '0', limit: '20', order: 'DATE', orderDirection: 'DESC' });
        assert.strictEqual(r.total, 2);
        assert.deepStrictEqual(r.items, [{ id: 8847, name: 'Daft Punk', coverId: '3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10' }, { id: 5555001, name: 'Guest', coverId: null }]);
    })));

test('contract 7: an artist\'s albums, singles and EPs, videos; albums and artists like one: TIDAL\'s addresses, the contract\'s objects', () => withEnv({}, (env) => {
    const d = env.fake.data, at = (p) => calls(env, p).map((c) => [c.query.filter || 'all', c.query.offset, c.query.limit]);
    d.artistAlbums[8847] = { ALBUMS: [17927863, 58990485], EPSANDSINGLES: [77777700] };
    d.artistVideos[8847] = d.videos.map((v) => v.id);
    d.similarArtists[8847] = d.artists.map((a) => a.id).filter((id) => id !== 8847);
    d.similarAlbums[17927863] = [58990485];
    const t = env.tidal, ids = (r) => r.items.map((x) => x.id);
    return Promise.all([t.artistAlbums(8847, 0, 50), t.artistAlbums(8847, 0, 50, 'EPSANDSINGLES'), t.artistVideos(8847, 0, 50), t.similar('artist', 8847, 0, 50), t.similar('album', 17927863, 0, 50)]).then((r) => {
        ['artistAlbums', 'artistAlbums', 'artistVideos', 'similar', 'similar'].forEach((cmd, i) => { valid(cmd, r[i]); assert.ok(r[i].items.length, String(i)); });
        assert.deepStrictEqual([ids(r[0]), ids(r[1]), ids(r[4])], [[17927863, 58990485], [77777700], [58990485]]);
        assert.deepStrictEqual(at('artists/8847/albums').sort(), [['EPSANDSINGLES', '0', '50'], ['all', '0', '50']]);
        // nothing like it (404): an empty list; an artist TIDAL has not: not-found
        return Promise.all([t.similar('album', 5, 0, 50), t.similar('artist', 5, 0, 50)]);
    }).then((r) => {
        assert.deepStrictEqual(r, [{ items: [], total: 0 }, { items: [], total: 0 }]);
        return Promise.all([rejects(t.artistAlbums(5, 0, 50), 'not-found'), rejects(t.artistVideos(5, 0, 50), 'not-found'),
            rejects(t.artistAlbums(8847, 0, 50, 'LIVE'), 'bad-request'), rejects(t.similar('track', 1, 0, 50), 'bad-request'), rejects(t.similar('album', '1/../2', 0, 50), 'bad-request')]);
    });
}));

test('artistId: the first named artist\'s id; absent when TIDAL gives none', () => withEnv({}, (env) => {
    const t = env.fake.data.tracks[0];
    env.fake.data.favoriteTracksItems = [Object.assign({}, t, { artists: [{ id: 5, name: '' }, { id: 6, name: 'B' }, { id: 7, name: 'C' }] }),
        Object.assign({}, t, { artists: [{ name: 'No id' }], artist: { id: 9, name: 'Other' } }),
        Object.assign({}, t, { artists: null, artist: { id: 9, name: 'Only' } })];
    return env.tidal.favorites('tracks', 0, 10).then((r) => {
        assert.deepStrictEqual(r.items.map((x) => [x.artists[0], x.artistId]), [['B', 6], ['No id', undefined], ['Only', 9]]);
    });
}));

test('bad arguments are bad-request and send nothing', () => withEnv({}, (env) => {
    const t = env.tidal;
    return Promise.all([
        rejects(t.favorites('mixes', 0, 10), 'bad-request'), rejects(t.favorites('tracks', -1, 10), 'bad-request'),
        rejects(t.favorites('tracks', 0, 0), 'bad-request'), rejects(t.favorites('tracks', 0, 101), 'bad-request'),
        rejects(t.favorites('tracks', 1.5, 10), 'bad-request'), rejects(t.playlist('../../users/1', 0, 10), 'bad-request'),
        rejects(t.album('17927863', 0, 10), 'bad-request'), rejects(t.album(0, 0, 10), 'bad-request'),
        rejects(t.mix('a/b', 0, 10), 'bad-request'), rejects(t.search('', 0, 10), 'bad-request'),
        rejects(t.search(new Array(202).join('x'), 0, 10), 'bad-request'), rejects(t.search(5, 0, 10), 'bad-request'),
    ]).then(() => assert.strictEqual(env.fake.log.length, 0));
}));

test('offset and limit have defaults (0 and 50)', () => withEnv({}, (env) =>
    env.tidal.favorites('tracks').then(() => {
        const q = calls(env, 'users/' + UID + '/favorites/tracks')[0].query;
        assert.strictEqual(q.offset, '0');
        assert.strictEqual(q.limit, '50');
    })));

test('not logged in: not-logged-in', () => withEnv({ loggedIn: false }, (env) => rejects(env.tidal.favorites('tracks', 0, 10), 'not-logged-in')));

/* ---------- paging ---------- */

test('paging across three pages: one list from three requests', () => withEnv({ tidal: { pageSize: 2 } }, (env) =>
    env.tidal.favorites('tracks', 0, 6).then((r) => {
        const c = calls(env, 'users/' + UID + '/favorites/tracks');
        assert.deepStrictEqual(c.map((x) => [x.query.offset, x.query.limit]), [['0', '2'], ['2', '2'], ['4', '2']]);
        assert.deepStrictEqual(r.items.map((t) => t.id), [77777703, 17927864, 17927865, 58990486, 77777701, 77777702]);
        assert.strictEqual(r.total, 7);
    })));

test('paging stops at the end of the list', () => withEnv({ tidal: { pageSize: 2 } }, (env) =>
    env.tidal.favorites('tracks', 4, 10).then((r) => {
        const c = calls(env, 'users/' + UID + '/favorites/tracks');
        assert.deepStrictEqual(c.map((x) => x.query.offset), ['4', '6']);
        assert.deepStrictEqual(r.items.map((t) => t.id), [77777701, 77777702, 17927866]);
    })));

test('paging goes on when TIDAL gives smaller pages than asked', () => withEnv({ fake: { pageMax: 3 } }, (env) =>
    env.tidal.favorites('tracks', 0, 7).then((r) => {
        assert.deepStrictEqual(calls(env, 'users/' + UID + '/favorites/tracks').map((x) => x.query.offset), ['0', '3', '6']);
        assert.strictEqual(r.items.length, 7);
    })));

test('paging stops at a cap of pages even if TIDAL keeps answering one item at a time', () => withEnv({ fake: { pageMax: 1 } }, (env) => {
    const many = [];
    for (let i = 0; i < 40; i++) many.push(Object.assign({}, env.fake.data.tracks[0], { id: 1000 + i }));
    env.fake.data.favoriteTracksItems = many;
    return env.tidal.favorites('tracks', 0, 40).then((r) => {
        const n = calls(env, 'users/' + UID + '/favorites/tracks').length;
        assert.ok(n <= 10, n + ' requests');
        assert.strictEqual(r.items.length, n);
    });
}));

test('an error on a later page fails the call', () => withEnv({ tidal: { pageSize: 2 } }, (env) => {
    env.fake.fault({ path: '/api/v1/users/' + UID + '/favorites/tracks', status: 500, body: 'x' });
    return rejects(env.tidal.favorites('tracks', 0, 6), 'tidal-error');
}));

/* ---------- playlists ---------- */

test('playlists: the user\'s own and favourite ones, as contract playlist objects', () => withEnv({}, (env) =>
    env.tidal.playlists(0, 50).then((r) => {
        valid('playlists', r);
        const c = calls(env, 'users/' + UID + '/playlistsAndFavoritePlaylists');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', offset: '0', limit: '50' });
        assert.strictEqual(r.total, 2);
        assert.deepStrictEqual(r.items, [
            { uuid: '36ea71a8-445e-41a4-82ab-6628c581535d', title: 'Road trip', numberOfTracks: 3, coverId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', own: true },
            { uuid: '4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e', title: 'Favourited editorial', numberOfTracks: 50, coverId: null, own: false },
        ]);
    })));

test('playlists asks TIDAL for at most 50 at a time (its limit for this list)', () => withEnv({}, (env) =>
    env.tidal.playlists(0, 100).then(() => {
        const c = calls(env, 'users/' + UID + '/playlistsAndFavoritePlaylists');
        assert.ok(c.every((x) => Number(x.query.limit) <= 50), JSON.stringify(c.map((x) => x.query)));
    })));

test('playlist: its items (tracks and videos, tidalapi playlist.py items()); an unknown one is not-found', () => withEnv({}, (env) =>
    env.tidal.playlist('36ea71a8-445e-41a4-82ab-6628c581535d', 0, 50).then((r) => {
        valid('playlist', r);
        const c = calls(env, 'playlists/36ea71a8-445e-41a4-82ab-6628c581535d/items');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', offset: '0', limit: '50' });
        assert.deepStrictEqual(r.items.map((t) => t.id), [17927864, 17927865, 58990486]);
        assert.deepStrictEqual(r.items[0], ONE_MORE_TIME);
        assert.strictEqual(r.total, 3);
        return rejects(env.tidal.playlist('00000000-0000-0000-0000-000000000000', 0, 50), 'not-found');
    })));

/* ---------- albums ---------- */

test('album: its tracks; an unknown one is not-found', () => withEnv({}, (env) =>
    env.tidal.album(17927863, 0, 50).then((r) => {
        valid('album', r);
        const c = calls(env, 'albums/17927863/tracks');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', offset: '0', limit: '50' });
        assert.deepStrictEqual(r.items.map((t) => t.id), [17927864, 17927865, 17927866]);
        assert.strictEqual(r.total, 3);
        return rejects(env.tidal.album(1, 0, 50), 'not-found');
    })));

/* ---------- mixes ---------- */

const MIX_1 = { id: '0123456789abcdef0123456789abcd', title: 'My Mix 1', subTitle: 'Daft Punk, Justice', coverId: 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e' };
const MIX_2 = { id: '00fedcba9876543210fedcba987654', title: 'Daily Discovery', coverId: null };

test('mixes: the "My Mixes" page, as contract mix objects, with the total', () => withEnv({}, (env) =>
    env.tidal.mixes(0, 50).then((r) => {
        valid('mixes', r);
        const c = calls(env, 'pages/my_collection_my_mixes');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', deviceType: 'BROWSER' });
        assert.deepStrictEqual(r, { items: [MIX_1, MIX_2], total: 2 });
    })));

test('mixes is paged by the module (TIDAL sends the page whole): offset, limit, defaults, total always', () => withEnv({}, (env) =>
    Promise.all([env.tidal.mixes(1, 1), env.tidal.mixes(0, 1), env.tidal.mixes(5, 10), env.tidal.mixes()]).then((r) => {
        assert.deepStrictEqual(r[0], { items: [MIX_2], total: 2 });
        assert.deepStrictEqual(r[1], { items: [MIX_1], total: 2 });
        assert.deepStrictEqual(r[2], { items: [], total: 2 });
        assert.deepStrictEqual(r[3], { items: [MIX_1, MIX_2], total: 2 });
        return Promise.all([rejects(env.tidal.mixes(-1, 10), 'bad-request'), rejects(env.tidal.mixes(0, 101), 'bad-request')]);
    })));

test('mixes: total is the mixes the module can give, also when TIDAL leaves totalNumberOfItems out', () => withEnv({}, (env) => {
    // the shape of a recorded answer (a MIX_LIST with dataApiPath, limit 20), hand-written, no total, one item unreadable
    env.fake.fault({ path: '/api/v1/pages/my_collection_my_mixes', status: 200, body: { selfLink: null, id: 'x', title: 'My Mixes', rows: [{ modules: [
        { type: 'MIX_LIST', title: 'My Mixes', pagedList: { dataApiPath: 'pages/data/00000000-0000-0000-0000-000000000000', limit: 20, offset: 0,
            items: [env.fake.data.mixes[0], { title: 'no id' }, env.fake.data.mixes[1]] } }] }] } });
    return env.tidal.mixes(0, 50).then((r) => {
        valid('mixes', r);
        assert.deepStrictEqual(r, { items: [MIX_1, MIX_2], total: 2 });
    });
}));

test('mix: its tracks from the mix page; an unknown mix is not-found', () => withEnv({}, (env) =>
    env.tidal.mix('0123456789abcdef0123456789abcd', 0, 50).then((r) => {
        valid('mix', r);
        const c = calls(env, 'pages/mix');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', mixId: '0123456789abcdef0123456789abcd', deviceType: 'BROWSER' });
        assert.deepStrictEqual(r.items.map((t) => t.id), [17927864, 58990486, 77777702]);
        assert.strictEqual(r.total, 3);
        return rejects(env.tidal.mix('ffffffffffffffffffffffffffffff', 0, 50), 'not-found');
    })));

test('mix is paged by the module: offset, limit, defaults, total always', () => withEnv({}, (env) => {
    const id = '0123456789abcdef0123456789abcd';
    return Promise.all([env.tidal.mix(id, 1, 1), env.tidal.mix(id, 2, 50), env.tidal.mix(id, 3, 50), env.tidal.mix(id)]).then((r) => {
        assert.deepStrictEqual(r[0].items.map((t) => t.id), [58990486]); assert.strictEqual(r[0].total, 3);
        assert.deepStrictEqual(r[1].items.map((t) => t.id), [77777702]); assert.strictEqual(r[1].total, 3);
        assert.deepStrictEqual(r[2], { items: [], total: 3 });
        assert.strictEqual(r[3].items.length, 3); assert.strictEqual(r[3].total, 3);
        r.forEach((x) => valid('mix', x));
        return Promise.all([rejects(env.tidal.mix(id, 0, 0), 'bad-request'), rejects(env.tidal.mix(id, 1.5, 10), 'bad-request')]);
    });
}));

/* ---------- one track ---------- */

test('track: one track by id (GET tracks/<id>, tidalapi media.py), as the contract\'s track object', () => withEnv({}, (env) =>
    env.tidal.track(17927864).then((t) => {
        assert.deepStrictEqual(t, ONE_MORE_TIME);
        const c = calls(env, 'tracks/17927864');
        assert.strictEqual(c.length, 1);
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO' });
        valid('search', { items: [t] });
    })));

test('track: an unknown id is not-found; a bad id is bad-request and sends nothing; not logged in is not-logged-in', () => withEnv({}, (env) =>
    rejects(env.tidal.track(1), 'not-found').then(() => {
        const n = env.fake.log.length;
        return Promise.all([rejects(env.tidal.track('17927864'), 'bad-request'), rejects(env.tidal.track(0), 'bad-request'), rejects(env.tidal.track(1.5), 'bad-request')])
            .then(() => assert.strictEqual(env.fake.log.length, n));
    }).then(() => withEnv({ loggedIn: false }, (e2) => rejects(e2.tidal.track(17927864), 'not-logged-in')))));

test('track: an answer that is not a track (a video, a broken object) is not-found', () => withEnv({}, (env) => {
    env.fake.fault({ path: '/api/v1/tracks/17927864', status: 200, body: { id: 17927864, type: 'Music Video', title: 'x' } });
    env.fake.fault({ path: '/api/v1/tracks/17927865', status: 200, body: { title: 'no id' } });
    return Promise.all([rejects(env.tidal.track(17927864), 'not-found'), rejects(env.tidal.track(17927865), 'not-found')]);
}));

test('a page with an unexpected shape is an empty list or not-found, never a crash', () => withEnv({}, (env) => {
    env.fake.fault({ path: '/api/v1/pages/my_collection_my_mixes', status: 200, body: { rows: [{ modules: [{ type: 'MIX_LIST' }] }, { nope: 1 }, null] } });
    return env.tidal.mixes(0, 50).then((r) => {
        assert.deepStrictEqual(r, { items: [], total: 0 });
        env.fake.fault({ path: '/api/v1/pages/mix', status: 200, body: { rows: 'x' } });
        return rejects(env.tidal.mix('0123456789abcdef0123456789abcd', 0, 50), 'not-found');
    });
}));

/* ---------- search ---------- */

const DISCOVERY = { id: 17927863, title: 'Discovery', artists: ['Daft Punk'], coverId: COVER, numberOfTracks: 14, artistId: 8847 };
test('search by kind (S3): albums, artists, playlists and videos each ask TIDAL for that type only and give the contract\'s objects', () => withEnv({}, (env) =>
    Promise.all(['albums', 'artists', 'playlists', 'videos', 'tracks'].map((k) => env.tidal.search('daft punk', 0, 10, k))).then((r) => {
        r.forEach((x) => valid('search', x));
        const types = calls(env, 'search').map((c) => c.query.types).sort();
        assert.deepStrictEqual(types, ['ALBUMS', 'ARTISTS', 'PLAYLISTS', 'TRACKS', 'VIDEOS'], 'one type a request');
        assert.deepStrictEqual(r[0].items[0], DISCOVERY);
        assert.deepStrictEqual([r[0].items.map((a) => a.id), r[0].total], [[17927863, 58990485], 2]);
        assert.deepStrictEqual(r[1], { items: [{ id: 8847, name: 'Daft Punk', coverId: '3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10' }, { id: 5555001, name: 'Guest', coverId: null }], total: 2 });
        assert.deepStrictEqual(r[2], { items: [{ uuid: '36ea71a8-445e-41a4-82ab-6628c581535d', title: 'Road trip', numberOfTracks: 3, coverId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d' }], total: 1 });
        assert.deepStrictEqual(r[3].items[0], { kind: 'video', id: 143792065, title: 'Around the World', artists: ['Daft Punk'], artistId: 8847, album: null,
            coverId: 'a1b2c3d4-0000-4000-8000-000000000001', duration: 175, streamReady: true, explicit: false });
        assert.deepStrictEqual([r[3].items.map((v) => [v.id, v.kind, v.streamReady]), r[3].total], [[[143792065, 'video', true], [143792066, 'video', false]], 2]);
        assert.deepStrictEqual(r[4].items.map((t) => t.id), [17927864, 17927865, 17927866, 58990486]);
    })));

test('search by kind: an unknown kind is bad-request and sends nothing; an item that is not of the kind is dropped', () => withEnv({}, (env) => {
    const n = env.fake.log.length;
    return Promise.all(['mixes', 'ALBUMS', '', 5, null].map((k) => rejects(env.tidal.search('daft punk', 0, 10, k), 'bad-request'))).then(() => {
        assert.strictEqual(env.fake.log.length, n, 'nothing sent');
        env.fake.fault({ path: '/api/v1/search', status: 200, body: { artists: { limit: 10, offset: 0, totalNumberOfItems: 4,
            items: [{ id: 1, name: 'Real' }, { id: 2 }, null, { name: 'No id' }] } } });
        return env.tidal.search('x', 0, 10, 'artists');
    }).then((r) => {
        assert.deepStrictEqual(r, { items: [{ id: 1, name: 'Real', coverId: null }], total: 4 });
        env.fake.fault({ path: '/api/v1/search', status: 200, body: { nothing: true } });
        return env.tidal.search('y', 0, 10, 'albums');
    }).then((r) => assert.deepStrictEqual(r.items, [], 'an answer without the section: an empty list, never a crash'));
}));

test('artist (S3): the artist\'s top tracks (GET artists/<id>/toptracks, tidalapi artist.py), paged, as the contract\'s tracks', () => withEnv({ tidal: { pageSize: 3 } }, (env) =>
    env.tidal.artist(8847, 0, 4).then((r) => {
        valid('artist', r);
        const c = calls(env, 'artists/8847/toptracks');
        assert.deepStrictEqual(c.map((x) => x.query), [{ countryCode: 'RO', offset: '0', limit: '3' }, { countryCode: 'RO', offset: '3', limit: '1' }]);
        assert.deepStrictEqual([r.items.map((t) => t.id), r.total], [[17927864, 17927865, 17927866, 58990486], 4]);
        assert.deepStrictEqual(r.items[0], ONE_MORE_TIME);
    })));

test('artist: an unknown id is not-found; a bad id or paging is bad-request and sends nothing; not logged in is not-logged-in', () => withEnv({}, (env) =>
    rejects(env.tidal.artist(1, 0, 10), 'not-found').then(() => {
        const n = env.fake.log.length;
        return Promise.all([rejects(env.tidal.artist('8847', 0, 10), 'bad-request'), rejects(env.tidal.artist(0, 0, 10), 'bad-request'),
            rejects(env.tidal.artist(8847, 0, 101), 'bad-request'), rejects(env.tidal.artist(8847, -1, 10), 'bad-request')])
            .then(() => assert.strictEqual(env.fake.log.length, n));
    }).then(() => withEnv({ loggedIn: false }, (e2) => rejects(e2.tidal.artist(8847, 0, 10), 'not-logged-in')))));

test('search: tracks when no kind is given, with tidalapi\'s parameters', () => withEnv({}, (env) =>
    env.tidal.search('daft punk', 0, 3).then((r) => {
        valid('search', r);
        const c = calls(env, 'search');
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', query: 'daft punk', types: 'TRACKS', offset: '0', limit: '3' });
        assert.deepStrictEqual(r.items.map((t) => t.id), [17927864, 17927865, 17927866]);
        assert.strictEqual(r.total, 4);
    })));

test('search pages too', () => withEnv({ tidal: { pageSize: 2 } }, (env) =>
    env.tidal.search('daft punk', 1, 3).then((r) => {
        assert.deepStrictEqual(calls(env, 'search').map((x) => [x.query.offset, x.query.limit]), [['1', '2'], ['3', '1']]);
        assert.deepStrictEqual(r.items.map((t) => t.id), [17927865, 17927866, 58990486]);
    })));

run();

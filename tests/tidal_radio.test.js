'use strict';
/**
 * F6 (phase 5): the TIDAL module's track radio, tidal.radio(trackId), against the fake TIDAL. TIDAL's
 * tracks/<id>/radio (docs/live-check-results.md, L5: with the QR login, ~98 ordinary track objects, the track itself
 * first, paged), up to 100 tracks; when it fails, the track's own mix (tracks/<id> -> mixes.TRACK_MIX, pages/mix)
 * gives the same radio. Errors: not-found (no such track), not-available (no radio and no mix); offline, rate-limited
 * and the login's errors are passed on without the fallback.
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');

function withEnv(opts, fn) {
    return F.startTidal(Object.assign({ loggedIn: true }, opts)).then((env) => Promise.resolve().then(() => fn(env)).then(
        (v) => env.close().then(() => v),
        (e) => env.close().then(() => { throw e; })));
}
function rejects(p, code) {
    return p.then((v) => { throw new Error('expected ' + code + ', got ' + JSON.stringify(v)); }, (e) => { assert.strictEqual(e.code, code, e.code + ': ' + e.message); return e; });
}
const calls = (env, p) => env.fake.requests('/api/v1/' + p);
const SEED = 17927864;                       // One More Time; its TRACK_MIX in the catalogue: 0019e8d1f3b56a5b0fa2bb86a4b0c1
const TRACK_MIX = '0019e8d1f3b56a5b0fa2bb86a4b0c1';
const RADIO = [SEED, 17927865, 17927866, 77777701, 77777702, 77777703];

/** the catalogue's tracks, made into n distinct ones (the radio of 98 the live check saw) */
function manyTracks(env, n) {
    const base = env.fake.data.tracks[0];
    const ids = [SEED];
    for (let i = 1; i < n; i++) {
        const id = 90000000 + i;
        env.fake.data.tracks.push(Object.assign({}, base, { id: id, title: 'Radio track ' + i, mixes: {} }));
        ids.push(id);
    }
    return ids;
}
/** the seed's TRACK_MIX as a mix the fake's pages/mix serves */
function addTrackMix(env, ids) {
    env.fake.data.mixes.push({ id: TRACK_MIX, title: 'One More Time', subTitle: 'Daft Punk', mixType: 'TRACK_MIX', images: {} });
    env.fake.data.mixTracks[TRACK_MIX] = ids;
}

test('radio: tracks/<id>/radio, the track itself first, as the contract\'s track objects; the seed not added twice', () => withEnv({}, (env) => {
    env.fake.radio[SEED] = RADIO;
    return env.tidal.radio(SEED).then((r) => {
        assert.deepStrictEqual(r.items.map((t) => t.id), RADIO);
        assert.strictEqual(r.items[0].title, 'One More Time');
        assert.deepStrictEqual(Object.keys(r.items[0]).sort(), ['album', 'artistId', 'artists', 'coverId', 'duration', 'explicit', 'id', 'streamReady', 'title']);
        const c = calls(env, 'tracks/' + SEED + '/radio');
        assert.strictEqual(c.length, 1);
        assert.strictEqual(c[0].query.offset, '0');
        assert.strictEqual(calls(env, 'tracks/' + SEED).length, 0, 'no fallback asked');
        assert.strictEqual(calls(env, 'pages/mix').length, 0);
    });
}));

test('radio: paged through tracks/<id>/radio up to 100 tracks (a radio of 98 whole; one of 130 cut at 100)', () => withEnv({ tidal: { pageSize: 50 } }, (env) => {
    const ids = manyTracks(env, 130);
    env.fake.radio[SEED] = ids.slice(0, 98);
    return env.tidal.radio(SEED).then((r) => {
        assert.deepStrictEqual(r.items.map((t) => t.id), ids.slice(0, 98));
        assert.deepStrictEqual(calls(env, 'tracks/' + SEED + '/radio').map((c) => [c.query.offset, c.query.limit]), [['0', '50'], ['50', '50']]);
        env.fake.radio[SEED] = ids;
        return env.tidal.radio(SEED);
    }).then((r) => {
        assert.strictEqual(r.items.length, 100);
        assert.deepStrictEqual(r.items.map((t) => t.id), ids.slice(0, 100));
    });
}));

test('fallback to the mix: tracks/<id>/radio 404 -> the track\'s mixes.TRACK_MIX through pages/mix gives the radio', () => withEnv({}, (env) => {
    addTrackMix(env, RADIO);
    // fake.radio has nothing for the seed: 404
    return env.tidal.radio(SEED).then((r) => {
        assert.deepStrictEqual(r.items.map((t) => t.id), RADIO);
        assert.strictEqual(calls(env, 'tracks/' + SEED + '/radio').length, 1);
        assert.strictEqual(calls(env, 'tracks/' + SEED).length, 1);
        const m = calls(env, 'pages/mix');
        assert.strictEqual(m.length, 1);
        assert.strictEqual(m[0].query.mixId, TRACK_MIX);
    });
}));

test('fallback to the mix also after a TIDAL error (500) or an empty radio', () => withEnv({}, (env) => {
    addTrackMix(env, RADIO);
    env.fake.radio[SEED] = { status: 500, body: '{"status":500}' };
    return env.tidal.radio(SEED).then((r) => {
        assert.deepStrictEqual(r.items.map((t) => t.id), RADIO);
        env.fake.radio[SEED] = [];
        return env.tidal.radio(SEED);
    }).then((r) => {
        assert.deepStrictEqual(r.items.map((t) => t.id), RADIO);
        assert.strictEqual(calls(env, 'pages/mix').length, 2);
    });
}));

test('fallback to the mix: a mix of more than 100 is cut at 100; videos in it are left out', () => withEnv({}, (env) => {
    const ids = manyTracks(env, 120);
    addTrackMix(env, ids);
    return env.tidal.radio(SEED).then((r) => {
        assert.strictEqual(r.items.length, 100);
        assert.deepStrictEqual(r.items.map((t) => t.id), ids.slice(0, 100));
        env.fake.data.mixItems = env.fake.data.mixItems || {};
        env.fake.data.mixItems[TRACK_MIX] = [{ type: 'track', id: SEED }, { type: 'video', id: env.fake.data.videos[0].id }, { type: 'track', id: 17927865 }];
        return env.tidal.radio(SEED);
    }).then((r) => {
        assert.deepStrictEqual(r.items.map((t) => [t.kind, t.id]), [[undefined, SEED], [undefined, 17927865]]);
    });
}));

test('an artist\'s radio: artists/<id>/radio; when that fails, the mix artists/<id>/mix names; neither: not-available', () => withEnv({}, (env) => {
    const ARTIST = 8847, at = (p) => calls(env, 'artists/' + ARTIST + '/' + p).length;
    env.fake.data.artistRadio[ARTIST] = RADIO;
    return env.tidal.artistRadio(ARTIST).then((r) => {
        assert.deepStrictEqual([r.items.map((t) => t.id), r.total, at('mix')], [RADIO, RADIO.length, 0]);
        delete env.fake.data.artistRadio[ARTIST];
        env.fake.data.artistMix[ARTIST] = TRACK_MIX;
        addTrackMix(env, [17927865, SEED]);
        return env.tidal.artistRadio(ARTIST);
    }).then((r) => {
        assert.deepStrictEqual([r.items.map((t) => t.id), at('mix')], [[17927865, SEED], 1]);
        return rejects(env.tidal.artistRadio(99999), 'not-available');
    }).then(() => rejects(env.tidal.artistRadio('8847/../x'), 'bad-request'));
}));

test('not-available: no radio and no TRACK_MIX (or the mix is gone); the message names the radio\'s answer', () => withEnv({}, (env) =>
    // 17927865 has mixes {} in the catalogue
    rejects(env.tidal.radio(17927865), 'not-available').then((e) => {
        assert.ok(/tracks\/17927865\/radio/.test(e.message), e.message);
        assert.strictEqual(calls(env, 'pages/mix').length, 0);
        // the seed's TRACK_MIX is not a mix the fake has: pages/mix without its list
        return rejects(env.tidal.radio(SEED), 'not-available');
    })));

test('not-found: no such track (the radio and tracks/<id> both 404)', () => withEnv({}, (env) =>
    rejects(env.tidal.radio(12345), 'not-found')));

test('offline, rate-limited and the login\'s errors are passed on: no fallback asked', () => withEnv({}, (env) => {
    addTrackMix(env, RADIO);
    env.fake.radio[SEED] = { status: 429, body: '{"status":429}', headers: { 'Retry-After': '7' } };
    return rejects(env.tidal.radio(SEED), 'rate-limited').then(() => {
        assert.strictEqual(calls(env, 'tracks/' + SEED).length, 0);
        assert.strictEqual(calls(env, 'pages/mix').length, 0);
    });
}));

test('a bad track id is bad-request and sends nothing; not logged in is not-logged-in', () => withEnv({}, (env) =>
    Promise.all([rejects(env.tidal.radio(0), 'bad-request'), rejects(env.tidal.radio('17927864'), 'bad-request'), rejects(env.tidal.radio(1.5), 'bad-request')]).then(() => {
        assert.strictEqual(env.fake.log.length, 0);
        return rejects(env.make({ sessionFile: env.dir + '/none.json' }).radio(SEED), 'not-logged-in');
    })));

run();

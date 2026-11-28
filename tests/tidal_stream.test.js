'use strict';
/**
 * A5: the stream address (tidal.streamUrl): tidalapi 0.9.0 media.py Track.get_url (tracks/<id>/urlpostpaywall),
 * HIGH (AAC 320) only since F0 (FLAC dropped, 2026-11-28), the codec TIDAL granted, and rate limits.
 */
const assert = require('assert');
const fs = require('fs');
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
const asked = (env, id) => env.fake.requests('/api/v1/tracks/' + id + '/urlpostpaywall').map((e) => e.query.audioquality);
const REFUSED = { status: 401, body: { status: 401, subStatus: 4005, userMessage: 'Asset is not ready for playback' } };
const answer = (env, id, q, codec, ext) => ({ trackId: id, assetPresentation: 'FULL', audioMode: 'STEREO', audioQuality: q, codec: codec,
    streamingSessionId: 's', urls: [env.fake.fileUrl(id + '.' + ext)], securityType: null, securityToken: null });

test('HIGH granted: tidalapi\'s parameters, AAC', () => withEnv({}, (env) =>
    env.tidal.streamUrl(17927864, 'HIGH').then((r) => {
        assert.deepStrictEqual(r, { url: env.fake.fileUrl('17927864.m4a'), codec: 'aac', quality: 'HIGH' });
        const c = env.fake.requests('/api/v1/tracks/17927864/urlpostpaywall');
        assert.strictEqual(c.length, 1);
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', urlusagemode: 'STREAM', audioquality: 'HIGH', assetpresentation: 'FULL' });
    })));

test('F0: the service never asks TIDAL for LOSSLESS: streamUrl with LOSSLESS (or HI_RES) is bad-request and sends nothing', () => withEnv({}, (env) =>
    Promise.all([rejects(env.tidal.streamUrl(17927864, 'LOSSLESS'), 'bad-request'), rejects(env.tidal.streamUrl(17927864, 'HI_RES_LOSSLESS'), 'bad-request')])
        .then(() => assert.strictEqual(env.fake.log.length, 0))));

test('HIGH refused (401 about the asset, 403, 404): not-available, asked once, no fallback', () => withEnv({}, (env) => {
    env.fake.streams[1] = { HIGH: REFUSED };
    env.fake.streams[2] = { HIGH: { status: 403, body: { status: 403, subStatus: 4032, userMessage: 'Not allowed' } } };
    env.fake.streams[3] = { HIGH: { status: 404, body: { status: 404, subStatus: 2001, userMessage: 'not found' } } };
    return Promise.all([1, 2, 3].map((id) => rejects(env.tidal.streamUrl(id, 'HIGH'), 'not-available'))).then(() => {
        [1, 2, 3].forEach((id) => assert.deepStrictEqual(asked(env, id), ['HIGH']));
        assert.strictEqual(env.fake.counts.refresh, 0, 'an asset refusal is not a token problem');
    });
}));

test('HIGH asked: only HIGH is tried', () => withEnv({}, (env) =>
    env.tidal.streamUrl(17927865, 'HIGH').then((r) => {
        assert.deepStrictEqual(r, { url: env.fake.fileUrl('17927865.m4a'), codec: 'aac', quality: 'HIGH' });
        env.fake.streams[17927866] = { LOSSLESS: answer(env, 17927866, 'LOSSLESS', 'FLAC', 'flac'), HIGH: REFUSED };
        return rejects(env.tidal.streamUrl(17927866, 'HIGH'), 'not-available');
    }).then(() => assert.deepStrictEqual(asked(env, 17927866), ['HIGH']))));

test('429 gives rate-limited with the wait TIDAL asks for, and no second try', () => withEnv({}, (env) => {
    env.fake.streams[17927864] = { HIGH: { status: 429, headers: { 'Retry-After': '42' }, body: '' } };
    return rejects(env.tidal.streamUrl(17927864, 'HIGH'), 'rate-limited').then((e) => {
        assert.strictEqual(e.retryAfter, 42);
        assert.deepStrictEqual(asked(env, 17927864), ['HIGH']);
    });
}));

test('a 5xx is tidal-error (not a refusal); no uplink is offline', () => withEnv({}, (env) => {
    env.fake.streams[17927864] = { HIGH: { status: 500, body: 'oops' } };
    return rejects(env.tidal.streamUrl(17927864, 'HIGH'), 'tidal-error').then(() => {
        assert.deepStrictEqual(asked(env, 17927864), ['HIGH']);
        fs.unlinkSync(env.leasePath);
        return rejects(env.tidal.streamUrl(17927865, 'HIGH'), 'offline');
    });
}));

test('an answer without an address, encrypted, in another quality (LOW, LOSSLESS) or a codec other than AAC counts as refused', () => withEnv({}, (env) => {
    env.fake.streams[1] = { HIGH: Object.assign(answer(env, 1, 'HIGH', 'AAC', 'm4a'), { urls: [] }) };
    env.fake.streams[2] = { HIGH: Object.assign(answer(env, 2, 'HIGH', 'AAC', 'm4a'), { securityType: 'ENCRYPTED', securityToken: 'abc' }) };
    env.fake.streams[3] = { HIGH: answer(env, 3, 'HIGH', 'ALAC', 'm4a') };
    env.fake.streams[4] = { HIGH: answer(env, 4, 'LOW', 'AAC', 'm4a') };
    env.fake.streams[5] = { HIGH: answer(env, 5, 'LOSSLESS', 'FLAC', 'flac') };
    env.fake.streams[6] = { HIGH: answer(env, 6, 'HIGH', 'FLAC', 'flac') };
    env.fake.streams[7] = { HIGH: answer(env, 7, 'HI_RES_LOSSLESS', 'MQA', 'flac') };
    return Promise.all([1, 2, 3, 4, 5, 6, 7].map((id) => rejects(env.tidal.streamUrl(id, 'HIGH'), 'not-available')));
}));

test('codec names: AAC, mp4a and none given are AAC', () => withEnv({}, (env) => {
    env.fake.streams[1] = { HIGH: answer(env, 1, 'HIGH', 'AAC', 'm4a') };
    env.fake.streams[2] = { HIGH: answer(env, 2, 'HIGH', 'mp4a.40.2', 'm4a') };
    env.fake.streams[3] = { HIGH: Object.assign(answer(env, 3, 'HIGH', 'AAC', 'm4a'), { codec: undefined }) };
    return Promise.all([1, 2, 3].map((id) => env.tidal.streamUrl(id, 'HIGH'))).then((rs) => {
        assert.deepStrictEqual(rs.map((r) => [r.codec, r.quality]), [['aac', 'HIGH'], ['aac', 'HIGH'], ['aac', 'HIGH']]);
    });
}));

test('bad arguments are bad-request and send nothing; not logged in is not-logged-in', () => withEnv({}, (env) =>
    Promise.all([
        rejects(env.tidal.streamUrl('17927864', 'HIGH'), 'bad-request'), rejects(env.tidal.streamUrl(0, 'HIGH'), 'bad-request'),
        rejects(env.tidal.streamUrl(1, 'LOW'), 'bad-request'), rejects(env.tidal.streamUrl(1), 'bad-request'),
    ]).then(() => {
        assert.strictEqual(env.fake.log.length, 0);
        return env.tidal.logout();
    }).then(() => rejects(env.tidal.streamUrl(1, 'HIGH'), 'not-logged-in'))));

test('the address works: netx downloads the track\'s bytes from it', () => withEnv({}, (env) => {
    env.fake.files['17927864.m4a'] = Buffer.concat([Buffer.from('ftyp'), Buffer.alloc(5000, 1)]);
    return env.tidal.streamUrl(17927864, 'HIGH').then((r) => env.netx.openStream({ url: r.url, timeoutMs: 3000 })).then((s) => new Promise((resolve, reject) => {
        assert.strictEqual(s.status, 200);
        const chunks = [];
        s.stream.on('data', (d) => chunks.push(d));
        s.stream.on('error', reject);
        s.stream.on('end', () => resolve(Buffer.concat(chunks)));
    })).then((buf) => { assert.strictEqual(buf.length, 5004); assert.strictEqual(buf.slice(0, 4).toString(), 'ftyp'); });
}));

run();

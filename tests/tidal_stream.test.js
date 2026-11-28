'use strict';
/**
 * A5: the stream address (tidal.streamUrl): HIGH (AAC 320) only since F0 (FLAC dropped, 2026-11-28), the codec TIDAL
 * granted, and rate limits. F4 (even volume): asked from tracks/<id>/playbackinfopostpaywall (its BTS manifest's one
 * address, the track's replay gain beside it: docs/live-check-results.md L5), with tidalapi 0.9.0's media.py
 * Track.get_url (tracks/<id>/urlpostpaywall, no gain) as the fallback when playbackinfo fails.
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
const askedInfo = (env, id) => env.fake.requests('/api/v1/tracks/' + id + '/playbackinfopostpaywall').map((e) => e.query.audioquality);
const REFUSED = { status: 401, body: { status: 401, subStatus: 4005, userMessage: 'Asset is not ready for playback' } };
/** a BTS manifest (base64 JSON), as TIDAL gives it with playbackinfopostpaywall */
const bts = (o) => Buffer.from(JSON.stringify(Object.assign({ mimeType: 'audio/mp4', codecs: 'mp4a.40.2', encryptionType: 'NONE', urls: [] }, o || {}))).toString('base64');
/**
 * playbackinfopostpaywall HIGH as the live check L5 saw it (2026-11-29, docs/live-check-results.md), built by hand
 * from the shape written there (no recorded answer is in the repository): the track's and the album's gain and peak
 * beside a BTS manifest with one address
 */
const info = (env, id, o) => Object.assign({ trackId: id, assetPresentation: 'FULL', audioMode: 'STEREO', audioQuality: 'HIGH', manifestMimeType: 'application/vnd.tidal.bts',
    manifestHash: 'h', manifest: bts({ urls: [env.fake.fileUrl(id + '.m4a')] }), albumReplayGain: -9.84, albumPeakAmplitude: 0.990984, trackReplayGain: -6.23,
    trackPeakAmplitude: 0.990757, streamingSessionId: 's' }, o || {});
const answer = (env, id, q, codec, ext) => ({ trackId: id, assetPresentation: 'FULL', audioMode: 'STEREO', audioQuality: q, codec: codec,
    streamingSessionId: 's', urls: [env.fake.fileUrl(id + '.' + ext)], securityType: null, securityToken: null });

test('F4 HIGH from playbackinfopostpaywall: the BTS manifest\'s address, AAC, and the track\'s gain; urlpostpaywall not asked', () => withEnv({}, (env) =>
    env.tidal.streamUrl(17927864, 'HIGH').then((r) => {
        // the fake gives the catalogue's replayGain and peak as the track's (tests/fixtures/tidal/library.json)
        assert.deepStrictEqual(r, { url: env.fake.fileUrl('17927864.m4a'), codec: 'aac', quality: 'HIGH', gain: { trackReplayGain: -9.6, trackPeakAmplitude: 0.99 } });
        const c = env.fake.requests('/api/v1/tracks/17927864/playbackinfopostpaywall');
        assert.strictEqual(c.length, 1);
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO', playbackmode: 'STREAM', audioquality: 'HIGH', assetpresentation: 'FULL' });
        assert.deepStrictEqual(asked(env, 17927864), [], 'no urlpostpaywall');
    })));

test('F4 the live check\'s answer (L5): the track\'s gain -6.23 dB and peak 0.990757 are given, not the album\'s', () => withEnv({}, (env) => {
    env.fake.playbackInfo[17927864] = { HIGH: info(env, 17927864) };
    return env.tidal.streamUrl(17927864, 'HIGH').then((r) => {
        assert.deepStrictEqual(r, { url: env.fake.fileUrl('17927864.m4a'), codec: 'aac', quality: 'HIGH', gain: { trackReplayGain: -6.23, trackPeakAmplitude: 0.990757 } });
    });
}));

test('F4 no usable gain in the playbackinfo answer (absent, not numbers, a peak of 0): gain null, the track still plays from it', () => withEnv({}, (env) => {
    env.fake.playbackInfo[1] = { HIGH: info(env, 1, { trackReplayGain: undefined, trackPeakAmplitude: undefined }) };
    env.fake.playbackInfo[2] = { HIGH: info(env, 2, { trackReplayGain: '-6.23', trackPeakAmplitude: 0.99 }) };
    env.fake.playbackInfo[3] = { HIGH: info(env, 3, { trackReplayGain: -6.23, trackPeakAmplitude: null }) };
    env.fake.playbackInfo[4] = { HIGH: info(env, 4, { trackReplayGain: -6.23, trackPeakAmplitude: 0 }) };
    env.fake.playbackInfo[5] = { HIGH: info(env, 5, { trackReplayGain: null, trackPeakAmplitude: 0.99 }) };
    return Promise.all([1, 2, 3, 4, 5].map((id) => env.tidal.streamUrl(id, 'HIGH'))).then((rs) => {
        rs.forEach((r, i) => assert.deepStrictEqual(r, { url: env.fake.fileUrl((i + 1) + '.m4a'), codec: 'aac', quality: 'HIGH', gain: null }, 'track ' + (i + 1)));
        [1, 2, 3, 4, 5].forEach((id) => assert.deepStrictEqual(asked(env, id), [], 'no fallback for ' + id));
    });
}));

test('F4 fallback: playbackinfo refused (401 about the asset, 403, 404) or a 5xx: urlpostpaywall is asked, gain null', () => withEnv({}, (env) => {
    const ids = [11, 12, 13, 14];
    env.fake.playbackInfo[11] = { HIGH: REFUSED };
    env.fake.playbackInfo[12] = { HIGH: { status: 403, body: { status: 403, subStatus: 4032, userMessage: 'Not allowed' } } };
    env.fake.playbackInfo[13] = { HIGH: { status: 404, body: { status: 404, subStatus: 2001, userMessage: 'not found' } } };
    env.fake.playbackInfo[14] = { HIGH: { status: 503, body: 'down' } };
    ids.forEach((id) => { env.fake.streams[id] = { HIGH: answer(env, id, 'HIGH', 'AAC', 'm4a') }; });
    return Promise.all(ids.map((id) => env.tidal.streamUrl(id, 'HIGH'))).then((rs) => {
        rs.forEach((r, i) => assert.deepStrictEqual(r, { url: env.fake.fileUrl(ids[i] + '.m4a'), codec: 'aac', quality: 'HIGH', gain: null }, 'track ' + ids[i]));
        ids.forEach((id) => { assert.deepStrictEqual(askedInfo(env, id), ['HIGH'], 'playbackinfo once for ' + id); assert.deepStrictEqual(asked(env, id), ['HIGH'], 'then urlpostpaywall for ' + id); });
        assert.strictEqual(env.fake.counts.refresh, 0, 'an asset refusal is not a token problem');
    });
}));

test('F4 fallback: a playbackinfo answer that cannot be played (not BTS, a manifest that is no base64 JSON, no address, encrypted, not HIGH, not AAC) asks urlpostpaywall', () => withEnv({}, (env) => {
    const url = (id) => [env.fake.fileUrl(id + '.m4a')];
    env.fake.playbackInfo[21] = { HIGH: info(env, 21, { manifestMimeType: 'application/dash+xml', manifest: Buffer.from('<MPD/>').toString('base64') }) };
    env.fake.playbackInfo[22] = { HIGH: info(env, 22, { manifest: '!!! not base64 json' }) };
    env.fake.playbackInfo[23] = { HIGH: info(env, 23, { manifest: bts({ urls: [] }) }) };
    env.fake.playbackInfo[24] = { HIGH: info(env, 24, { manifest: bts({ urls: url(24), encryptionType: 'OLD_AES', keyId: 'k' }) }) };
    env.fake.playbackInfo[25] = { HIGH: info(env, 25, { audioQuality: 'LOW' }) };
    env.fake.playbackInfo[26] = { HIGH: info(env, 26, { manifest: bts({ urls: url(26), codecs: 'flac', mimeType: 'audio/flac' }) }) };
    env.fake.playbackInfo[27] = { HIGH: info(env, 27, { manifest: undefined }) };
    env.fake.playbackInfo[28] = { HIGH: info(env, 28, { manifest: bts({ urls: ['ftp://x/y'] }) }) };
    env.fake.playbackInfo[29] = { HIGH: ['garbage'] };
    const ids = [21, 22, 23, 24, 25, 26, 27, 28, 29];
    ids.forEach((id) => { env.fake.streams[id] = { HIGH: answer(env, id, 'HIGH', 'AAC', 'm4a') }; });
    return Promise.all(ids.map((id) => env.tidal.streamUrl(id, 'HIGH'))).then((rs) => {
        rs.forEach((r, i) => assert.deepStrictEqual(r, { url: env.fake.fileUrl(ids[i] + '.m4a'), codec: 'aac', quality: 'HIGH', gain: null }, 'track ' + ids[i]));
        ids.forEach((id) => assert.deepStrictEqual(asked(env, id), ['HIGH'], 'urlpostpaywall for ' + id));
    });
}));

test('F4 no fallback when TIDAL asks us to wait (429) or there is no uplink: passed on, urlpostpaywall not asked', () => withEnv({}, (env) => {
    env.fake.playbackInfo[17927864] = { HIGH: { status: 429, headers: { 'Retry-After': '42' }, body: '' } };
    return rejects(env.tidal.streamUrl(17927864, 'HIGH'), 'rate-limited').then((e) => {
        assert.strictEqual(e.retryAfter, 42);
        assert.deepStrictEqual(askedInfo(env, 17927864), ['HIGH']);
        assert.deepStrictEqual(asked(env, 17927864), []);
    });
}).then(() => withEnv({}, (env) => {
    // a new module: after a 429 the first one waits as TIDAL asked, whatever the uplink
    fs.unlinkSync(env.leasePath);
    return rejects(env.tidal.streamUrl(17927865, 'HIGH'), 'offline').then(() => assert.deepStrictEqual(asked(env, 17927865), []));
})));

test('F4 playbackinfo refused and urlpostpaywall too: not-available; each asked once', () => withEnv({}, (env) => {
    env.fake.playbackInfo[31] = { HIGH: REFUSED };
    env.fake.streams[31] = { HIGH: REFUSED };
    return rejects(env.tidal.streamUrl(31, 'HIGH'), 'not-available').then(() => {
        assert.deepStrictEqual(askedInfo(env, 31), ['HIGH']);
        assert.deepStrictEqual(asked(env, 31), ['HIGH']);
    });
}));

test('F0: the service never asks TIDAL for LOSSLESS: streamUrl with LOSSLESS (or HI_RES) is bad-request and sends nothing', () => withEnv({}, (env) =>
    Promise.all([rejects(env.tidal.streamUrl(17927864, 'LOSSLESS'), 'bad-request'), rejects(env.tidal.streamUrl(17927864, 'HI_RES_LOSSLESS'), 'bad-request')])
        .then(() => assert.strictEqual(env.fake.log.length, 0))));

test('HIGH refused by both (401 about the asset, 403, 404): not-available, urlpostpaywall asked once, no other quality', () => withEnv({}, (env) => {
    env.fake.streams[1] = { HIGH: REFUSED };
    env.fake.streams[2] = { HIGH: { status: 403, body: { status: 403, subStatus: 4032, userMessage: 'Not allowed' } } };
    env.fake.streams[3] = { HIGH: { status: 404, body: { status: 404, subStatus: 2001, userMessage: 'not found' } } };
    [1, 2, 3].forEach((id) => { env.fake.playbackInfo[id] = { HIGH: REFUSED }; });
    return Promise.all([1, 2, 3].map((id) => rejects(env.tidal.streamUrl(id, 'HIGH'), 'not-available'))).then(() => {
        [1, 2, 3].forEach((id) => { assert.deepStrictEqual(asked(env, id), ['HIGH']); assert.deepStrictEqual(askedInfo(env, id), ['HIGH']); });
        assert.strictEqual(env.fake.counts.refresh, 0, 'an asset refusal is not a token problem');
    });
}));

test('HIGH asked: only HIGH is tried', () => withEnv({}, (env) =>
    env.tidal.streamUrl(17927865, 'HIGH').then((r) => {
        assert.deepStrictEqual(r, { url: env.fake.fileUrl('17927865.m4a'), codec: 'aac', quality: 'HIGH', gain: { trackReplayGain: -9.1, trackPeakAmplitude: 0.99 } });
        env.fake.playbackInfo[17927866] = { LOSSLESS: info(env, 17927866, { audioQuality: 'LOSSLESS' }), HIGH: REFUSED };
        env.fake.streams[17927866] = { LOSSLESS: answer(env, 17927866, 'LOSSLESS', 'FLAC', 'flac'), HIGH: REFUSED };
        return rejects(env.tidal.streamUrl(17927866, 'HIGH'), 'not-available');
    }).then(() => { assert.deepStrictEqual(asked(env, 17927866), ['HIGH']); assert.deepStrictEqual(askedInfo(env, 17927866), ['HIGH']); })));

test('429 from urlpostpaywall (the fallback) gives rate-limited with the wait TIDAL asks for, and no second try', () => withEnv({}, (env) => {
    env.fake.playbackInfo[17927864] = { HIGH: REFUSED };
    env.fake.streams[17927864] = { HIGH: { status: 429, headers: { 'Retry-After': '42' }, body: '' } };
    return rejects(env.tidal.streamUrl(17927864, 'HIGH'), 'rate-limited').then((e) => {
        assert.strictEqual(e.retryAfter, 42);
        assert.deepStrictEqual(asked(env, 17927864), ['HIGH']);
    });
}));

test('a 5xx from both is tidal-error (not a refusal); no uplink is offline', () => withEnv({}, (env) => {
    env.fake.playbackInfo[17927864] = { HIGH: { status: 500, body: 'oops' } };
    env.fake.streams[17927864] = { HIGH: { status: 500, body: 'oops' } };
    return rejects(env.tidal.streamUrl(17927864, 'HIGH'), 'tidal-error').then(() => {
        assert.deepStrictEqual(asked(env, 17927864), ['HIGH']);
        fs.unlinkSync(env.leasePath);
        return rejects(env.tidal.streamUrl(17927865, 'HIGH'), 'offline');
    });
}));

test('a urlpostpaywall answer (the fallback) without an address, encrypted, in another quality (LOW, LOSSLESS) or a codec other than AAC counts as refused', () => withEnv({}, (env) => {
    env.fake.streams[1] = { HIGH: Object.assign(answer(env, 1, 'HIGH', 'AAC', 'm4a'), { urls: [] }) };
    env.fake.streams[2] = { HIGH: Object.assign(answer(env, 2, 'HIGH', 'AAC', 'm4a'), { securityType: 'ENCRYPTED', securityToken: 'abc' }) };
    env.fake.streams[3] = { HIGH: answer(env, 3, 'HIGH', 'ALAC', 'm4a') };
    env.fake.streams[4] = { HIGH: answer(env, 4, 'LOW', 'AAC', 'm4a') };
    env.fake.streams[5] = { HIGH: answer(env, 5, 'LOSSLESS', 'FLAC', 'flac') };
    env.fake.streams[6] = { HIGH: answer(env, 6, 'HIGH', 'FLAC', 'flac') };
    env.fake.streams[7] = { HIGH: answer(env, 7, 'HI_RES_LOSSLESS', 'MQA', 'flac') };
    return Promise.all([1, 2, 3, 4, 5, 6, 7].map((id) => rejects(env.tidal.streamUrl(id, 'HIGH'), 'not-available')));
}));

test('codec names (the fallback): AAC, mp4a and none given are AAC', () => withEnv({}, (env) => {
    env.fake.streams[1] = { HIGH: answer(env, 1, 'HIGH', 'AAC', 'm4a') };
    env.fake.streams[2] = { HIGH: answer(env, 2, 'HIGH', 'mp4a.40.2', 'm4a') };
    env.fake.streams[3] = { HIGH: Object.assign(answer(env, 3, 'HIGH', 'AAC', 'm4a'), { codec: undefined }) };
    return Promise.all([1, 2, 3].map((id) => env.tidal.streamUrl(id, 'HIGH'))).then((rs) => {
        assert.deepStrictEqual(rs.map((r) => [r.codec, r.quality, r.gain]), [['aac', 'HIGH', null], ['aac', 'HIGH', null], ['aac', 'HIGH', null]]);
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

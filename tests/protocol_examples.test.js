'use strict';
/**
 * S3: docs/PROTOCOL.md is the contract between the parts. Every JSON example in it must pass the validator that
 * every fake and every real part is tested with, and the validator must refuse what the contract forbids.
 *
 * Examples are fenced blocks whose info string names what they are:
 *   ```json request             a control-socket request
 *   ```json answer <cmd>        the answer to <cmd> (ok or error)
 *   ```json player-event        one player event (the JSON after "MGU ")
 *   ```json state <file>        a state file (session, prefs, queue)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');

const DOC = fs.readFileSync(path.join(__dirname, '..', 'docs', 'PROTOCOL.md'), 'utf8');

function examples() {
    const out = [];
    const re = /```json ([^\n]+)\n([\s\S]*?)```/g;
    let m;
    while ((m = re.exec(DOC))) out.push({ tag: m[1].trim().split(/\s+/), text: m[2], line: DOC.slice(0, m.index).split('\n').length });
    return out;
}

function check(ex) {
    let obj;
    try { obj = JSON.parse(ex.text); } catch (e) { return ['not JSON: ' + e.message]; }
    const kind = ex.tag[0];
    if (kind === 'request') return P.validateRequest(obj);
    if (kind === 'answer') return P.validateAnswer(ex.tag[1], obj);
    if (kind === 'player-event') return P.validatePlayerEvent(obj);
    if (kind === 'state') return P.validateState(ex.tag[1], obj);
    return ['unknown example kind "' + kind + '"'];
}

test('the document has examples of every kind', () => {
    const kinds = {};
    examples().forEach((e) => { kinds[e.tag[0]] = true; });
    assert.deepStrictEqual(Object.keys(kinds).sort(), ['answer', 'player-event', 'request', 'state']);
});

test('every command in the contract has a request example and an ok answer example', () => {
    const ex = examples();
    P.COMMANDS.forEach((cmd) => {
        assert.ok(ex.some((e) => e.tag[0] === 'request' && JSON.parse(e.text).cmd === cmd), 'no request example for ' + cmd);
        assert.ok(ex.some((e) => e.tag[0] === 'answer' && e.tag[1] === cmd && JSON.parse(e.text).ok === true), 'no ok answer example for ' + cmd);
    });
});

test('every player event and every state file has an example', () => {
    const ex = examples();
    P.PLAYER_EVENTS.forEach((ev) => assert.ok(ex.some((e) => e.tag[0] === 'player-event' && JSON.parse(e.text).ev === ev), 'no example for event ' + ev));
    P.STATE_FILES.forEach((f) => assert.ok(ex.some((e) => e.tag[0] === 'state' && e.tag[1] === f), 'no example for state ' + f));
});

test('every example in docs/PROTOCOL.md validates', () => {
    const bad = [];
    examples().forEach((e) => { const errs = check(e); if (errs.length) bad.push('line ' + e.line + ' (' + e.tag.join(' ') + '): ' + errs.join('; ')); });
    assert.deepStrictEqual(bad, []);
});

test('every error code in the contract is listed in the document', () => {
    P.ERROR_CODES.forEach((c) => assert.ok(DOC.indexOf('`' + c + '`') >= 0, 'error code ' + c + ' not documented'));
});

// what the validator must refuse
test('requests: id must be a positive integer, cmd must be known, params typed', () => {
    assert.ok(P.validateRequest({ cmd: 'status' }).length > 0, 'missing id');
    assert.ok(P.validateRequest({ id: 0, cmd: 'status' }).length > 0, 'id 0');
    assert.ok(P.validateRequest({ id: 1.5, cmd: 'status' }).length > 0, 'id not integer');
    assert.ok(P.validateRequest({ id: 1, cmd: 'reboot' }).length > 0, 'unknown cmd');
    assert.ok(P.validateRequest({ id: 1, cmd: 'search' }).length > 0, 'search without query');
    assert.ok(P.validateRequest({ id: 1, cmd: 'play', tracks: [], index: 0 }).length > 0, 'play with no tracks');
    assert.ok(P.validateRequest({ id: 1, cmd: 'play', tracks: [5], index: 1 }).length > 0, 'play index out of range');
    assert.ok(P.validateRequest({ id: 1, cmd: 'prefs', quality: 'HI_RES_LOSSLESS' }).length > 0, 'no hi-res');
    assert.ok(P.validateRequest({ id: 1, cmd: 'favorites', kind: 'tracks', limit: 1000 }).length > 0, 'limit too large');
    assert.deepStrictEqual(P.validateRequest({ id: 7, cmd: 'search', query: 'daft punk', offset: 0, limit: 50 }), []);
});

test('answers: error answers carry a known code, ok answers carry their fields', () => {
    assert.ok(P.validateAnswer('status', { id: 1, ok: false, error: 'oops' }).length > 0, 'unknown error code');
    assert.ok(P.validateAnswer('status', { id: 1, ok: true }).length > 0, 'status without state');
    assert.ok(P.validateAnswer('login-start', { id: 1, ok: true, url: 'http://x', userCode: 'A', expiresIn: 300 }).length > 0, 'login url must be https');
    assert.deepStrictEqual(P.validateAnswer('search', { id: 3, ok: false, error: 'offline' }), []);
    assert.deepStrictEqual(P.validateAnswer('search', { id: 3, ok: false, error: 'rate-limited', retryAfter: 30 }), []);
});

// contract 5 (2026-11-28, task S3): search by kind, and an artist's tracks
const S3_TRACK = { id: 17927864, title: 'One More Time', artists: ['Daft Punk'], album: null, coverId: null, duration: 320, streamReady: true, explicit: false };
test('search: kind is tracks, videos, albums, artists or playlists (absent: tracks); any other kind is refused', () => {
    assert.deepStrictEqual(P.SEARCH_KINDS, ['tracks', 'albums', 'artists', 'playlists', 'videos']);
    P.SEARCH_KINDS.forEach((k) => assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'search', query: 'daft', kind: k }), [], k));
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'search', query: 'daft' }), [], 'no kind: tracks');
    ['mixes', 'track', '', 5, null].forEach((k) => assert.ok(P.validateRequest({ id: 1, cmd: 'search', query: 'daft', kind: k }).length > 0, 'kind ' + JSON.stringify(k)));
});

test('search answers: each kind\'s items are that kind\'s objects (track or video, album, artist {id, name, coverId}, playlist)', () => {
    const ok = (items) => P.validateAnswer('search', { id: 1, ok: true, total: items.length, items: items });
    assert.deepStrictEqual(ok([S3_TRACK, Object.assign({}, S3_TRACK, { kind: 'video' })]), []);
    assert.deepStrictEqual(ok([{ id: 17927863, title: 'Discovery', artists: ['Daft Punk'], coverId: null, numberOfTracks: 14 }]), []);
    assert.deepStrictEqual(ok([{ id: 8847, name: 'Daft Punk', coverId: null }, { id: 1, name: 'A', coverId: '3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10' }]), []);
    assert.deepStrictEqual(ok([{ uuid: '36ea71a8-445e-41a4-82ab-6628c581535d', title: 'Road trip', numberOfTracks: 42, coverId: null }]), []);
    assert.ok(ok([{ id: 8847, name: '', coverId: null }]).length > 0, 'an artist without a name');
    assert.ok(ok([{ id: 0, name: 'Daft Punk', coverId: null }]).length > 0, 'an artist without an id');
    assert.ok(ok([{ id: 8847, name: 'Daft Punk' }]).length > 0, 'an artist without coverId (null when none)');
    assert.ok(ok([{ id: 17927863, title: 'Discovery', coverId: null, numberOfTracks: 14 }]).length > 0, 'an album without artists');
    assert.ok(ok([{ uuid: 'x', title: 'Road trip', coverId: null }]).length > 0, 'a playlist without numberOfTracks');
});

test('artist: artistId is a positive integer, paged as the other lists; its answer is a list of tracks', () => {
    assert.ok(P.COMMANDS.indexOf('artist') >= 0, 'the command');
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'artist', artistId: 8847, offset: 0, limit: 50 }), []);
    assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: 'artist' }, P.sampleParams('artist'))), []);
    [undefined, 0, '8847', 1.5].forEach((v) => assert.ok(P.validateRequest({ id: 1, cmd: 'artist', artistId: v }).length > 0, 'artistId ' + v));
    assert.ok(P.validateRequest({ id: 1, cmd: 'artist', artistId: 8847, limit: 101 }).length > 0, 'limit too large');
    assert.deepStrictEqual(P.validateAnswer('artist', { id: 1, ok: true, total: 1, items: [S3_TRACK] }), []);
    assert.ok(P.validateAnswer('artist', { id: 1, ok: true, items: [{ id: 8847, name: 'Daft Punk', coverId: null }] }).length > 0, 'not tracks');
    assert.ok(P.validateAnswer('artist', { id: 1, ok: true }).length > 0, 'no items');
});

// contract 2 (2026-11-27): what the streams needed, now required
const fakeService = require('./fakes/fake_service');
function statusWith(change) {
    const s = JSON.parse(JSON.stringify(fakeService.defaultState()));
    change(s);
    return { id: 1, ok: true, state: s };
}

test('status: a pending login carries its link, code and end, so the app can show it again after a restart', () => {
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.login = 'login-pending'; s.loginPending = { url: 'https://link.tidal.com/ABCDE', userCode: 'ABCDE', expiresAt: 1795000000000 }; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.login = 'login-pending'; s.loginPending = null; })).length > 0, 'pending without its details');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.login = 'logged-in'; s.loginPending = { url: 'https://x', userCode: 'A', expiresAt: 1 }; })).length > 0, 'details while not pending');
    assert.ok(P.validateAnswer('status', statusWith((s) => { delete s.loginPending; })).length > 0, 'loginPending is required (null when none)');
});

test('status: loginError says why the last login ended without one: login-expired or login-denied', () => {
    ['login-expired', 'login-denied', null].forEach((e) => assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.loginError = e; })), [], String(e)));
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.loginError = 'offline'; })).length > 0);
    assert.ok(P.validateAnswer('status', statusWith((s) => { delete s.loginError; })).length > 0, 'loginError is required (null when none)');
});

test('status: player.skipped lists the tracks passed over, with the reason', () => {
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.player.skipped = [{ id: 5, error: 'not-available' }]; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.skipped = [{ id: 5 }]; })).length > 0, 'reason missing');
    assert.ok(P.validateAnswer('status', statusWith((s) => { delete s.player.skipped; })).length > 0, 'skipped is required ([] when none)');
});

test('status: children is optional; when there it is an object', () => {
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.children = { client: { running: true }, player: { running: false } }; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.children = 'fine'; })).length > 0);
});

test('album, mix and mixes are paged like the other lists', () => {
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'album', albumId: 3, offset: 50, limit: 50 }), []);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'mix', mixId: 'abc', offset: 0, limit: 100 }), []);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'mixes', offset: 0, limit: 20 }), []);
    assert.ok(P.validateRequest({ id: 1, cmd: 'mix', mixId: 'abc', limit: 500 }).length > 0, 'limit too large');
});

test('the default quality is HIGH (version 1: the QR login gets AAC 320 at most)', () => {
    assert.strictEqual(fakeService.defaultState().prefs.quality, 'HIGH');
});

// F0 (2026-11-28): FLAC dropped, AAC 320 only
test('F0: quality is HIGH only: the validator refuses LOSSLESS in the prefs command, status, the prefs answer and prefs.json', () => {
    assert.deepStrictEqual(P.QUALITIES, ['HIGH']);
    assert.ok(P.validateRequest({ id: 1, cmd: 'prefs', quality: 'LOSSLESS' }).length > 0, 'prefs command');
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'prefs', quality: 'HIGH' }), [], 'HIGH stays, so an app that sends it still works');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.prefs.quality = 'LOSSLESS'; })).length > 0, 'status.prefs');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.quality = 'LOSSLESS'; })).length > 0, 'status.player.quality');
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.player.quality = 'HIGH'; })), []);
    assert.ok(P.validateAnswer('prefs', { id: 1, ok: true, prefs: { quality: 'LOSSLESS', videoHeight: 720 } }).length > 0, 'prefs answer');
    assert.ok(P.validateState('prefs', { version: 1, quality: 'LOSSLESS', videoHeight: 720 }).length > 0, 'prefs.json as written');
    assert.deepStrictEqual(P.sampleParams('prefs'), { quality: 'HIGH' });
});

test('F0: the document offers no lossless quality and says how an old prefs.json with LOSSLESS is read', () => {
    assert.ok(!/`LOSSLESS`\)|or `LOSSLESS`/.test(DOC), 'LOSSLESS still offered as a quality');
    assert.ok(/LOSSLESS[^\n]*read as `?HIGH/.test(DOC), 'the upgrade of an old prefs.json is not documented');
});

// contract 3 (2026-11-27): seek, and the service's log
test('seek: a position in seconds, 0 or more', () => {
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'seek', position: 92.5 }), []);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'seek', position: 0 }), []);
    assert.ok(P.validateRequest({ id: 1, cmd: 'seek' }).length > 0, 'no position');
    assert.ok(P.validateRequest({ id: 1, cmd: 'seek', position: -1 }).length > 0, 'negative');
    assert.ok(P.validateRequest({ id: 1, cmd: 'seek', position: '10' }).length > 0, 'not a number');
});

test('log: at most 200 lines asked for; the answer is a list of at most 200 strings', () => {
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'log' }), []);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'log', lines: 200 }), []);
    assert.ok(P.validateRequest({ id: 1, cmd: 'log', lines: 201 }).length > 0);
    assert.deepStrictEqual(P.validateAnswer('log', { id: 1, ok: true, lines: ['12:00:01 track 5: not available, skipped'] }), []);
    assert.ok(P.validateAnswer('log', { id: 1, ok: true }).length > 0, 'no lines');
    assert.ok(P.validateAnswer('log', { id: 1, ok: true, lines: [5] }).length > 0, 'not strings');
    const many = []; for (let i = 0; i < 201; i++) many.push('x');
    assert.ok(P.validateAnswer('log', { id: 1, ok: true, lines: many }).length > 0, 'more than 200');
});

test('the document names the player\'s start position (MGU_START_MS)', () => {
    assert.ok(DOC.indexOf('`MGU_START_MS`') >= 0);
});

// contract 4 (2026-11-28): video
test('video: a list item can be a video; favourites of videos; play says which ids are videos', () => {
    const v = { kind: 'video', id: 143792065, title: 'Around the World', artists: ['Daft Punk'], album: null, coverId: 'a1b2c3d4-0000-4000-8000-000000000001', duration: 175, streamReady: true, explicit: false };
    assert.deepStrictEqual(P.validateAnswer('favorites', { id: 1, ok: true, total: 1, items: [v] }), []);
    assert.ok(P.validateAnswer('favorites', { id: 1, ok: true, items: [Object.assign({}, v, { kind: 'film' })] }).length > 0, 'unknown kind');
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'favorites', kind: 'videos' }), []);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'play', tracks: [5, 143792065], kinds: ['track', 'video'], index: 1 }), []);
    assert.ok(P.validateRequest({ id: 1, cmd: 'play', tracks: [5, 6], kinds: ['video'], index: 0 }).length > 0, 'kinds must be as long as tracks');
    assert.ok(P.validateRequest({ id: 1, cmd: 'play', tracks: [5], kinds: ['film'], index: 0 }).length > 0, 'unknown kind');
});

test('video: status.player.video is null or the picture\'s frame file and size; prefs.videoHeight is 480, 720 or 1080', () => {
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.player.video = null; })), []);
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.player.video = { file: '/dev/shm/mgu-video-cmocan-tidal', width: 1280, height: 720 }; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.video = { file: 'relative', width: 1280, height: 720 }; })).length > 0, 'an absolute path');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.video = { file: '/dev/shm/x', width: 0, height: 720 }; })).length > 0);
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.prefs.videoHeight = 1080; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.prefs.videoHeight = 999; })).length > 0);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'prefs', videoHeight: 480 }), []);
    assert.ok(P.validateRequest({ id: 1, cmd: 'prefs', videoHeight: 4320 }).length > 0);
});

test('video: the player says what picture it found and how it decodes it; ticks count pictures', () => {
    assert.deepStrictEqual(P.validatePlayerEvent({ ev: 'open', codec: 'aac', rate: 44100, channels: 2, duration: null, video: { codec: 'h264', width: 1280, height: 720 } }), []);
    assert.ok(P.validatePlayerEvent({ ev: 'open', codec: 'aac', rate: 44100, channels: 2, duration: null, video: { codec: 'vp9', width: 1280, height: 720 } }).length > 0);
    assert.deepStrictEqual(P.validatePlayerEvent({ ev: 'video', state: 'open', decoder: 'msdk', width: 1280, height: 720, file: '/dev/shm/mgu-video-cmocan-tidal' }), []);
    assert.deepStrictEqual(P.validatePlayerEvent({ ev: 'video', state: 'error', decoder: 'sw', message: 'no frame file' }), []);
    assert.ok(P.validatePlayerEvent({ ev: 'video', state: 'open', decoder: 'gpu' }).length > 0, 'unknown decoder');
    assert.deepStrictEqual(P.validatePlayerEvent({ ev: 'tick', pos: 3, state: 'playing', buffered: 2, dropped: 0, vframes: 75, vdropped: 1 }), []);
    assert.ok(P.validatePlayerEvent({ ev: 'tick', pos: 3, state: 'playing', buffered: 2, dropped: 0, vframes: -1 }).length > 0);
    ['`MGU_VIDEO`', '`MGU_VIDEO_DECODER`', '`MGU_BASE_MS`', '`tidal-video`'].forEach((w) => assert.ok(DOC.indexOf(w) >= 0, w + ' is documented'));
});

test('player events: unknown events and bad fields are refused', () => {
    assert.ok(P.validatePlayerEvent({ ev: 'boom' }).length > 0);
    assert.ok(P.validatePlayerEvent({ ev: 'tick', pos: -1, state: 'playing', buffered: 0, dropped: 0 }).length > 0, 'negative position');
    assert.ok(P.validatePlayerEvent({ ev: 'tick', pos: 1, state: 'stopped', buffered: 0, dropped: 0 }).length > 0, 'unknown state');
    assert.ok(P.validatePlayerEvent({ ev: 'error', code: 'nope', message: 'x' }).length > 0, 'unknown error code');
});

test('parsePlayerLine reads "MGU {json}" lines and ignores anything else', () => {
    assert.deepStrictEqual(P.parsePlayerLine('MGU {"ev":"end"}'), { ev: 'end' });
    assert.strictEqual(P.parsePlayerLine('some log line'), null);
    assert.strictEqual(P.parsePlayerLine('MGU {not json'), null);
});

test('state files: version 1 only, session needs its tokens', () => {
    assert.ok(P.validateState('session', { version: 2 }).length > 0);
    assert.ok(P.validateState('session', { version: 1, accessToken: 'a' }).length > 0, 'no refresh token');
    assert.ok(P.validateState('prefs', { version: 1, quality: 'MAX' }).length > 0);
    assert.ok(P.validateState('nope', { version: 1 }).length > 0);
});

// what native/cmocan-tidal/state.js accepts (V1b's fields): prefs.json's videoHeight, queue.json's kinds
test('state files: prefs.json\'s videoHeight and queue.json\'s kinds as the service reads them', () => {
    const ok = (name, s) => assert.deepStrictEqual(P.validateState(name, s), [], name + ' ' + JSON.stringify(s));
    const no = (name, s) => assert.ok(P.validateState(name, s).length > 0, name + ' ' + JSON.stringify(s) + ' must be refused');
    ok('prefs', { version: 1, quality: 'HIGH' });
    [480, 720, 1080].forEach((h) => ok('prefs', { version: 1, quality: 'HIGH', videoHeight: h }));
    [360, 0, '720', null].forEach((h) => no('prefs', { version: 1, quality: 'HIGH', videoHeight: h }));
    const q = { version: 1, tracks: [17927864, 25958039], index: 1, position: 3 };
    ok('queue', q);
    ok('queue', Object.assign({}, q, { kinds: ['track', 'video'] }));
    ok('queue', Object.assign({}, q, { kinds: ['track', 'track'] }));
    no('queue', Object.assign({}, q, { kinds: ['track'] }));                      // not one per id
    no('queue', Object.assign({}, q, { kinds: ['track', 'album'] }));
    no('queue', Object.assign({}, q, { kinds: 'video' }));
    ok('queue', { version: 1, tracks: [], index: -1, position: 0, kinds: [] });
});

/* ---------- Q5, phase 5 (2026-11-29): favourite, shuffle / repeat, the queue, track radio, lyrics, even volume, cache ---------- */
const Q5_COMMANDS = ['favorite', 'mode', 'queue', 'jump', 'playNext', 'radio', 'lyrics'];
const req = (cmd, o) => P.validateRequest(Object.assign({ id: 1, cmd: cmd }, o || {}));
const okAns = (cmd, o) => P.validateAnswer(cmd, Object.assign({ id: 1, ok: true }, o || {}));
const Q5_VIDEO = Object.assign({}, S3_TRACK, { kind: 'video', id: 143792065 });

test('Q5: the seven new commands are in the contract, each with a valid sample request', () => {
    Q5_COMMANDS.forEach((c) => {
        assert.ok(P.COMMANDS.indexOf(c) >= 0, c);
        assert.deepStrictEqual(req(c, P.sampleParams(c)), [], 'sample ' + c);
    });
    assert.deepStrictEqual(P.REPEAT_MODES, ['off', 'all', 'one']);
});

test('Q5 favorite: {kind track|video|album|artist, itemId, on}; the answer says what it is now; anything else is refused', () => {
    assert.deepStrictEqual(req('favorite', { kind: 'track', itemId: 17927864, on: true }), []);
    assert.deepStrictEqual(req('favorite', { kind: 'video', itemId: 143792065, on: false }), []);
    ['album', 'artist'].forEach((k) => assert.deepStrictEqual(req('favorite', { kind: k, itemId: 5, on: true }), []));
    assert.deepStrictEqual(req('favorite', { kind: 'track', itemId: 5 }), [], 'contract 6: only read');
    [{ itemId: 5, on: true }, { kind: 'mix', itemId: 5, on: true }, { kind: 'track', on: true }, { kind: 'track', itemId: 0, on: true },
        { kind: 'track', itemId: '5', on: true }, { kind: 'track', itemId: 5, on: 'yes' }]
        .forEach((p) => assert.ok(req('favorite', p).length > 0, JSON.stringify(p)));
    assert.deepStrictEqual(okAns('favorite', { favorite: true }), []);
    assert.ok(okAns('favorite', {}).length > 0, 'favorite is required in the answer');
    assert.ok(okAns('favorite', { favorite: null }).length > 0, 'the answer knows: true or false');
});

test('contract 6: playLast, favourite artists, artistId on tracks and albums', () => {
    assert.ok(P.COMMANDS.indexOf('playLast') >= 0);
    assert.deepStrictEqual(req('playLast', { itemId: 5, kind: 'video' }), []);
    assert.ok(req('playLast', {}).length > 0);
    assert.deepStrictEqual(okAns('playLast', { queueLength: 3 }), []);
    assert.deepStrictEqual(req('favorites', { kind: 'artists' }), []);
    const list = (it) => okAns('favorites', { total: 1, offset: 0, items: [it] });
    assert.deepStrictEqual(list({ id: 8847, name: 'Daft Punk', coverId: null }), []);
    assert.deepStrictEqual(list(Object.assign({}, S3_TRACK, { artistId: 8847 })), []);
    assert.ok(list(Object.assign({}, S3_TRACK, { artistId: 'x' })).length > 0);
});

test('Q5 status.player.favorite: true, false, null (not known) or absent (a service before contract 5)', () => {
    [true, false, null].forEach((v) => assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.player.favorite = v; })), [], String(v)));
    assert.deepStrictEqual(P.validateAnswer('status', statusWith(() => {})), [], 'absent');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.favorite = 'yes'; })).length > 0);
});

test('Q5 mode: shuffle (true, false) and repeat (off, all, one), each optional (none: only read); status.player has both or neither', () => {
    assert.deepStrictEqual(req('mode', {}), [], 'reads');
    assert.deepStrictEqual(req('mode', { shuffle: true }), []);
    assert.deepStrictEqual(req('mode', { repeat: 'one' }), []);
    assert.deepStrictEqual(req('mode', { shuffle: false, repeat: 'all' }), []);
    [{ shuffle: 1 }, { repeat: 'track' }, { repeat: true }, { repeat: null }].forEach((p) => assert.ok(req('mode', p).length > 0, JSON.stringify(p)));
    assert.deepStrictEqual(okAns('mode', { shuffle: true, repeat: 'off' }), []);
    assert.ok(okAns('mode', { shuffle: true }).length > 0, 'the answer has both');
    assert.ok(okAns('mode', { shuffle: 'no', repeat: 'off' }).length > 0);
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.player.shuffle = true; s.player.repeat = 'all'; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.shuffle = true; })).length > 0, 'shuffle without repeat');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.repeat = 'one'; })).length > 0, 'repeat without shuffle');
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.player.shuffle = false; s.player.repeat = 'twice'; })).length > 0);
});

test('Q5 queue: paged as the lists; the answer has the items in play order, total and the playing index (-1: none)', () => {
    assert.deepStrictEqual(req('queue', {}), []);
    assert.deepStrictEqual(req('queue', { offset: 50, limit: 50 }), []);
    assert.ok(req('queue', { limit: 101 }).length > 0);
    assert.deepStrictEqual(okAns('queue', { total: 2, index: 0, offset: 0, items: [S3_TRACK, Q5_VIDEO] }), []);
    assert.deepStrictEqual(okAns('queue', { total: 0, index: -1, offset: 0, items: [] }), [], 'an empty queue');
    assert.ok(okAns('queue', { total: 2, offset: 0, items: [S3_TRACK] }).length > 0, 'index is required');
    assert.ok(okAns('queue', { index: 0, offset: 0, items: [S3_TRACK] }).length > 0, 'total is required');
    assert.ok(okAns('queue', { total: 1, index: 1, offset: 0, items: [S3_TRACK] }).length > 0, 'index past the end');
    assert.ok(okAns('queue', { total: 1, index: 0, offset: 0, items: [{ id: 5 }] }).length > 0, 'items are track objects');
    assert.ok(okAns('queue', { total: 1, index: 0, items: [S3_TRACK] }).length > 0, 'offset is required (where items start)');
});

test('Q5 jump {index} and playNext {itemId, kind}: positions and ids checked', () => {
    assert.deepStrictEqual(req('jump', { index: 0 }), []);
    assert.deepStrictEqual(req('jump', { index: 999 }), []);
    [{}, { index: -1 }, { index: 1000 }, { index: 1.5 }].forEach((p) => assert.ok(req('jump', p).length > 0, JSON.stringify(p)));
    assert.deepStrictEqual(req('playNext', { itemId: 17927864 }), [], 'kind absent: a track');
    assert.deepStrictEqual(req('playNext', { itemId: 143792065, kind: 'video' }), []);
    [{}, { itemId: 0 }, { itemId: 5, kind: 'album' }].forEach((p) => assert.ok(req('playNext', p).length > 0, JSON.stringify(p)));
    assert.deepStrictEqual(okAns('jump'), []);
    assert.deepStrictEqual(okAns('playNext', { queueLength: 15 }), []);
    assert.ok(okAns('playNext', {}).length > 0, 'playNext answers the queue\'s new length');
});

test('Q5 radio {trackId}: the answer says how long the new queue is', () => {
    assert.deepStrictEqual(req('radio', { trackId: 17927864 }), []);
    [{}, { trackId: 0 }, { trackId: 'x' }].forEach((p) => assert.ok(req('radio', p).length > 0, JSON.stringify(p)));
    assert.deepStrictEqual(okAns('radio', { queueLength: 101 }), []);
    assert.ok(okAns('radio', {}).length > 0);
    assert.deepStrictEqual(P.validateAnswer('radio', { id: 1, ok: false, error: 'not-available' }), [], 'TIDAL has no radio for it');
});

test('Q5 lyrics {trackId}: timed lines {ms, text} in order, plain text, both, or neither (no lyrics, not an error)', () => {
    assert.deepStrictEqual(req('lyrics', { trackId: 17927864 }), []);
    assert.ok(req('lyrics', {}).length > 0);
    const lines = [{ ms: 0, text: '' }, { ms: 12340, text: 'One more time' }, { ms: 12340, text: 'twice at once' }];
    assert.deepStrictEqual(okAns('lyrics', { lines: lines, plain: 'One more time', provider: 'X' }), []);
    assert.deepStrictEqual(okAns('lyrics', { lines: null, plain: 'One more time' }), [], 'plain only');
    assert.deepStrictEqual(okAns('lyrics', { lines: lines, plain: null }), [], 'timed only');
    assert.deepStrictEqual(okAns('lyrics', { lines: null, plain: null }), [], 'none');
    assert.deepStrictEqual(okAns('lyrics', { lines: null, plain: null, provider: null }), [], 'provider null');
    assert.ok(okAns('lyrics', { plain: null }).length > 0, 'lines is required (null when none)');
    assert.ok(okAns('lyrics', { lines: null }).length > 0, 'plain is required (null when none)');
    assert.ok(okAns('lyrics', { lines: [], plain: null }).length > 0, 'no lines is null, not []');
    assert.ok(okAns('lyrics', { lines: [{ ms: 5, text: 'b' }, { ms: 4, text: 'a' }], plain: null }).length > 0, 'out of order');
    assert.ok(okAns('lyrics', { lines: [{ ms: -1, text: 'a' }], plain: null }).length > 0);
    assert.ok(okAns('lyrics', { lines: [{ ms: 1.5, text: 'a' }], plain: null }).length > 0, 'whole ms');
    assert.ok(okAns('lyrics', { lines: [{ ms: 1, text: 5 }], plain: null }).length > 0);
    assert.ok(okAns('lyrics', { lines: null, plain: '' }).length > 0, 'empty plain is null');
    const many = []; for (let i = 0; i <= P.MAX_LYRICS_LINES; i++) many.push({ ms: i, text: 'x' });
    assert.ok(okAns('lyrics', { lines: many, plain: null }).length > 0, 'at most ' + P.MAX_LYRICS_LINES + ' lines');
});

test('Q5 prefs.normalize: a boolean in the prefs command, its answer, status.prefs and prefs.json; absent on an older service', () => {
    assert.deepStrictEqual(req('prefs', { normalize: true }), []);
    assert.ok(req('prefs', { normalize: 'on' }).length > 0);
    assert.deepStrictEqual(okAns('prefs', { prefs: { quality: 'HIGH', videoHeight: 720, normalize: false } }), []);
    assert.ok(okAns('prefs', { prefs: { quality: 'HIGH', normalize: 1 } }).length > 0);
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.prefs.normalize = true; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.prefs.normalize = 'yes'; })).length > 0);
    assert.deepStrictEqual(P.validateState('prefs', { version: 1, quality: 'HIGH', videoHeight: 720, normalize: true, shuffle: true, repeat: 'all' }), []);
    assert.ok(P.validateState('prefs', { version: 1, quality: 'HIGH', normalize: 'no' }).length > 0);
    assert.ok(P.validateState('prefs', { version: 1, quality: 'HIGH', repeat: 'twice' }).length > 0);
    assert.ok(P.validateState('prefs', { version: 1, quality: 'HIGH', shuffle: 0 }).length > 0);
    ['`MGU_GAIN_DB`'].forEach((w) => assert.ok(DOC.indexOf(w) >= 0, w + ' is documented'));
});

test('Q5 status.cache: absent (a service before contract 8), or {ahead: [{id, kind, bytes, complete}], keptBytes, keptLimit}', () => {
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.cache = { ahead: [{ id: 5, kind: 'track', bytes: 1000, complete: false }], keptBytes: 0, keptLimit: null }; })), []);
    assert.deepStrictEqual(P.validateAnswer('status', statusWith((s) => { s.cache = { ahead: [], keptBytes: 5, keptLimit: 2147483648 }; })), []);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.cache = { ahead: [{ id: 5 }], keptBytes: 0, keptLimit: null }; })).length > 0);
    assert.ok(P.validateAnswer('status', statusWith((s) => { s.cache = 'full'; })).length > 0);
    assert.ok(/`cache` \| contract 5, optional; filled since contract 8/.test(DOC), 'the document says since when it is filled');
});

test('Q5 compatibility: the status of a service before contract 5 is still valid, and every contract-5 field is optional in it', () => {
    assert.deepStrictEqual(P.validateAnswer('status', statusWith(() => {})), []);
    const full = statusWith((s) => { s.player.favorite = true; s.player.shuffle = false; s.player.repeat = 'off'; s.prefs.normalize = false; s.cache = { ahead: [], keptBytes: 0, keptLimit: null }; });
    assert.deepStrictEqual(P.validateAnswer('status', full), []);
});

test('Q5 the document has a request and an ok answer example of each new command, and an error example of each that can fail on TIDAL', () => {
    const ex = examples();
    ['favorite', 'radio', 'lyrics', 'playNext'].forEach((cmd) =>
        assert.ok(ex.some((e) => e.tag[0] === 'answer' && e.tag[1] === cmd && JSON.parse(e.text).ok === false), 'no error example for ' + cmd));
    assert.ok(ex.some((e) => e.tag[0] === 'answer' && e.tag[1] === 'lyrics' && JSON.parse(e.text).lines === null && JSON.parse(e.text).plain === null), 'a "no lyrics" example');
    assert.ok(ex.some((e) => e.tag[0] === 'state' && e.tag[1] === 'prefs' && JSON.parse(e.text).repeat !== undefined), 'a prefs.json with the modes');
});

test('section 3 has an example of each: a prefs.json with videoHeight, a queue.json with kinds', () => {
    const ex = examples().filter((e) => e.tag[0] === 'state');
    assert.ok(ex.some((e) => e.tag[1] === 'prefs' && JSON.parse(e.text).videoHeight !== undefined), 'no prefs example with videoHeight');
    assert.ok(ex.some((e) => e.tag[1] === 'queue' && Array.isArray(JSON.parse(e.text).kinds)), 'no queue example with kinds');
});

run();

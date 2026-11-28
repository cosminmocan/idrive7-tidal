'use strict';
/**
 * F5 (phase 5): a track's lyrics from TIDAL (native/cmocan-tidal/lib/tidal/lyrics.js). GET tracks/<id>/lyrics at
 * api.tidal.com/v1 (docs/live-check-results.md, L5): timed lines in LRC (`subtitles`), the plain words (`lyrics`), the
 * provider; a 404 is "no lyrics", not an error. The LRC parser on its own (several stamps a line, [offset:], tags,
 * blank lines, the end marker, the limits), then the module against the fake TIDAL with the hand-made answers of
 * tests/fixtures/tidal/lyrics.json. Every result follows contract 5 (`lyrics`).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');
const P = require('./fakes/protocol');
const LY = require('../native/cmocan-tidal/lib/tidal/lyrics');

const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'tidal', 'lyrics.json'), 'utf8'));
const valid = (r) => { assert.deepStrictEqual(P.validateAnswer('lyrics', Object.assign({ id: 1, ok: true }, r)), []); return r; };
function withEnv(fn) {
    return F.startTidal({ loggedIn: true }).then((env) => Promise.resolve().then(() => fn(env)).then(
        (v) => env.close().then(() => v),
        (e) => env.close().then(() => { throw e; })));
}
function rejects(p, code) {
    return p.then((v) => { throw new Error('expected ' + code + ', got ' + JSON.stringify(v)); }, (e) => { assert.strictEqual(e.code, code, e.code + ': ' + e.message); return e; });
}

/* ---------- the LRC parser ---------- */
test('LRC: one [mm:ss.xx] stamp a line -> {ms, text} in whole ms, the text trimmed', () => {
    assert.deepStrictEqual(LY.parseLrc('[00:23.73] We drive along\n[00:26.10]  the city lights  \n[01:02.00] later'),
        [{ ms: 23730, text: 'We drive along' }, { ms: 26100, text: 'the city lights' }, { ms: 62000, text: 'later' }]);
});

test('LRC: stamps as tenths, hundredths, thousandths, none, one-digit and long minutes, and mm:ss:xx', () => {
    const one = (s) => LY.parseLrc(s + ' x')[0].ms;
    assert.strictEqual(one('[00:05.5]'), 5500);
    assert.strictEqual(one('[00:05.50]'), 5500);
    assert.strictEqual(one('[00:05.505]'), 5505);
    assert.strictEqual(one('[00:05]'), 5000);
    assert.strictEqual(one('[1:03.00]'), 63000);
    assert.strictEqual(one('[123:00.00]'), 7380000);
    assert.strictEqual(one('[00:30:25]'), 30250);
});

test('LRC: several stamps on one line give that line at each time; the lines come out in time order', () => {
    assert.deepStrictEqual(LY.parseLrc('[00:40.00][00:10.00] Chorus\n[00:20.00] Verse'),
        [{ ms: 10000, text: 'Chorus' }, { ms: 20000, text: 'Verse' }, { ms: 40000, text: 'Chorus' }]);
});

test('LRC: [offset:+n] shows every line n ms sooner (-n later), never before 0; other tags ([ar:], [ti:]) are not lines', () => {
    assert.deepStrictEqual(LY.parseLrc('[ar:Somebody]\n[ti:Song]\n[offset:+500]\n[00:10.00] a\n[00:00.20] b'), [{ ms: 0, text: 'b' }, { ms: 9500, text: 'a' }]);
    assert.deepStrictEqual(LY.parseLrc('[00:10.00] a\n[offset:-250]'), [{ ms: 10250, text: 'a' }], 'the tag counts wherever it is');
    assert.deepStrictEqual(LY.parseLrc('[offset:zz]\n[00:10.00] a'), [{ ms: 10000, text: 'a' }], 'an offset that is no number: none');
});

test('LRC: blank lines and lines without a stamp are skipped; a stamp with no words is a pause (text ""), a second pause in a row is dropped', () => {
    assert.deepStrictEqual(LY.parseLrc('\n   \nno stamp\n[xx:yy] not a stamp\n[00:01.00] a\r\n[00:02.00]\n[00:02.50]   \n[00:03.00] b\n'),
        [{ ms: 1000, text: 'a' }, { ms: 2000, text: '' }, { ms: 3000, text: 'b' }]);
});

test('LRC: the end marker (an empty last line at the song\'s end) is kept as a pause: the last words end there', () => {
    const l = LY.parseLrc(FIX.timed.subtitles);
    assert.deepStrictEqual(l[l.length - 1], { ms: 318200, text: '' });
    assert.strictEqual(l.length, 6);
});

test('LRC: word stamps inside a line (<mm:ss.xx>, enhanced LRC) are taken out of the text', () => {
    assert.deepStrictEqual(LY.parseLrc('[01:02.123] Late <01:02.50>word <01:03.00> timed'), [{ ms: 62123, text: 'Late word timed' }]);
});

test('LRC: nothing usable (null, a number, "", only tags, only pauses) is null', () => {
    [null, undefined, 42, {}, '', '   ', '[ar:x]\n[ti:y]', '[00:01.00]\n[00:05.00]  ', 'no stamps\nat all'].forEach((v) =>
        assert.strictEqual(LY.parseLrc(v), null, JSON.stringify(v)));
});

test('LRC: at most 1000 lines of at most 500 characters (contract 5)', () => {
    const many = [];
    for (let i = 0; i < 1300; i++) many.push('[' + String(Math.floor(i / 60)).padStart(2, '0') + ':' + String(i % 60).padStart(2, '0') + '.00] line ' + i);
    const l = LY.parseLrc(many.join('\n'));
    assert.strictEqual(l.length, P.MAX_LYRICS_LINES);
    assert.deepStrictEqual(l[999], { ms: 999000, text: 'line 999' });
    const long = LY.parseLrc('[00:01.00] ' + 'x'.repeat(2000))[0].text;
    assert.strictEqual(long.length, P.MAX_LYRICS_TEXT);
});

/* ---------- TIDAL's answer -> the contract's shape ---------- */
test('fromTidal: the timed fixture -> lines from subtitles, plain from lyrics, the provider', () => {
    const r = valid(LY.fromTidal(FIX.timed));
    assert.deepStrictEqual(r.lines.slice(0, 3), [{ ms: 23730, text: 'We drive along the open road' }, { ms: 26100, text: 'the city lights behind us now' },
        { ms: 29400, text: 'One more time, the night is ours' }]);
    assert.strictEqual(r.plain, FIX.timed.lyrics);
    assert.strictEqual(r.provider, 'MUSIXMATCH');
});

test('fromTidal: plain only (subtitles ""): lines null; the plain text with \\n between lines, its end trimmed', () => {
    const r = valid(LY.fromTidal(FIX.plainOnly));
    assert.strictEqual(r.lines, null);
    assert.strictEqual(r.plain, 'First verse, first line\nfirst verse, second line\n\nSecond verse, first line');
});

test('fromTidal: the edge fixture: tags, an offset, two stamps a line, a pause, the plain text only blanks (null)', () => {
    const r = valid(LY.fromTidal(FIX.edge));
    assert.deepStrictEqual(r.lines, [{ ms: 0, text: 'Too early after the offset' }, { ms: 5000, text: 'Intro' }, { ms: 9500, text: 'Chorus line' },
        { ms: 19500, text: '' }, { ms: 29500, text: 'Bridge' }, { ms: 39500, text: 'Chorus line' }, { ms: 61623, text: 'Late word timed' }]);
    assert.strictEqual(r.plain, null);
    assert.strictEqual(r.provider, 'SomeProvider');
});

test('fromTidal: anything else (rule R2) is no lyrics, never a throw; the plain text is cut at 50 000 characters', () => {
    [null, 'text', 5, [], {}, { lyrics: 7, subtitles: ['x'], lyricsProvider: 3 }].forEach((v) =>
        assert.deepStrictEqual(valid(LY.fromTidal(v)), { lines: null, plain: null, provider: null }, JSON.stringify(v)));
    assert.strictEqual(LY.fromTidal({ lyrics: 'y'.repeat(60000) }).plain.length, P.MAX_LYRICS_PLAIN);
});

/* ---------- against the fake TIDAL ---------- */
test('lyrics(trackId): GET tracks/<id>/lyrics at the API with the country code; the contract\'s answer', () => withEnv((env) => {
    env.fake.lyrics[17927864] = FIX.timed;
    return env.tidal.lyrics(17927864).then((r) => {
        valid(r);
        assert.strictEqual(r.lines.length, 6);
        assert.strictEqual(r.provider, 'MUSIXMATCH');
        const c = env.fake.requests('/api/v1/tracks/17927864/lyrics');
        assert.strictEqual(c.length, 1);
        assert.deepStrictEqual(c[0].query, { countryCode: 'RO' });
    });
}));

test('lyrics(trackId): TIDAL\'s 404 is no lyrics ({lines: null, plain: null}), an answer and not an error', () => withEnv((env) =>
    env.tidal.lyrics(58990486).then((r) => {
        assert.deepStrictEqual(valid(r), { lines: null, plain: null, provider: null });
        assert.strictEqual(env.fake.requests('/api/v1/tracks/58990486/lyrics').length, 1);
    })));

test('lyrics(trackId): other failures stay errors with their code (500: tidal-error, 429: rate-limited); a bad id is bad-request without a request', () => withEnv((env) => {
    env.fake.lyrics[1] = { status: 500, body: 'oops' };
    env.fake.lyrics[2] = { status: 429, body: '', headers: { 'retry-after': '7' } };
    return rejects(env.tidal.lyrics(1), 'tidal-error')
        .then(() => rejects(env.tidal.lyrics(2), 'rate-limited'))
        .then(() => Promise.all([0, -3, 1.5, '17927864', null].map((v) => rejects(env.make().lyrics(v), 'bad-request'))))
        .then(() => assert.strictEqual(env.fake.requests('/api/v1/tracks/0/lyrics').length, 0));
}));

test('lyrics(trackId): an expired access token is refreshed once, as for every GET', () => withEnv((env) => {
    env.fake.lyrics[17927864] = FIX.plainOnly;
    env.fake.expireAccessTokens();
    return env.tidal.lyrics(17927864).then((r) => {
        assert.strictEqual(r.lines, null);
        assert.ok(r.plain.indexOf('Second verse') > 0);
        assert.strictEqual(env.fake.counts.refresh, 1);
    });
}));

test('the fixture holds no account field, token or address', () => {
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'tidal', 'lyrics.json'), 'utf8');
    assert.ok(!/@[a-z0-9-]+\.[a-z]/i.test(text), 'no email');
    assert.ok(!/"(username|email|userId|accessToken|refreshToken|access_token|refresh_token)"/.test(text), 'no account fields');
    assert.ok(!/https?:\/\//.test(text), 'no address');
});

run();

'use strict';
/**
 * F5 (phase 5): the service's `lyrics {trackId}` command (docs/PROTOCOL.md, contract 5; native/cmocan-tidal/lyrics.js)
 * against the fake TIDAL module: the contract's answer (timed, plain, none), its checks, and a small cache by track
 * (an answer, also "none", is asked of TIDAL once; a few tracks are kept; errors are not kept).
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService } = require('./fakes/service_harness');
const LC = require('../native/cmocan-tidal/lyrics');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const SESSION = JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresAt: 1795000000000, userId: 1, countryCode: 'RO' });
const TIMED = { provider: 'MUSIXMATCH', plain: 'We drive along\nthe city lights', lines: [{ ms: 23730, text: 'We drive along' }, { ms: 26100, text: 'the city lights' }, { ms: 318200, text: '' }] };
const PLAIN = { provider: 'MUSIXMATCH', plain: 'First line\nSecond line', lines: null };
const lyricsCfg = () => ({ 17927864: TIMED, 17927865: PLAIN, 666: { error: 'tidal-error' } });
const loggedIn = (extra) => Object.assign({ files: { 'session.json': SESSION }, tidal: { lyrics: lyricsCfg() } }, extra || {});
const asked = (h, id) => h.cfg.calls.filter((c) => c.method === 'lyrics' && (id === undefined || c.args[0] === id)).length;
const valid = (a) => { assert.deepStrictEqual(P.validateAnswer('lyrics', a), [], JSON.stringify(a)); return a; };
async function withService(opts, fn) {
    const h = await startService(opts);
    try { await fn(h); } finally { await h.close(); }
}

test('lyrics: timed lines, plain text and the provider as TIDAL has them; a valid contract-5 answer', () => withService(loggedIn(), async (h) => {
    const a = valid(await h.req({ cmd: 'lyrics', trackId: 17927864 }));
    assert.deepStrictEqual([a.ok, a.lines, a.plain, a.provider], [true, TIMED.lines, TIMED.plain, 'MUSIXMATCH']);
    const p = valid(await h.req({ cmd: 'lyrics', trackId: 17927865 }));
    assert.deepStrictEqual([p.lines, p.plain], [null, PLAIN.plain]);
}));

test('lyrics: a track without lyrics answers ok with lines and plain null (not an error, not not-found)', () => withService(loggedIn(), async (h) => {
    const a = valid(await h.req({ cmd: 'lyrics', trackId: 58990486 }));
    assert.deepStrictEqual([a.ok, a.lines, a.plain, a.error], [true, null, null, undefined]);
}));

test('lyrics: a request without a whole trackId of at least 1 is bad-request, and TIDAL is not asked', () => withService(loggedIn(), async (h) => {
    for (const r of [{}, { trackId: 0 }, { trackId: -5 }, { trackId: 1.5 }, { trackId: '17927864' }, { trackId: null }]) {
        const a = await h.req(Object.assign({ cmd: 'lyrics' }, r));
        assert.deepStrictEqual([a.ok, a.error], [false, 'bad-request'], JSON.stringify(r));
    }
    assert.strictEqual(asked(h), 0);
}));

test('lyrics: logged out is not-logged-in', () => withService({ tidal: { lyrics: lyricsCfg() } }, async (h) => {
    const a = await h.req({ cmd: 'lyrics', trackId: 17927864 });
    assert.deepStrictEqual([a.ok, a.error], [false, 'not-logged-in']);
}));

test('cache: the same track again is not asked of TIDAL again (also "no lyrics"); two at once share one request', () => withService(loggedIn({ tidal: { lyrics: lyricsCfg(), lyricsDelayMs: 100 } }), async (h) => {
    const two = await h.ask([{ id: 1, cmd: 'lyrics', trackId: 17927864 }, { id: 2, cmd: 'lyrics', trackId: 17927864 }]);
    assert.deepStrictEqual(two.map((a) => a.lines && a.lines.length), [3, 3]);
    assert.strictEqual(asked(h, 17927864), 1, 'two at once: one request');
    assert.deepStrictEqual((await h.req({ cmd: 'lyrics', trackId: 17927864 })).lines, TIMED.lines);
    assert.strictEqual(asked(h, 17927864), 1, 'again: from the cache');
    await h.req({ cmd: 'lyrics', trackId: 4242 });
    const none = await h.req({ cmd: 'lyrics', trackId: 4242 });
    assert.deepStrictEqual([none.ok, none.lines, none.plain], [true, null, null]);
    assert.strictEqual(asked(h, 4242), 1, '"no lyrics" is kept too');
}));

test('cache: a few tracks are kept (CACHE_SIZE, the least recently asked goes first)', () => withService(loggedIn(), async (h) => {
    assert.ok(LC.CACHE_SIZE >= 4 && LC.CACHE_SIZE <= 20, 'a few: ' + LC.CACHE_SIZE);
    await h.req({ cmd: 'lyrics', trackId: 17927864 });
    for (let i = 1; i < LC.CACHE_SIZE; i++) await h.req({ cmd: 'lyrics', trackId: 1000 + i });
    await h.req({ cmd: 'lyrics', trackId: 17927864 });                  // asked again: the newest now
    await h.req({ cmd: 'lyrics', trackId: 2000 });                      // one more: 1001 goes, not 17927864
    await h.req({ cmd: 'lyrics', trackId: 17927864 });
    assert.strictEqual(asked(h, 17927864), 1, 'kept');
    await h.req({ cmd: 'lyrics', trackId: 1001 });
    assert.strictEqual(asked(h, 1001), 2, 'the oldest went');
}));

test('errors pass with their code and are not kept: offline, then online again asks TIDAL; a TIDAL error is tidal-error', () => withService(loggedIn(), async (h) => {
    h.online(false);
    const off = await h.req({ cmd: 'lyrics', trackId: 17927864 });
    assert.deepStrictEqual([off.ok, off.error], [false, 'offline']);
    assert.deepStrictEqual(P.validateAnswer('lyrics', off), []);
    h.online(true);
    const on = await h.req({ cmd: 'lyrics', trackId: 17927864 });
    assert.deepStrictEqual([on.ok, on.lines.length], [true, 3]);
    assert.strictEqual(asked(h, 17927864), 2);
    const bad = await h.req({ cmd: 'lyrics', trackId: 666 });
    assert.deepStrictEqual([bad.ok, bad.error], [false, 'tidal-error']);
    await h.req({ cmd: 'lyrics', trackId: 666 });
    assert.strictEqual(asked(h, 666), 2, 'an error is asked again');
}));

test('a kept answer is given without the internet too', () => withService(loggedIn(), async (h) => {
    await h.req({ cmd: 'lyrics', trackId: 17927865 });
    h.online(false);
    const a = valid(await h.req({ cmd: 'lyrics', trackId: 17927865 }));
    assert.strictEqual(a.plain, PLAIN.plain);
}));

test('a TIDAL module answer out of shape (rule R2) is cleaned to the contract, never sent as it came', () => withService(loggedIn({ tidal: { lyrics: {
    5: { lines: [{ ms: 2000, text: 'b' }, { ms: 1000, text: 'a' }, { ms: 'x', text: 'c' }, null], plain: '', provider: 7 },
    6: { lines: [], plain: 42 },
} } }), async (h) => {
    const a = valid(await h.req({ cmd: 'lyrics', trackId: 5 }));
    assert.deepStrictEqual([a.lines, a.plain, a.provider], [[{ ms: 1000, text: 'a' }, { ms: 2000, text: 'b' }], null, null]);
    const b = valid(await h.req({ cmd: 'lyrics', trackId: 6 }));
    assert.deepStrictEqual([b.lines, b.plain], [null, null]);
}));

run();

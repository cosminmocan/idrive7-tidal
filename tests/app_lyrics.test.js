'use strict';
/**
 * F5 (phase 5): the lyrics view on now playing (apps/cmocan_tidal/lyricsview.js; docs/ui-mock/np-lyrics.png). Timed
 * lines scroll with the playing position, the current one large and white in the middle, its neighbours dim; a tap
 * on a line seeks there (through the seek path); plain lyrics scroll by the controller and the finger; "No lyrics for
 * this track", a short "Loading lyrics", the provider's credit. Opening the view asks the service (contract 5,
 * `lyrics`), another track reloads; a video has no lyrics. Calm while driving: nothing blinks, one glide per line.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const P = require('./fakes/protocol');
const { defaultState, createFakeService, TRACK, VIDEO, LYRICS_PLAIN_ID } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const B = require('../apps/cmocan_tidal/npbuttons');
const LV = require('../apps/cmocan_tidal/lyricsview');
const { createApp } = require('../apps/cmocan_tidal/tidal');
const decodeJpeg = require('../apps/cmocan_tidal/jpeg');

const theme = themes.theme('m_tricolour');
const PAL = S.palette(theme);
const LINES = [{ ms: 0, text: '' }, { ms: 23730, text: 'One more time' }, { ms: 26100, text: 'We are gonna celebrate' },
    { ms: 29400, text: 'Oh yeah, all right' }, { ms: 32800, text: 'Don\'t stop dancing' }, { ms: 36000, text: 'Celebrate and dance so free' },
    { ms: 40100, text: 'Music\'s got me feeling so free' }, { ms: 300000, text: '' }];
const TIMED = { trackId: TRACK.id, status: 'ready', lines: LINES, plain: 'One more time', provider: 'MUSIXMATCH', top: 0 };
const PLAIN_TEXT = [];
for (let i = 1; i <= 30; i++) PLAIN_TEXT.push(i % 5 === 0 ? '' : 'Plain line number ' + i);
const PLAIN = { trackId: TRACK.id, status: 'ready', lines: null, plain: PLAIN_TEXT.join('\n'), provider: null, top: 0 };

function playing(extra, item) {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    st.player = Object.assign({ state: 'playing', track: item || TRACK, position: 42.5, duration: 320, queueIndex: 0, queueLength: 14, quality: 'HIGH', error: null, skipped: [] }, extra || {});
    return M.reduce(M.reduce(M.initial(), { type: 'status', state: st }), { type: 'open-now-playing' });
}
const ev = (s, e) => M.reduce(s, e);
const open = (s) => ev(s || playing(), { type: 'np-view', view: 'lyrics' });
function drawn(s, ui) { const cv = spyCanvas(); const info = S.draw(cv, theme, s, Object.assign({ now: 0, position: 42.5, duration: 320 }, ui || {})); return { cv: cv, info: info }; }
/** what the view drew inside its box under its heading */
function words(d) { const b = d.info.npView.box; return d.cv.texts.filter((t) => t.y > b.y + 50 && t.y < b.y + b.h && t.x >= b.x - 1 && t.x < b.x + b.w - 260); }
function lit(d) { return words(d).filter((t) => t.color === PAL.text && t.size >= 34); }
const lyricHits = (d) => d.info.hits.filter((h) => /^lyric:/.test(h.key || ''));

/* ---------- which line is the current one ---------- */
test('current line: the last line at or before the position; -1 before the first; the last one after the end', () => {
    assert.strictEqual(LV.current(LINES, 0), 0, 'the pause at 0');
    assert.strictEqual(LV.current(LINES, 23729), 0);
    assert.strictEqual(LV.current(LINES, 23730), 1, 'exactly on its time');
    assert.strictEqual(LV.current(LINES, 27000), 2);
    assert.strictEqual(LV.current(LINES, 299999), 6);
    assert.strictEqual(LV.current(LINES, 999999), 7, 'the end marker');
    assert.strictEqual(LV.current(LINES.slice(1), 1000), -1, 'before the first words');
    assert.strictEqual(LV.current(null, 1000), -1);
    assert.strictEqual(LV.current([], 1000), -1);
});

test('place: settled on the current line; from the line before it glides there in GLIDE_MS, eased out (past half way at half the time), never beyond', () => {
    assert.ok(LV.GLIDE_MS >= 300 && LV.GLIDE_MS <= 700, 'one calm glide: ' + LV.GLIDE_MS);
    assert.strictEqual(LV.place(LINES, 28000), 2);
    assert.strictEqual(LV.place(LINES, 26100), 1, 'the moment line 2 starts: still at line 1');
    const half = LV.place(LINES, 26100 + LV.GLIDE_MS / 2);
    assert.ok(half > 1.5 && half < 2, 'eased: ' + half);
    assert.strictEqual(LV.place(LINES, 26100 + LV.GLIDE_MS), 2);
    let last = 1;
    for (let t = 26100; t <= 26100 + LV.GLIDE_MS; t += 20) { const f = LV.place(LINES, t); assert.ok(f >= last && f <= 2, 'never back, never past: ' + f); last = f; }
    assert.strictEqual(LV.place(LINES.slice(1), 1000), 0, 'before the first words: the first line in the middle');
});

/* ---------- timed lines on now playing ---------- */
test('drawn, timed: at 0:27 "We are gonna celebrate" is the one lit line, large and white in the middle; the lines around it dim and smaller', () => {
    const d = drawn(open(), { position: 27, lyrics: TIMED });
    const l = lit(d);
    assert.deepStrictEqual(l.map((t) => t.s), ['We are gonna celebrate']);
    const b = d.info.npView.box, mid = b.y + b.h / 2;
    assert.ok(Math.abs(l[0].y - mid) < 60, 'in the middle: ' + l[0].y + ' (box ' + b.y + '..' + (b.y + b.h) + ')');
    const before = words(d).filter((t) => t.s === 'One more time')[0], after = words(d).filter((t) => t.s === 'Oh yeah, all right')[0];
    assert.ok(before && before.y < l[0].y && before.size < l[0].size && before.color !== PAL.text, 'the line before: above, smaller, dim');
    assert.ok(after && after.y > l[0].y && after.size < l[0].size && after.color !== PAL.text, 'the line after: below, smaller, dim');
    assert.ok(l[0].size >= 34 && after.size >= 24, 'readable at a glance: ' + l[0].size + ' / ' + after.size);
});

test('drawn, timed: the right line is lit at each position (on a pause or before the words: none; after the last words: none, the end marker)', () => {
    const at = (sec) => lit(drawn(open(), { position: sec, lyrics: TIMED })).map((t) => t.s);
    assert.deepStrictEqual(at(10), [], 'the pause before the words');
    assert.deepStrictEqual(at(23.73), ['One more time']);
    assert.deepStrictEqual(at(30), ['Oh yeah, all right']);
    assert.deepStrictEqual(at(41), ['Music\'s got me feeling so free']);
    assert.deepStrictEqual(at(310), [], 'after the end marker');
    assert.deepStrictEqual(lit(drawn(open(), { position: 5, lyrics: Object.assign({}, TIMED, { lines: LINES.slice(1) }) })).map((t) => t.s), [], 'before the first line');
});

test('drawn, timed: a pause shows as a quiet mark; at most five lines are drawn, all inside the box, none over the button row', () => {
    const d = drawn(open(), { position: 10, lyrics: TIMED });
    assert.ok(words(d).some((t) => /·/.test(t.s) && t.color !== PAL.text), 'the pause: a dim mark');
    const d2 = drawn(open(), { position: 33, lyrics: TIMED }), b = d2.info.npView.box;
    const shown = words(d2).filter((t) => t.y > b.y + 50 && t.y < b.y + b.h);
    assert.ok(shown.length >= 3 && shown.length <= 6, shown.map((t) => t.s).join(' | '));
    d2.cv.texts.forEach((t) => assert.ok(t.y < B.ROW.y || t.y > B.ROW.y + 40 || t.x < b.x || /^(Favourite|Shuffle|Repeat|Radio|Lyrics|Queue)/.test(t.s), 'over the row: ' + t.s));
});

test('drawn: the provider\'s credit ("Lyrics: Musixmatch") at the right, none when TIDAL names none; the heading names the track', () => {
    const d = drawn(open(), { position: 27, lyrics: TIMED });
    assert.ok(d.cv.has('Lyrics: Musixmatch'), d.cv.all());
    assert.ok(d.cv.has('One More Time'), 'the track in the heading');
    assert.ok(!drawn(open(), { position: 27, lyrics: Object.assign({}, TIMED, { provider: null }) }).cv.has(/^Lyrics:/));
    assert.strictEqual(LV.credit('MUSIXMATCH'), 'Lyrics: Musixmatch');
    assert.strictEqual(LV.credit('LyricFind'), 'Lyrics: LyricFind');
    assert.strictEqual(LV.credit(null), '');
});

/* ---------- a tap on a line seeks there ---------- */
test('tap: each line shown is a target (as wide as the box, a line high) whose act is seek-to its time; a finger on it gives that act', () => {
    const s = open(), d = drawn(s, { position: 27, lyrics: TIMED, act() {} });
    const hits = lyricHits(d);
    assert.ok(hits.length >= 3, 'targets: ' + hits.length);
    hits.forEach((h) => { assert.ok(h.h >= 40 && h.w >= 600, JSON.stringify(h)); assert.strictEqual(h.act.type, 'seek-to'); });
    const t = hits.filter((h) => h.act.position === 29.4)[0];
    assert.ok(t, 'the line "Oh yeah, all right" at 29.4 s');
    assert.deepStrictEqual(N.input(s, d.info, { tap: { x: t.x + 50, y: t.y + t.h / 2 } }), [{ type: 'seek-to', position: 29.4 }]);
    assert.ok(d.cv.targets.some((x) => /^lyric:/.test(x.key)), 'the kit\'s targets too (where it runs the screen)');
    assert.deepStrictEqual(lyricHits(drawn(s, { position: 27, lyrics: PLAIN })), [], 'plain lyrics have no times: no targets');
});

/* ---------- plain lyrics ---------- */
test('drawn, plain: the words row by row from the top in one size, blank lines kept; info tells the rows, how many show, and where', () => {
    const d = drawn(open(), { position: 27, lyrics: PLAIN });
    const w = words(d);
    assert.strictEqual(w[0].s, 'Plain line number 1');
    assert.ok(w.every((t) => t.size === w[0].size && t.size >= 24), 'one size');
    assert.deepStrictEqual(lit(d), [], 'nothing lit');
    const sc = d.info.npView.scroll;
    assert.ok(sc && sc.rows === 30 && sc.vis >= 4 && sc.vis <= 7 && sc.top === 0, JSON.stringify(sc));
    assert.ok(sc.h > 150 && sc.pitch >= 36, 'the words\' area: ' + JSON.stringify(sc));
    // scrolled: the rows from there
    const d2 = drawn(open(), { position: 27, lyrics: Object.assign({}, PLAIN, { top: 10 }) });
    assert.strictEqual(words(d2)[0].s, 'Plain line number 11');
    assert.strictEqual(drawn(open(), { lyrics: Object.assign({}, PLAIN, { top: 99 }) }).info.npView.scroll.top, 30 - sc.vis, 'never past the end');
});

test('drawn, plain: a line too long for the box is wrapped, not cut', () => {
    const long = 'This is a very long line of plain lyrics that cannot possibly fit on one row of the view at this size';
    const d = drawn(open(), { lyrics: Object.assign({}, PLAIN, { plain: long + '\nnext' }) });
    const w = words(d).map((t) => t.s);
    assert.ok(w.length >= 3 && w.join(' ').indexOf(long) === 0 && w.indexOf('next') > 0, w.join(' | '));
    assert.ok(!w.some((x) => /\.\.\.$/.test(x)), 'no "..."');
});

/* wave A: the kit's fonts are ASCII; lyrics go through text.js as titles do (made-up lines, written precomposed and
 * decomposed: s + U+0326 for ș, a + U+0306 for ă, u + U+0308 for ü) */
const RO = 'Știu că mâine ținem drumul spre țărm, în zori';
const RO_NFD = 'Știu că mâine ținem drumul spre țărm, în zori';
const DE_NFD = 'Über die Brücke fährt ein müder Bär';
test('letters: a Romanian line (precomposed or decomposed) and German umlauts are drawn with their letters, both forms alike, never "?" (timed, lit and not, and plain)', () => {
    const RO_DRAWN = 'Știu că mâine ținem drumul spre țărm, în zori', DE_DRAWN = 'Über die Brücke fährt ein müder Bär';
    const lines = [{ ms: 0, text: '' }, { ms: 20000, text: RO }, { ms: 25000, text: RO_NFD }, { ms: 30000, text: DE_NFD }, { ms: 300000, text: '' }];
    const timed = Object.assign({}, TIMED, { lines: lines });
    [21, 26, 31].forEach((sec) => {
        const d = drawn(open(), { position: sec, lyrics: timed });
        const all = words(d).map((t) => t.s);
        assert.ok(!all.some((x) => x.indexOf('?') >= 0), 'no "?" at ' + sec + ' s: ' + all.join(' | '));
        assert.deepStrictEqual(lit(d).map((t) => t.s), [sec === 31 ? DE_DRAWN : RO_DRAWN], 'the lit line at ' + sec + ' s');
    });
    const d = drawn(open(), { lyrics: Object.assign({}, PLAIN, { plain: RO + '\n' + RO_NFD + '\n' + DE_NFD }) });
    const w = words(d).map((t) => t.s);
    assert.deepStrictEqual(w.slice(0, 3), [RO_DRAWN, RO_DRAWN, DE_DRAWN], w.join(' | '));
});

test('controller: up from the button row with plain lyrics the controller is on the words; the knob scrolls them (lyrics-scroll), never a seek', () => {
    let s = ev(open(), { type: 'focus', area: 'buttons', btn: 4 });
    let d = drawn(s, { lyrics: PLAIN });
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'N' }), [{ type: 'focus', area: 'progress' }]);
    s = ev(s, { type: 'focus', area: 'progress' });
    d = drawn(s, { lyrics: PLAIN });
    assert.ok(d.info.focus && d.info.focus.key === 'np-lyrics', 'the one highlight on the words: ' + JSON.stringify(d.info.focus));
    assert.deepStrictEqual(N.input(s, d.info, { knob: 2 }), [{ type: 'lyrics-scroll', steps: 2 }]);
    assert.deepStrictEqual(N.input(s, d.info, { knob: -1 }), [{ type: 'lyrics-scroll', steps: -1 }]);
    assert.deepStrictEqual(N.input(s, d.info, { tilt: 'S' }), [{ type: 'focus', area: 'buttons' }], 'down: back to the row');
    // timed lyrics: the line under them is the progress line; the knob winds 10 s a step as there
    const t = drawn(s, { position: 27, lyrics: TIMED });
    assert.deepStrictEqual(N.input(s, t.info, { knob: 1 }), [{ type: 'seek-step', steps: 1 }]);
    assert.ok(t.info.focus && t.info.focus.key === 'progress', 'the highlight on the line under the lyrics');
});

test('controller.scroll: rows a step, kept inside the words (top 0 .. rows - vis); nothing for timed lyrics', () => {
    const g = { view: 'lyrics', scroll: { rows: 30, vis: 6, top: 0, x: 0, y: 130, w: 1000, h: 230, pitch: 40 } };
    let changed = 0;
    const lc = LV.createLyrics({ ask: () => Promise.resolve({ ok: true, lines: null, plain: 'x' }), changed: () => { changed++; }, where: () => g });
    lc._set(PLAIN);
    lc.scroll(2);
    assert.strictEqual(lc.view().top, 2 * LV.SCROLL_ROWS);
    lc.scroll(100);
    assert.strictEqual(lc.view().top, 24, 'the end');
    lc.scroll(-100);
    assert.strictEqual(lc.view().top, 0, 'the start');
    assert.ok(changed >= 2);
    g.scroll = null;
    lc._set(TIMED);
    lc.scroll(3);
    assert.strictEqual(lc.view().top, 0);
});

test('controller.touch: a finger on the plain words drags them by its distance (a row per pitch), kept inside; a down elsewhere, or on timed lyrics, is not taken', () => {
    const g = { view: 'lyrics', scroll: { rows: 30, vis: 6, top: 0, x: 520, y: 130, w: 1000, h: 230, pitch: 40 } };
    const lc = LV.createLyrics({ ask: () => Promise.resolve({}), changed() {}, where: () => g });
    lc._set(PLAIN);
    assert.strictEqual(lc.touch(1, 100, 200), false, 'the cover is not the words');
    assert.strictEqual(lc.touch(1, 700, 300), true);
    lc.touch(2, 700, 220);
    assert.strictEqual(lc.view().top, 2, '80 px up: two rows on');
    lc.touch(2, 700, 240);
    assert.strictEqual(lc.view().top, 1.5, 'it follows the finger');
    lc.touch(3, 700, 240);
    assert.strictEqual(lc.view().top, 2, 'lifted: on a row');
    lc.touch(1, 700, 300); lc.touch(2, 700, 900); lc.touch(3, 700, 900);
    assert.strictEqual(lc.view().top, 0, 'not before the start');
    g.scroll = null;
    assert.strictEqual(lc.touch(1, 700, 300), false, 'timed lyrics: taps go to the lines');
});

/* ---------- the states ---------- */
test('states: "Loading lyrics" while asked (or the answer is another track\'s), "No lyrics for this track" when both are null, a quiet line on an error', () => {
    assert.ok(drawn(open(), { lyrics: { trackId: TRACK.id, status: 'loading' } }).cv.has('Loading lyrics'));
    assert.ok(drawn(open(), { lyrics: Object.assign({}, TIMED, { trackId: 1 }) }).cv.has('Loading lyrics'), 'another track\'s answer is not shown');
    assert.ok(drawn(open(), { lyrics: null }).cv.has('Loading lyrics'));
    const none = drawn(open(), { lyrics: { trackId: TRACK.id, status: 'ready', lines: null, plain: null, provider: null } });
    assert.ok(none.cv.has('No lyrics for this track'));
    assert.deepStrictEqual(lyricHits(none), []);
    const failed = drawn(open(), { lyrics: { trackId: TRACK.id, status: 'failed' } });
    assert.ok(failed.cv.has('Lyrics could not be loaded'), failed.cv.all());
    [none, failed].forEach((d) => assert.ok(!d.cv.texts.some((t) => t.color === PAL.warn && t.y > 130 && t.y < B.ROW.y), 'no warning colour: nothing alarming'));
});

test('video: the Lyrics button is not enabled for a video; with the view open (a video came on) it closes it; the view says a video has none', () => {
    const v = playing({}, VIDEO);
    const btn = (s) => B.buttons(s).filter((b) => b.id === 'lyrics')[0];
    assert.strictEqual(btn(v).enabled, false);
    assert.deepStrictEqual(B.press(v, 'lyrics'), []);
    const vo = ev(v, { type: 'np-view', view: 'lyrics' });
    assert.strictEqual(btn(vo).enabled, true, 'it can close the view');
    assert.deepStrictEqual(B.press(vo, 'lyrics'), [{ type: 'np-view', view: null }]);
    const d = drawn(vo, { lyrics: TIMED });
    assert.ok(d.cv.has('No lyrics for a video'), d.cv.all());
    assert.deepStrictEqual(lyricHits(d), []);
});

/* ---------- loading: the controller asks the service ---------- */
function asker() {
    const calls = [], pend = [];
    const ask = (cmd, p) => { calls.push({ cmd: cmd, params: p }); return new Promise((r) => pend.push(r)); };
    return { calls: calls, ask: ask, answer: (a) => pend.shift()(a) };
}
const tick = () => new Promise((r) => setImmediate(r));
test('loading: opening the view asks lyrics {trackId} once; loading until it answers; closed or another screen: nothing asked', async () => {
    const a = asker();
    const lc = LV.createLyrics({ ask: a.ask, changed() {}, where: () => null });
    lc.update(playing());
    assert.strictEqual(a.calls.length, 0, 'the view is closed');
    lc.update(open());
    lc.update(open());
    assert.deepStrictEqual(a.calls, [{ cmd: 'lyrics', params: { trackId: TRACK.id } }]);
    assert.deepStrictEqual(P.validateRequest(Object.assign({ id: 1, cmd: 'lyrics' }, a.calls[0].params)), []);
    assert.strictEqual(lc.view().status, 'loading');
    a.answer({ id: 1, ok: true, lines: LINES, plain: 'x', provider: 'MUSIXMATCH' });
    await tick();
    assert.deepStrictEqual([lc.view().status, lc.view().trackId, lc.view().lines.length, lc.view().provider], ['ready', TRACK.id, LINES.length, 'MUSIXMATCH']);
});

test('loading: another track while the view is open asks for it; the same track again (closed and opened) is not asked again; a late answer for the old track is dropped', async () => {
    const a = asker();
    const lc = LV.createLyrics({ ask: a.ask, changed() {}, where: () => null });
    lc.update(open());
    const other = open(playing({}, Object.assign({}, TRACK, { id: LYRICS_PLAIN_ID, title: 'Aerodynamic' })));
    lc.update(other);
    assert.deepStrictEqual(a.calls.map((c) => c.params.trackId), [TRACK.id, LYRICS_PLAIN_ID]);
    a.answer({ ok: true, lines: LINES, plain: null });                     // the first track's, late
    await tick();
    assert.deepStrictEqual([lc.view().trackId, lc.view().status], [LYRICS_PLAIN_ID, 'loading']);
    a.answer({ ok: true, lines: null, plain: 'Line one\nLine two' });
    await tick();
    assert.deepStrictEqual([lc.view().status, lc.view().plain], ['ready', 'Line one\nLine two']);
    lc.update(ev(other, { type: 'np-view', view: null }));
    lc.update(other);
    assert.strictEqual(a.calls.length, 2, 'kept');
});

test('loading: an error shows "could not be loaded" and is asked again when the view is opened again (not at every status)', async () => {
    const a = asker();
    const lc = LV.createLyrics({ ask: a.ask, changed() {}, where: () => null });
    lc.update(open());
    a.answer({ ok: false, error: 'offline' });
    await tick();
    assert.strictEqual(lc.view().status, 'failed');
    lc.update(open()); lc.update(open());
    assert.strictEqual(a.calls.length, 1, 'not again while it stays open');
    lc.update(playing());
    lc.update(open());
    assert.strictEqual(a.calls.length, 2, 'opened again: asked again');
});

test('loading: a video, nothing playing, or an old service (bad-request): nothing breaks; answers out of shape are cleaned (rule R1)', async () => {
    const a = asker();
    const lc = LV.createLyrics({ ask: a.ask, changed() {}, where: () => null });
    lc.update(open(playing({}, VIDEO)));
    assert.strictEqual(a.calls.length, 0, 'no lyrics asked for a video');
    const garbage = [undefined, null, 'x', 42, { ok: true }, { ok: true, lines: 'no', plain: 5 }, { ok: true, lines: [{ ms: 'a', text: 1 }, null, { ms: 2000, text: 'b' }, { ms: 1000, text: 'a' }] },
        { ok: false, error: 'bad-request' }];
    for (const g of garbage) {
        const l = LV.createLyrics({ ask: a.ask, changed() {}, where: () => null });
        l.update(open());
        a.answer(g);
        await tick();
        const v = l.view();
        assert.ok(v.status === 'ready' || v.status === 'failed', JSON.stringify(g));
        if (v.lines) assert.deepStrictEqual(v.lines, [{ ms: 1000, text: 'a' }, { ms: 2000, text: 'b' }]);
        assert.ok(v.plain === null || typeof v.plain === 'string');
        assert.doesNotThrow(() => drawn(open(), { lyrics: v }));
    }
});

test('calm while driving: the view is the same moving or parked (no block, nothing hidden), and nothing in it blinks', () => {
    const parked = drawn(open(), { position: 27, lyrics: TIMED }).cv.all();
    const moving = drawn(ev(open(), { type: 'driving', moving: true }), { position: 27, lyrics: TIMED }).cv.all();
    assert.strictEqual(moving, parked);
    // the same moment drawn twice is the same picture (no clock in it but the position)
    assert.strictEqual(drawn(open(), { now: 5, position: 27, lyrics: TIMED }).cv.all(), drawn(open(), { now: 900, position: 27, lyrics: TIMED }).cv.all());
});

/* ---------- the app against the fake service ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}
function fakeCtx() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-data-'));
    const frames = [], logs = [], loops = {};
    const ctx = {
        dataDir, frames, logs, loops,
        log: { info() {}, debug() {}, warn(m) { logs.push('warn ' + m); }, error(m, e) { logs.push('error ' + m + (e ? ' ' + (e.stack || e) : '')); } },
        ui: { onClick() {}, image: (n, cv) => { frames.push(cv); return Promise.resolve(); }, isVisible: () => true, onVisible() {}, close() {} },
        settings: { get: (k) => ({ quality: 'HIGH', wheel: true })[k], onChange() {} },
        theme: () => theme,
        canvas: (w, h) => spyCanvas(w, h),
        loop: (name, fps, fn) => { loops[name] = fn; return { stop() {}, kick() {} }; },
        controller: { grab() {}, onInput() {} },
        onTap(fn) { ctx.tap = fn; },
        onTouch(fn) { ctx.touch = fn; },
    };
    return ctx;
}
async function onLyrics(position) {
    const sock = path.join(os.tmpdir(), 'cmocan-ly-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    svc.state.player = { state: 'paused', track: TRACK, position: position, duration: 320, queueIndex: 0, queueLength: 3, quality: 'HIGH', error: null, skipped: [] };
    const ctx = fakeCtx();
    const app = createApp(ctx, { socketPath: sock, pollMs: 150, setImage() {}, decodeJpeg: decodeJpeg });
    await waitFor(() => app.state().player && app.state().player.state === 'paused', 3000, 'paused');
    app.act({ type: 'open-now-playing' });
    const frame = async () => { await ctx.loops.MAIN(); return ctx.frames[ctx.frames.length - 1]; };
    await frame();
    return { svc: svc, ctx: ctx, app: app, frame: frame, asked: (cmd) => svc.requests.filter((r) => r.cmd === cmd), done: async () => { app.stop(); await svc.close(); } };
}

test('app: the Lyrics button opens the view and asks the service once; the lines come and the current one is lit; another track reloads', async () => {
    const a = await onLyrics(27);
    try {
        const t = a.app.info().hits.filter((x) => x.key === 'np-btn:lyrics')[0];
        a.app.input({ tap: { x: t.x + t.w / 2, y: t.y + t.h / 2 } });
        assert.strictEqual(a.app.state().npView, 'lyrics');
        await waitFor(() => a.asked('lyrics').length === 1, 2000, 'lyrics asked');
        assert.strictEqual(a.asked('lyrics')[0].trackId, TRACK.id);
        await sleep(100);
        let cv = await a.frame();
        assert.ok(cv.texts.some((x) => x.s === 'We are gonna celebrate' && x.color === PAL.text && x.size >= 34), cv.all());
        assert.ok(cv.has('Lyrics: Fake'), 'the fake\'s provider credited');
        await sleep(400);
        assert.strictEqual(a.asked('lyrics').length, 1, 'not again with every status');
        a.svc.state.player = Object.assign({}, a.svc.state.player, { track: Object.assign({}, TRACK, { id: LYRICS_PLAIN_ID, title: 'Aerodynamic' }), queueIndex: 1 });
        await waitFor(() => a.asked('lyrics').length === 2, 2000, 'the new track\'s lyrics');
        assert.strictEqual(a.asked('lyrics')[1].trackId, LYRICS_PLAIN_ID);
        await sleep(100);
        cv = await a.frame();
        assert.ok(cv.has('Line one') && cv.has('Line two'), cv.all());
        assert.deepStrictEqual(a.ctx.logs.filter((l) => /^error/.test(l)), []);
    } finally { await a.done(); }
});

test('app: a tap on a line seeks there through the seek path (one seek request at its time), and that line is lit at once', async () => {
    const a = await onLyrics(27);
    try {
        a.app.act({ type: 'np-button', id: 'lyrics' });
        await waitFor(() => a.asked('lyrics').length === 1, 2000, 'lyrics asked');
        await sleep(100);
        await a.frame();
        const h = a.app.info().hits.filter((x) => x.key && /^lyric:/.test(x.key) && x.act.position === 32.8)[0];
        assert.ok(h, 'the line "Don\'t stop dancing" is a target');
        a.ctx.tap(h.x + 40, h.y + h.h / 2);
        const cv = await a.frame();
        assert.ok(cv.texts.some((x) => x.s === 'Don\'t stop dancing' && x.color === PAL.text && x.size >= 34), 'lit at once: ' + cv.all());
        await waitFor(() => a.asked('seek').length === 1, 2000, 'the seek');
        assert.ok(Math.abs(a.asked('seek')[0].position - 32.8) < 0.01, String(a.asked('seek')[0].position));
        assert.deepStrictEqual(P.validateRequest(a.asked('seek')[0]), []);
        await sleep(600);
        assert.strictEqual(a.asked('seek').length, 1, 'one');
    } finally { await a.done(); }
});

test('app: plain lyrics scroll with the knob (up from the row onto the words) and with a finger', async () => {
    const a = await onLyrics(27);
    try {
        const many = []; for (let i = 1; i <= 40; i++) many.push('Row ' + i);
        a.svc.lyrics[TRACK.id] = { provider: null, lines: null, plain: many.join('\n') };
        a.app.act({ type: 'np-button', id: 'lyrics' });
        await waitFor(() => a.asked('lyrics').length === 1, 2000, 'lyrics asked');
        await sleep(100);
        await a.frame();
        a.app.input({ tilt: 'N' });                 // the controller from PAUSE onto the row
        a.app.input({ tilt: 'N' });                 // and up onto the words
        assert.strictEqual(a.app.state().focus.area, 'progress');
        a.app.input({ knob: 3 });
        let cv = await a.frame();
        const first = (c) => c.texts.filter((x) => /^Row \d+$/.test(x.s)).sort((p, q) => p.y - q.y)[0].s;
        assert.strictEqual(first(cv), 'Row ' + (1 + 3 * LV.SCROLL_ROWS));
        assert.strictEqual(a.asked('seek').length, 0, 'the knob on the words is no seek');
        const sc = a.app.info().npView.scroll;
        const x = sc.x + 100, y = sc.y + sc.h - 10;
        assert.strictEqual(a.ctx.touch(1, x, y), true, 'the words take the finger');
        a.ctx.touch(2, x, y - 2 * sc.pitch);
        a.ctx.touch(3, x, y - 2 * sc.pitch);
        cv = await a.frame();
        assert.strictEqual(first(cv), 'Row ' + (3 + 3 * LV.SCROLL_ROWS), 'two rows on');
        assert.strictEqual(a.asked('seek').length, 0);
    } finally { await a.done(); }
});

run();

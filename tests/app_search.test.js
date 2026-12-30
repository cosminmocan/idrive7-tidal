'use strict';
/**
 * S3 (phase 4): search with a QWERTY keyboard on the screen (the owner: "either show a qwerty keyboard on screen, or
 * allow me to use the trackpad to write letters"; decided: the keyboard, usable while driving too).
 *
 * The page: on the left what was typed and the keyboard (digits, three rows of letters, clear, space, delete: large
 * touch keys); on the right the kinds (tracks, albums, artists, playlists, videos) and the results of the kind
 * chosen, five rows. Results follow the typing once it rests (search.js: 700 ms), from two letters on.
 *
 * The controller: the knob steps key by key (reading order, stopping at both ends), up and down go to the next row of
 * keys (from the top row: the tabs, from the bottom row: the bar), a press types; right: the results (none yet: the
 * kinds), left: back. On the results: the knob along the rows, a press plays or opens, up: the kinds, left: the
 * keys, down: the bar. On the kinds: the knob along them, a press searches that kind.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { test, run } = require('./lib/t');
const { spyCanvas } = require('./app_canvas_spy');
const themes = require('../kit/runtime/themes');
const parkedKit = require('../kit/runtime/parked');
const { createFakeService, defaultState, TRACK, VIDEO, ALBUM, PLAYLIST, ARTIST } = require('./fakes/fake_service');
const P = require('./fakes/protocol');
const M = require('../apps/cmocan_tidal/model');
const S = require('../apps/cmocan_tidal/screens');
const N = require('../apps/cmocan_tidal/nav');
const L = require('../apps/cmocan_tidal/listview');
const PG = require('../apps/cmocan_tidal/pages');
const KB = require('../apps/cmocan_tidal/keyboard');
const SR = require('../apps/cmocan_tidal/search');
const decodeJpeg = require('../apps/cmocan_tidal/jpeg');
const { createApp } = require('../apps/cmocan_tidal/tidal');

const theme = themes.theme('m_tricolour');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const loggedIn = (player) => {
    const st = Object.assign(defaultState(), { login: 'logged-in' });
    if (player) st.player = player;
    return M.reduce(M.initial(), { type: 'status', state: st });
};
const search = () => M.reduce(loggedIn(), { type: 'open-search' });
const track = (i, extra) => Object.assign({ id: 1000 + i, title: 'Track ' + i, artists: ['Artist ' + i], album: { id: 9, title: 'Album ' + i }, coverId: null, duration: 185, streamReady: true, explicit: false }, extra || {});
function drawn(s, ui) { const cv = spyCanvas(); const info = S.draw(cv, theme, s, Object.assign({ now: 0 }, ui || {})); return { cv: cv, info: info }; }
const keyHit = (info, k) => info.hits.filter((h) => h.act && h.act.type === 'key' && h.act.key === k)[0];
const ACTS = ['leave', 'play', 'control', 'bar', 'tab', 'seek-step', 'seek-to'];
/** an input on state s: the model's events applied, the rest returned as acts */
function go(s, ev, info) {
    const acts = [];
    N.input(s, info || null, ev).forEach((a) => { if (ACTS.indexOf(a.type) >= 0) acts.push(a); else s = M.reduce(s, a); });
    return { s: s, acts: acts };
}
function walk(s, evs) { evs.forEach((ev) => { s = go(s, ev).s; }); return s; }
/** a finger on the key k of the page as it is drawn */
function tapKey(s, k) {
    const d = drawn(s), h = keyHit(d.info, k);
    assert.ok(h, 'a key for ' + JSON.stringify(k));
    return go(s, { tap: { x: h.x + h.w / 2, y: h.y + h.h / 2 } }, d.info).s;
}
function typed(s, text) { text.split('').forEach((ch) => { s = tapKey(s, ch); }); return s; }
/** the typing rested: the timer's event, then the answer */
const submit = (s) => M.reduce(s, { type: 'search-submit' });
function results(s, items, total) { return M.reduce(s, { type: 'list-loaded', key: M.top(s).key, offset: 0, total: total == null ? items.length : total, items: items }); }
const focusKey = (s) => KB.KEYS[s.search.key].key;

/* ---------- the keys: layout and hit-testing ---------- */

test('key layout: digits, three rows of letters (QWERTY), then clear, space, delete: 39 keys in five rows', () => {
    const rows = [0, 1, 2, 3, 4].map((r) => KB.KEYS.filter((k) => k.row === r).map((k) => k.key));
    assert.deepStrictEqual(rows, ['1234567890'.split(''), 'qwertyuiop'.split(''), 'asdfghjkl'.split(''), 'zxcvbnm'.split(''), ['CLEAR', ' ', 'DEL']]);
    assert.strictEqual(KB.KEYS.length, 39);
    KB.KEYS.forEach((k, i) => assert.strictEqual(k.i, i, 'in reading order'));
    assert.deepStrictEqual(KB.KEYS.filter((k) => k.row === 1).map((k) => k.label).join(''), 'QWERTYUIOP', 'capitals on the keys');
});

test('key layout: large touch keys: every key at least 90 x 78 units (105 x 90 px on the 1920 x 720 screen), inside the left column, none overlapping', () => {
    const K = 1.164;    // the kit's full-screen scale (docs/ui-redesign.md section 3)
    KB.KEYS.forEach((k) => {
        assert.ok(k.w >= 90 && k.h >= 78, k.key + ': ' + k.w + ' x ' + k.h);
        assert.ok(k.w * K >= 104 && k.h * K >= 90, k.key + ' on the screen');
        assert.ok(k.x >= KB.X && k.x + k.w <= KB.X + KB.W && k.y >= KB.Y && k.y + k.h <= KB.Y + KB.H, k.key + ' inside the keyboard');
    });
    assert.ok(KB.X >= 40 && KB.X + KB.W <= 960 && KB.Y >= 110 && KB.Y + KB.H <= 512, 'the left part of the page, under the text typed');
    for (let i = 0; i < KB.KEYS.length; i++) {
        for (let j = i + 1; j < KB.KEYS.length; j++) {
            const a = KB.KEYS[i], b = KB.KEYS[j];
            assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, a.key + ' overlaps ' + b.key);
        }
    }
    const space = KB.KEYS[KB.indexOf(' ')];
    assert.ok(space.w >= 4 * 90, 'a wide space bar');
});

test('key hit-testing: a finger anywhere on a key gives that key (its centre, its corners); between rows there is no dead strip; outside the keyboard: nothing', () => {
    KB.KEYS.forEach((k) => {
        assert.strictEqual(KB.keyAt(k.x + k.w / 2, k.y + k.h / 2), k.i, k.key + ' centre');
        assert.strictEqual(KB.keyAt(k.x + 0.5, k.y + 0.5), k.i, k.key + ' top left');
        assert.strictEqual(KB.keyAt(k.x + k.w - 0.5, k.y + k.h - 0.5), k.i, k.key + ' bottom right');
    });
    // the two full rows: every point is a key
    for (let x = KB.X + 1; x < KB.X + KB.W; x += 7) for (let y = KB.Y + 1; y < KB.Y + 2 * KB.KEY_H; y += 5) assert.ok(KB.keyAt(x, y) >= 0, x + ',' + y);
    assert.strictEqual(KB.KEYS[KB.keyAt(KB.X + 1, KB.Y + KB.KEY_H + 1)].key, 'q');
    assert.strictEqual(KB.KEYS[KB.keyAt(KB.X + KB.W - 1, KB.Y + KB.KEY_H - 1)].key, '0');
    [[KB.X - 1, KB.Y + 5], [KB.X + KB.W + 1, KB.Y + 5], [KB.X + 5, KB.Y - 1], [KB.X + 5, KB.Y + KB.H + 1], [NaN, 5], [undefined, undefined]].forEach((p) => assert.strictEqual(KB.keyAt(p[0], p[1]), -1, String(p)));
    assert.strictEqual(KB.keyAt(KB.X + 2, KB.Y + 2 * KB.KEY_H + 5), -1, 'left of A (the row is set in): nothing');
});

test('key hit-testing on the page drawn: every key is a touch target with its act; a tap types that letter', () => {
    const d = drawn(search(), { act() {} });
    const keys = d.info.hits.filter((h) => h.act && h.act.type === 'key');
    assert.strictEqual(keys.length, 39);
    keys.forEach((h, i) => {
        const k = KB.KEYS[i];
        assert.deepStrictEqual([h.x, h.y, h.w, h.h, h.act.key, h.key], [k.x, k.y, k.w, k.h, k.key, 'key:' + i]);
    });
    assert.strictEqual(d.cv.targets.filter((t) => /^key:/.test(t.key)).length, 39, 'the kit gets them as touch targets');
    ['Q', 'M', '7', 'Clear', 'Delete'].forEach((x) => assert.ok(d.cv.has(x), x + '\n' + d.cv.all()));
    let s = typed(search(), 'daft');
    s = tapKey(s, ' ');
    s = typed(s, 'punk2');
    assert.strictEqual(s.search.query, 'daft punk2');
});

/* ---------- typing ---------- */

test('typing: letters and digits are added, space too (not as the first character), delete takes the last one, clear all of it; at most 32 characters', () => {
    let s = search();
    assert.strictEqual(s.search.query, '');
    s = M.reduce(s, { type: 'key', key: ' ' });
    assert.strictEqual(s.search.query, '', 'no leading space');
    ['a', 'c', ' ', 'd', 'c', '7'].forEach((k) => { s = M.reduce(s, { type: 'key', key: k }); });
    assert.strictEqual(s.search.query, 'ac dc7');
    s = M.reduce(s, { type: 'key', key: 'DEL' });
    assert.strictEqual(s.search.query, 'ac dc');
    s = M.reduce(M.reduce(s, { type: 'key', key: 'DEL' }), { type: 'key', key: 'DEL' });
    assert.strictEqual(s.search.query, 'ac ');
    s = M.reduce(s, { type: 'key', key: 'CLEAR' });
    assert.strictEqual(s.search.query, '');
    assert.strictEqual(M.reduce(s, { type: 'key', key: 'DEL' }), s, 'delete on nothing changes nothing');
    assert.strictEqual(M.reduce(s, { type: 'key', key: 'CLEAR' }), s);
    for (let i = 0; i < 50; i++) s = M.reduce(s, { type: 'key', key: 'x' });
    assert.strictEqual(s.search.query.length, 32);
    [undefined, null, 5, '', 'ab', 'SEARCH', {}].forEach((k) => assert.strictEqual(M.reduce(s, { type: 'key', key: k }), s, 'not a key: ' + JSON.stringify(k)));
    assert.strictEqual(M.reduce(loggedIn(), { type: 'key', key: 'a' }).search.query, '', 'not on the search page: nothing is typed');
});

test('typing shows on the page: the text typed, and each letter as it comes', () => {
    let s = typed(search(), 'da');
    assert.ok(drawn(s).cv.texts.some((t) => t.s === 'da'), drawn(s).cv.all());
    s = tapKey(s, 'DEL');
    assert.ok(drawn(s).cv.texts.some((t) => t.s === 'd'));
    s = tapKey(s, 'CLEAR');
    assert.ok(!drawn(s).cv.texts.some((t) => t.s === 'd'));
});

/* ---------- the controller over the keys ---------- */

test('controller on the keys: it starts on Q; the knob steps key by key in reading order and stops at both ends; a press types the key it is on', () => {
    let s = search();
    assert.deepStrictEqual([s.search.zone, s.focus.area, focusKey(s)], ['keys', 'page', 'q']);
    assert.strictEqual(PG.pageKey(s), 'key:' + KB.indexOf('q'));
    s = walk(s, [{ knob: 2 }, { press: true }]);
    assert.strictEqual(s.search.query, 'e');
    s = walk(s, [{ knob: -2 }, { press: true }, { knob: -1 }, { press: true }]);
    assert.strictEqual(s.search.query, 'eq0', 'back from Q is 0, the end of the row above');
    s = walk(s, [{ knob: -100 }]);
    assert.strictEqual(focusKey(s), '1', 'stops at the first key');
    s = walk(s, [{ knob: 100 }]);
    assert.strictEqual(focusKey(s), 'DEL', 'stops at the last key');
    s = walk(s, [{ press: true }]);
    assert.strictEqual(s.search.query, 'eq');
    s = walk(s, [{ knob: -1 }, { press: true }, { knob: -1 }, { press: true }]);
    assert.strictEqual(s.search.query, '', 'space, then clear');
    const d = drawn(walk(search(), [{ knob: 3 }]));
    assert.strictEqual(d.info.focus.key, 'key:' + KB.indexOf('r'), 'the one highlight is on the key');
});

test('controller on the keys: up and down go to the key above and below (the nearest); up from the digits: the tabs; down from the bottom row: the bar', () => {
    const at = (k) => M.reduce(search(), { type: 'focus', key: KB.indexOf(k) });
    assert.strictEqual(focusKey(walk(at('q'), [{ tilt: 'N' }])), '1');
    assert.strictEqual(focusKey(walk(at('q'), [{ tilt: 'S' }])), 'a');
    assert.strictEqual(focusKey(walk(at('g'), [{ tilt: 'S' }])), 'v');
    assert.strictEqual(focusKey(walk(at('p'), [{ tilt: 'S' }])), 'l');
    assert.strictEqual(focusKey(walk(at('b'), [{ tilt: 'S' }])), ' ');
    assert.strictEqual(focusKey(walk(at('z'), [{ tilt: 'S' }])), 'CLEAR');
    assert.strictEqual(focusKey(walk(at('m'), [{ tilt: 'S' }])), 'DEL');
    assert.strictEqual(focusKey(walk(at(' '), [{ tilt: 'N' }])), 'v');
    // up and down again comes back to a key of the same column
    assert.strictEqual(focusKey(walk(at('t'), [{ tilt: 'S' }, { tilt: 'N' }])), 't');
    assert.deepStrictEqual(go(at('5'), { tilt: 'N' }).s.focus.area, 'tabs');
    assert.deepStrictEqual(go(at(' '), { tilt: 'S' }).s.focus.area, 'bar');
    // from the bar and the tabs back to the page: the key it was on
    const back = walk(at('k'), [{ tilt: 'S' }, { tilt: 'S' }, { tilt: 'S' }, { tilt: 'N' }]);
    assert.deepStrictEqual([back.focus.area, back.search.zone, focusKey(back)], ['page', 'keys', 'DEL']);
    KB.KEYS.forEach((k) => {
        const up = KB.vertical(k.i, -1), down = KB.vertical(k.i, 1);
        assert.strictEqual(up === null, k.row === 0, k.key + ' up');
        assert.strictEqual(down === null, k.row === 4, k.key + ' down');
        if (up !== null) assert.strictEqual(KB.KEYS[up].row, k.row - 1);
        if (down !== null) assert.strictEqual(KB.KEYS[down].row, k.row + 1);
    });
    assert.deepStrictEqual([KB.step(0, -1), KB.step(38, 1), KB.step(5, 3), KB.step(NaN, 1), KB.step(99, 0)], [0, 38, 8, 0, 38]);
});

test('controller on the search page: right from the keys: the results (none yet: the kinds); left from them: the keys; left from the keys: back to My music', () => {
    let s = search();
    s = walk(s, [{ tilt: 'E' }]);
    assert.strictEqual(s.search.zone, 'kinds', 'no results yet: the kinds');
    s = walk(s, [{ tilt: 'W' }]);
    assert.strictEqual(s.search.zone, 'keys');
    s = results(submit(typed(s, 'da')), [track(0), track(1), track(2)]);
    assert.strictEqual(s.search.zone, 'keys', 'results came: the controller stays on the keys');
    s = walk(s, [{ tilt: 'E' }]);
    assert.deepStrictEqual([s.search.zone, s.focus.area, PG.pageKey(s)], ['results', 'page', 'row:0']);
    s = walk(s, [{ knob: 1 }]);
    assert.strictEqual(PG.pageKey(s), 'row:1');
    assert.strictEqual(drawn(s).info.focus.key, 'row:1');
    assert.deepStrictEqual(go(s, { press: true }).acts.map((a) => [a.type, a.tracks, a.index]), [['play', [1000, 1001, 1002], 1]]);
    assert.strictEqual(go(s, { tilt: 'S' }).s.focus.area, 'bar');
    s = walk(s, [{ tilt: 'N' }]);
    assert.strictEqual(s.search.zone, 'kinds', 'up from the results: the kinds');
    assert.strictEqual(go(s, { tilt: 'N' }).s.focus.area, 'tabs');
    s = walk(s, [{ tilt: 'S' }]);
    assert.deepStrictEqual([s.search.zone, M.top(s).sel], ['results', 1], 'down: the results, on the row left');
    s = walk(s, [{ tilt: 'W' }]);
    assert.deepStrictEqual([s.search.zone, s.screen], ['keys', 'LIST'], 'left from the results: the keys');
    s = walk(s, [{ tilt: 'W' }]);
    assert.strictEqual(s.screen, 'LIBRARY', 'left from the keys: back');
    // the text is kept: search opened again shows it, and its results are asked for again
    s = M.reduce(s, { type: 'open-search' });
    assert.deepStrictEqual([s.search.query, M.top(s).source.params, M.top(s).loading], ['da', { query: 'da', kind: 'tracks' }, true]);
});

test('controller on the kinds: the knob along tracks, albums, artists, playlists, videos; a press searches that kind for the text typed', () => {
    let s = results(submit(typed(search(), 'daft')), [track(0)]);
    s = walk(s, [{ tilt: 'E' }, { tilt: 'N' }]);
    assert.deepStrictEqual([s.search.zone, s.search.chip, PG.pageKey(s)], ['kinds', 0, 'kind:0']);
    s = walk(s, [{ knob: 1 }]);
    assert.deepStrictEqual([s.search.chip, s.search.kind], [1, 'tracks'], 'turning only moves');
    s = walk(s, [{ press: true }]);
    assert.strictEqual(s.search.kind, 'albums');
    assert.deepStrictEqual([M.top(s).source, M.top(s).loading, M.top(s).items], [{ cmd: 'search', params: { query: 'daft', kind: 'albums' } }, true, []]);
    s = walk(s, [{ knob: 100 }]);
    assert.strictEqual(s.search.chip, 4, 'stops at videos');
    s = walk(s, [{ knob: -100 }]);
    assert.strictEqual(s.search.chip, 0);
    // a finger on a kind
    const d = drawn(s), chip = d.info.hits.filter((h) => h.act && h.act.type === 'search-kind' && h.act.kind === 'artists')[0];
    assert.ok(chip, 'the kinds are touch targets');
    s = go(s, { tap: { x: chip.x + 5, y: chip.y + 5 } }, d.info).s;
    assert.deepStrictEqual([s.search.kind, M.top(s).source.params], ['artists', { query: 'daft', kind: 'artists' }]);
    ['Tracks', 'Albums', 'Artists', 'Playlists', 'Videos'].forEach((x) => assert.ok(d.cv.has(x), x));
    assert.strictEqual(M.reduce(s, { type: 'search-kind', kind: 'mixes' }), s, 'an unknown kind changes nothing');
});

/* ---------- results as typed, debounced ---------- */

/** timers by hand */
function clock() {
    let now = 0, seq = 0;
    const timers = [];
    return {
        setTimeout: (fn, ms) => { const t = { id: ++seq, at: now + ms, fn: fn }; timers.push(t); return t.id; },
        clearTimeout: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
        pass(ms) {
            now += ms;
            for (;;) {
                const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0];
                if (!due) break;
                timers.splice(timers.indexOf(due), 1);
                due.fn();
            }
        },
        pending: () => timers.length,
    };
}

test('debounce: letters typed less than 700 ms apart give one search, 700 ms after the last, for the whole text (the service is not flooded)', () => {
    const c = clock(), sent = [];
    let s = search();
    const d = SR.createDebounce({ submit: () => { s = submit(s); sent.push(M.top(s).source.params.query); d.update(s); }, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
    assert.strictEqual(SR.DELAY_MS, 700);
    'daft'.split('').forEach((ch) => { s = M.reduce(s, { type: 'key', key: ch }); d.update(s); c.pass(300); });
    assert.deepStrictEqual(sent, [], 'still typing: nothing asked');
    c.pass(399);
    assert.deepStrictEqual(sent, []);
    c.pass(1);
    assert.deepStrictEqual(sent, ['daft'], 'one search, for the whole text');
    assert.strictEqual(M.top(s).loading, true);
    c.pass(5000);
    d.update(s); d.update(s);
    assert.deepStrictEqual(sent, ['daft'], 'nothing more while the text stands');
    assert.strictEqual(c.pending(), 0);
    // a pause between letters: each rest is a search
    s = M.reduce(s, { type: 'key', key: ' ' }); d.update(s); c.pass(100);
    s = M.reduce(s, { type: 'key', key: 'p' }); d.update(s); c.pass(700);
    s = M.reduce(s, { type: 'key', key: 'u' }); d.update(s); c.pass(700);
    assert.deepStrictEqual(sent, ['daft', 'daft p', 'daft pu']);
    // a trailing space is the same search: nothing asked
    s = M.reduce(s, { type: 'key', key: ' ' }); d.update(s); c.pass(2000);
    assert.deepStrictEqual(sent, ['daft', 'daft p', 'daft pu']);
    // typed and taken back inside the wait: nothing asked
    s = M.reduce(s, { type: 'key', key: 'x' }); d.update(s); c.pass(300);
    s = M.reduce(s, { type: 'key', key: 'DEL' }); d.update(s); c.pass(2000);
    assert.deepStrictEqual(sent, ['daft', 'daft p', 'daft pu']);
    assert.strictEqual(c.pending(), 0);
});

test('debounce: leaving the search page drops the waiting search; the text emptied clears the results at once', () => {
    const c = clock();
    let s = search(), n = 0;
    const d = SR.createDebounce({ submit: () => { n++; s = submit(s); }, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
    s = typed(s, 'da'); d.update(s);
    s = M.reduce(s, { type: 'back' }); d.update(s);
    c.pass(5000);
    assert.strictEqual(n, 0, 'left: nothing asked');
    s = M.reduce(s, { type: 'open-search' }); d.update(s);
    assert.deepStrictEqual([SR.wanted(s), c.pending()], [null, 0], 'opened again: the page already asks for the text kept');
    s = results(s, [track(0)]);
    s = M.reduce(s, { type: 'key', key: 'CLEAR' }); d.update(s);
    assert.deepStrictEqual([n, M.top(s).items, M.top(s).loading, M.top(s).source.params.query], [1, [], false, ''], 'emptied: no results, at once, and nothing to load');
    assert.strictEqual(SR.wanted(loggedIn()), null, 'not on the search page: nothing wanted');
});

test('results as typed: one letter asks nothing; from two letters the page loads the text\'s results, keeps the last ones on the screen meanwhile, and drops a late answer for an older text', () => {
    let s = submit(typed(search(), 'd'));
    assert.deepStrictEqual([M.top(s).loading, M.top(s).source.params.query], [false, 'd'], 'one letter: nothing to load');
    assert.ok(drawn(s).cv.has(/two letters/i), drawn(s).cv.all());
    s = submit(typed(s, 'a'));
    const first = M.top(s);
    assert.deepStrictEqual([first.key, first.kind, first.of, first.loading, first.source], ['search:tracks:da', 'search', 'tracks', true, { cmd: 'search', params: { query: 'da', kind: 'tracks' } }]);
    assert.ok(drawn(s).cv.has('Searching...'), drawn(s).cv.all());
    s = results(s, [track(0), track(1)], 80);
    let d = drawn(s);
    assert.ok(d.cv.has('Track 1') && d.cv.has('80 tracks'), d.cv.all());
    s = submit(typed(s, 'f'));
    assert.deepStrictEqual([M.top(s).key, M.top(s).loading, M.top(s).items.length, M.top(s).total], ['search:tracks:daf', true, 2, null], 'the last results stay while the next load');
    assert.ok(drawn(s).cv.has('Track 1') && drawn(s).cv.has('Searching...'));
    const late = M.reduce(s, { type: 'list-loaded', key: 'search:tracks:da', offset: 50, total: 80, items: [track(7)] });
    assert.strictEqual(late, s, 'an answer for the older text is dropped');
    s = results(s, [track(5)]);
    d = drawn(s);
    assert.ok(d.cv.has('Track 5') && !d.cv.has('Track 1') && d.cv.has('1 track'), d.cv.all());
    s = results(submit(typed(s, 'q')), []);
    assert.ok(drawn(s).cv.has('No tracks found'), drawn(s).cv.all());
    assert.strictEqual(submit(s), s, 'the same text again: nothing changes');
});

test('results as typed: a search TIDAL refuses (busy, an error) says so on the page and keeps the keyboard; no internet goes to its own page as everywhere', () => {
    let s = submit(typed(search(), 'da'));
    const f = M.reduce(s, { type: 'list-failed', key: M.top(s).key, code: 'rate-limited' });
    assert.deepStrictEqual([f.screen, M.top(f).error, M.top(f).loading], ['LIST', 'rate-limited', false]);
    assert.ok(drawn(f).cv.has(/search failed/i) && drawn(f).cv.has(/TIDAL asked to wait/) && !drawn(f).cv.has(/rate-limited/), drawn(f).cv.all());
    assert.strictEqual(tapKey(f, 'f').search.query, 'daf', 'typing goes on');
    assert.strictEqual(M.reduce(s, { type: 'list-failed', key: M.top(s).key, code: 'offline' }).screen, 'OFFLINE');
});

test('the results list is paged as every list: more are asked for when the knob nears the end', () => {
    const items = [];
    for (let i = 0; i < 50; i++) items.push(track(i));
    let s = results(submit(typed(search(), 'da')), items, 120);
    assert.strictEqual(L.needMore(M.top(s)), null);
    s = M.reduce(s, { type: 'cursor', sel: 46, top: 42 });
    assert.deepStrictEqual(L.needMore(M.top(s)), { key: 'search:tracks:da', cmd: 'search', params: { query: 'da', kind: 'tracks', offset: 50, limit: 50 } });
    assert.ok(L.PAGED.artist, 'an artist\'s tracks are paged too');
});

/* ---------- results of each kind ---------- */

function of(kind, items) {
    let s = typed(search(), 'daft');
    if (kind !== 'tracks') s = M.reduce(s, { type: 'search-kind', kind: kind }); else s = submit(s);
    return M.reduce(results(s, items), { type: 'search-zone', zone: 'results' });
}

test('results, tracks: title over artist and album, the time; a press plays from that row with the results as the queue; an unavailable one is greyed and skipped', () => {
    const s = of('tracks', [track(0), track(1, { streamReady: false }), track(2)]);
    const d = drawn(s);
    ['Track 0', 'Artist 0  ·  Album 0', '3:05', 'Not available'].forEach((x) => assert.ok(d.cv.has(x), x + '\n' + d.cv.all()));
    const down = go(s, { knob: 1 }).s;
    assert.strictEqual(M.top(down).sel, 2, 'the knob skips the one that cannot be played');
    const a = go(down, { press: true }).acts[0];
    assert.deepStrictEqual([a.type, a.tracks, a.index, a.queue.key, a.kinds, a.watch], ['play', [1000, 1001, 1002], 2, 'search:tracks:daft', undefined, undefined]);
});

test('results, videos: marked as videos; a press plays it as a video (kinds) and goes to now playing (watch), as My music > Videos does', () => {
    const s = of('videos', [VIDEO, Object.assign({}, VIDEO, { id: 5, title: 'Second' })]);
    assert.deepStrictEqual(L.rows(s).map((r) => [r.label, r.video]), [['Around the World', true], ['Second', true]]);
    const a = go(s, { press: true }).acts[0];
    assert.deepStrictEqual([a.type, a.tracks, a.index, a.kinds, a.watch], ['play', [VIDEO.id, 5], 0, ['video', 'video'], true]);
    assert.ok(drawn(s).cv.has('Around the World'));
});

test('results, albums: title, artist and the number of tracks; a press opens the album\'s tracks as Favourite albums does; back returns to the results', () => {
    const s = of('albums', [ALBUM]);
    const d = drawn(s);
    assert.ok(d.cv.has('Discovery') && d.cv.has('Daft Punk  ·  14 tracks'), d.cv.all());
    const o = go(s, { press: true });
    assert.deepStrictEqual(o.acts, []);
    assert.deepStrictEqual([M.top(o.s).key, M.top(o.s).kind, M.top(o.s).title, M.top(o.s).source], ['album:' + ALBUM.id, 'tracks', 'Discovery', { cmd: 'album', params: { albumId: ALBUM.id } }]);
    const b = go(o.s, { tilt: 'W' }).s;
    assert.deepStrictEqual([M.top(b).kind, b.search.zone, b.search.query, PG.pageKey(b)], ['search', 'results', 'daft', 'row:0'], 'back: the results, the text kept');
});

test('results, playlists: title and the number of tracks; a press opens the playlist\'s tracks', () => {
    const s = of('playlists', [PLAYLIST]);
    assert.ok(drawn(s).cv.has('Road trip') && drawn(s).cv.has('42 tracks'), drawn(s).cv.all());
    const o = go(s, { press: true }).s;
    assert.deepStrictEqual([M.top(o).kind, M.top(o).source], ['tracks', { cmd: 'playlist', params: { uuid: PLAYLIST.uuid } }]);
});

test('results, artists: the name; a press opens the artist\'s tracks (the contract\'s `artist`), a track list that plays as any other', () => {
    const s = of('artists', [ARTIST, { id: 7, name: 'Guest', coverId: null }]);
    const d = drawn(s);
    assert.ok(d.cv.has('Daft Punk') && d.cv.has('Guest') && d.cv.has('Artist'), d.cv.all());
    let o = go(s, { press: true }).s;
    assert.deepStrictEqual([M.top(o).key, M.top(o).kind, M.top(o).title, M.top(o).source], ['artist:8847', 'tracks', 'Daft Punk', { cmd: 'artist', params: { artistId: 8847 } }]);
    o = M.reduce(o, { type: 'list-loaded', key: 'artist:8847', offset: 0, total: 2, items: [track(0), track(1)] });
    assert.deepStrictEqual(go(o, { press: true }).acts.map((a) => [a.type, a.tracks, a.queue.title]), [['play', [1000, 1001], 'Daft Punk']]);
    assert.deepStrictEqual(P.validateRequest({ id: 1, cmd: 'artist', artistId: 8847, offset: 0, limit: 50 }), []);
});

test('results of a kind that are not that kind\'s objects (rule R1: the service may send anything) draw and press without a throw', () => {
    ['tracks', 'albums', 'artists', 'playlists', 'videos'].forEach((k) => {
        const s = of(k, [null, 7, 'x', {}, { id: 'a' }, { title: 5 }, [], TRACK, ALBUM, ARTIST, PLAYLIST]);
        drawn(s);
        for (let i = 0; i < 11; i++) L.rowActs(s, i);
    });
});

/* ---------- the page ---------- */

test('the page: the keyboard on the left, the kinds and five result rows of 78 on the right; a tap on a result plays it; one highlight', () => {
    const items = [0, 1, 2, 3, 4, 5, 6].map((i) => track(i));
    let s = results(submit(typed(search(), 'da')), items);
    let d = drawn(s);
    const rows = d.info.hits.filter((h) => typeof h.row === 'number');
    assert.deepStrictEqual(rows.map((h) => [h.row, h.y, h.h]), [[0, 114, 78], [1, 192, 78], [2, 270, 78], [3, 348, 78], [4, 426, 78]]);
    rows.forEach((h) => assert.ok(h.x >= KB.X + KB.W && h.x + h.w <= 1560, 'right of the keyboard'));
    assert.strictEqual(d.cv.strokes.filter((x) => x.c === theme.sel).length, 1, 'one highlight');
    assert.strictEqual(d.info.focus.key, 'key:' + s.search.key);
    const r = go(s, { tap: { x: rows[2].x + 9, y: rows[2].y + 9 } }, d.info);
    assert.deepStrictEqual(r.acts.map((a) => [a.type, a.index]), [['play', 2]]);
    assert.deepStrictEqual([r.s.search.zone, M.top(r.s).sel], ['results', 2], 'the controller follows the finger');
    d = drawn(M.reduce(r.s, { type: 'cursor', sel: 6, top: 2 }));
    assert.deepStrictEqual(d.info.hits.filter((h) => typeof h.row === 'number').map((h) => h.row), [2, 3, 4, 5, 6], 'scrolled: five rows');
    assert.strictEqual(L.visible(s), 5);
    const empty = drawn(search());
    assert.ok(empty.cv.has(/type/i), 'before anything is typed: a line saying what to do\n' + empty.cv.all());
});

/* ---------- while the car moves ---------- */

test('the keyboard while moving: search opens at 50 km/h, the keys are there and type, results come and play (the owner\'s decision, 2026-11-28)', () => {
    let s = M.reduce(loggedIn(), { type: 'driving', moving: true });
    assert.strictEqual(s.moving, true);
    s = M.reduce(s, { type: 'open-search' });
    assert.deepStrictEqual([s.screen, M.top(s).kind, s.search.zone, s.message], ['LIST', 'search', 'keys', null]);
    const d = drawn(s);
    assert.strictEqual(d.info.hits.filter((h) => h.act && h.act.type === 'key').length, 39, 'every key takes a finger');
    assert.ok(!d.cv.has(/parked/i), d.cv.all());
    s = typed(s, 'daft');
    s = walk(s, [{ knob: 1 }, { press: true }]);
    assert.strictEqual(s.search.query, 'dafty', 'the controller types too (it is on T, where the finger was: one step on is Y)');
    s = results(submit(s), [track(0)]);
    assert.deepStrictEqual(go(walk(s, [{ tilt: 'E' }]), { press: true }).acts.map((a) => a.type), ['play']);
    // the car starts to move while the text is being typed: nothing closes
    let p = typed(search(), 'ab');
    p = M.reduce(p, { type: 'driving', moving: true });
    assert.deepStrictEqual([p.search.zone, p.search.query, p.message], ['keys', 'ab', null]);
    assert.strictEqual(tapKey(p, 'c').search.query, 'abc');
});

/* ---------- the app, wired (tidal.js), against the fake service ---------- */

function tmpSock() { return path.join(os.tmpdir(), 'cmocan-search-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.sock'); }
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + (what || fn.toString()));
}
function fakeCtx() {
    const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'cmocan_tidal', 'app.json'), 'utf8'));
    const values = {};
    spec.settings.forEach((x) => { values[x.key] = x.default; });
    const ctx = {
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-data-')), loops: {}, frames: [], logs: [],
        log: { info() {}, debug() {}, warn(m) { ctx.logs.push('warn ' + m); }, error(m, e) { ctx.logs.push('error ' + m + (e ? ' ' + (e.stack || e) : '')); } },
        ui: { onClick() {}, image: (n, cv) => { ctx.frames.push(cv); return Promise.resolve(); }, isVisible: () => true, onVisible() {}, close() {} },
        settings: { get: (k) => values[k], onChange() {} },
        theme: () => theme,
        canvas: (w, h) => spyCanvas(w, h),
        loop: (name, fps, fn) => { ctx.loops[name] = fn; return { stop() {}, kick() {} }; },
        signals: { watch: () => Promise.resolve({ available: true }), proxy: () => Promise.reject(new Error('no SOME/IP in the test')), call: () => Promise.reject(new Error('none')),
            on: () => Promise.reject(new Error('none')), onAvailable: () => {} },
        controller: { grab() {}, onInput() {} },
        onTap(fn) { ctx.tap = fn; },
    };
    return ctx;
}
/** a finger on what the page shows: the key k, or the hit area pick(hits) finds */
async function tap(ctx, app, pick) {
    await ctx.loops.MAIN();
    const hits = app.info().hits;
    const h = typeof pick === 'function' ? pick(hits) : hits.filter((x) => x.act && x.act.type === 'key' && x.act.key === pick)[0];
    assert.ok(h, 'something to tap: ' + pick);
    ctx.tap(h.x + h.w / 2, h.y + h.h / 2);
}

test('the app: type "daft" with a finger, quickly: one search request after the typing rests (kind tracks), the results on the page; a tap on one plays it; a kind tapped searches that kind', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const ctx = fakeCtx();
    const app = createApp(ctx, { socketPath: sock, pollMs: 150, parked: parkedKit.watch(ctx, ctx.log), setImage() {}, decodeJpeg: decodeJpeg, searchMs: 250 });
    const searches = () => svc.requests.filter((r) => r.cmd === 'search');
    try {
        await waitFor(() => app.state().screen === 'LIBRARY', 3000, 'LIBRARY');
        app.act({ type: 'open-search' });
        for (const ch of 'daft') await tap(ctx, app, ch);
        assert.strictEqual(app.state().search.query, 'daft');
        assert.strictEqual(searches().length, 0, 'nothing asked while typing');
        await waitFor(() => M.top(app.state()).items.length === 1, 3000, 'the results');
        assert.deepStrictEqual(searches().map((r) => [r.query, r.kind, r.offset, r.limit]), [['daft', 'tracks', 0, 50]], 'one request, for the whole text');
        await ctx.loops.MAIN();
        const cv = ctx.frames[ctx.frames.length - 1];
        assert.ok(cv.has('daft') && cv.has('One More Time') && cv.has('1 track'), cv.all());
        await tap(ctx, app, (hits) => hits.filter((h) => h.row === 0)[0]);
        await waitFor(() => svc.requests.some((r) => r.cmd === 'play'), 3000, 'play');
        const play = svc.requests.filter((r) => r.cmd === 'play')[0];
        assert.deepStrictEqual([play.tracks, play.index], [[TRACK.id], 0]);
        assert.strictEqual(app.state().screen, 'LIST', 'the search page stays');
        // another kind
        await tap(ctx, app, (hits) => hits.filter((h) => h.act && h.act.type === 'search-kind' && h.act.kind === 'artists')[0]);
        await waitFor(() => M.top(app.state()).items.length === 1 && M.top(app.state()).of === 'artists' && !M.top(app.state()).loading, 3000, 'the artists');
        assert.deepStrictEqual(searches().map((r) => [r.query, r.kind]), [['daft', 'tracks'], ['daft', 'artists']]);
        await tap(ctx, app, (hits) => hits.filter((h) => h.row === 0)[0]);
        await waitFor(() => svc.requests.some((r) => r.cmd === 'artist'), 3000, 'the artist\'s tracks asked for');
        assert.strictEqual(svc.requests.filter((r) => r.cmd === 'artist')[0].artistId, ARTIST.id);
        await waitFor(() => M.top(app.state()).key === 'artist:' + ARTIST.id && M.top(app.state()).items.length === 1, 3000, 'the artist\'s tracks');
        svc.requests.forEach((r) => assert.deepStrictEqual(P.validateRequest(r), [], JSON.stringify(r)));
        assert.deepStrictEqual(ctx.logs.filter((l) => /^error|draw:/.test(l)), []);
    } finally { app.stop(); await svc.close(); }
});

test('the app while the car moves: the keyboard types and the search is asked for (no parked-only limit)', async () => {
    const sock = tmpSock();
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const ctx = fakeCtx();
    const app = createApp(ctx, { socketPath: sock, pollMs: 100, parked: { moving: () => true }, setImage() {}, decodeJpeg: decodeJpeg, searchMs: 100 });
    try {
        await waitFor(() => app.state().screen === 'LIBRARY' && app.state().moving === true, 3000, 'LIBRARY, moving');
        app.act({ type: 'open-search' });
        assert.strictEqual(M.top(app.state()).kind, 'search');
        await tap(ctx, app, 'u');
        await tap(ctx, app, '2');
        await waitFor(() => svc.requests.some((r) => r.cmd === 'search' && r.query === 'u2'), 3000, 'the search');
        await waitFor(() => M.top(app.state()).items.length === 1, 3000, 'results');
    } finally { app.stop(); await svc.close(); }
});

run();

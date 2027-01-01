'use strict';
/**
 * How long things take, for the debug log: measures.js (the same file in the app and the service), and tools/perf-report.js,
 * which puts two releases next to each other from what was sent. That both send them: app_debuglog and service_debuglog tests.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const M = require('../native/cmocan-tidal/measures');
const R = require('../tools/perf-report');

const ROOT = path.join(__dirname, '..');

test('the app\'s and the service\'s measures.js are one file', () => {
    assert.strictEqual(fs.readFileSync(path.join(ROOT, 'apps/cmocan_tidal/measures.js'), 'utf8'), fs.readFileSync(path.join(ROOT, 'native/cmocan-tidal/measures.js'), 'utf8'));
});

test('of each: how many, the middle, the slow ones, the slowest; begun anew once told; what is no time is not counted', () => {
    const m = M.createMeasures();
    assert.deepStrictEqual(m.take(), []);
    for (let i = 100; i >= 1; i--) m.add('draw', i);
    m.add('once', 2.345);
    [-1, NaN, Infinity, undefined, null, 'x'].forEach((v) => m.add('draw', v));
    assert.deepStrictEqual(m.take(), [{ what: 'draw', n: 100, p50_ms: 50, p95_ms: 95, max_ms: 100 }, { what: 'once', n: 1, p50_ms: 2.3, p95_ms: 2.3, max_ms: 2.3 }]);
    assert.deepStrictEqual(m.take(), []);
});

test('however many there are: a bounded number is held, picked from all of them, and none of the slowest is missed', () => {
    const m = M.createMeasures();
    m.add('x', 5000);
    for (let i = 0; i < 20000; i++) m.add('x', i < 10000 ? 10 : 20);
    for (let i = 0; i < 100; i++) m.add('name ' + i, 1);
    const t = m.take();
    assert.strictEqual(t.length, M.WHATS);
    assert.deepStrictEqual([t[0].n, t[0].max_ms, t[0].p95_ms], [20001, 5000, 20], 'the later ones are in it');
    // (all of the early ones thrown out, or none of the later: as good as impossible)
    assert.ok([10, 20].indexOf(t[0].p50_ms) >= 0);
});

const many = (n, release, m, f) => Array.from({ length: n }, (x, i) => Object.assign({ timestamp: '2027-01-02T10:00:00+00:00', message: m, 'sentry.release': 'cmocan-tidal@' + release }, f(i)));
const verdicts = (list, a, b) => R.compare(list.map(R.entry), a, b).rows.reduce((o, r) => { o[r.name] = r.verdict; return o; }, {});

test('the report: slower by more than a quarter, with enough values of both, is WORSE; the rest is not', () => {
    const start = (r, ms, n) => many(n || 20, r, 'start', (i) => ({ why: 'play', 'tags[ms,number]': ms + i }));
    const name = 'until sound: play';
    assert.strictEqual(verdicts(start('0.1.9', 1000).concat(start('0.1.10', 1600)))[name], 'WORSE');
    assert.strictEqual(verdicts(start('0.1.9', 1600).concat(start('0.1.10', 1000)))[name], 'better');
    assert.strictEqual(verdicts(start('0.1.9', 1000).concat(start('0.1.10', 1200)))[name], 'same', 'within a quarter');
    assert.strictEqual(verdicts(start('0.1.9', 20).concat(start('0.1.10', 90)))[name], 'same', 'less than can be noticed');
    assert.strictEqual(verdicts(start('0.1.9', 1000, R.MIN - 1).concat(start('0.1.10', 1600)))[name], 'few');
    assert.strictEqual(verdicts(start('0.1.9', 1000).concat(many(20, '0.1.10', 'perf', () => ({ what: 'draw', 'tags[p50_ms,number]': 5, 'tags[p95_ms,number]': 9 }))))[name], 'only one');
});

test('the report: the two newest releases by their number, or the ones asked for; an unknown one, a null or a text is no value', () => {
    const at = (r, ms) => many(12, r, 'command', () => ({ cmd: 'search', 'tags[ms,number]': ms }));
    const all = at('0.1.9', 100).concat(at('0.1.10', 400), at('0.1.2', 9000), many(3, '0.1.10', 'command', () => ({ cmd: 'search', 'tags[ms,number]': null })), many(3, '0.1.10', 'start', () => ({ why: 'play' })), at('0.0.0-dev', 1));
    const c = R.compare(all.map(R.entry));
    assert.deepStrictEqual([c.old, c.new, c.rows], ['0.1.9', '0.1.10', [{ name: 'command: search', unit: 'ms', old: { n: 12, mid: 100 }, new: { n: 12, mid: 400 }, change: 300, verdict: 'WORSE' }]]);
    assert.ok(/command: search +100 ms +\(12\) +400 ms +\(12\) +\+300 % +WORSE/.test(R.table(c)), R.table(c));
    assert.strictEqual(verdicts(all, '0.1.2', '0.1.10')['command: search'], 'better');
    assert.throws(() => R.compare(at('0.1.9', 1).map(R.entry)), /two releases are needed/);
});

test('the report: what it asks the command line for, and only what has that very message', () => {
    const asked = [], got = R.read('7d', (a) => { asked.push(a); return JSON.stringify({ data: [{ message: 'sample' }, { message: 'app sample' }], hasMore: false }); });
    assert.ok(asked.every((a) => a[0] === 'log' && a[1] === 'list' && a[a.indexOf('--period') + 1] === '7d'));
    assert.deepStrictEqual(got.map((e) => e.message).sort(), ['app sample', 'sample']);
});

run();

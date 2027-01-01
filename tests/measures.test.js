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

test('how late something that comes every so often is; after a sleep it is not; forgotten: nothing of before, nor the time since', () => {
    const m = M.createMeasures();
    [0, 1000, 2500, 3400, 3400 + 60000, 3400 + 61010].forEach((t) => m.beat('late', t, 1000));
    assert.deepStrictEqual(m.take(), [{ what: 'late', n: 4, p50_ms: 0, p95_ms: 500, max_ms: 500 }], 'not the minute between, and early is not late');
    m.beat('late', 65410, 1000); m.add('draw', 5);
    m.forget();
    assert.deepStrictEqual(m.take(), []);
    m.beat('late', 75410, 1000);
    assert.deepStrictEqual(m.take(), [], 'ten seconds not looked at are not ten seconds late');
    m.beat('late', 76420, 1000);
    assert.deepStrictEqual(m.take().map((x) => [x.n, x.max_ms]), [[1, 10]]);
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
    assert.deepStrictEqual([c.old, c.new, c.rows.filter((r) => /^command: /.test(r.name))], ['0.1.9', '0.1.10', [{ name: 'command: search', unit: 'ms', old: { n: 12, mid: 100 }, new: { n: 12, mid: 400 }, change: 300, verdict: 'WORSE' }]]);
    assert.ok(/command: search +100 ms +\(12\) +400 ms +\(12\) +\+300 % +WORSE/.test(R.table(c)), R.table(c));
    assert.strictEqual(verdicts(all, '0.1.2', '0.1.10')['command: search'], 'better');
    assert.throws(() => R.compare(at('0.1.9', 1).map(R.entry)), /two releases are needed/);
});

test('the report: what goes wrong now and then is WORSE though the middle stays, also where there was none before; not by chance', () => {
    const songs = (r, n, dry) => many(n, r, 'sound of a song', (i) => ({ 'tags[xruns,number]': i < dry ? 3 : 0 }));
    const plays = (r, n, silent) => many(n, r, 'start', () => ({ why: 'next', 'tags[ms,number]': 900 })).concat(many(silent, r, 'silence', () => ({ 'tags[ms,number]': 700 })));
    const asks = (r, n, bad) => many(n, r, 'command', (i) => (i < bad ? { cmd: 'play', error: 'offline' } : { cmd: 'play', 'tags[ms,number]': 9 }));
    const nets = (r, n, bad) => many(n, r, 'http', (i) => (i < bad ? { host: 'x.tidal.com', error: 'timeout' } : { host: 'x.tidal.com', 'tags[ms,number]': 9 }));
    const refused = (r, n, no) => many(n, r, 'http', (i) => ({ host: 'y.tidal.com', 'tags[status,number]': i < no ? 403 : 200, 'tags[ms,number]': 9 }));
    const mute = (r, n, no) => many(n - no, r, 'start', () => ({ why: 'play', 'tags[ms,number]': 900 })).concat(many(no, r, 'no sound', (i) => (i % 2 ? { error: 'decode', 'tags[ms,number]': 100 } : { 'tags[ms,number]': 9000 })),
        many(7, r, 'no sound', () => ({ 'tags[ms,number]': 300 })));   // (skipped before they could sound: in neither number)
    const long = (r, n, slow) => many(n, r, 'start', (i) => ({ why: 'play', 'tags[ms,number]': i < slow ? 9000 : 900 }));
    [[songs, 'sound: songs that ran dry, of 100'], [plays, 'silences: in 100 songs'], [asks, 'failed, of 100 commands: play'], [asks, 'failed, of 100 commands: all'], [nets, 'failed, of 100 requests: x.tidal.com'], [refused, 'failed, of 100 requests: y.tidal.com'], [refused, 'failed, of 100 requests: all'], [mute, 'songs that never sounded, of 100'], [long, 'until sound: over 5 s, of 100']].forEach((x) => {
        const of = (a, b) => verdicts(x[0].apply(null, ['0.1.9'].concat(a)).concat(x[0].apply(null, ['0.1.10'].concat(b))))[x[1]];
        assert.deepStrictEqual([of([40, 0], [40, 12]), of([40, 12], [40, 0]), of([40, 12], [40, 12]), of([40, 0], [40, 1]), of([9, 0], [40, 12])], ['WORSE', 'better', 'same', 'same', 'few'], x[1]);
    });
    const times = R.compare(refused('0.1.9', 40, 0).concat(refused('0.1.10', 40, 12)).map(R.entry)).rows.filter((r) => r.name === 'internet: y.tidal.com')[0];
    assert.deepStrictEqual([times.old.n, times.new.n], [40, 28], 'how long a refusal took is no time of an answer');
    assert.strictEqual(verdicts(songs('0.1.9', 40, 0).concat(songs('0.1.10', 40, 12)))['sound: runs dry a song'], 'same', 'which the middle alone does not show');
});

test('the report: what the equalizer costs, songs with it and without it apart; one changed in the middle in neither, nor a video', () => {
    const songs = (r, eq, all, own) => many(12, r, 'sound of a song', () => ({ equalizer: eq, 'tags[player_cpu_pct,number]': all, 'tags[eq_cpu_pct,number]': own }));
    const c = R.compare(songs('0.1.9', 'off', 3, 0.02).concat(songs('0.1.10', 'off', 3, 0.02), songs('0.1.10', '6 0 0 0 0 0 0 0 0 0', 3.6, 0.55), songs('0.1.10', 'changed', 9, 9), songs('0.1.10', 'off', 40, 9).map((e) => Object.assign(e, { kind: 'video' }))).map(R.entry));
    const row = (n) => { const x = c.rows.filter((r) => r.name === 'a song: processor, equalizer ' + n)[0]; return [x.old.mid, x.new.mid, x.new.n, x.verdict]; };
    assert.deepStrictEqual([row('on, all of the player'), row('on, the equalizer alone'), row('off, all of the player'), row('off, the equalizer alone')],
        [[null, 3.6, 12, 'only one'], [null, 0.55, 12, 'only one'], [3, 3, 12, 'same'], [0.02, 0.02, 12, 'same']]);
});

test('the report: what has grown is told a minute, whatever time it covers; without that time it is no value', () => {
    const at = (r, mb, s) => many(12, r, 'sample', () => ({ state: 'playing', 'tags[disk_write_mb,number]': mb, 'tags[span_s,number]': s }));
    const c = R.compare(at('0.1.9', 10, 60).concat(at('0.1.10', 50, 300), at('0.1.10', 900, null)).map(R.entry));
    assert.deepStrictEqual(c.rows, [{ name: 'written to the storage, a minute, playing', unit: 'MB', old: { n: 12, mid: 10 }, new: { n: 12, mid: 10 }, change: 0, verdict: 'same' }]);
});

test('the report: what the app measured counts for the app\'s own version, also when a service of another sent it', () => {
    const app = (service, version, mb) => many(12, service, 'app sample', () => ({ source: 'app', version: version, 'tags[app_mb,number]': mb }));
    const own = (r) => many(12, r, 'command', () => ({ cmd: 'search', 'tags[ms,number]': 100 }));
    const c = R.compare(own('0.1.9').concat(own('0.1.10'), app('0.1.9', '0.1.9', 50), app('0.1.10', '0.1.9', 50), app('0.1.10', '0.1.10', 90)).map(R.entry));
    const row = c.rows.filter((r) => r.name === 'the app: memory')[0];
    assert.deepStrictEqual([row.old, row.new, row.verdict], [{ n: 24, mid: 50 }, { n: 12, mid: 90 }, 'WORSE']);
});

/** the command line as it is: the newest `--limit` (1000 at most) of what the query and the period let through */
function commandLine(entries, asked) {
    const all = entries.map((e, i) => Object.assign({ 'sentry.item_id': 'i' + i }, e)).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    return (a) => {
        const of = (k) => a[a.indexOf('--' + k) + 1], q = /^message:"([^"]+)"(?: sentry\.release:"([^"]+)")?$/.exec(of('query')), p = of('period').split('..'), limit = Number(of('limit'));
        assert.ok(a[0] === 'log' && a[1] === 'list' && q && limit >= 1 && limit <= 1000, a.join(' '));
        asked.push(of('query'));
        // (a message's filter also lets longer ones through)
        const d = all.filter((e) => e.message.indexOf(q[1]) >= 0 && (!q[2] || e['sentry.release'] === q[2]) && (p.length < 2 || (Date.parse(e.timestamp) >= Date.parse(p[0]) && Date.parse(e.timestamp) < Date.parse(p[1]))));
        return JSON.stringify({ data: d.slice(0, limit), hasMore: d.length > limit });
    };
}

test('the report: of each release all that was sent, however much the newer one sent; only what has that very message, each once', () => {
    const base = Date.now() - 20 * 86400000, when = (s) => new Date(base + Math.floor(s) * 1000).toISOString().slice(0, 19) + '+00:00';
    const sent = (r, m, n, from, every) => Array.from({ length: n }, (x, i) => ({ timestamp: when(from + i * every), message: m, 'sentry.release': 'cmocan-tidal@' + r, 'tags[ms,number]': 5, cmd: 'search', state: 'playing', 'tags[rss_mb,number]': 50 }));
    // (several a second: the pages' edges fall into one)
    const all = sent('0.1.8', 'car', 1, 0, 1).concat(sent('0.1.9', 'car', 2, 10, 1), sent('0.1.10', 'car', 2, 9000, 1), sent('0.1.9', 'command', 30, 20, 1), sent('0.1.10', 'command', 2500, 9000, 0.3), sent('0.1.10', 'sample', 12, 9000, 60), sent('0.1.10', 'app sample', 12, 9000, 60), sent('0.1.10', 'no sound', 3, 9000, 60));
    const asked = [], got = R.read('30d', commandLine(all, asked)), count = (r, m) => got.filter((e) => e['sentry.release'] === 'cmocan-tidal@' + r && e.message === m).length;
    assert.deepStrictEqual([count('0.1.8', 'car'), count('0.1.9', 'command'), count('0.1.10', 'command'), count('0.1.10', 'sample'), count('0.1.10', 'app sample'), count('0.1.10', 'no sound')], [0, 30, 2500, 12, 12, 3]);
    const row = R.compare(got.map(R.entry)).rows.filter((r) => r.name === 'command: search')[0];
    assert.deepStrictEqual([row.old.n, row.new.n, row.verdict], [30, 2500, 'same']);
    const two = []; R.read('30d', commandLine(all, two), '0.1.8', '0.1.10');
    assert.ok(two.every((q) => /@0\.1\.(8|10)"$/.test(q)), 'the ones asked for: no other is read');
    assert.throws(() => R.read('30d', commandLine(sent('0.1.9', 'car', 2, 0, 1), [])), /two releases are needed/);
});

run();

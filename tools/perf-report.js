#!/usr/bin/env node
'use strict';
/**
 * perf-report.js - did a release make anything slower? Reads what the debug log sent to the project's Sentry and puts two
 * releases of the service next to each other (app and service have the same number).
 *
 *   node tools/perf-report.js [--period 30d] [--old 0.1.10 --new 0.1.11]     (needs the Sentry CLI `sentry`, logged in)
 *   node tools/perf-report.js --from entries.json                            entries saved before (a list, or {"data": [..]})
 *   --save FILE   keep what was read      --json   the table as JSON
 *
 * Without --old and --new: the two newest releases with entries. A line is WORSE when both have at least MIN values and the new one's
 * middle value is more than WORSE_BY above the old one's, and by more than what the measure's own noise is (`least`); fewer values:
 * "few", no verdict. The exit code is 1 when one is WORSE. Two drives are never the same (another network, other songs): a
 * WORSE line says where to look, not why.
 */
const fs = require('fs');
const { execFileSync } = require('child_process');

const TARGET = 'cosmin-mocan/tidal-car', MIN = 10, WORSE_BY = 0.25;
const NUMBERS = ['ms', 'n', 'p50_ms', 'p95_ms', 'max_ms', 'xruns', 'late_ms', 'ticks', 'started_ms', 'first_status_ms', 'first_draw_ms', 'app_mb', 'app_cpu_pct', 'rss_mb', 'cgroup_mb', 'cpu_pct', 'cpu_service_pct', 'cpu_player_pct',
    'load1', 'iowait_pct', 'disk_write_mb', 'throttled_ms'];
const TEXTS = ['what', 'why', 'cmd', 'host', 'state', 'error', 'source'];

/** the measures: of: an entry's value or null, one list a name; least: a smaller difference than this is none */
const MEASURES = [
    { of: (e) => (e.m === 'start' ? ['until sound: ' + (e.why === 'next' || e.why === 'prev' || e.why === 'jump' ? 'next' : e.why), e.ms] : null), unit: 'ms', least: 100 },
    { of: (e) => (e.m === 'silence' ? ['silences: how long', e.ms] : null), unit: 'ms', least: 200 },
    { of: (e) => (e.m === 'command' && !e.error ? ['command: ' + e.cmd, e.ms] : null), unit: 'ms', least: 50 },
    { of: (e) => (e.m === 'http' && !e.error ? ['internet: ' + e.host, e.ms] : null), unit: 'ms', least: 100 },
    { of: (e) => (e.m === 'perf' ? [e.what + ', most of them', e.p50_ms] : null), unit: 'ms', least: 2 },
    { of: (e) => (e.m === 'perf' ? [e.what + ', the slow ones', e.p95_ms] : null), unit: 'ms', least: 10 },
    { of: (e) => (e.m === 'sound of a song' ? ['sound: runs dry a song', e.xruns] : null), unit: '', least: 1 },
    { of: (e) => (e.m === 'sound of a song' ? ['sound: most late in a song', e.late_ms] : null), unit: 'ms', least: 5 },
    { of: (e) => (e.m === 'car' ? ['start: the service', e.started_ms] : null), unit: 'ms', least: 200 },
    { of: (e) => (e.m === 'app about' ? ['start: the app, to the service\'s first answer', e.first_status_ms] : null), unit: 'ms', least: 200 },
    { of: (e) => (e.m === 'app about' ? ['start: the app\'s first picture', e.first_draw_ms] : null), unit: 'ms', least: 50 },
    { of: (e) => (e.m === 'app sample' ? ['the app: memory', e.app_mb] : null), unit: 'MB', least: 5 },
    { of: (e) => (e.m === 'app sample' ? ['the app: processor', e.app_cpu_pct] : null), unit: '%', least: 2 },
].concat([['rss_mb', 'the service: memory', 'MB', 5], ['cgroup_mb', 'service and player: memory', 'MB', 10], ['cpu_service_pct', 'the service: processor', '%', 2], ['cpu_player_pct', 'the player: processor', '%', 2],
    ['cpu_pct', 'the whole unit: processor', '%', 10], ['throttled_ms', 'held back by our limit, a minute', 'ms', 50], ['disk_write_mb', 'written to the storage, a minute', 'MB', 2]]
    .map((x) => ({ of: (e) => (e.m === 'sample' && e.state === 'playing' ? [x[1] + ', playing', e[x[0]]] : null), unit: x[2], least: x[3] })));

/** an entry of the CLI's as { t, m, release, and its fields } */
function entry(d) {
    const e = { t: String(d.timestamp || ''), m: d.message, release: String(d['sentry.release'] || '').replace(/^.*@/, '') };
    NUMBERS.forEach((k) => { const v = d['tags[' + k + ',number]']; if (v !== null && v !== undefined && v !== '' && isFinite(v)) e[k] = Number(v); });
    TEXTS.forEach((k) => { if (d[k]) e[k] = String(d[k]); });
    return e;
}
const order = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const middle = (v) => { const s = v.slice().sort((a, b) => a - b), i = Math.floor(s.length / 2); return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

/** entries (entry()) -> { old, new, rows: [{ name, unit, old: {n, mid}, new: {n, mid}, change, verdict }] } */
function compare(entries, oldR, newR) {
    const releases = Object.keys(entries.reduce((o, e) => { if (/^\d+\.\d+\.\d+$/.test(e.release)) o[e.release] = 1; return o; }, {})).sort(order);
    const b = newR || releases[releases.length - 1], a = oldR || releases.filter((r) => b && order(r, b) < 0).pop();
    if (!a || !b) throw new Error('two releases are needed; there is ' + (releases.join(', ') || 'none'));
    const rows = {};
    entries.forEach((e) => {
        if (e.release !== a && e.release !== b) return;
        MEASURES.forEach((m) => {
            const x = m.of(e);
            if (!x || typeof x[1] !== 'number') return;
            const r = rows[x[0]] = rows[x[0]] || { name: x[0], unit: m.unit, least: m.least, a: [], b: [] };
            r[e.release === a ? 'a' : 'b'].push(x[1]);
        });
    });
    return { old: a, new: b, rows: Object.keys(rows).sort().map((k) => {
        const r = rows[k], of = (v) => ({ n: v.length, mid: v.length ? Math.round(middle(v) * 10) / 10 : null }), x = of(r.a), y = of(r.b);
        const d = x.n && y.n ? y.mid - x.mid : null, far = d !== null && Math.abs(d) > r.least && Math.abs(d) > x.mid * WORSE_BY;
        return { name: k, unit: r.unit, old: x, new: y, change: d !== null && x.mid > 0 ? Math.round(d / x.mid * 100) : null,
            verdict: !x.n || !y.n ? 'only one' : x.n < MIN || y.n < MIN ? 'few' : !far ? 'same' : d > 0 ? 'WORSE' : 'better' };
    }) };
}
function table(c) {
    const pad = (s, n) => { s = String(s); while (s.length < n) s += ' '; return s; }, left = (s, n) => { s = String(s); while (s.length < n) s = ' ' + s; return s; };
    const w = Math.max.apply(null, c.rows.map((r) => r.name.length).concat(7)), cell = (x, u) => left(x.n ? x.mid + (u ? ' ' + u : '') : '-', 11) + left('(' + x.n + ')', 7);
    return [pad('measure', w) + left(c.old, 18) + left(c.new, 18) + left('change', 9)].concat(c.rows.map((r) => pad(r.name, w) + cell(r.old, r.unit) + cell(r.new, r.unit) + left(r.change === null ? '' : (r.change > 0 ? '+' : '') + r.change + ' %', 9) + '  ' + (r.verdict === 'same' ? '' : r.verdict))).join('\n');
}

/** what the debug log sent, message by message: the CLI gives 1000 entries at most at once */
function read(period, run) {
    const fields = ['timestamp', 'message', 'sentry.release'].concat(NUMBERS.map((k) => 'tags[' + k + ',number]'), TEXTS).join(',');
    return ['start', 'silence', 'command', 'http', 'perf', 'sound of a song', 'car', 'app about', 'app sample', 'sample'].reduce((l, m) => {
        const r = JSON.parse(run(['log', 'list', TARGET, '--period', period, '--fresh', '--limit', '1000', '--query', 'message:"' + m + '"', '--json', '--fields', fields]));
        const d = Array.isArray(r) ? r : r.data || [];
        if (r.hasMore || d.length === 1000) console.error('"' + m + '": only the newest ' + d.length + ' of --period ' + period);
        return l.concat(d.filter((x) => x.message === m));
    }, []);
}

function main(argv) {
    const o = { period: '30d' };
    for (let i = 0; i < argv.length; i++) {
        const k = argv[i].replace(/^--/, '');
        if (k === 'json') o.json = true;
        else if (['period', 'old', 'new', 'from', 'save'].indexOf(k) >= 0 && argv[i + 1]) o[k] = argv[++i];
        else { console.error('usage: perf-report.js [--period 30d] [--old X --new Y] [--from FILE] [--save FILE] [--json]'); return 2; }
    }
    const env = Object.assign({}, process.env, { SENTRY_CLI_NO_TELEMETRY: '1', DO_NOT_TRACK: '1' });
    const raw = o.from ? JSON.parse(fs.readFileSync(o.from, 'utf8')) : read(o.period, (a) => execFileSync('sentry', a, { env: env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }));
    const list = Array.isArray(raw) ? raw : raw.data;
    if (o.save) fs.writeFileSync(o.save, JSON.stringify(list));
    const c = compare(list.map(entry), o.old, o.new);
    console.log(o.json ? JSON.stringify(c, null, 2) : table(c));
    return c.rows.some((r) => r.verdict === 'WORSE') ? 1 : 0;
}

module.exports = { compare: compare, entry: entry, table: table, read: read, MIN: MIN };
if (require.main === module) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; } }

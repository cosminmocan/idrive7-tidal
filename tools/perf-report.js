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
 * Without --old and --new: the two newest releases with entries; each is read by itself, so that much of one leaves room for the
 * other. What the app measured counts for the app's own version. A line is WORSE when both have at least MIN values and the new one's
 * middle value is more than WORSE_BY above the old one's, and by more than what the measure's own noise is (`least`); fewer values:
 * "few", no verdict. What goes wrong now and then (runs dry, silences, failures) does not move a middle value: of these the share is
 * compared, and it is WORSE also where there was none before; a difference that chance alone makes this often (two standard errors) is
 * none. The exit code is 1 when one is WORSE. Two drives are never the same (another network, other songs): a WORSE line says where
 * to look, not why.
 */
const fs = require('fs');
const { execFileSync } = require('child_process');

const TARGET = 'cosmin-mocan/tidal-car', MIN = 10, WORSE_BY = 0.25, LONG_MS = 5000;
const LIMIT = 1000, PAGES = 20;         // entries the command line gives at most at once; so often it is asked for older ones
const NUMBERS = ['ms', 'n', 'p50_ms', 'p95_ms', 'max_ms', 'xruns', 'late_ms', 'ticks', 'started_ms', 'first_status_ms', 'first_draw_ms', 'app_mb', 'app_cpu_pct', 'rss_mb', 'cgroup_mb', 'cpu_pct', 'cpu_service_pct', 'cpu_player_pct',
    'load1', 'status', 'iowait_pct', 'disk_write_mb', 'throttled_ms', 'span_s', 'player_cpu_pct', 'eq_cpu_pct'];
const TEXTS = ['what', 'why', 'cmd', 'host', 'state', 'error', 'source', 'version', 'equalizer', 'kind'];
const MESSAGES = ['start', 'no sound', 'silence', 'command', 'http', 'perf', 'sound of a song', 'car', 'app about', 'app sample', 'sample'];

/**
 * The measures: of: an entry's value or null, one list a name; least: a smaller difference than this is none. per: counted, not
 * measured: [name, how many it adds, out of how many it adds], told per 100; 'one': each is one of them or not, 'any': one may have several.
 */
// (a request the server refused has no error, only its status)
const bad = (e) => !!e.error || e.status >= 400;
const failed = (what, e) => [[what + ': all', bad(e) ? 1 : 0, 1]].concat(e.cmd || e.host ? [[what + ': ' + (e.cmd || e.host), bad(e) ? 1 : 0, 1]] : []);
/** a song's equalizer: 'on' or 'off'; null: none told, or changed in the middle */
const bands = (e) => (e.m !== 'sound of a song' || !e.equalizer || e.equalizer === 'changed' ? null : e.equalizer === 'off' ? 'off' : 'on');
/** a song that did not sound: not one that was skipped before it could */
const mute = (e) => e.m === 'no sound' && (!!e.error || e.ms > LONG_MS);
const MEASURES = [
    { per: 'one', of: (e) => (e.m === 'start' && e.ms !== undefined ? [['until sound: over ' + LONG_MS / 1000 + ' s, of 100', e.ms > LONG_MS ? 1 : 0, 1]] : []), least: 5 },
    { per: 'one', of: (e) => (e.m === 'start' || mute(e) ? [['songs that never sounded, of 100', e.m === 'start' ? 0 : 1, 1]] : []), least: 2 },
    { per: 'any', of: (e) => (e.m === 'start' ? [['silences: in 100 songs', 0, 1]] : e.m === 'silence' ? [['silences: in 100 songs', 1, 0]] : []), least: 5 },
    { per: 'one', of: (e) => (e.m === 'sound of a song' && e.xruns !== undefined ? [['sound: songs that ran dry, of 100', e.xruns > 0 ? 1 : 0, 1]] : []), least: 5 },
    { per: 'one', of: (e) => (e.m === 'command' ? failed('failed, of 100 commands', e) : []), least: 2 },
    { per: 'one', of: (e) => (e.m === 'http' ? failed('failed, of 100 requests', e) : []), least: 2 },
    { of: (e) => (e.m === 'start' ? ['until sound: ' + (e.why === 'next' || e.why === 'prev' || e.why === 'jump' ? 'next' : e.why), e.ms] : null), unit: 'ms', least: 100 },
    { of: (e) => (e.m === 'silence' ? ['silences: how long', e.ms] : null), unit: 'ms', least: 200 },
    { of: (e) => (e.m === 'command' && !e.error ? ['command: ' + e.cmd, e.ms] : null), unit: 'ms', least: 50 },
    { of: (e) => (e.m === 'http' && !bad(e) ? ['internet: ' + e.host, e.ms] : null), unit: 'ms', least: 100 },
    { of: (e) => (e.m === 'perf' ? [e.what + ', most of them', e.p50_ms] : null), unit: 'ms', least: 2 },
    { of: (e) => (e.m === 'perf' ? [e.what + ', the slow ones', e.p95_ms] : null), unit: 'ms', least: 10 },
    { of: (e) => (e.m === 'sound of a song' ? ['sound: runs dry a song', e.xruns] : null), unit: '', least: 1 },
    { of: (e) => (e.m === 'sound of a song' ? ['sound: most late in a song', e.late_ms] : null), unit: 'ms', least: 5 },
    // (with and without it, one below the other: what the equalizer costs; not of a video, whose player does much more)
    { of: (e) => (bands(e) && e.kind !== 'video' ? ['a song: processor, equalizer ' + bands(e) + ', all of the player', e.player_cpu_pct] : null), unit: '%', least: 1 },
    { of: (e) => (bands(e) && e.kind !== 'video' ? ['a song: processor, equalizer ' + bands(e) + ', the equalizer alone', e.eq_cpu_pct] : null), unit: '%', least: 0.3 },
    { of: (e) => (e.m === 'car' ? ['start: the service', e.started_ms] : null), unit: 'ms', least: 200 },
    { of: (e) => (e.m === 'app about' ? ['start: the app, to the service\'s first answer', e.first_status_ms] : null), unit: 'ms', least: 200 },
    { of: (e) => (e.m === 'app about' ? ['start: the app\'s first picture', e.first_draw_ms] : null), unit: 'ms', least: 50 },
    { of: (e) => (e.m === 'app sample' ? ['the app: memory', e.app_mb] : null), unit: 'MB', least: 5 },
    { of: (e) => (e.m === 'app sample' ? ['the app: processor', e.app_cpu_pct] : null), unit: '%', least: 2 },
].concat([['rss_mb', 'the service: memory', 'MB', 5], ['cgroup_mb', 'service and player: memory', 'MB', 10], ['cpu_service_pct', 'the service: processor', '%', 2], ['cpu_player_pct', 'the player: processor', '%', 2],
    ['cpu_pct', 'the whole unit: processor', '%', 10], ['throttled_ms', 'held back by our limit, a minute', 'ms', 50], ['disk_write_mb', 'written to the storage, a minute', 'MB', 2]]
    .map((x) => ({ of: (e) => (e.m === 'sample' && e.state === 'playing' ? [x[1] + ', playing', / a minute$/.test(x[1]) ? minute(e, x[0]) : e[x[0]]] : null), unit: x[2], least: x[3] })));
/** what has grown since the sample before, a minute: the first one after a stop covers much more than that */
function minute(e, k) { return e.span_s > 0 && e[k] !== undefined ? e[k] * 60 / e.span_s : undefined; }

/** an entry of the CLI's as { t, m, service (the release that sent it), release (the one it is about: the app may be another), and its fields } */
function entry(d) {
    const e = { t: String(d.timestamp || ''), m: d.message, service: String(d['sentry.release'] || '').replace(/^.*@/, '') };
    NUMBERS.forEach((k) => { const v = d['tags[' + k + ',number]']; if (v !== null && v !== undefined && v !== '' && isFinite(v)) e[k] = Number(v); });
    TEXTS.forEach((k) => { if (d[k]) e[k] = String(d[k]); });
    e.release = e.source === 'app' && e.version ? e.version : e.service;
    return e;
}
const order = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const middle = (v) => { const s = v.slice().sort((a, b) => a - b), i = Math.floor(s.length / 2); return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

/** the two releases: the ones asked for, or the newest of these and the one before it */
function pick(all, oldR, newR) {
    const releases = all.filter((r, i) => /^\d+\.\d+\.\d+$/.test(r) && all.indexOf(r) === i).sort(order);
    const b = newR || releases[releases.length - 1], a = oldR || releases.filter((r) => b && order(r, b) < 0).pop();
    if (!a || !b) throw new Error('two releases are needed; there is ' + (releases.join(', ') || 'none'));
    return [a, b];
}
/** a counted measure's row; r.a, r.b: [how many, out of how many] */
function share(r) {
    const of = (v) => ({ n: v[1], mid: v[1] ? Math.round(v[0] / v[1] * 1000) / 10 : null }), x = of(r.a), y = of(r.b);
    const row = { name: r.name, unit: '', old: x, new: y, change: x.mid > 0 && y.n ? Math.round((y.mid - x.mid) / x.mid * 100) : null };
    if (!x.n || !y.n) return Object.assign(row, { verdict: 'only one' });
    const p = (r.a[0] + r.b[0]) / (x.n + y.n), chance = 200 * Math.sqrt((r.per === 'one' ? p * (1 - p) : p) * (1 / x.n + 1 / y.n)), d = y.mid - x.mid;
    const far = Math.abs(d) > Math.max(r.least, chance, x.mid * WORSE_BY);
    return Object.assign(row, { verdict: x.n < MIN || y.n < MIN ? 'few' : !far ? 'same' : d > 0 ? 'WORSE' : 'better' });
}
/** entries (entry()) -> { old, new, rows: [{ name, unit, old: {n, mid}, new: {n, mid}, change, verdict }] } */
function compare(entries, oldR, newR) {
    const two = pick(entries.map((e) => e.service), oldR, newR), a = two[0], b = two[1];
    const rows = {};
    entries.forEach((e) => {
        if (e.release !== a && e.release !== b) return;
        const at = e.release === a ? 'a' : 'b';
        MEASURES.forEach((m) => {
            if (m.per) {
                m.of(e).forEach((x) => { const r = rows[x[0]] = rows[x[0]] || { name: x[0], per: m.per, least: m.least, a: [0, 0], b: [0, 0] }; r[at][0] += x[1]; r[at][1] += x[2]; });
                return;
            }
            const x = m.of(e);
            if (!x || typeof x[1] !== 'number') return;
            const r = rows[x[0]] = rows[x[0]] || { name: x[0], unit: m.unit, least: m.least, a: [], b: [] };
            r[at].push(x[1]);
        });
    });
    return { old: a, new: b, rows: Object.keys(rows).sort().map((k) => {
        if (rows[k].per) return share(rows[k]);
        const r = rows[k], of = (v) => ({ n: v.length, mid: v.length ? Math.round(middle(v) * 100) / 100 : null }), x = of(r.a), y = of(r.b);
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

/** the time a period begins: '30d', or a range's own start */
function begins(period, now) {
    const m = /^(\d+)([mhdw])$/.exec(period);
    return m ? new Date(now - m[1] * { m: 60000, h: 3600000, d: 86400000, w: 7 * 86400000 }[m[2]]).toISOString().slice(0, 19) + 'Z' : period.split('..')[0];
}
/** all entries of a query: the newest LIMIT, then the ones up to the oldest of these, and so on */
function pages(query, period, run) {
    const fields = ['sentry.item_id', 'timestamp', 'message', 'sentry.release'].concat(NUMBERS.map((k) => 'tags[' + k + ',number]'), TEXTS).join(',');
    const from = begins(period, Date.now()), seen = {}, all = [];
    for (let i = 0, span = period; i < PAGES; i++) {
        const r = JSON.parse(run(['log', 'list', TARGET, '--period', span, '--fresh', '--limit', String(LIMIT), '--query', query, '--json', '--fields', fields])), d = Array.isArray(r) ? r : r.data || [];
        const more = d.filter((x) => !seen[x['sentry.item_id']]);
        more.forEach((x) => { seen[x['sentry.item_id']] = true; all.push(x); });
        if (d.length < LIMIT) return all;
        if (!more.length) break;
        // (to the second, and that one once more: there may be others in it)
        const oldest = d.map((x) => Date.parse(x.timestamp)).reduce((a, b) => Math.min(a, b));
        span = from + '..' + new Date(oldest + 1000).toISOString().slice(0, 19) + 'Z';
    }
    console.error(query + ': there are more than these ' + all.length + ', the older ones are not in it');
    return all;
}
/** what the debug log sent of two releases (without oldR and newR the two newest: each start tells its own in `car`), message by message */
function read(period, run, oldR, newR) {
    const only = (m, l) => l.filter((x) => x.message === m);
    const two = oldR && newR ? [oldR, newR] : pick(only('car', pages('message:"car"', period, run)).map((x) => entry(x).service), oldR, newR);
    return two.reduce((l, v) => MESSAGES.reduce((k, m) => k.concat(only(m, pages('message:"' + m + '" sentry.release:"cmocan-tidal@' + v + '"', period, run))), l), []);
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
    const raw = o.from ? JSON.parse(fs.readFileSync(o.from, 'utf8')) : read(o.period, (a) => execFileSync('sentry', a, { env: env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }), o.old, o.new);
    const list = Array.isArray(raw) ? raw : raw.data;
    if (o.save) fs.writeFileSync(o.save, JSON.stringify(list));
    const c = compare(list.map(entry), o.old, o.new);
    console.log(o.json ? JSON.stringify(c, null, 2) : table(c));
    return c.rows.some((r) => r.verdict === 'WORSE') ? 1 : 0;
}

module.exports = { compare: compare, entry: entry, table: table, read: read, MIN: MIN, LIMIT: LIMIT };
if (require.main === module) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; } }

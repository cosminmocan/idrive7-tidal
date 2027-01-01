'use strict';
/**
 * debuglog.js - the debug log (contract 9): while the driver has it on (prefs.debugLog, off by default), what the service
 * and the app log, what is played and asked for, and how the head unit does are kept in the state folder and sent to the project's
 * Sentry (debugdest.js) by itself. Everything goes through debugclean.js before it is written and again before it is sent: nothing
 * of the login; what cannot be cleaned is dropped. Off: nothing is recorded, and what was is deleted.
 *
 *   const dl = createDebugLog({ dir, dest: { url, key } | null, on, version, netx, busy(), snapshot() -> [[name, fields]], sample() -> fields,
 *                               playing(), space() -> { avail } | null, sessionFile, secrets, secretFiles, now, mono,
 *                               anew() });   anew: turned on, or the login ended: what was measured before is not told
 *   dl.available             there is somewhere to send it to; without, nothing here does anything
 *   dl.on() / dl.setOn(v)
 *   dl.line(text)            a line of the service's log
 *   dl.event(name, fields)   a measurement; the fields' names are debugclean.js's FIELDS
 *   dl.app({ version, lines: [{ level, text, data }] })   what the app hands over (the `debug` command)
 *   dl.learn(value | object) a secret (debugclean.js)
 *   dl.wipe()                the login ended: what is kept is deleted, unsent; it stays on, as another install
 *   dl.watch(netx)           netx, its requests told (host, status, how long) and what they carry of the login learned
 *   dl.start() / dl.close()
 *
 * On the disk: <dir>/<n>.jsonl, 64 KB each, 5 MB at most (the oldest goes first), none written while the storage has less than
 * 1 GB free; an entry a line: { t, l, m, a }; and state.json: the install's random id (made when turned on) and how far the
 * oldest file is sent. A file goes once it is sent.
 *
 * Sending: Sentry's envelope with one `log` item, at most 100 entries, a minute apart (a few seconds while more waits); only
 * online and while the music does not wait for the network (busy()). An envelope that is lost goes again later, one the
 * server refuses for good is dropped, and its wait (429, Retry-After, X-Sentry-Rate-Limits) is kept. An answer lost on
 * its way back means the entries are there twice. While no name of the account is known (session.json's `names`), what the app
 * shows by name (a playlist's or a page's title, a message) is left out: nobody could tell whether the driver's is in it. No user and no address are in it, and Sentry is not asked to note the one it
 * came from (`ingest_settings` left out); that it does not keep it is also a setting of the project there.
 * Node 8.9.4.
 */
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');
const { rmrf } = require('./state');
const { createCleaner } = require('./debugclean');

const MAX_BYTES = 5 * 1024 * 1024, FILE_BYTES = 64 * 1024;
const BATCH = 100;                       // entries an envelope (Sentry's limit)
const FLUSH_MS = 2000;                   // entries wait this long in memory (one that tells of a failure does not)
const SEND_MS = 60000, MORE_MS = 5000, FIRST_MS = 20000;
const SAMPLE_MS = 60000, IDLE_EACH = 5;   // a sample a minute while something plays, every fifth one else
const SPACE_MS = 10 * 60000, SPACE_MIN = 1024 * 1024 * 1024;
const WAITING = 1000;                    // entries in memory while it is not known whether there is room
const PER_MINUTE = 600;                  // more entries than this in a minute are only counted
const HOLD_MAX_MS = 30 * 60000, REFUSED_MS = 60 * 60000;
const APP_LINES = 100;
const TEXT_MAX = 1000;                   // (a stack)
const BAD = /\b(?:error|failed|broke|refused|could not|cannot|not (?:available|started|kept|added|looked up)|stalled|lost|SIG[A-Z]{3,6}|exited, code [1-9]|client ended|ran dry|offline)\b|Error\b/i;
const LEVEL = { info: 9, warn: 13, error: 17 };

function createDebugLog(o) {
    const now = o.now || Date.now, mono = o.mono || require('./mono');
    const dir = o.dir, dest = o.dest || null;
    const sendMs = o.sendMs || SEND_MS, moreMs = o.moreMs || MORE_MS, firstMs = o.firstMs || FIRST_MS;
    const maxBytes = o.maxBytes || MAX_BYTES, fileBytes = o.fileBytes || FILE_BYTES;
    let on = false, run = 1;             // run: another one each time it is turned on or off (an answer from before does not count)
    let st = null, files = [], room = null, spaceAt = null, samples = 0, clean = null, trace = null;
    let mem = [], flushTimer = null, sendTimer = null, statsTimer = null, sending = 0, started = false, closed = false, fresh = true;
    let holdUntil = 0, fails = 0, minute = 0, inMinute = 0, dropped = 0, left = 0, said = {};

    const file = (n) => path.join(dir, n + '.jsonl');
    // (their sizes are kept: 80 files are not looked at with every write)
    const sizes = {};
    const size = (n) => { if (sizes[n] === undefined) { try { sizes[n] = fs.statSync(file(n)).size; } catch (e) { sizes[n] = 0; } } return sizes[n]; };
    const total = () => files.reduce((n, f) => n + size(f), 0);
    function saveState() {
        const tmp = path.join(dir, 'state.tmp');
        try { fs.writeFileSync(tmp, JSON.stringify(st) + '\n', { mode: 0o600 }); fs.renameSync(tmp, path.join(dir, 'state.json')); } catch (e) { /* full or read-only: sent twice at worst */ }
    }
    function open(knows) {
        try { fs.mkdirSync(dir, 0o700); } catch (e) { /* there */ }
        let s;
        try { s = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')); } catch (e) { s = null; }
        const good = s && typeof s === 'object' && /^[0-9a-f]{32}$/.test(s.install) && s.sent >= 0;
        st = good ? { install: s.install, file: s.file, sent: s.sent } : { install: crypto.randomBytes(16).toString('hex'), file: 0, sent: 0 };
        files = [];
        try { files = fs.readdirSync(dir).map((n) => /^(\d{1,9})\.jsonl$/.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b); } catch (e) { /* none */ }
        if (st.file !== files[0]) { st.file = files[0] || 0; st.sent = 0; }
        clean = knows || createCleaner({ sessionFile: o.sessionFile, secrets: (o.secrets || []).concat(dest.key), files: o.secretFiles });
        trace = crypto.randomBytes(16).toString('hex');
        mem = []; if (!knows) { holdUntil = 0; fails = 0; } inMinute = 0; dropped = 0; said = {}; fresh = true; room = null; spaceAt = null; samples = 0;
        saveState();
    }

    /* ---------- in ---------- */
    /** the fields that may be told now: what the app shows by name only while the account's own is known */
    function told(f) {
        if (!f || f.source !== 'app' || (f.title === undefined && f.message === undefined) || clean.named()) return f;
        const x = Object.assign({}, f);
        delete x.title; delete x.message;
        return x;
    }
    function add(level, m, fields) {
        if (closed) return;
        const t = mono();
        if (t - minute >= 60000) { minute = t; inMinute = 0; }
        if (++inMinute > PER_MINUTE) { dropped++; return; }
        let e;
        try {
            e = { t: now(), l: level, m: clean.text(m, TEXT_MAX) };
            const a = clean.fields(told(fields));
            if (a) e.a = a;
        } catch (x) { left++; return; }
        if (!e.m) return;
        mem.push(JSON.stringify(e) + '\n');
        if (mem.length > WAITING) { mem.shift(); dropped++; }
        if (level !== 'info') return flush();
        if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
    }
    function line(text) { if (on && !/^debug log:/.test(text)) add(BAD.test(text) ? 'warn' : 'info', text, { source: 'service' }); }
    function event(name, fields) { if (on) add(fields && fields.error ? 'warn' : 'info', name, Object.assign({ source: 'service' }, fields)); }
    function app(r) {
        if (!on) return;
        if (r.version !== said.app) { said.app = r.version; event('app', { version: r.version }); }
        (r.lines || []).slice(0, APP_LINES).forEach((l) => add(l.level === 'info' && !l.data && BAD.test(l.text) ? 'warn' : l.level, l.text, Object.assign({}, l.data, { source: 'app' })));
    }
    function flush() {
        clearTimeout(flushTimer); flushTimer = null;
        if (!on || !mem.length || room === null) return;
        if (!room) { dropped += mem.length; mem = []; return; }
        const text = Buffer.from(mem.join(''));
        mem = [];
        // (a new file after a start: the last one may end in half a line)
        if (fresh || !files.length || size(files[files.length - 1]) + text.length > fileBytes) files.push((files.length ? files[files.length - 1] : 0) + 1);
        fresh = false;
        try { const n = files[files.length - 1], was = size(n); fs.appendFileSync(file(n), text, { mode: 0o600 }); sizes[n] = was + text.length; } catch (e) { /* no room: these are lost */ }
        while (files.length > 1 && total() > maxBytes) gone(files[0]);
        if (st.file !== files[0]) { st.file = files[0]; st.sent = 0; saveState(); }
    }
    function gone(n) { rmrf(file(n)); delete sizes[n]; files = files.filter((f) => f !== n); }

    /** whether the storage has room (the rule of the kept songs, saved.js); not known: as if it had none */
    function look() {
        const r = run;
        spaceAt = mono();
        return Promise.resolve().then(() => o.space()).catch(() => null).then((v) => {
            if (r !== run || closed) return null;
            room = !!v && v.avail >= SPACE_MIN;
            if (mem.length) flush();
            return v;
        });
    }

    /* ---------- the requests, as they go by ---------- */
    const LOGIN = /(?:token|secret|code|verifier|challenge|password|user|session)/i;
    /** what a request carries of the login or of a signed address is known from here on */
    function learnFrom(q, u) {
        Object.keys(q.headers || {}).forEach((k) => { if (/^(authorization|cookie|x-tidal-token)$/i.test(k)) { const v = String(q.headers[k]); clean.learn(v.replace(/^\w+\s+/, '')); } });
        const form = (t) => t.split('&').forEach((p) => { const i = p.indexOf('='), v = p.slice(i + 1); if (i > 0 && LOGIN.test(p.slice(0, i)) && v.length >= 6) clean.learn(decodeURIComponent(v.replace(/\+/g, ' '))); });
        if (typeof q.body === 'string' || Buffer.isBuffer(q.body)) form(String(q.body));
        if (u.query && !/(^|\.)api\.tidal\.com$/.test(u.hostname)) u.query.split('&').forEach((p) => { const v = p.slice(p.indexOf('=') + 1); if (v.length >= 12) clean.sign(v); });
        else if (u.query) form(u.query);
    }
    /** of an address: the host, and at TIDAL's API the path, without an account's or a session's part */
    function place(u) {
        const api = /(^|\.)(api|openapi)\.tidal\.com$/.test(u.hostname || '');
        return { host: u.hostname, path: api ? String(u.pathname).replace(/\/(users|sessions)\/[^/]+/g, '/$1/-') : undefined };
    }
    function watch(net) {
        const seen = (kind, q, fn) => {
            if (!on) return fn();
            const at = mono(), u = url.parse(String(q.url || ''));
            const t = Object.assign({ method: q.method || 'GET', kind: kind }, place(u));
            try { learnFrom(q, u); } catch (e) { /* no form: the cleaner's other rules hold */ }
            const end = (x) => event('http', Object.assign(t, { ms: Math.round(mono() - at) }, x));
            return fn().then((a) => {
                if (on) {
                    if (/\/(oauth2|sessions)\b/.test(u.pathname || '') && Buffer.isBuffer(a.body)) { try { clean.learnAll(JSON.parse(a.body.toString('utf8'))); } catch (e) { /* no JSON */ } }
                    const g = a.timing || {};
                    end({ status: a.status, kb: Buffer.isBuffer(a.body) ? a.body.length / 1024 : undefined, dns_ms: g.dns, connect_ms: g.connect, tls_ms: g.tls, reused: g.reused });
                }
                return a;
            }, (e) => { end({ error: (e && e.code) || 'error', message: e && e.message }); throw e; });
        };
        return Object.assign({}, net, { request: (q) => seen('whole', q, () => net.request(q)), openStream: (q) => seen('stream', q, () => net.openStream(q)) });
    }

    /* ---------- out ---------- */
    /** the next entries: { entries, file, end (the byte after them), last (the file ends there) }, or null */
    function next() {
        if (!files.length) return null;
        const n = files[0];
        let b;
        try { b = fs.readFileSync(file(n)); } catch (e) { b = Buffer.alloc(0); }
        let at = n === st.file ? st.sent : 0;
        const entries = [];
        while (entries.length < BATCH) {
            const nl = b.indexOf(10, at);
            if (nl < 0) break;
            try { const e = JSON.parse(b.toString('utf8', at, nl)); if (e && e.t > 0 && LEVEL[e.l] && typeof e.m === 'string') entries.push(e); } catch (x) { /* cut by a power loss */ }
            at = nl + 1;
        }
        return { entries: wash(entries), file: n, end: at, last: b.indexOf(10, at) < 0 };
    }
    /** cleaned once more, with what is known of the login now; and nothing that only shows when the lines are put together */
    function wash(entries) {
        const out = [];
        entries.forEach((e) => { try { out.push({ t: e.t, l: e.l, m: clean.text(e.m, TEXT_MAX), a: clean.fields(told(e.a)) }); } catch (x) { left++; } });
        const bad = clean.across(out.map((e) => e.m));
        left += bad.length;
        return out.filter((e, i) => bad.indexOf(i) < 0);
    }
    function envelope(entries) {
        const val = (v) => ({ value: v, type: typeof v === 'string' ? 'string' : typeof v === 'boolean' ? 'boolean' : Math.floor(v) === v ? 'integer' : 'double' });
        const items = entries.map((e, i) => {
            const a = { install: val(st.install), 'sentry.release': val('cmocan-tidal@' + o.version), 'sentry.timestamp.sequence': val(i) };
            Object.keys(e.a || {}).forEach((k) => { a[k] = val(e.a[k]); });
            return { timestamp: e.t / 1000, trace_id: trace, level: e.l, severity_number: LEVEL[e.l], body: e.m, attributes: a };
        });
        return JSON.stringify({ sent_at: new Date(now()).toISOString(), sdk: { name: 'cmocan-tidal', version: o.version } }) + '\n' +
            JSON.stringify({ type: 'log', item_count: items.length, content_type: 'application/vnd.sentry.items.log+json' }) + '\n' +
            JSON.stringify({ items: items }) + '\n';
    }
    function later(ms) { clearTimeout(sendTimer); if (on && started) sendTimer = setTimeout(send, ms); }
    /** these entries are done with: sent, or refused for good */
    function done(b) {
        st.file = b.file; st.sent = b.end;
        // all of it, or what is left is half a line that nothing comes behind any more
        const over = size(b.file) <= b.end || (b.last && !b.entries.length && files.length > 1);
        if (over && files[0] === b.file) { gone(b.file); st.file = files[0] || 0; st.sent = 0; }
        saveState();
    }
    /** how long the server wants to be left alone: ms, 0 for not at all */
    function asked(h, status) {
        const ra = Number(h['retry-after']);
        let s = status === 429 ? (ra > 0 ? ra : 60) : 0;
        // "60:log_item:organization, 2700:default;error:..."; no category: all of them
        String(h['x-sentry-rate-limits'] || '').split(',').forEach((l) => {
            const p = l.trim().split(':');
            if (Number(p[0]) > 0 && (!p[1] || /^(.*;)?log_(item|byte)(;.*)?$/.test(p[1]))) s = Math.max(s, Number(p[0]));
        });
        return Math.min(s, 24 * 3600) * 1000;
    }
    function send() {
        // (sending: the run an envelope is on its way for; one from before the last off and on is none of this one's)
        if (!on || !started || sending === run) return;
        later(sendMs);       // whatever happens below, it comes back here
        flush();
        const wait = holdUntil - mono();
        if (wait > 0) return later(Math.min(wait, sendMs));
        if (!files.length || !o.netx.online() || o.busy()) return later(sendMs);
        const b = next(), r = run;
        if (!b.entries.length) { done(b); return later(files.length ? moreMs : sendMs); }
        const hold = (ms) => { holdUntil = mono() + ms; };
        const retry = () => { fails++; hold(Math.min(o.retryMs ? o.retryMs * fails : 60000 * Math.pow(2, fails - 1), HOLD_MAX_MS)); };
        sending = r;
        clearTimeout(sendTimer);
        Promise.resolve().then(() => o.netx.request({ method: 'POST', url: dest.url, body: Buffer.from(envelope(b.entries)), timeoutMs: 20000, maxBytes: 64 * 1024,
            headers: { 'Content-Type': 'application/x-sentry-envelope', 'User-Agent': 'cmocan-tidal', 'X-Sentry-Auth': 'Sentry sentry_version=7, sentry_key=' + dest.key + ', sentry_client=cmocan-tidal/' + o.version } })).then((a) => {
            if (r !== run) return;
            sending = 0;
            const s = a.status, ms = asked(a.headers || {}, s);
            if (s === 429) { hold(ms); return later(sendMs); }
            if (s >= 500 || s === 408 || s < 200 || (s >= 300 && s < 400)) { retry(); return later(sendMs); }
            done(b);
            fails = 0;
            if (ms) hold(ms);
            // the project is gone or its key is: once an hour is enough to find out that it is back
            if (s === 401 || s === 403 || s === 404) hold(REFUSED_MS);
            later(files.length ? moreMs : sendMs);
        }, () => {
            // no connection, or a certificate that is not theirs (a hotel's login page, a wrong clock): later
            if (r !== run) return;
            sending = 0;
            retry();
            later(sendMs);
        });
    }

    /** how the head unit and the service do; the first one after what does not change */
    function sample() {
        if (!on) return;
        const r = run, first = samples === 0;
        if (!o.playing() && samples++ % IDLE_EACH) return;
        if (!samples) samples = 1;
        const space = spaceAt === null || mono() - spaceAt >= SPACE_MS ? look() : Promise.resolve(null);
        space.then((v) => {
            if (r !== run || !on || closed) return;
            try {
                if (first) o.snapshot().forEach((x) => event(x[0], x[1]));
                event('sample', Object.assign({ left_out: left, dropped: dropped, unsent_kb: Math.round(total() / 1024), storage: v ? v.kind : undefined, free_mb: v ? Math.round(v.avail / 1024 / 1024) : undefined }, o.sample()));
            } catch (e) { left++; }
        });
    }
    function timers() {
        clearInterval(statsTimer); clearTimeout(sendTimer);
        if (!on || !started) return;
        statsTimer = setInterval(sample, o.statsMs || SAMPLE_MS);
        later(firstMs);
        sample();
    }
    function setOn(v) {
        const w = v === true && !!dest;
        if (w === on) return;
        run++;
        if (w) { on = true; open(); if (o.anew) o.anew(); } else {
            on = false;
            clearTimeout(flushTimer); flushTimer = null;
            mem = []; files.forEach((n) => { delete sizes[n]; }); files = []; st = null; clean = null;
            rmrf(dir);
        }
        timers();
    }
    /** the login ended: none of its entries is sent any more; what is known of it stays known */
    function wipe() {
        if (!on) return;
        const knows = clean;
        run++;
        clearTimeout(flushTimer); flushTimer = null;
        files.forEach((n) => { delete sizes[n]; });
        rmrf(dir);
        open(knows);
        if (o.anew) o.anew();
        timers();
    }
    if (o.on === true && dest) { on = true; open(); } else if (fs.existsSync(dir)) rmrf(dir);
    return { available: !!dest, on: () => on, setOn: setOn, wipe: wipe, line: line, event: event, app: app, watch: watch,
        learn: (v) => { if (on) { if (v && typeof v === 'object') clean.learnAll(v); else clean.learn(v); } },
        start: () => { started = true; timers(); },
        close: () => { flush(); closed = true; started = false; clearInterval(statsTimer); clearTimeout(sendTimer); } };
}

module.exports = { createDebugLog: createDebugLog, MAX_BYTES: MAX_BYTES, APP_LINES: APP_LINES };

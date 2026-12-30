'use strict';
/**
 * live-check.js - task A7: the TIDAL client against the real TIDAL, run by the owner with their own account.
 * Not part of `make test`. Node 8.9.4 syntax, no npm packages.
 *
 *   docker run --rm -it -v "$PWD:/w" -w /w node:8.9.4-slim node tools/live-check.js [--record] [--state DIR] [--dns IP,IP]
 *
 * 1. log in with TIDAL's device login: the link is printed, as a QR code when apps/cmocan_tidal/qrcode.js (or the
 *    file in $QRCODE_JS) is there; open it on the phone and approve;
 * 2. list ten favourite tracks (compare them with the TIDAL app);
 * 3. ask for the first playable one's stream address in HIGH (the only quality since F0 dropped FLAC), download its
 *    first 256 KiB and say what it is: for MP4, whether its index (moov) comes before the audio (mdat);
 * 4. with --record, save TIDAL's raw answers, scrubbed of tokens and account data, in DIR/fixtures/ to compare
 *    with tests/fixtures/tidal/.
 *
 * 5. contract 7 (reference/plan-contract7.md, step 0): read-only questions about what its features need: the orders the
 *    favourites take, an artist's radio, albums, videos and similar ones, the user's own playlists and a playlist's
 *    ETag, TIDAL's v2 folders and saved mixes, the mood and genre pages. And, as counts alone (no title, id or link): how
 *    many of a "show more" list come of the total TIDAL gives, whether the playlists that lie in folders are in the account's
 *    listing of playlists too, what each folder counts and what comes from it, and which wrapper words and types that listing has. Nothing is written to the account.
 *
 * DIR (default reference/live-check, which git ignores) keeps the session between runs, the samples and the
 * fixtures. Name servers come from /etc/resolv.conf (the car uses mgu-uplink's lease instead).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LIB = path.join(ROOT, 'native', 'cmocan-tidal', 'lib');
const SAMPLE_BYTES = 256 * 1024;

/* ---------- what the first bytes say ---------- */

function containerOf(buf) {
    if (!buf || buf.length < 8) return buf && buf.length >= 4 && buf.slice(0, 4).toString('latin1') === 'fLaC' ? 'flac' : 'unknown';
    if (buf.slice(0, 4).toString('latin1') === 'fLaC') return 'flac';
    if (buf.slice(4, 8).toString('latin1') === 'ftyp') return 'mp4';
    return 'unknown';
}

/** the boxes from `start` to `end` (a box may run past what we have; its header is enough) */
function boxesIn(buf, start, end) {
    const out = [];
    let off = start;
    while (off + 8 <= end && out.length < 1000) {
        let size = buf.readUInt32BE(off);
        const type = buf.slice(off + 4, off + 8).toString('latin1');
        let head = 8;
        if (!/^[a-zA-Z0-9 ©]{4}$/.test(type)) break;
        if (size === 1) {
            if (off + 16 > end) { out.push({ type: type, offset: off, size: null }); break; }
            size = buf.readUInt32BE(off + 8) * 4294967296 + buf.readUInt32BE(off + 12);
            head = 16;
        } else if (size === 0) {
            size = end - off;
        }
        if (size < head) break;
        out.push({ type: type, offset: off, size: size, head: head });
        off += size;
    }
    return out;
}

function mp4Layout(buf) {
    const top = boxesIn(buf, 0, buf.length);
    const types = top.map((b) => b.type);
    const moov = types.indexOf('moov');
    const mdat = types.indexOf('mdat');
    let fragmented = types.indexOf('moof') >= 0;
    if (moov >= 0) {
        const b = top[moov];
        const end = Math.min(buf.length, b.offset + b.size);
        if (boxesIn(buf, b.offset + b.head, end).some((x) => x.type === 'mvex')) fragmented = true;
    }
    let moovBeforeMdat = null;
    if (moov >= 0 && (mdat < 0 || moov < mdat)) moovBeforeMdat = true;
    else if (mdat >= 0) moovBeforeMdat = false;
    return { boxes: types, moovBeforeMdat: moovBeforeMdat, fragmented: fragmented };
}

/* ---------- the QR code ---------- */

/**
 * The link as terminal lines, two module rows per line. Light modules are full blocks and dark ones blank, so the
 * code reads on a dark terminal. qrcode: Kazuhiko Arase's qrcode.js (the app's copy), or null.
 */
function qrLines(text, qrcode, quiet) {
    if (!qrcode) return null;
    const q = quiet === undefined ? 2 : quiet;
    const qr = qrcode(0, 'L');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const dark = (r, c) => r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c);
    const lines = [];
    for (let r = -q; r < n + q; r += 2) {
        let line = '';
        for (let c = -q; c < n + q; c++) {
            const top = !dark(r, c);
            const bottom = r + 1 < n + q ? !dark(r + 1, c) : true;
            line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
        }
        lines.push(line);
    }
    return lines;
}

function findQrcode() {
    const tries = [process.env.QRCODE_JS, path.join(ROOT, 'apps', 'cmocan_tidal', 'qrcode.js')].filter(Boolean);
    for (let i = 0; i < tries.length; i++) {
        try { return require(tries[i]); } catch (e) { /* next */ }
    }
    return null;
}

/* ---------- recordings ---------- */

const SECRET_KEY = /token|password|secret|^devicecode$|^device_code$|sessionid$|^email$|^username$|^firstname$|^lastname$|^fullname$|^nickname$|^facebookuid$|^appleuid$|^googleuid$/i;
const USER_KEY = /^(userid|user_id|uid)$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const SCRUBBED_URL = 'https://stream.example.invalid/track';
/** a playbackinfo manifest (base64): a BTS one (JSON) keeps its format with its addresses replaced; any other is dropped */
function scrubManifest(m) {
    let j = null;
    try { j = JSON.parse(Buffer.from(String(m), 'base64').toString('utf8')); } catch (e) { j = null; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return 'redacted (not a BTS manifest)';
    const out = scrub(j);
    if (Array.isArray(j.urls)) out.urls = j.urls.map(() => SCRUBBED_URL);
    return Buffer.from(JSON.stringify(out)).toString('base64');
}

/** whose playlist: no id, no name, no picture; only which fields there are */
function scrubCreator(x) {
    const out = scrub(x);
    Object.keys(out).forEach((k) => { if (typeof out[k] === 'string') out[k] = 'redacted'; });
    return Object.assign(out, { id: 0 });
}
/** a deep copy in which every object with a creator says whether that is the user (`own`): scrub() takes the id away */
function markOwn(v, userId) {
    if (Array.isArray(v)) return v.map((x) => markOwn(x, userId));
    if (!v || typeof v !== 'object') return v;
    const out = {};
    Object.keys(v).forEach((k) => { out[k] = markOwn(v[k], userId); });
    if (v.creator && typeof v.creator === 'object') out.own = typeof v.creator.id === 'number' ? v.creator.id === userId : null;
    return out;
}
/** a page's modules in a line each: TYPE "title": items */
function moduleFacts(j) {
    const out = [];
    ((j && Array.isArray(j.rows) && j.rows) || []).forEach((r) => ((r && r.modules) || []).forEach((m) => {
        const items = m && m.pagedList && Array.isArray(m.pagedList.items) ? m.pagedList.items : m && Array.isArray(m.items) ? m.items : [];
        if (m) out.push(m.type + ' "' + (m.title || '') + '": ' + items.length + (m.showMore ? ' (showMore)' : ''));
    }));
    return out;
}

/** a deep copy without tokens, account fields, emails, the user's id or stream addresses */
function scrub(v, key) {
    if (key === 'manifest' && typeof v === 'string') return scrubManifest(v);
    if (key === 'streamingSessionId' && typeof v === 'string') return 'redacted';
    if (Array.isArray(v)) {
        if (key === 'urls') return v.map((u) => (typeof u === 'string' ? SCRUBBED_URL : u));
        return v.map((x) => scrub(x));
    }
    if (v && typeof v === 'object') {
        const out = {};
        Object.keys(v).forEach((k) => {
            const x = v[k];
            if (SECRET_KEY.test(k) && x !== null && x !== undefined) out[k] = 'redacted';
            else if (USER_KEY.test(k) && x !== null && x !== undefined) out[k] = typeof x === 'number' ? 123456789 : 'redacted';
            else if (k === 'creator' && x && typeof x === 'object') out[k] = scrubCreator(x);
            else out[k] = scrub(x, k);
        });
        return out;
    }
    if (typeof v === 'string') return v.replace(EMAIL, 'redacted@example.invalid');
    return v;
}

function dnsFromResolvConf(text) {
    const out = [];
    String(text || '').split('\n').forEach((l) => {
        const m = /^\s*nameserver\s+(\d{1,3}(?:\.\d{1,3}){3})\s*$/.exec(l);
        if (m) out.push(m[1]);
    });
    return out.length ? out : ['1.1.1.1'];
}

/* ---------- L5 (phase 5): what TIDAL's answers say about lyrics, track radio, replay gain ---------- */

const LRC_TIME = /^\s*\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
/** the times of an LRC text's timed lines, in ms, in the order written ([mm:ss.xx], [mm:ss.xxx], [m:ss]) */
function parseLrcTimes(text) {
    const out = [];
    String(text || '').split('\n').forEach((l) => {
        const m = LRC_TIME.exec(l);
        if (!m) return;
        const frac = m[3] ? Number((m[3] + '00').slice(0, 3)) : 0;
        out.push(Number(m[1]) * 60000 + Number(m[2]) * 1000 + frac);
    });
    return out;
}
const lines = (s) => (typeof s === 'string' && s.trim() ? s.replace(/\n+$/, '').split('\n').length : 0);
/** tracks/<id>/lyrics: timed (LRC `subtitles`) and / or plain (`lyrics`), counted; the provider (no lyrics text) */
function lyricsFacts(j) {
    const o = j && typeof j === 'object' ? j : {};
    const times = parseLrcTimes(o.subtitles);
    return {
        timed: times.length > 0, timedLines: times.length, firstMs: times.length ? times[0] : null, lastMs: times.length ? times[times.length - 1] : null,
        plain: lines(o.lyrics) > 0, plainLines: lines(o.lyrics),
        provider: typeof o.lyricsProvider === 'string' ? o.lyricsProvider : null,
        rightToLeft: typeof o.isRightToLeft === 'boolean' ? o.isRightToLeft : null,
    };
}
/** tracks/<id>/radio: a page of tracks */
function radioFacts(j, seedId) {
    const items = j && Array.isArray(j.items) ? j.items : [];
    return {
        count: items.length, total: j && typeof j.totalNumberOfItems === 'number' ? j.totalNumberOfItems : null,
        tracks: items.length > 0 && items.every((t) => t && typeof t.id === 'number' && typeof t.title === 'string' && typeof t.duration === 'number'),
        seedFirst: !!(items[0] && items[0].id === seedId),
        streamable: items.filter((t) => t && t.streamReady === true).length,
    };
}
const GAIN_FIELDS = ['trackReplayGain', 'trackPeakAmplitude', 'albumReplayGain', 'albumPeakAmplitude', 'replayGain', 'peak'];
/** the replay-gain and peak fields of a playbackinfo answer (track*, album*) or of a track object (replayGain, peak) */
function gainFacts(j) {
    const o = j && typeof j === 'object' ? j : {};
    const out = { present: [] };
    GAIN_FIELDS.forEach((k) => {
        const ok = typeof o[k] === 'number' && isFinite(o[k]);
        out[k] = ok ? o[k] : null;
        if (ok) out.present.push(k);
    });
    return out;
}
/** a probe's failure in a word: 404 none (TIDAL has nothing for it), 401 / 403 refused (not for this login), else the code */
function probeOutcome(e) {
    if (!e) return 'ok';
    if (e.code === 'not-found' || e.status === 404) return 'none';
    if (e.code === 'not-available' || e.status === 401 || e.status === 403) return 'refused';
    return e.code || 'error';
}

/* ---------- the check ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function download(netx, url) {
    return netx.openStream({ url: url, headers: { Range: 'bytes=0-' + (SAMPLE_BYTES - 1) }, timeoutMs: 20000 }).then((r) => new Promise((resolve, reject) => {
        const chunks = [];
        let n = 0;
        let done = false;
        const finish = () => { if (done) return; done = true; resolve({ status: r.status, headers: r.headers, body: Buffer.concat(chunks).slice(0, SAMPLE_BYTES) }); };
        r.stream.on('data', (d) => {
            chunks.push(d);
            n += d.length;
            if (n >= SAMPLE_BYTES) { finish(); r.stream.destroy(); }
        });
        r.stream.on('end', finish);
        r.stream.on('error', (e) => { if (!done) { done = true; reject(e); } });
    }));
}

function main(o) {
    const opts = o || {};
    const print = opts.print || ((s) => process.stdout.write(s + '\n'));
    const state = opts.state || path.join(ROOT, 'reference', 'live-check');
    try { fs.mkdirSync(path.dirname(state)); } catch (e) { /* there */ }
    try { fs.mkdirSync(state, 448); } catch (e) { /* there */ }
    const leasePath = path.join(state, 'lease.json');
    let dns = opts.dns;
    if (!dns) { try { dns = dnsFromResolvConf(fs.readFileSync('/etc/resolv.conf', 'utf8')); } catch (e) { dns = ['1.1.1.1']; } }
    fs.writeFileSync(leasePath, JSON.stringify({ ip: '0.0.0.0', dns: dns }));
    const netx = require(path.join(LIB, 'netx')).createNetx({ leasePath: leasePath, caFile: path.join(ROOT, 'native', 'cmocan-tidal', 'cacert.pem') });
    const tidal = require(path.join(LIB, 'tidal')).createTidal({
        netx: netx, sessionFile: path.join(state, 'session.json'), coverDir: path.join(state, 'covers'),
        baseUrls: opts.baseUrls, log: opts.quiet ? undefined : (s) => print('  (log) ' + s),
    });
    const qrcode = opts.qrcode === undefined ? findQrcode() : opts.qrcode;
    const report = { loggedIn: false, favorites: [], streams: {}, fixtures: [] };
    const record = (name, json) => {
        if (!opts.record) return;
        const dir = path.join(state, 'fixtures');
        try { fs.mkdirSync(dir); } catch (e) { /* there */ }
        fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(scrub(json), null, 2) + '\n');
        report.fixtures.push(name);
    };
    const tryRecord = (name, p, params) => tidal._get(p, params).then((j) => record(name, j), (e) => print('  could not record ' + name + ': ' + e.code + ' ' + e.message));

    function login() {
        if (tidal.loggedIn()) { print('Logged in already (session in ' + state + ').'); return Promise.resolve(); }
        return tidal.loginStart().then((l) => {
            print('');
            print('Open this link on your phone and approve the login (code ' + l.userCode + ', valid ' + l.expiresIn + ' s):');
            print('  ' + l.url);
            const lines = qrLines(l.url, qrcode);
            if (lines) { print(''); lines.forEach((x) => print('  ' + x)); print(''); } else print('  (no qrcode.js found: QR code not drawn)');
            const wait = opts.pollMs || l.interval * 1000;
            const poll = () => sleep(wait).then(() => tidal.loginPoll()).then((r) => {
                if (r.state === 'pending') return poll();
                if (r.state !== 'authorized') throw new Error('login ' + r.state);
                print('Login approved.');
                return undefined;
            });
            return poll();
        });
    }

    function sample(trackId, quality) {
        return tidal.streamUrl(trackId, quality).then((s) => {
            const raw = opts.record
                ? tidal._get('tracks/' + trackId + '/urlpostpaywall', { urlusagemode: 'STREAM', audioquality: quality, assetpresentation: 'FULL' })
                    .then((j) => record('urlpostpaywall_' + quality, j), (e) => print('  could not record urlpostpaywall_' + quality + ': ' + e.code))
                : Promise.resolve();
            return raw.then(() => download(netx, s.url)).then((d) => {
                    const container = containerOf(d.body);
                    const r = { asked: quality, granted: s.quality, codec: s.codec, status: d.status, contentType: d.headers['content-type'],
                        contentRange: d.headers['content-range'] || null, bytes: d.body.length, container: container,
                        startsWithFlac: d.body.slice(0, 4).toString('latin1') === 'fLaC' };
                    if (container === 'mp4') Object.assign(r, mp4Layout(d.body));
                    fs.writeFileSync(path.join(state, 'sample_' + quality + (container === 'flac' ? '.flac' : container === 'mp4' ? '.m4a' : '.bin')), d.body);
                    report.streams[quality] = r;
                    print(quality + ': granted ' + s.quality + ' (' + s.codec + '), HTTP ' + d.status + ', ' + r.contentType + ', ' + r.bytes + ' bytes, ' + container +
                        (r.contentRange ? ', range ' + r.contentRange : ', no Content-Range (Range ignored?)'));
                    if (container === 'flac') print('  starts with fLaC: ' + r.startsWithFlac);
                    if (container === 'mp4') {
                        print('  top-level boxes: ' + r.boxes.join(' ') + (r.fragmented ? ' (fragmented MP4)' : ''));
                        print('  ' + (r.moovBeforeMdat === true ? 'moov comes BEFORE mdat: readable from a pipe' : r.moovBeforeMdat === false
                            ? 'moov comes AFTER mdat: NOT readable from a pipe (risk 1)' : 'moov/mdat not seen in the first 256 KiB'));
                    }
                });
        }, (e) => { report.streams[quality] = { asked: quality, error: e.code, message: e.message }; print(quality + ': ' + e.code + ' ' + e.message); });
    }

    /**
     * L5 (phase 5), read-only GETs only: lyrics of a few tracks (timed or plain), the first one's track radio and its
     * track mix (the radio's fallback), and the replay-gain fields TIDAL gives with HIGH (playbackinfopostpaywall,
     * urlpostpaywall, the track object). Nothing is written to the account.
     */
    function phase5(first, favs) {
        const r = { trackId: first.id, lyrics: [], lyricsBase: 'api', radio: null, trackMix: null, gain: {} };
        report.phase5 = r;
        const fail = (e) => ({ outcome: probeOutcome(e), status: (e && e.status) || null, message: String((e && e.message) || '').slice(0, 160) });
        const ids = [];
        const add = (id) => { if (typeof id === 'number' && ids.indexOf(id) < 0 && ids.length < 4) ids.push(id); };
        favs.filter((t) => t.streamReady).slice(0, 3).forEach((t) => add(t.id));
        print('');
        print('Phase 5 (L5, read-only):');
        function lyricsOf(api, list) {
            return list.reduce((p, id) => p.then(() => api._get('tracks/' + id + '/lyrics').then((j) => {
                record('lyrics_' + id, j);
                return Object.assign({ trackId: id, outcome: 'ok' }, lyricsFacts(j));
            }, (e) => Object.assign({ trackId: id }, fail(e))).then((x) => { r.lyrics.push(x); })), Promise.resolve());
        }
        const say = (x) => print('  lyrics of ' + x.trackId + ': ' + (x.outcome !== 'ok' ? x.outcome + (x.status ? ' (HTTP ' + x.status + ')' : '')
            : (x.timed ? 'timed, ' + x.timedLines + ' lines from ' + x.firstMs + ' ms' : 'not timed') + (x.plain ? '; plain, ' + x.plainLines + ' lines' : '; no plain text') +
              (x.provider ? '; provider ' + x.provider : '')));
        return tidal.search('daft punk one more time', 0, 1, 'tracks').then((s) => { if (s.items[0]) add(s.items[0].id); }, () => {})
            .then(() => lyricsOf(tidal, ids))
            .then(() => {
                // none answered at api.tidal.com: tidalapi's older address for lyrics, listen.tidal.com (real TIDAL only)
                if (opts.baseUrls || r.lyrics.some((x) => x.outcome === 'ok')) return undefined;
                const listen = require(path.join(LIB, 'tidal')).createTidal({ netx: netx, sessionFile: path.join(state, 'session.json'), coverDir: path.join(state, 'covers'),
                    baseUrls: { api: 'https://listen.tidal.com/v1/' } });
                const before = r.lyrics.slice();
                r.lyrics = [];
                return lyricsOf(listen, ids).then(() => {
                    if (r.lyrics.some((x) => x.outcome === 'ok')) { r.lyricsBase = 'listen'; r.lyricsApi = before; } else { r.lyricsListen = r.lyrics; r.lyrics = before; }
                });
            })
            .then(() => { print('  lyrics asked at ' + (r.lyricsBase === 'listen' ? 'listen.tidal.com/v1' : 'api.tidal.com/v1')); r.lyrics.forEach(say); })
            .then(() => tidal._get('tracks/' + first.id + '/radio', { offset: 0, limit: 10 }).then((j) => {
                record('track_radio', j);
                r.radio = Object.assign({ outcome: 'ok' }, radioFacts(j, first.id));
            }, (e) => { r.radio = fail(e); }))
            .then(() => print('  track radio of ' + first.id + ': ' + (r.radio.outcome === 'ok' ? r.radio.count + ' tracks (of ' + r.radio.total + '), ' + r.radio.streamable +
                ' streamable, the track itself first: ' + r.radio.seedFirst : r.radio.outcome + (r.radio.status ? ' (HTTP ' + r.radio.status + ')' : ''))))
            .then(() => tidal._get('tracks/' + first.id).then((t) => {
                record('track', t);
                r.gain.track = gainFacts(t);
                const mixId = t && t.mixes && typeof t.mixes.TRACK_MIX === 'string' ? t.mixes.TRACK_MIX : null;
                if (!mixId) { r.trackMix = { outcome: 'none', mixId: null }; return undefined; }
                return tidal.mix(mixId, 0, 10).then((m) => { r.trackMix = { outcome: 'ok', mixId: mixId, count: m.items.length, total: m.total }; },
                    (e) => { r.trackMix = Object.assign({ mixId: mixId }, fail(e)); });
            }, (e) => { r.trackMix = fail(e); r.gain.track = gainFacts(null); }))
            .then(() => print('  track mix (TRACK_MIX) of ' + first.id + ': ' + (r.trackMix.outcome === 'ok' ? r.trackMix.count + ' items (of ' + r.trackMix.total + ')' : r.trackMix.outcome)))
            .then(() => tidal._get('tracks/' + first.id + '/playbackinfopostpaywall', { audioquality: 'HIGH', playbackmode: 'STREAM', assetpresentation: 'FULL' }).then((j) => {
                record('playbackinfo_HIGH', j);
                r.gain.playbackinfo = gainFacts(j);
                r.gain.playbackinfoQuality = j && j.audioQuality ? String(j.audioQuality) : null;
            }, (e) => { r.gain.playbackinfo = Object.assign(gainFacts(null), fail(e)); }))
            .then(() => tidal._get('tracks/' + first.id + '/urlpostpaywall', { urlusagemode: 'STREAM', audioquality: 'HIGH', assetpresentation: 'FULL' })
                .then((j) => { r.gain.urlpostpaywall = gainFacts(j); }, (e) => { r.gain.urlpostpaywall = Object.assign(gainFacts(null), fail(e)); }))
            .then(() => {
                const g = r.gain, show = (x) => (x.present.length ? x.present.map((k) => k + ' ' + x[k]).join(', ') : 'none' + (x.outcome ? ' (' + x.outcome + ')' : ''));
                print('  replay gain, playbackinfopostpaywall HIGH (' + (g.playbackinfoQuality || '?') + '): ' + show(g.playbackinfo));
                print('  replay gain, urlpostpaywall HIGH: ' + show(g.urlpostpaywall));
                print('  replay gain, the track object: ' + show(g.track));
            });
    }

    /** contract 7's questions, one after another, GETs only; each: { name, outcome, count, total, ... } */
    function contract7(first) {
        const c = { checks: [], etag: null, folders: null };
        report.contract7 = c;
        let uid = null;
        try { uid = JSON.parse(fs.readFileSync(path.join(state, 'session.json'), 'utf8')).userId; } catch (e) { /* none */ }
        const me = 'users/' + uid + '/', V2 = { v2: true }, page = { deviceType: 'BROWSER' };
        print('');
        print('Contract 7 (read-only):');
        function ask(name, p, params, o) {
            return tidal._answer(p, params, o).then((a) => {
                const j = a.json, items = j && Array.isArray(j.items) ? j.items : null;
                const x = { name: name, outcome: 'ok', count: items ? items.length : null, total: j && typeof j.totalNumberOfItems === 'number' ? j.totalNumberOfItems : null };
                if (j && Array.isArray(j.rows)) x.modules = moduleFacts(j);
                if (j && j.cursor !== undefined) x.cursor = !!j.cursor;
                if (items && items[0]) x.fields = Object.keys(items[0]).sort().join(' ');
                c.checks.push(x);
                record(name, markOwn(j, uid));
                print('  ' + name + ': ok' + (x.count !== null ? ', ' + x.count + ' items' + (x.total !== null ? ' of ' + x.total : '') : ''));
                (x.modules || []).forEach((m) => print('      ' + m));
                return a;
            }, (e) => {
                const x = { name: name, outcome: probeOutcome(e), status: e.status || null };
                c.checks.push(x);
                print('  ' + name + ': ' + x.outcome + (x.status ? ' (HTTP ' + x.status + ')' : ''));
                return null;
            });
        }
        /** the first link of a page: TIDAL's apiPath, asked as it is given */
        function linked(name, a) {
            let to = null;
            (((a && a.json && a.json.rows) || [])).forEach((r) => ((r && r.modules) || []).forEach((m) => {
                ((m && m.pagedList && m.pagedList.items) || []).forEach((it) => { if (!to && it && typeof it.apiPath === 'string') to = it.apiPath; });
            }));
            if (!to) return undefined;
            print('  a link of ' + name + ': ' + to);
            return /^pages\/[A-Za-z0-9_\/-]+$/.test(to) ? ask(name + '_link', to, page) : undefined;
        }
        const ORDERS = { tracks: ['NAME', 'ARTIST', 'ALBUM', 'DATE', 'LENGTH'], albums: ['NAME', 'ARTIST', 'DATE', 'RELEASE_DATE'], artists: ['NAME', 'DATE'], videos: ['NAME', 'ARTIST', 'DATE'] };
        const steps = [];
        Object.keys(ORDERS).forEach((k) => ORDERS[k].forEach((o) => steps.push(() => ask('favorites_' + k + '_' + o, me + 'favorites/' + k,
            { offset: 0, limit: 5, order: o, orderDirection: /DATE/.test(o) ? 'DESC' : 'ASC' }))));
        const art = first.artistId, few = { offset: 0, limit: 5 };
        if (art) {
            steps.push(() => ask('artist_radio', 'artists/' + art + '/radio', few), () => ask('artist_mix', 'artists/' + art + '/mix', {}), () => ask('artist_albums', 'artists/' + art + '/albums', few),
                () => ask('artist_eps', 'artists/' + art + '/albums', Object.assign({ filter: 'EPSANDSINGLES' }, few)), () => ask('artist_videos', 'artists/' + art + '/videos', few), () => ask('artist_similar', 'artists/' + art + '/similar', few));
        }
        if (first.album) steps.push(() => ask('album_similar', 'albums/' + first.album.id + '/similar', few));
        steps.push(() => ask('own_playlists', me + 'playlists', few).then((a) => {
            const p = a && a.json && a.json.items && a.json.items[0];
            if (!p || !p.uuid) return undefined;
            return ask('playlist', 'playlists/' + p.uuid, {}).then((b) => {
                c.etag = !!(b && b.headers && b.headers.etag);
                print('  a playlist\'s ETag: ' + (c.etag ? 'there' : 'none'));
            });
        }));
        const folder = (kind) => ({ folderId: 'root', offset: 0, limit: 50, order: 'NAME', includeOnly: kind });
        steps.push(() => ask('v2_mixes', 'favorites/mixes', { offset: 0, limit: 50 }, V2), () => ask('v2_playlists', 'my-collection/playlists/folders', folder('PLAYLIST'), V2),
            () => ask('v2_folders', 'my-collection/playlists/folders', folder('FOLDER'), V2).then((a) => {
                c.folders = a && a.json && Array.isArray(a.json.items) ? a.json.items.length : null;
                print('  playlist folders: ' + (c.folders === null ? 'not known' : c.folders) + ' (TIDAL\'s totals of the last two count folders and playlists together)');
            }));
        const seen = [];   // the pages read: one of them has a "show more"
        ['moods', 'genre_page'].forEach((n) => steps.push(() => ask('page_' + n, 'pages/' + n, page).then((a) => { seen.push(a); return linked('page_' + n, a); }).then((a) => { seen.push(a); })));
        // counts alone from here on: asked without ask(), which prints and records what comes
        const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v), itemsOf = (j) => (isObj(j) && Array.isArray(j.items) ? j.items : []);
        const get = (p, params, o) => tidal._answer(p, params, o).then((a) => a.json);
        const totalOf = (j) => (isObj(j) && typeof j.totalNumberOfItems === 'number' ? j.totalNumberOfItems : null);
        const failed = (key, what) => (e) => { c[key] = { outcome: probeOutcome(e) }; print('  ' + what + ': ' + c[key].outcome + (e.status ? ' (HTTP ' + e.status + ')' : '')); };
        const count = (list, of) => list.reduce((n, x) => { const w = of(x), k = typeof w === 'string' && /^[A-Za-z_]{1,40}$/.test(w) ? w : 'none'; n[k] = (n[k] || 0) + 1; return n; }, {});
        const words = (n) => Object.keys(n).sort().map((k) => k + ' ' + n[k]).join(', ') || 'none';
        const modules = (a) => itemsOf({ items: a && a.json && a.json.rows }).reduce((l, r) => l.concat((r && r.modules) || []), []).filter(isObj);
        steps.push(() => {
            const m = seen.reduce((l, a) => l.concat(modules(a)), []).filter((x) => isObj(x.showMore) && /^\/?pages\/[A-Za-z0-9_\/-]+$/.test(String(x.showMore.apiPath)))[0];
            if (!m) { c.showMore = { outcome: 'none' }; print('  "show more": none on the pages read'); return undefined; }
            return get(String(m.showMore.apiPath).replace(/^\//, ''), { deviceType: 'BROWSER', limit: 1000 }).then((j) => {
                const s = modules({ json: j }).sort((a, b) => itemsOf(b.pagedList).length - itemsOf(a.pagedList).length)[0] || {}, x = c.showMore = { outcome: 'ok', here: itemsOf(m.pagedList).length, hereTotal: totalOf(m.pagedList), there: itemsOf(s.pagedList).length, thereTotal: totalOf(s.pagedList) };
                print('  "show more": ' + x.there + ' items of ' + (x.thereTotal === null ? 'no total' : x.thereTotal) + '; on the page itself ' + x.here + ' of ' + (x.hereTotal === null ? 'no total' : x.hereTotal));
            }).catch(failed('showMore', '"show more"'));
        });
        let listed = null;     // uuid -> true: the account's whole listing, null: not read to its end
        steps.push(() => {
            const all = [];
            const step = () => get(me + 'playlistsAndFavoritePlaylists', { offset: all.length, limit: 50 }).then((j) => {
                const items = itemsOf(j);
                items.forEach((w) => all.push(isObj(w) ? w : {}));
                return items.length && all.length < 2000 && all.length < (totalOf(j) || 0) ? step() : totalOf(j);
            });
            return step().then((total) => {
                c.listing = { count: all.length, total: total, words: count(all, (w) => w.type), types: count(all, (w) => isObj(w.playlist) && w.playlist.type) };
                if (total === all.length) { listed = {}; all.forEach((w) => { if (isObj(w.playlist)) listed[w.playlist.uuid] = true; }); }
                print('  the account\'s listing of playlists: ' + all.length + ' of ' + total + '; words: ' + words(c.listing.words) + '; types: ' + words(c.listing.types));
            }).catch(failed('listing', 'the account\'s listing of playlists'));
        }, () => {
            const been = {}, found = {}, each = [], n = { folders: 0, nested: 0 };
            const all = (id, kind) => {
                const out = [], cursors = {};
                let total = null;
                const step = (cursor, pages) => get('my-collection/playlists/folders', Object.assign(folder(kind), { folderId: id }, cursor ? { cursor: cursor } : {}), V2).then((j) => {
                    itemsOf(j).forEach((x) => { if (isObj(x) && isObj(x.data)) out.push(x.data); });
                    total = totalOf(j);
                    if (!j || !j.cursor || cursors[j.cursor] || pages >= 20) return { list: out, total: total };   // (20: as the service)
                    cursors[j.cursor] = true;
                    return step(j.cursor, pages + 1);
                });
                return step(null, 1);
            };
            const walk = (id, x) => all(id, 'FOLDER').then((dirs) => { if (x) { x.folders = dirs.list.length; x.total = Math.max(x.total, dirs.total || 0); } return dirs.list.reduce((p, f) => p.then(() => {
                if (typeof f.id !== 'string' || been[f.id] || Object.keys(been).length >= 200) return undefined;
                been[f.id] = true;
                n[x ? 'nested' : 'folders'] += 1;
                return all(f.id, 'PLAYLIST').then((pls) => {
                    pls.list.forEach((p) => { found[p.uuid] = true; });
                    const y = { count: totalOf(f), playlists: pls.list.length, folders: 0, total: pls.total || 0 };
                    each.push(y);
                    return walk(f.id, y);
                });
            }), Promise.resolve()); });
            return walk('root', null).then(() => {
                const ids = Object.keys(found), there = listed ? ids.filter((u) => listed[u]).length : null;
                c.inFolders = { folders: n.folders, nested: n.nested, playlists: ids.length, listed: there, missing: listed ? ids.length - there : null, each: each };
                each.forEach((y, i) => print('  folder ' + (i + 1) + ': its own count ' + (y.count === null ? 'none' : y.count) + '; ' + y.playlists + ' playlists and ' + y.folders + ' folder(s) came, TIDAL counts ' + y.total));
                if (!listed) print('  playlists in folders: ' + ids.length + '; not known whether the account\'s listing has them (not read to its end)');
                else if (!ids.length) print('  playlists in folders: none, so not known whether the account\'s listing would have them: put one in a folder in TIDAL\'s app and run this again');
                else print('  of the ' + ids.length + ' playlists in folders the account\'s listing has ' + there + ', and leaves out ' + (ids.length - there));
            }).catch(failed('inFolders', 'the playlists in folders'));
        });
        return steps.reduce((p, f) => p.then(f), Promise.resolve());
    }

    return login().then(() => {
        report.loggedIn = true;
        return tidal.favorites('tracks', 0, 10);
    }).then((fav) => {
        report.favorites = fav.items;
        print('');
        print('Favourite tracks (' + fav.items.length + ' of ' + fav.total + '):');
        fav.items.forEach((t, i) => print('  ' + (i + 1) + '. ' + t.artists.join(', ') + ' - ' + t.title + (t.streamReady ? '' : '  [not streamable]')));
        print('');
        const first = fav.items.filter((t) => t.streamReady)[0];
        if (!first) { print('No playable favourite: add one in the TIDAL app.'); return undefined; }
        print('Stream addresses for: ' + first.title + ' (' + first.id + ')');
        return sample(first.id, 'HIGH').then(() => phase5(first, fav.items)).then(() => contract7(first)).then(() => first);
    }).then((first) => {
        if (!opts.record) return undefined;
        let uid = null;
        try { uid = JSON.parse(fs.readFileSync(path.join(state, 'session.json'), 'utf8')).userId; } catch (e) { /* none */ }
        const me = 'users/' + uid + '/';
        return tryRecord('favorites_tracks', me + 'favorites/tracks', { offset: 0, limit: 10, order: 'DATE', orderDirection: 'DESC' })
            .then(() => tryRecord('favorites_albums', me + 'favorites/albums', { offset: 0, limit: 5, order: 'DATE', orderDirection: 'DESC' }))
            .then(() => tidal._get(me + 'playlistsAndFavoritePlaylists', { offset: 0, limit: 5 }).then((j) => {
                record('playlists', j);
                const p = j && j.items && j.items[0] && j.items[0].playlist;
                return p ? tryRecord('playlist_tracks', 'playlists/' + p.uuid + '/tracks', { offset: 0, limit: 5 }) : undefined;
            }, (e) => print('  could not record playlists: ' + e.code)))
            .then(() => (first && first.album ? tryRecord('album_tracks', 'albums/' + first.album.id + '/tracks', { offset: 0, limit: 5 }) : undefined))
            .then(() => tidal._get('pages/my_collection_my_mixes', { deviceType: 'BROWSER' }).then((j) => {
                record('page_my_mixes', j);
                let mixId = null;
                ((j && j.rows) || []).forEach((r) => ((r && r.modules) || []).forEach((m) => {
                    if (!mixId && m && m.type === 'MIX_LIST' && m.pagedList && m.pagedList.items && m.pagedList.items[0]) mixId = m.pagedList.items[0].id;
                }));
                return mixId ? tryRecord('page_mix', 'pages/mix', { mixId: mixId, deviceType: 'BROWSER' }) : undefined;
            }, (e) => print('  could not record mixes: ' + e.code)))
            .then(() => tryRecord('search', 'search', { query: 'daft punk', types: 'TRACKS', offset: 0, limit: 5 }))
            // task S3: the other kinds the app searches for, and an artist's top tracks (lib/tidal/library.js)
            .then(() => tryRecord('search_albums', 'search', { query: 'daft punk', types: 'ALBUMS', offset: 0, limit: 5 }))
            .then(() => tryRecord('search_playlists', 'search', { query: 'daft punk', types: 'PLAYLISTS', offset: 0, limit: 5 }))
            .then(() => tryRecord('search_videos', 'search', { query: 'daft punk', types: 'VIDEOS', offset: 0, limit: 5 }))
            .then(() => tidal._get('search', { query: 'daft punk', types: 'ARTISTS', offset: 0, limit: 5 }).then((j) => {
                record('search_artists', j);
                const a = j && j.artists && j.artists.items && j.artists.items[0];
                return a && a.id ? tryRecord('artist_toptracks', 'artists/' + a.id + '/toptracks', { offset: 0, limit: 5 }) : undefined;
            }, (e) => print('  could not record the artists search: ' + e.code)))
            .then(() => print('Recorded (scrubbed) in ' + path.join(state, 'fixtures') + ': ' + report.fixtures.join(', ')));
    }).then(() => { netx.close(); return report; }, (e) => { netx.close(); throw e; });
}

function parseArgs(argv) {
    const o = {};
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--record') o.record = true;
        else if (argv[i] === '--state') o.state = path.resolve(argv[++i]);
        else if (argv[i] === '--dns') o.dns = String(argv[++i]).split(',');
        else if (argv[i] === '--verbose') o.quiet = false;
        else throw new Error('unknown argument ' + argv[i]);
    }
    if (o.quiet === undefined) o.quiet = true;
    return o;
}

if (require.main === module) {
    let o;
    try { o = parseArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(e.message + '\n'); process.exit(2); }
    main(o).then((report) => {
        process.stdout.write('\nReport:\n' + JSON.stringify({ streams: report.streams, favorites: report.favorites.length, contract7: report.contract7, fixtures: report.fixtures }, null, 2) + '\n');
        process.exit(0);
    }, (e) => { process.stderr.write('live check failed: ' + (e.code ? e.code + ': ' : '') + e.message + '\n'); process.exit(1); });
}

module.exports = { main: main, containerOf: containerOf, mp4Layout: mp4Layout, qrLines: qrLines, scrub: scrub, dnsFromResolvConf: dnsFromResolvConf, parseArgs: parseArgs,
    parseLrcTimes: parseLrcTimes, lyricsFacts: lyricsFacts, radioFacts: radioFacts, gainFacts: gainFacts, probeOutcome: probeOutcome };

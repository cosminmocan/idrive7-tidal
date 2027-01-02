'use strict';
/**
 * debugclean.js - nothing that gives access to the TIDAL account, or says who the driver is, may be in the debug log
 * (debuglog.js), which leaves the car. What is played and searched may.
 *
 *   const c = createCleaner({ sessionFile, secrets: [..] (known from the start), files: [..] (whole files that are secret) });
 *   c.learn(value)       a secret met on the way (a request's token, a login's code): known from now on; learnAll(object): all in it
 *   c.sign(value)        a signed address's value: forgotten again after SIGNED newer ones (a login's never is)
 *   c.named()            a name of the account logged in is known (session.json's `names`); until then nobody can tell whether
 *                        a playlist's title has it in it (debuglog.js leaves those out)
 *   c.text(s, max)       s without any; throws when one is still in it (then the entry is dropped, never sent)
 *   c.fields(o)          of a measurement's fields the ones in FIELDS, strings cleaned; null when there are none
 *   c.across(list)       the places in a list of texts that together, one after the other, hold (part of) a secret
 *
 * Two ways, one after the other. The live values: session.json's (read again when it changes; the ones before stay known) and
 * the learned ones, found by any LEN characters of theirs in a row, so cut, split over lines, JSON-, URL-, hex- or base64-encoded
 * too, letters compared without case and marks (a-breve as a). And by form, for what nobody told us of: a URL is its host, `token: x` and its like, JWTs, long keys, mail and IP
 * addresses, VINs, phone numbers, places. Node 8.9.4.
 */
const fs = require('fs');
const { scrub } = require('./log');

const GONE = '[removed]';
const LEN = 8;                   // this many characters of a secret in a row are never let through
const SHORT = 4;                 // a shorter one than LEN is found whole; under this it is no secret
const SIGNED = 24;               // signed values known at once: those of the last dozen songs
const LONGER = 500, EDGE = 100;  // of a text that much more than asked for is looked at, and its end, where a cut hides what it was, is not used
/** the only names a measurement's field may have */
const FIELDS = ('ms s mb kb kbytes_s kbit_s breaks ahead windowed why from end at_s code state song_id kind title artist album album_id duration_s index total ' +
    'codec quality rate channels gain_db video_height even_volume keep_songs shuffle repeat offline_s cmd ok error message query order list_id item_id offset count position on stale ' +
    'host method path status dns_ms connect_ms tls_ms reused version left_out dropped unsent_kb up_min queue ahead_mb kept_mb kept_songs online storage free_mb ' +
    'cpu_pct cpu_service_pct cpu_client_pct cpu_player_pct load1 load5 load15 mem_total_mb mem_free_mb cgroup_mb cgroup_limit_mb rss_mb heap_mb client_mb player_mb files files_limit temp_c freq_mhz ' +
    'cpu_model cores arch kernel os board node_version screen_size emmc emmc_life emmc_eol iface system_up_min zones ' +
    'screen list act input id turns app_mb app_heap_mb app_cpu_pct renderer renderer_video renderer_touch renderer_controller language moving visible speakers source ' +
    'xruns again part late_ms delay_min_ms delay_max_ms rate_hz ticks abnormal buffered_s awake_min old_route asleep_min slept_min jump_s gap_s connection connections others own age_min by ' +
    'what n p50_ms p95_ms max_ms started_ms first_status_ms first_draw_ms iowait_pct running swap_used_mb mem_cached_mb span_s cgroup_fails throttled_ms faults disk_read_mb disk_write_mb ' +
    'net_in_kb net_out_kb wifi_dbm freq_max_mhz equalizer player_cpu_pct eq_cpu_pct heard_s').split(' ');

const NAMES = '(?:access|refresh|id|bearer|auth|api|csrf|session)?[_-]?(?:token|secret|verifier|challenge|signature|credentials?|private[_-]?key|api[_-]?key|' +
    'client[_-]?(?:id|secret)|(?:user|device|auth)[_-]?code|session[_-]?id|user[_-]?id|latitude|longitude|msisdn|phone(?:[_-]?number)?)|\\b(?:sig|hmac|uid|sid|e?mail|vin|imei|imsi|gps)';
const NAMED = new RegExp('(' + NAMES + ')(["\'\\\\]*\\s*[=:]\\s*["\'\\\\]*)(?!\\[removed\\])[^\\s"\',;&}\\\\]+', 'gi');
// names whose value may have spaces in it: to its closing quote, or all that follows
const WIDE = '(?:pass(?:word|wd|phrase)|\\bpsk\\b|\\bpwd\\b|wpa_?key|cookie|authorization|(?:first|last|full|nick|display|user|device|source|sink|friendly|owner|phone|bluetooth|bt)[_-]?name)["\'\\\\]*\\s*[=:]|(?:\\bb?ssid\\b|wi-?fi[ _-]?name|network[ _-]?name)["\'\\\\]*\\s*[=:]?';
const FORMS = [
    // whose a certificate is: a hotel's or a phone's
    [/\baltnames?\b.*$/gi, 'altnames ' + GONE],
    [/\b(?:DNS|IP Address|URI|email):[^\s,]+(?:,\s*(?:DNS|IP Address|URI|email):[^\s,]+)*/g, GONE],
    [new RegExp('(' + WIDE + ')(\\s*)(?:(\\\\*["\'])(?:(?!\\3).)*(?:\\3|$)|(?!\\s*$).+$)', 'gi'), (m, name, gap, q) => name + gap + (q || '') + GONE + (q || '')],
    // an address: its scheme and host (the rest may be signed, or a login's); also one without its scheme
    [/\b([a-z][a-z0-9+.-]{1,15}):\\?\/\\?\/(?:[^\s/@"'\\]*@)?([^\s/?#"'\\:]+)[^\s"'<>)]*/gi, '$1://$2'],
    [/\blink\s?\.\s?tidal\s?\.\s?com\b[\s/\\]*[^\s"'<>)]*/gi, 'link.tidal.com'],
    [/\b((?:[a-z0-9-]{1,63}\.){1,8}(?:com|net|org|io|de|ro|eu|app|link))\\?\/[^\s"'<>)]*/gi, '$1'],
    [/\?[\w.-]{1,40}=[^\s"'<>)]*/g, '?' + GONE],
    [/\beyJ[\w-]{5,}[\w.=-]*/g, GONE],
    [NAMED, '$1$2' + GONE],
    [/\b(Bearer|Basic|Digest)\s+(?!\[removed\])\S+/gi, '$1 ' + GONE],
    [/[^\s"'<>:,;=()\\@%]{1,100}(?:%(?!40)[^\s"'<>:,;=()\\@%]{0,100}){0,9}(?:@|%40)[^\s"'<>,;()\\]+/gi, GONE],
    [/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, GONE],
    [/\b(mac\W{1,3})[0-9a-f]{12}\b/gi, '$1' + GONE],
    [/\b(imei|imsi|iccid|serial)(\W{1,3})(?=[\w-]*\d)[\w-]{8,}/gi, '$1$2' + GONE],
    [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, GONE],
    [/(?:\b[0-9a-f]{1,4}:){3,7}(?::|[0-9a-f]{1,4}\b)(?:[0-9a-f:]*)/gi, GONE],
    [/\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?/gi, GONE],
    // a VIN: 17 of its letters and digits, both in it; in groups, as the papers have it: capitals, digits at its end; any part of one that is called so
    [/\b(vin|chassis|fahrgestell\w*)(?=[\W_\d]|[A-HJ-NPR-Z0-9]{17}\b)([\W_]{0,3}(?:n(?:umme|umbe)r|no)?[\W_]{0,3})(?=[A-HJ-NPR-Z_ -]*\d)[A-HJ-NPR-Z0-9](?:[ _-]?[A-HJ-NPR-Z0-9]){5,16}\w*/gi, '$1$2' + GONE],
    [/(^|[^A-Za-z0-9])(?=[A-HJ-NPR-Z]*\d)(?=\d*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}(?![A-Za-z0-9])/gi, '$1' + GONE],
    [/(^|[^A-Za-z0-9])(?=(?:[ _-]?\d)*[ _-]?[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9](?:[ _-]?[A-HJ-NPR-Z0-9]){11}(?:[ _-]?\d){5}(?![A-Za-z0-9])/g, '$1' + GONE],
    // phone numbers: from abroad by their form, one without its country only where it is called one
    [/(?:\+|\b00)\d[\d ()/.-]{7,}\d/g, GONE],
    [/\b((?:tele)?(?:phone|fon)|tel|mobile|msisdn|call(?:er|ed)?)([\W_]{0,3}(?:n(?:umme|umbe)r|no)?[\W_]{0,4})\d[\d ()/.-]{5,}\d/gi, '$1$2' + GONE],
    // places
    [/-?\b\d{1,3}\.\d{4,}\s*[,;/ ]\s*-?\d{1,3}\.\d{4,}/g, GONE],
    [/\b(lat|lon|lng|latitude|longitude|geo|gps|coord(?:inate)?s?)(["'\\]*\s*[=:]?\s*["'\\[(]*)-?\d{1,3}[.,]\d+(?:[\s,;/]*(?:lon|lng|long|longitude)?["'\\]*\s*[=:]?\s*-?\d{1,3}\.\d+)?/gi, '$1$2' + GONE],
    [/-?\b\d{1,3}\.\d+\s*\u00b0?\s*[NS]\b[\s,;/]*\d{1,3}\.\d+\s*\u00b0?\s*[EWO]\b/gi, GONE],
    [/\b\d{1,3}\s*\u00b0\s*\d{1,2}(?:[.,]\d+)?\s*['\u2032][^A-Za-z]{0,12}[NSEWO]\b/gi, GONE],
    // a long key: capitals, small letters and digits in one run (not the sound device's name), or any run no title or id of TIDAL's has
    [/\b(?!CarLifeMedia_CF_48_STEREO\b)(?=[\w+=-]*[a-z])(?=[\w+=-]*[A-Z])(?=[\w+=-]*\d)[\w+=-]{24,}/g, GONE],
    [/[\w+=-]{41,}/g, GONE],
    // a stick or a card is named by its owner
    [/(\/(?:run\/)?(?:media|mnt)\/)[^\s=]+/g, '$1' + GONE],
];

/** a character as it is compared: small, without its marks */
const PLAIN = { '\u00f8': 'o', '\u0142': 'l', '\u0111': 'd', '\u00f0': 'd', '\u00df': 'ss', '\u00e6': 'ae', '\u0153': 'oe', '\u0131': 'i', '\u00fe': 'th' };
function fold(ch) {
    if (ch < '\u0080') return ch.toLowerCase();
    return Array.from(ch.normalize('NFKD').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')).map((x) => PLAIN[x] || x).join('');
}
const CODED = /%(?:25)*([0-9a-f]{2})/iy;
/**
 * s as it is compared: folded, escapes undone, without what a line break or JSON puts between (spaced: with it);
 * at, to: each character's place in s
 */
function flat(s, spaced) {
    let out = '';
    const at = [], to = [];
    const put = (ch, a, b) => { const l = fold(ch); for (let k = 0; k < l.length; k++) { at.push(a); to.push(b); } out += l; };
    for (let i = 0; i < s.length;) {
        const ch = s[i];
        let m;
        if (ch === '%') {
            // a run of them is UTF-8, or else latin1
            const run = [];
            for (CODED.lastIndex = i; (m = CODED.exec(s)); CODED.lastIndex = i) { run.push([parseInt(m[1], 16), i, i + m[0].length]); i += m[0].length; }
            for (let k = 0; k < run.length;) {
                const b = run[k][0], n = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc2 ? 2 : 1, part = run.slice(k, k + n);
                const whole = n > 1 && part.length === n && part.slice(1).every((x) => (x[0] & 0xc0) === 0x80);
                if (whole) put(Buffer.from(part.map((x) => x[0])).toString('utf8'), run[k][1], part[n - 1][2]); else put(String.fromCharCode(b), run[k][1], run[k][2]);
                k += whole ? n : 1;
            }
            if (!run.length) { put(ch, i, i + 1); i++; }
        } else if (ch === '\\') {
            if ((m = /^\\+(?:u([0-9a-f]{4})|x([0-9a-f]{2}))/i.exec(s.slice(i, i + 16)))) { put(String.fromCharCode(parseInt(m[1] || m[2], 16)), i, i + m[0].length); i += m[0].length; } else i += /[nrt]/.test(s[i + 1] || '') ? 2 : 1;
        } else { if (spaced || !/[\s"'`,\u200b\u00ad]/.test(ch)) put(ch, i, i + 1); i++; }
    }
    return { s: out, at: at, to: to };
}
/** the ways a value may be written; flat() undoes the others */
function forms(v) {
    const b = Buffer.from(v), out = [v, b.toString('hex')];
    for (let k = 0; k < 3; k++) {
        // (inside a longer text: at each of base64's three places, without the ends its neighbours are in)
        const e = Buffer.concat([Buffer.alloc(k), b]).toString('base64').replace(/=+$/, '');
        const x = e.slice(k ? k + 1 : 0, (k + b.length) % 3 ? -1 : undefined);
        out.push(x, x.replace(/\+/g, '-').replace(/\//g, '_'));
    }
    // UTF-8 taken for latin1
    if (b.length !== v.length) out.push(b.toString('latin1'));
    // the account's number, written as another
    if (/^\d{5,15}$/.test(v)) out.push(Number(v).toString(16), Number(v).toString(36));
    return out.map((x) => flat(x).s);
}
const ACCOUNTS = /^(?:first|last|full|nick|display|user|profile)?_?name$/i;      // (a client's or a product's name is nobody's)
const SHOWN = /^(?:first|last|full|nick|display|profile)?_?name$/i;               // the ones others see

function createCleaner(o) {
    const files = {};                  // path -> as it was last read
    const known = new Set(), signed = [];             // what was learned: a login's, for good; signed addresses' [value, its grams]
    const grams = new Set(), whole = [], tiny = [], spread = [], passing = new Map();     // passing: a signed one's grams -> how many have it
    let shown = false;
    const each = (x, fn) => { for (let i = 0; i + LEN <= x.length; i++) fn(x.slice(i, i + LEN)); };
    function add(v) {
        const s = typeof v === 'number' ? String(v) : v;
        if (typeof s !== 'string' || s.length < SHORT || s.length > 16384 || known.has(s)) return;
        known.add(s);
        forms(s).forEach((x) => { if (x.length >= LEN) each(x, (g) => grams.add(g)); else if (x.length >= SHORT && whole.indexOf(x) < 0) whole.push(x); });
        // the account's number in groups
        if (/^\d{5,15}$/.test(s)) spread.push(new RegExp(s.split('').join('[\\s.,_\'\u2019\u00a0-]{0,2}'), 'g'));
    }
    /** a name: whole, and each word of it (a mail address is no list of them); one too short to be looked for anywhere only as a word */
    function addName(v) {
        if (v.indexOf('@') >= 0) return;
        [v].concat(v.length <= 200 ? v.split(/[\s@._-]+/) : []).forEach((w, i) => {
            const x = flat(w).s;
            if (x.length >= SHORT) add(w);
            else if (x.length >= (i ? 3 : 2) && tiny.indexOf(x) < 0) tiny.push(x);
        });
    }
    function sign(v) {
        if (typeof v !== 'string' || v.length < LEN || v.length > 16384 || known.has(v) || signed.some((x) => x[0] === v)) return;
        const mine = new Set();
        forms(v).forEach((x) => each(x, (g) => mine.add(g)));
        mine.forEach((g) => passing.set(g, (passing.get(g) || 0) + 1));
        signed.push([v, mine]);
        if (signed.length > SIGNED) signed.shift()[1].forEach((g) => { const n = passing.get(g) - 1; if (n) passing.set(g, n); else passing.delete(g); });
    }
    (o.secrets || []).forEach(add);
    /** a login's values in a parsed answer or file: every text or number but the plain words */
    function values(j, name) {
        if (j && typeof j === 'object') return Object.keys(j).forEach((k) => values(j[k], k));
        if (/^(version|token_?type|scope|expires_?(at|in)|interval|country_?code|quality)$/i.test(name || '')) return;
        if (typeof j === 'number' ? j > 999 : typeof j === 'string') { add(j); if (typeof j === 'string' && j.indexOf('@') > 0) add(j.split('@')[0]); }
        if (typeof j === 'string' && ACCOUNTS.test(name || '')) addName(j);
    }
    function read(f, parse) {
        let key;
        try { const st = fs.statSync(f); key = st.ino + ':' + st.size + ':' + st.mtime.getTime(); } catch (e) { key = ''; }
        if (files[f] === key) return;
        files[f] = key;
        if (parse) shown = false;
        if (!key) return;
        const b = fs.readFileSync(f);
        if (!parse) return ['latin1', 'hex', 'base64'].forEach((c) => add(b.toString(c)));
        let j;
        try { j = JSON.parse(b.toString('utf8')); } catch (e) { files[f] = ''; return; }
        values(j);
        const n = (j && j.names) || {};
        shown = Object.keys(n).some((k) => SHOWN.test(k) && typeof n[k] === 'string' && n[k].trim().length > 1);
    }
    function fresh() {
        if (o.sessionFile) read(o.sessionFile, true);
        (o.files || []).forEach((f) => read(f, false));
    }
    /** where secrets are in s: [[from, to]] */
    function find(s) {
        // (what stands for one is none, whatever the driver is called)
        const t = s.split(GONE).join('\u0002'.repeat(GONE.length));
        const f = flat(t), hits = [];
        const hit = (x, a, b) => hits.push([x.at[a], x.to[b - 1]]);
        for (let i = 0; i + LEN <= f.s.length; i++) { const g = f.s.slice(i, i + LEN); if (grams.has(g) || passing.has(g)) hit(f, i, i + LEN); }
        whole.forEach((w) => { let i = -1; while ((i = f.s.indexOf(w, i + 1)) >= 0) hit(f, i, i + w.length); });
        spread.forEach((r) => { let m; r.lastIndex = 0; while ((m = r.exec(t))) hits.push([m.index, m.index + m[0].length]); });
        if (tiny.length) {
            const w = flat(t, true), letter = (ch) => ch !== undefined && /[a-z0-9\u00a1-\u2e7f]/.test(ch);
            tiny.forEach((n) => { let i = -1; while ((i = w.s.indexOf(n, i + 1)) >= 0) if (!letter(w.s[i - 1]) && !letter(w.s[i + n.length])) hit(w, i, i + n.length); });
        }
        const out = [];
        hits.sort((a, b) => a[0] - b[0]).forEach((h) => { const l = out[out.length - 1]; if (l && h[0] <= l[1]) l[1] = Math.max(l[1], h[1]); else out.push(h); });
        return out;
    }
    function text(v, max) {
        fresh();
        const want = max || 300, all = String(v), long = all.length > want + LONGER;
        let s = long ? all.slice(0, want + LONGER) : all;
        find(s).reverse().forEach((r) => { s = s.slice(0, r[0]) + GONE + s.slice(r[1]); });
        if (long) s = s.slice(0, -EDGE);
        // eslint-disable-next-line no-control-regex -- control characters are what it takes out
        s = scrub(s.replace(/[\x00-\x1f\x7f]+/g, ' '));
        FORMS.forEach((f) => { s = s.replace(f[0], f[1]); });
        s = s.trim().slice(0, want);
        if (find(s).length) throw new Error('not clean');
        return s;
    }
    function fields(a) {
        const out = {};
        let n = 0;
        Object.keys(a || {}).forEach((k) => {
            let v = a[k];
            if (FIELDS.indexOf(k) < 0 || v === undefined || v === null) return;
            if (typeof v === 'number') { v = Math.round(v * 100) / 100; if (!isFinite(v) || text(v) !== String(v)) return; } else if (typeof v !== 'boolean') { v = text(typeof v === 'string' ? v : '', k === 'connections' ? 700 : 200); if (!v) return; }
            out[k] = v; n++;
        });
        return n ? out : null;
    }
    function across(list) {
        fresh();
        const out = [];
        let s = '';
        const ends = list.map((t) => { s += t + '\n'; return s.length; });
        find(s).forEach((r) => { let from = 0; ends.forEach((e, i) => { if (r[0] < e && r[1] > from && out.indexOf(i) < 0) out.push(i); from = e; }); });
        return out;
    }
    return { learn: add, learnAll: (j) => values(j), sign: sign, named: () => { fresh(); return shown; }, text: text, fields: fields, across: across };
}

module.exports = { createCleaner: createCleaner, FIELDS: FIELDS, GONE: GONE };

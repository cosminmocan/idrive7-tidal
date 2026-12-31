'use strict';
/**
 * debugclean.js - nothing that gives access to the TIDAL account, or says who the driver is, may be in the debug log
 * (debuglog.js), which leaves the car. What is played and searched may.
 *
 *   const c = createCleaner({ sessionFile, secrets: [..] (known from the start), files: [..] (whole files that are secret) });
 *   c.learn(value)       a secret met on the way (a request's token, a login's code, a signed address): known from now on
 *   c.text(s, max)       s without any; throws when one is still in it (then the entry is dropped, never sent)
 *   c.fields(o)          of a measurement's fields the ones in FIELDS, strings cleaned; null when there are none
 *   c.across(list)       the places in a list of texts that together, one after the other, hold (part of) a secret
 *
 * Two ways, one after the other. The live values: session.json's (read again when it changes; the ones before stay known) and
 * the learned ones, found by any LEN characters of theirs in a row, so cut, split over lines, JSON-, URL-, hex- or base64-encoded
 * too. And by form, for what nobody told us of: a URL is its host, `token: x` and its like, JWTs, long keys, mail and IP
 * addresses, VINs, phone numbers, places. Node 8.9.4.
 */
const fs = require('fs');
const { scrub } = require('./log');

const GONE = '[removed]';
const LEN = 8;                   // this many characters of a secret in a row are never let through
const SHORT = 4;                 // a shorter one than LEN is found whole; under this it is no secret
const KEPT = 60;                 // learned ones: the oldest is forgotten first (session.json's never)
/** the only names a measurement's field may have */
const FIELDS = ('ms s mb kb kbytes_s kbit_s breaks ahead windowed why from end at_s code state song_id kind title artist album album_id duration_s index total ' +
    'codec quality rate channels gain_db video_height even_volume keep_songs shuffle repeat offline_s cmd ok error message query order list_id item_id offset count position on stale ' +
    'host method path status dns_ms connect_ms tls_ms reused version left_out dropped unsent_kb up_min queue ahead_mb kept_mb kept_songs online storage free_mb ' +
    'cpu_pct cpu_service_pct cpu_client_pct cpu_player_pct load1 load5 load15 mem_total_mb mem_free_mb cgroup_mb cgroup_limit_mb rss_mb heap_mb client_mb player_mb files files_limit temp_c freq_mhz ' +
    'cpu_model cores arch kernel os board node_version screen_size emmc emmc_life emmc_eol iface system_up_min zones ' +
    'screen list act input id turns app_mb app_heap_mb app_cpu_pct renderer renderer_video renderer_touch renderer_controller language moving visible speakers source ' +
    'xruns again part late_ms delay_min_ms delay_max_ms rate_hz ticks abnormal buffered_s awake_min old_route asleep_min slept_min jump_s gap_s connection connections others own age_min by').split(' ');

const NAMES = '(?:access|refresh|id|bearer|auth|api|csrf|session)?[_-]?(?:token|secret|password|passwd|passphrase|verifier|challenge|cookie|authorization|signature|credentials?|private[_-]?key|api[_-]?key|' +
    'client[_-]?(?:id|secret)|(?:user|device|auth)[_-]?code|session[_-]?id|user[_-]?(?:id|name)|latitude|longitude|msisdn|phone(?:[_-]?(?:name|number))?)|\\b(?:psk|pwd|ssid|bssid|wpa_?key|sig|hmac|uid|e?mail|vin|imei|imsi|gps)';
const NAMED = new RegExp('(' + NAMES + ')(["\'\\\\]*\\s*[=:]\\s*["\'\\\\]*)(?!\\[removed\\])[^\\s"\',;&}\\\\]+', 'gi');
const FORMS = [
    // an address: its scheme and host (the rest may be signed, or a login's); also one without its scheme
    [/\b([a-z][a-z0-9+.-]{1,15}):\\?\/\\?\/(?:[^\s/@"'\\]*@)?([^\s/?#"'\\:]+)[^\s"'<>)]*/gi, '$1://$2'],
    [/\b((?:[a-z0-9-]+\.)+(?:com|net|org|io|de|ro|eu|app|link))\\?\/[^\s"'<>)]*/gi, '$1'],
    [/\beyJ[\w-]{5,}[\w.=-]*/g, GONE],
    [NAMED, '$1$2' + GONE],
    [/\b(Bearer|Basic|Digest)\s+(?!\[removed\])\S+/gi, '$1 ' + GONE],
    [/[^\s"'<>:,;=()\\]+(?:@|%40)[^\s"'<>,;()\\]+/gi, GONE],
    [/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, GONE],
    [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, GONE],
    [/(?:\b[0-9a-f]{1,4}:){3,7}(?::|[0-9a-f]{1,4}\b)(?:[0-9a-f:]*)/gi, GONE],
    [/\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?/gi, GONE],
    // a VIN: 17 of its letters and digits, both in it
    [/\b(?=[A-HJ-NPR-Z]*\d)(?=\d*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}\b/gi, GONE],
    [/(?:\+|\b00)\d[\d ()/.-]{7,}\d/g, GONE],
    [/-?\b\d{1,3}\.\d{4,}\s*[,;/ ]\s*-?\d{1,3}\.\d{4,}/g, GONE],
    // a long key: capitals, small letters and digits in one run (not the sound device's name), or any run no title or id of TIDAL's has
    [/\b(?!CarLifeMedia_CF_48_STEREO\b)(?=[\w+=-]*[a-z])(?=[\w+=-]*[A-Z])(?=[\w+=-]*\d)[\w+=-]{24,}/g, GONE],
    [/[\w+=-]{41,}/g, GONE],
    // a stick or a card is named by its owner
    [/(\/(?:run\/)?(?:media|mnt)\/)[^\s=]+/g, '$1' + GONE],
];

/** s as it is compared: small letters, escapes undone, without what a line break or JSON puts between; at: each one's place in s */
function flat(s) {
    let out = '';
    const at = [], to = [];
    const put = (ch, a, b) => { const l = ch.toLowerCase(); for (let k = 0; k < l.length; k++) { out += l[k]; at.push(a); to.push(b); } };
    for (let i = 0; i < s.length;) {
        const ch = s[i];
        let m;
        if (ch === '%' && (m = /^%(?:25)*([0-9a-f]{2})/i.exec(s.slice(i, i + 24)))) { put(String.fromCharCode(parseInt(m[1], 16)), i, i + m[0].length); i += m[0].length; } else if (ch === '\\') {
            if ((m = /^\\+u([0-9a-f]{4})/i.exec(s.slice(i, i + 16)))) { put(String.fromCharCode(parseInt(m[1], 16)), i, i + m[0].length); i += m[0].length; } else i += /[nrt]/.test(s[i + 1] || '') ? 2 : 1;
        } else { if (!/[\s"'`,\u200b\u00ad]/.test(ch)) put(ch, i, i + 1); i++; }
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
    return out.map((x) => flat(x).s);
}

function createCleaner(o) {
    const files = {};                  // path -> { seen, values }
    const always = new Map(), learned = new Map();      // value -> its forms
    let grams = new Set(), whole = [], stale = true;
    const add = (map, v) => {
        const s = typeof v === 'number' ? String(v) : v;
        if (typeof s !== 'string' || s.length < SHORT || s.length > 16384) return;
        if (map.has(s)) return;
        if (map === learned && always.has(s)) return;
        map.set(s, forms(s)); stale = true;
        if (map === learned && learned.size > KEPT) learned.delete(learned.keys().next().value);
    };
    (o.secrets || []).forEach((v) => add(always, v));
    /** a login's values in a parsed answer or file: every text or number but the plain words */
    function values(j, put, name) {
        if (j && typeof j === 'object') return Object.keys(j).forEach((k) => values(j[k], put, k));
        if (/^(version|token_?type|scope|expires_?(at|in)|interval|country_?code|quality)$/i.test(name || '')) return;
        if (typeof j === 'number' ? j > 999 : typeof j === 'string') { put(j); if (typeof j === 'string' && j.indexOf('@') > 0) put(j.split('@')[0]); }
    }
    function read(f, parse) {
        let key;
        try { const st = fs.statSync(f); key = st.ino + ':' + st.size + ':' + st.mtime.getTime(); } catch (e) { key = ''; }
        if (files[f] === key) return;
        files[f] = key;
        if (!key) return;
        const b = fs.readFileSync(f);
        if (parse) { let j; try { j = JSON.parse(b.toString('utf8')); } catch (e) { files[f] = ''; return; } values(j, (v) => add(always, v)); } else ['latin1', 'hex', 'base64'].forEach((c) => add(always, b.toString(c)));
    }
    function fresh() {
        if (o.sessionFile) read(o.sessionFile, true);
        (o.files || []).forEach((f) => read(f, false));
        if (!stale) return;
        stale = false; grams = new Set(); whole = [];
        [always, learned].forEach((m) => m.forEach((list) => list.forEach((x) => {
            if (x.length < LEN) { if (x.length >= SHORT) whole.push(x); return; }
            for (let i = 0; i + LEN <= x.length; i++) grams.add(x.slice(i, i + LEN));
        })));
    }
    /** where secrets are in s: [[from, to]] */
    function find(s) {
        const f = flat(s), out = [];
        const hit = (a, b) => { const from = f.at[a], to = f.to[b - 1], l = out[out.length - 1]; if (l && from <= l[1]) l[1] = Math.max(l[1], to); else out.push([from, to]); };
        for (let i = 0; i + LEN <= f.s.length; i++) if (grams.has(f.s.slice(i, i + LEN))) hit(i, i + LEN);
        whole.forEach((w) => { let i = -1; while ((i = f.s.indexOf(w, i + 1)) >= 0) hit(i, i + w.length); });
        return out;
    }
    function text(v, max) {
        fresh();
        let s = String(v);
        find(s).sort((a, b) => b[0] - a[0]).forEach((r) => { s = s.slice(0, r[0]) + GONE + s.slice(r[1]); });
        // eslint-disable-next-line no-control-regex -- control characters are what it takes out
        s = scrub(s.replace(/[\x00-\x1f\x7f]+/g, ' '));
        FORMS.forEach((f) => { s = s.replace(f[0], f[1]); });
        s = s.trim().slice(0, max || 300);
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
    return { learn: (v) => add(learned, v), learnAll: (j) => values(j, (v) => add(learned, v)), text: text, fields: fields, across: across };
}

module.exports = { createCleaner: createCleaner, FIELDS: FIELDS, GONE: GONE };

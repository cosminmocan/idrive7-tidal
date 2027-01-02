'use strict';
/**
 * Contract 9: the debug log (native/cmocan-tidal/debuglog.js, debugclean.js, debugcar.js, debugdest.js). That nothing of the
 * login, and nothing that says who the driver is, is ever in it, in any form; that it does nothing while off or with nowhere to
 * send it to; its file's limits; and how it is sent: to a server in this process, never to the real address. The last tests are
 * the real service with its real client child and lib/netx.js, playing.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fakes/protocol');
const { startService, until, sleep } = require('./fakes/service_harness');
const { createFileServer, track, rmrf } = require('./fakes/fake_tidal_module');
const TOOL = path.join(__dirname, '..', 'native', 'cmocan-tidal');
const { createCleaner, FIELDS } = require(path.join(TOOL, 'debugclean'));
const { createCar } = require(path.join(TOOL, 'debugcar'));
const { createDebugLog, MAX_BYTES } = require(path.join(TOOL, 'debuglog'));
const DEST = require(path.join(TOOL, 'debugdest'));

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const KEY = '0123456789abcdef0123456789abcdef';
const NETX = path.join(TOOL, 'lib', 'netx.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-dbg-'));

/** Sentry's door in this process: got = every request; answer(n) -> [status, headers] */
function createSentry(answer) {
    const got = [];
    const srv = http.createServer((q, r) => {
        const b = [];
        q.on('data', (d) => b.push(d));
        q.on('end', () => {
            const text = Buffer.concat(b).toString('utf8');
            got.push({ url: q.url, method: q.method, headers: q.headers, text: text, at: Date.now() });
            const a = (answer && answer(got.length)) || [200, {}];
            r.writeHead(a[0], a[1] || {});
            r.end('{}');
        });
    });
    return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ got: got, dest: { url: 'http://127.0.0.1:' + srv.address().port + '/api/42/envelope/', key: KEY },
        close: () => new Promise((d) => srv.close(d)) })));
}
/** an envelope's log entries, its form checked */
function entries(text) {
    const l = text.split('\n');
    assert.strictEqual(l.length, 4); assert.strictEqual(l[3], '');
    const head = JSON.parse(l[0]), item = JSON.parse(l[1]), body = JSON.parse(l[2]);
    assert.deepStrictEqual(Object.keys(head), ['sent_at', 'sdk']);
    assert.deepStrictEqual(item, { type: 'log', item_count: body.items.length, content_type: 'application/vnd.sentry.items.log+json' });
    assert.ok(body.items.length >= 1 && body.items.length <= 100, String(body.items.length));
    body.items.forEach((e) => {
        assert.deepStrictEqual(Object.keys(e), ['timestamp', 'trace_id', 'level', 'severity_number', 'body', 'attributes']);
        assert.ok(/^[0-9a-f]{32}$/.test(e.trace_id) && e.timestamp > 0 && ['info', 'warn', 'error'].indexOf(e.level) >= 0);
        Object.keys(e.attributes).forEach((k) => assert.deepStrictEqual(Object.keys(e.attributes[k]), ['value', 'type'], k));
        assert.ok(/^[0-9a-f]{32}$/.test(e.attributes.install.value));
    });
    return body.items;
}
const bodies = (sentry) => sentry.got.reduce((l, r) => l.concat(entries(r.text).map((e) => e.body)), []);

/** the module alone; net: { online, answer() -> Promise } */
function alone(x) {
    const o = x || {};
    const sent = [];
    const net = { online: true, answer: () => Promise.resolve({ status: 200, headers: {}, body: Buffer.alloc(0) }) };
    const dir = o.dir || path.join(tmp(), 'debug');
    const h = { dir: dir, sent: sent, net: net, busy: false, free: 5e9, clock: o.clock || 1e9 };
    h.dl = createDebugLog(Object.assign({ dir: dir, dest: { url: 'http://127.0.0.1:1/api/42/envelope/', key: KEY }, on: true, version: '9.9.9', now: Date.now, mono: () => h.clock,
        netx: { online: () => net.online, request: (r) => { sent.push(Object.assign({ at: h.clock }, r)); return net.answer(sent.length); } },
        busy: () => h.busy, snapshot: () => [['car', { cores: 2 }]], sample: () => ({ up_min: 1 }), playing: () => true, space: () => Promise.resolve({ kind: 'flash', avail: h.free }), sendMs: 10, moreMs: 5, firstMs: 5, statsMs: 1e6 }, o.opts || {}));
    h.end = () => { h.dl.close(); rmrf(path.dirname(dir)); };
    h.size = () => fs.readdirSync(dir).filter((n) => /jsonl$/.test(n)).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
    return h;
}

/* ---------- the login: never, in any form ---------- */
// made up, of the shapes TIDAL's have
const b64u = (x) => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (n) => [b64u('{"alg":"ES512","kid":"' + n + '"}'), b64u('{"uid":775533199,"scope":"w_usr r_usr","n":"' + n.repeat(9) + '"}'), b64u(n.repeat(17) + '+/?~')].join('.');
const LOGIN = { accessToken: jwt('Ax7'), refreshToken: jwt('Rq9'), userId: 775533199, countryCode: 'QZ', userName: 'ana.pop@example.org' };
const SESSION = JSON.stringify(Object.assign({ version: 1, tokenType: 'Bearer', expiresAt: 1795000000000 }, LOGIN));
const OTHER = { deviceCode: '5b1e0c9a-77d3-4c1e-9f00-aa11bb22cc33', userCode: 'QXWVZ', verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' };
const pieces = (v, n) => { const o = []; for (let i = 0; i + n <= v.length; i++) o.push(v.slice(i, i + n)); return o; };
/** every way a value was seen, or could be, in a text */
const WAYS = {
    plain: (v) => v, upper: (v) => v.toUpperCase(), quoted: (v) => JSON.stringify({ x: v }), 'JSON in JSON': (v) => JSON.stringify(JSON.stringify({ x: v })),
    'JSON escapes': (v) => Array.from(v).map((c) => '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)).join(''),
    'URL encoded': (v) => encodeURIComponent(v), 'every character URL encoded': (v) => Array.from(v).map((c) => '%' + ('0' + c.charCodeAt(0).toString(16)).slice(-2)).join(''),
    'twice URL encoded': (v) => encodeURIComponent(Array.from(v).map((c) => '%' + ('0' + c.charCodeAt(0).toString(16)).slice(-2)).join('')),
    base64: (v) => Buffer.from(v).toString('base64'), 'base64 behind one letter': (v) => Buffer.from('x' + v).toString('base64'), 'base64 of a header': (v) => Buffer.from('Bearer ' + v + '\r\nHost: x').toString('base64'),
    base64url: (v) => b64u('id:' + v), 'base64 in lines': (v) => Buffer.from(v).toString('base64').replace(/(.{20})/g, '$1\r\n'), hex: (v) => Buffer.from(v).toString('hex'),
    'in lines': (v) => v.replace(/(.{7})/g, '$1\n'), 'escaped line breaks': (v) => v.replace(/(.{5})/g, '$1\\n'), 'spaced out': (v) => v.split('').join(' '), 'joined strings': (v) => v.replace(/(.{6})/g, '$1", "'),
    'the start': (v) => v.slice(0, Math.max(9, v.length >> 1)), 'the end': (v) => v.slice(-Math.max(9, v.length >> 1)),
};
/** what is left of a value in a text, as anybody could read it back: 8 characters in a row, plain or decoded */
function leaks(out, v) {
    const squeezed = out.replace(/\\n/g, '').replace(/[\s"',\\]+/g, ''), all = [out, squeezed];
    try { all.push(decodeURIComponent(squeezed)); } catch (e) { /* not that */ }
    (squeezed.match(/[\w+/-]{8,}/g) || []).forEach((w) => { for (let k = 0; k < 4; k++) all.push(Buffer.from(w.slice(k), 'base64').toString('latin1')); all.push(Buffer.from(w, 'hex').toString('latin1')); });
    const n = Math.min(8, v.length), parts = pieces(v, n);
    return parts.filter((p) => all.some((t) => t.toLowerCase().indexOf(p.toLowerCase()) >= 0));
}
function cleaner() {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'session.json'), SESSION);
    fs.writeFileSync(path.join(dir, 'key'), Buffer.from(Array.from({ length: 32 }, (x, i) => (i * 37 + 200) % 256)));
    const c = createCleaner({ sessionFile: path.join(dir, 'session.json'), files: [path.join(dir, 'key')], secrets: ['cL13ntS3cretVALUE0', 'cl1entID'] });
    c.learnAll(OTHER);
    return { c, dir };
}

test('the login in 20 forms, in every kind of line: none of it is left', () => {
    const { c, dir } = cleaner();
    const key = fs.readFileSync(path.join(dir, 'key'));
    const secrets = [LOGIN.accessToken, LOGIN.refreshToken, String(LOGIN.userId), LOGIN.userName, OTHER.deviceCode, OTHER.userCode, OTHER.verifier, 'cL13ntS3cretVALUE0', 'cl1entID', key.toString('hex'), key.toString('base64')];
    const lines = ['X', 'track 5: tidal-error (X)', 'client: TypeError: Cannot read property \'X\' of undefined at a.js:1:2', 'GET https://api.tidal.com/v1/users/X/favorites?token=X failed', '{"a":{"b":"X"}}', 'aaaaXbbbb', 'X X', 'search: X, 5 items'];
    let n = 0;
    secrets.forEach((v) => Object.keys(WAYS).forEach((w) => lines.forEach((l) => {
        const given = l.split('X').join(WAYS[w](v));
        let out;
        try { out = c.text(given, 100000); } catch (e) { return; }      // (dropped: never sent)
        const left = leaks(out, v).filter((p) => l.toLowerCase().indexOf(p.toLowerCase()) < 0);
        assert.deepStrictEqual(left, [], w + ' in ' + l + ' gave ' + out.slice(0, 300));
        n++;
    })));
    assert.ok(n > 1000, 'cleaned, not all dropped: ' + n);
    rmrf(dir);
});

test('the test\'s own eye: each form is a leak when nothing cleans it', () => {
    Object.keys(WAYS).filter((w) => ['JSON escapes', 'twice URL encoded'].indexOf(w) < 0).forEach((w) => assert.ok(leaks(WAYS[w](LOGIN.accessToken), LOGIN.accessToken).length, w));
});

test('a new login is known from its file at once, the one before stays known; a token in a request before it is in any file', async () => {
    const { c, dir } = cleaner();
    const next = jwt('Nw5');
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(Object.assign(JSON.parse(SESSION), { accessToken: next, padding: 1 })));
    [next, LOGIN.accessToken].forEach((v) => assert.strictEqual(leaks(c.text('x ' + v.slice(30, 60) + ' y'), v).length, 0));
    rmrf(dir);
    const h = alone(), early = 'Zk93-opaque.TOKEN~value/77', code = 'HHJJKK';
    const net = h.dl.watch({ online: () => true, request: () => Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify({ access_token: 'an0ther-opaque-value', user: { email: 'b.c@example.net', username: 'bcbcbc' }, userCode: code })) }) });
    await net.request({ method: 'POST', url: 'https://auth.tidal.com/v1/oauth2/token', headers: { Authorization: 'Bearer ' + early }, body: 'grant_type=x&refresh_token=r3fresh%2Fvalue%2B1&client_id=abcdefgh' });
    h.dl.line('got ' + early + ' and r3fresh/value+1 and an0ther-opaque-value of bcbcbc with ' + code);
    h.dl.start();
    await until(() => h.sent.length);
    const text = h.sent.map((r) => r.body.toString()).join('');
    [early, 'r3fresh/value+1', 'an0ther-opaque-value', 'bcbcbc', code].forEach((v) => assert.deepStrictEqual(leaks(text, v), [], v));
    assert.ok(/got \[removed\]/.test(text) && /"host":\{"value":"auth\.tidal\.com"/.test(text), text);
    h.end();
});

test('by form alone, with nothing known: addresses, keys, mail, VIN, phone, place, network names', () => {
    const c = createCleaner({});
    const gone = { 'https://link.tidal.com/QXWVZ': 'QXWVZ', 'link.tidal.com/QXWVZ': 'QXWVZ', 'https://sp-ad-cf.audio.tidal.com/mediatracks/CAEaKRInNGY/0.mp4?Policy=ey&Signature=zz~&Key-Pair-Id=K1': 'CAEaKRInNGY|Signature|K1',
        'https:\\/\\/link.tidal.com\\/QXWVZ': 'QXWVZ', 'https://ana:pw12@host.example.org/x': 'ana|pw12', 'user_code: QXWVZ': 'QXWVZ', '{"deviceCode":"5b1e0c9a-77d3"}': '5b1e0c9a', 'refresh_token=abc.def': 'abc', 'Cookie: sid=12ab': '12ab',
        'Authorization: Basic dXNlcjpwYXNz': 'dXNlcjpwYXNz', 'ssid="Casa Pop"': 'Casa', 'psk=hunter22': 'hunter22', 'passphrase: hunter22': 'hunter22', 'code_verifier=abc123': 'abc123', 'userId: 7755331': '7755331', 'mail ana.pop@example.org now': 'ana.pop',
        'ana.pop%40example.org': 'ana', 'WBA3A5C50CF256985': 'WBA3A5C50CF256985', 'from 192.168.77.31': '192.168.77.31', 'fe80::1ff:fe23:4567:890a': '4567', '2001:db8:0:1:1:1:1:1': 'db8', 'a4:5e:60:c2:11:7f': 'c2', 'call +40 722 123 456': '722',
        '44.43225, 26.10626': '26.10626', 'eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjF9.c2ln': 'eyJ1', 'k Zx81kkQpZx81kkQpZx81kkQp1': 'Zx81', '/media/ANA_STICK full': 'ANA' };
    Object.keys(gone).forEach((l) => { const t = c.text(l); gone[l].split('|').forEach((x) => assert.ok(t.indexOf(x) < 0, l + ' gave ' + t)); });
    // and what is played, searched and measured stays
    ['play: track 17927864 (1 of 12)', 'track 17927864: download broke at byte 2097152 (read ECONNRESET); again in 1000 ms', 'Kevin: Live at Königsforst "2009" (feat. Ana Pop)', '今夜 / 夜曲', 'player 812: {"ev":"error","code":"decode"}',
        'TypeError: Cannot read property \'title\' of null at S.draw (/var/x/source/screens.js:12:5)', 'client ended (code 1)', '36ea71a8-445e-41a4-82ab-6628c581535d', '0123456789abcdef0123456789abcd', '1:02:33 of 4:10',
        'player 812: {"ev":"audio","state":"open","device":"alsa:plug:smartx:CarLifeMedia_CF_48_STEREO"}', 'storage: /var/opt=flash,ext4,mmcblk0p12,6.2G/7.3G,w:R'].forEach((l) => assert.strictEqual(c.text(l), l));
});

test('a measurement: only the names on the list, each text cleaned, a number that is the account\'s id left out; a secret in pieces over several lines', async () => {
    const { c, dir } = cleaner();
    // (a division's long tail looks like a key or a phone: it is what is sent that is looked at)
    assert.deepStrictEqual(c.fields({ kept_mb: 60.000483333333335, kbytes_s: 1234.5678901234567, ms: 1 / 3, up_min: 100000 / 7 }), { kept_mb: 60, kbytes_s: 1234.57, ms: 0.33, up_min: 14285.71 });
    assert.deepStrictEqual(c.fields({ title: 'One More Time', ms: 1.23456, ok: true, token: 'x', email: 'x', user_id: 5, vin: 'x', item_id: LOGIN.userId, artist: { a: 1 }, album: 'by ' + LOGIN.userName }),
        { title: 'One More Time', ms: 1.23, ok: true, album: 'by [removed]' });
    ['user', 'token', 'email', 'login', 'url', 'ip', 'ssid', 'serial', 'latitude', 'phone', 'country', 'vin'].forEach((k) => assert.ok(FIELDS.indexOf(k) < 0, k));
    const t = LOGIN.accessToken;
    assert.deepStrictEqual(c.across(['play', t.slice(40, 45), t.slice(45, 50), 'pause']), [1, 2]);
    rmrf(dir);
    // cleaning again before it is sent: a secret learned only after the line was written; and a cleaner that fails sends nothing
    const h = alone();
    h.net.online = false;
    h.dl.line('odd words h1dden-in-plain'); h.dl.line('fine');
    h.dl.start();
    await until(() => h.size() > 0, 5000, 'written');
    h.dl.learn('h1dden-in-plain');
    h.net.online = true;
    await until(() => h.sent.length);
    const text = h.sent[0].body.toString();
    assert.ok(text.indexOf('h1dden') < 0 && /odd words \[removed\]/.test(text) && /"body":"fine"/.test(text));
    h.end();
});

test('the head unit: from what files say; one that is not there is left out; no serial, no other process looked at', () => {
    const f = { '/proc/cpuinfo': 'processor: 0\nmodel name\t: Intel(R) Atom(TM) x7-A3950\nSerial\t: 00001234cafe\n', '/proc/meminfo': 'MemTotal: 3900000 kB\nMemAvailable: 2048000 kB\n', '/proc/loadavg': '1.50 1.20 0.90 2/300 999',
        '/etc/os-release': 'NAME=x\nPRETTY_NAME="MGU 21-07"\n', '/proc/self/cgroup': '4:memory:/system.slice/cmocan-tidal.service\n', '/sys/fs/cgroup/memory/system.slice/cmocan-tidal.service/memory.limit_in_bytes': '268435456',
        '/sys/fs/cgroup/memory/system.slice/cmocan-tidal.service/memory.usage_in_bytes': '52428800', '/proc/stat': 'cpu  100 0 100 800 0 0 0 0\n', '/proc/7/stat': '7 (node (x) y) S 1 1 1 0 -1 0 0 0 0 0 10 10 0 0', '/proc/7/status': 'VmRSS:\t 61440 kB\n',
        '/sys/class/thermal/thermal_zone0/type': 'soc', '/sys/class/thermal/thermal_zone0/temp': '61500', '/sys/class/block/mmcblk0/device/life_time': '0x02 0x01',
        '/sys/class/block/mmcblk0/stat': '   10 0 2048 5 20 0 4096 9 0 0 0', '/proc/vmstat': 'pgfault 9\npgmajfault 100\n', '/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq': '1600000',
        '/proc/net/dev': 'Inter-|\n  lo: 1 1 1 1 1 1 1 1 1 1\nwlan0: 1024 1 0 0 0 0 0 0 2048 1 0 0 0 0 0 0\n', '/proc/net/wireless': 'Inter-|\n wlan0: 0000   54.  -56.  -256        0\n' };
    f['/proc/self/cgroup'] += '3:cpu,cpuacct:/system.slice/cmocan-tidal.service\n'; f['/proc/meminfo'] += 'Cached: 512000 kB\nSwapTotal: 1024000 kB\nSwapFree: 921600 kB\n';
    f['/sys/fs/cgroup/cpu,cpuacct/system.slice/cmocan-tidal.service/cpu.stat'] = 'nr_periods 5\nnr_throttled 1\nthrottled_time 2000000\n';
    f['/sys/fs/cgroup/memory/system.slice/cmocan-tidal.service/memory.failcnt'] = '7';
    let dev = 'wlan0', clock = 1000;
    const seen = [];
    const fake = { readFileSync: (p) => { seen.push(p); if (f[p] === undefined) throw new Error('ENOENT'); return f[p]; },
        readdirSync: (p) => { const l = { '/sys/class/thermal': ['thermal_zone0', 'cooling_device0'], '/sys/class/block': ['mmcblk0', 'mmcblk0p1'], '/proc/self/fd': ['0', '1', '2'] }[p]; if (!l) throw new Error('ENOENT'); return l; } };
    const car = createCar({ fs: fake, mono: () => clock, iface: () => dev, pids: () => ({ service: 7, client: null, player: 9 }) });
    const s = car.snapshot(), cores = os.cpus().length;
    assert.deepStrictEqual([s.cpu_model, s.os, s.cgroup_limit_mb, s.emmc_life, s.emmc, s.zones], ['Intel(R) Atom(TM) x7-A3950', 'MGU 21-07', 256, '0x02 0x01', undefined, 'soc']);
    const a = car.sample();
    assert.deepStrictEqual([a.load1, a.mem_free_mb, a.cgroup_mb, a.files, a.temp_c, a.cpu_pct], [1.5, 2000, 50, 3, 62, undefined]);
    assert.deepStrictEqual([s.freq_max_mhz, a.mem_cached_mb, a.swap_used_mb, a.wifi_dbm], [1600, 500, 100, -56]);
    assert.deepStrictEqual([a.disk_read_mb, a.net_in_kb, a.faults, a.throttled_ms, a.cgroup_fails, a.span_s], [undefined, undefined, undefined, undefined, undefined, undefined], 'what has grown needs a sample before');
    f['/sys/class/block/mmcblk0/stat'] = '10 0 6144 5 20 0 24576 9 0 0 0'; f['/proc/vmstat'] = 'pgmajfault 130'; f['/proc/net/dev'] = 'wlan0: 11264 1 0 0 0 0 0 0 2048 1 0\n eth0: 5120 0 0 0 0 0 0 0 9216 0 0';
    f['/sys/fs/cgroup/cpu,cpuacct/system.slice/cmocan-tidal.service/cpu.stat'] = 'throttled_time 52000000';
    f['/proc/stat'] = 'cpu  150 0 150 900 0 0 0 0\nprocs_running 3\n'; f['/proc/7/stat'] = '7 (node (x) y) S 1 1 1 0 -1 0 0 0 0 0 20 20 0 0';
    f['/sys/fs/cgroup/memory/system.slice/cmocan-tidal.service/memory.failcnt'] = '9'; clock += 300040;
    const b = car.sample();
    assert.deepStrictEqual([b.cpu_pct, b.cpu_service_pct, b.cpu_player_pct], [50, Math.round(20 / 200 * cores * 1000) / 10, undefined]);
    assert.deepStrictEqual([b.disk_read_mb, b.disk_write_mb, b.net_in_kb, b.net_out_kb, b.faults, b.throttled_ms, b.iowait_pct, b.running, b.cgroup_fails, b.span_s], [2, 10, 10, 0, 30, 50, 0, 3, 2, 300]);
    dev = 'eth0'; f['/proc/vmstat'] = 'pgmajfault 5'; f['/proc/stat'] = 'cpu  150 0 150 950 50 0 0 0\n';
    const c = car.sample();
    assert.deepStrictEqual([c.net_in_kb, c.faults, c.disk_read_mb, c.iowait_pct, c.wifi_dbm], [undefined, undefined, 0, 50, undefined], 'another uplink, a counter begun again');
    // the debug log was off: what has grown meanwhile is not told
    car.forget();
    f['/sys/class/block/mmcblk0/stat'] = '10 0 9996144 5 20 0 99924576 9 0 0 0'; f['/proc/stat'] = 'cpu  950 0 150 950 50 0 0 0\n'; f['/proc/7/stat'] = '7 (node (x) y) S 1 1 1 0 -1 0 0 0 0 0 90 90 0 0';
    const d = car.sample();
    assert.deepStrictEqual(['disk_read_mb', 'disk_write_mb', 'net_in_kb', 'net_out_kb', 'faults', 'throttled_ms', 'cgroup_fails', 'span_s', 'cpu_pct', 'cpu_service_pct', 'iowait_pct'].filter((k) => d[k] !== undefined), []);
    assert.strictEqual(d.load1, 1.5, 'what is so now is');
    assert.strictEqual(car.sample().disk_write_mb, 0);
    assert.ok(!seen.some((p) => /cmdline|environ|serial|\/cid|\/maps/.test(p) || (/^\/proc\/\d+/.test(p) && !/^\/proc\/[79]\//.test(p))), seen.join());
    [s, a, b, c].forEach((x) => Object.keys(x).forEach((k) => assert.ok(FIELDS.indexOf(k) >= 0, k + ' is on the list')));
    // on this machine, whatever it has
    const real = createCar({ pids: () => ({ service: process.pid }) });
    assert.ok(real.snapshot().cores >= 1 && real.sample().rss_mb > 0);
});

test('off, or with nowhere to send it to: nothing is written, nothing is sent; what was there is deleted', async () => {
    for (const o of [{ on: false }, { dest: null }]) {
        const dir = path.join(tmp(), 'debug');
        fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, '1.jsonl'), 'x\n');
        const h = alone({ dir: dir, opts: o });
        h.dl.start();
        h.dl.line('internet: online'); h.dl.event('start', { ms: 1 }); h.dl.app({ version: '0.1.8', lines: [{ level: 'error', text: 'internet: offline' }] });
        await sleep(60);
        assert.deepStrictEqual([fs.existsSync(dir), h.sent.length, h.dl.on()], [false, 0, false]);
        if (o.dest === null) { h.dl.setOn(true); assert.deepStrictEqual([h.dl.on(), h.dl.available, fs.existsSync(dir)], [false, false, false]); }
        h.end();
    }
});

test('on the disk: 5 MB at most, the oldest gone first; it is there after a restart, half a line at the end does no harm', async () => {
    const h = alone({ opts: { on: true } });
    h.net.online = false;
    h.dl.start(); await sleep(20);
    for (let m = 0; m < 80; m++) { h.clock += 60001; h.dl.line('client ended (code 1)'); for (let i = 0; i < 599; i++) h.dl.event('e' + (m * 600 + i), { ms: i, state: 'playing', title: 'a title of some length' }); h.clock += 60001; h.dl.line('client ended (code 1)'); }
    h.dl.close();
    assert.ok(h.size() <= MAX_BYTES && h.size() > MAX_BYTES * 0.8, String(h.size()));
    const names = fs.readdirSync(h.dir).filter((n) => /jsonl$/.test(n)).map(parseFloat).sort((a, b) => a - b);
    assert.ok(names[0] > 1, 'the oldest went');
    names.forEach((n) => assert.strictEqual(fs.statSync(path.join(h.dir, n + '.jsonl')).mode & 0o777, 0o600));
    names.slice(0, -1).forEach((n) => fs.unlinkSync(path.join(h.dir, n + '.jsonl')));
    const last = path.join(h.dir, names[names.length - 1] + '.jsonl');
    const lines = fs.readFileSync(last, 'utf8').split('\n').length - 1;
    fs.appendFileSync(last, '{"t":1,"l":"in');
    const install = JSON.parse(fs.readFileSync(path.join(h.dir, 'state.json'), 'utf8')).install;
    const g = alone({ dir: h.dir });
    g.dl.line('internet: online');
    g.dl.start();
    await until(() => g.sent.length && fs.readdirSync(h.dir).length === 1, 5000, 'all sent');
    const all = g.sent.reduce((l, r) => l.concat(entries(r.body.toString())), []);
    assert.strictEqual(all.filter((e) => !/^(sample|car)$/.test(e.body)).length, lines + 1);
    assert.strictEqual(all[0].attributes.install.value, install, 'the same install after a restart');
    g.end();
});

test('more than 600 entries a minute are only counted', async () => {
    const h = alone();
    for (let i = 0; i < 1000; i++) h.dl.line('internet: online');
    h.clock += 60001;
    h.dl.start();
    await until(() => h.sent.length >= 7, 5000, 'sent');
    await sleep(50);
    const all = h.sent.reduce((l, r) => l.concat(entries(r.body.toString())), []);
    assert.strictEqual(all.filter((e) => e.body === 'internet: online').length, 600);
    assert.strictEqual(all.filter((e) => e.body === 'sample')[0].attributes.dropped.value, 400);
    h.end();
});

test('less than 1 GB free, or not known: nothing is written', async () => {
    for (const v of [{ avail: 9e8 }, null]) {
        const h = alone({ opts: { space: () => Promise.resolve(v) } });
        h.dl.line('client ended (code 1)');
        h.dl.start();
        await sleep(60);
        h.dl.line('client ended (code 2)');
        assert.deepStrictEqual([h.size(), h.sent.length], [0, 0]);
        h.end();
    }
});

test('turned off: all of it is gone, an answer on its way changes nothing; on again: another install', async () => {
    const h = alone();
    let answer = null;
    h.net.answer = () => new Promise((r) => { answer = r; });
    h.dl.line('internet: online');
    const id = () => JSON.parse(fs.readFileSync(path.join(h.dir, 'state.json'), 'utf8')).install;
    const first = id();
    h.dl.start();
    await until(() => answer);
    h.dl.setOn(false);
    assert.strictEqual(fs.existsSync(h.dir), false);
    answer({ status: 200, headers: {} });
    h.dl.line('internet: offline');
    await sleep(50);
    assert.deepStrictEqual([fs.existsSync(h.dir), h.sent.length], [false, 1]);
    h.dl.setOn(true);
    assert.notStrictEqual(id(), first);
    h.end();
});

test('sent only online and while the music does not wait; a certificate that is not theirs or a server in trouble: again later, nothing lost', async () => {
    const h = alone({ opts: { retryMs: 100 } });
    h.net.online = false;
    h.dl.line('internet: offline');
    h.dl.start();
    await sleep(60);
    assert.strictEqual(h.sent.length, 0, 'offline');
    h.net.online = true; h.busy = true;
    await sleep(60);
    assert.strictEqual(h.sent.length, 0, 'the player is dry');
    const bad = [() => Promise.reject(Object.assign(new Error('TLS: self signed certificate'), { code: 'tidal-error' })), () => Promise.reject(Object.assign(new Error('no'), { code: 'offline' })),
        () => Promise.resolve({ status: 503, headers: {} }), () => Promise.resolve({ status: 302, headers: {} })];
    h.net.answer = (n) => (bad[n - 1] ? bad[n - 1]() : Promise.resolve({ status: 200, headers: {} }));
    h.busy = false;
    for (let n = 1; n <= 5; n++) {
        await until(() => h.sent.length === n, 3000, 'try ' + n);
        await sleep(40);
        assert.strictEqual(h.sent.length, n, 'not again before its time');
        h.clock += 100 * n + 1;
    }
    h.sent.forEach((r) => assert.ok(entries(r.body.toString()).some((e) => e.body === 'internet: offline')));
    await until(() => !fs.readdirSync(h.dir).some((n) => /jsonl/.test(n)), 3000, 'the file gone once sent');
    h.end();
});

test('429 and the server\'s own limits are kept; refused for good: dropped, and a project that is gone is left alone for an hour', async () => {
    const cases = [[429, { 'retry-after': '120' }, 120, true], [429, {}, 60, true], [200, { 'x-sentry-rate-limits': '300:error:project, 90:log_item;span:organization' }, 90, false],
        [200, { 'x-sentry-rate-limits': '45::organization' }, 45, false], [200, { 'x-sentry-rate-limits': '300:error:project' }, 0, false], [400, {}, 0, false], [413, {}, 0, false], [403, {}, 3600, false]];
    for (const c of cases) {
        const h = alone();
        h.net.answer = (n) => Promise.resolve(n === 1 ? { status: c[0], headers: c[1] } : { status: 200, headers: {} });
        h.dl.line('internet: offline');
        h.dl.start();
        await until(() => h.sent.length === 1);
        await sleep(10);
        h.dl.line('internet: online');
        if (c[2]) {
            h.clock += c[2] * 1000 - 5;
            await sleep(40);
            assert.strictEqual(h.sent.length, 1, c[0] + ' ' + JSON.stringify(c[1]) + ': waits');
            h.clock += 10;
        }
        await until(() => h.sent.length >= 2, 3000, c[0] + ' ' + JSON.stringify(c[1]) + ': goes on');
        await sleep(40);
        const later = h.sent.slice(1).reduce((l, r) => l.concat(entries(r.body.toString()).map((e) => e.body)), []);
        assert.strictEqual(later.indexOf('internet: offline') >= 0, c[3], c[0] + ': the first one again or not');
        assert.ok(later.indexOf('internet: online') >= 0);
        h.end();
    }
});

test('the address: https with the public key alone; the shipped one is well formed; a service that is not the car\'s has none', async () => {
    assert.deepStrictEqual(DEST.parse('https://' + KEY + '@o1.ingest.de.sentry.io/42'), { url: 'https://o1.ingest.de.sentry.io/api/42/envelope/', key: KEY });
    [null, '', 'http://' + KEY + '@o1.sentry.io/42', 'https://' + KEY + ':secret@o1.sentry.io/42', 'https://o1.sentry.io/42', 'https://' + KEY + '@o1.sentry.io/x/42'].forEach((d) => assert.strictEqual(DEST.parse(d), null, String(d)));
    if (DEST.DSN !== null) assert.ok(DEST.parse(DEST.DSN));
    const src = fs.readFileSync(path.join(TOOL, 'service.js'), 'utf8'), main = src.indexOf('if (require.main === module)');
    assert.ok(src.indexOf('DEST.parse') > main && src.indexOf('DEST.DSN') > main, 'the shipped address is only given by the program itself');
    // createService() as every test, the desktop run and the emulator have it
    const h = await startService({ files: { 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true }) } });
    try {
        assert.strictEqual((await h.status()).prefs.debugLog, undefined);
        const a = await h.req({ cmd: 'prefs', debugLog: true });
        assert.deepStrictEqual([a.ok, a.prefs.debugLog, fs.existsSync(path.join(h.stateDir, 'debug'))], [true, undefined, false]);
        assert.strictEqual((await h.req({ cmd: 'debug', lines: [] })).ok, true);
        for (const bad of [{}, { lines: 'x' }, { lines: [{ level: 'fatal', text: 'x' }] }, { lines: [{ level: 'info' }] }, { lines: [], app: 5 }, { lines: Array(101).fill({ level: 'info', text: '' }) }]) {
            assert.strictEqual((await h.req(Object.assign({ cmd: 'debug' }, bad))).error, 'bad-request', JSON.stringify(bad).slice(0, 60));
        }
    } finally { await h.close(); }
});

/* ---------- the real service, its client child and lib/netx.js ---------- */
const IDS = [917364501, 917364502, 917364503];
const songs = IDS.map((id, i) => Object.assign(track(id, 'Zanzibar Nights ' + i), { artists: ['Ana Pop Quartet'], album: { id: 646464641, title: 'Harbour Lights' } }));
const SIGNED = 'cdn5igned~Kk81mmPq-ZZ90';
async function playing(sentry, x) {
    const files = await createFileServer({ size: 700001, cuts: [300000, 300000, 300000, 300000] });
    const h = await startService(Object.assign({ client: true, files: { 'session.json': SESSION },
        tidal: { interval: 0.05, library: { search: songs }, streamUrl: (id, q) => ({ url: files.url('t' + id) + '?token=' + SIGNED, codec: 'aac', quality: q }) },
        service: { perfMs: 1500, clientEnv: { CMOCAN_NETX: NETX }, debugDest: sentry.dest, debugTimes: { sendMs: 50, moreMs: 20, firstMs: 50, statsMs: 200 }, playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: '0.6' },
            savedSpace: () => Promise.resolve({ kind: 'flash', avail: 5e9 }) } }, x || {}));
    return { h: h, files: files, end: async () => { await h.close(); await files.close(); await sentry.close(); } };
}

test('the real service, off: plays, and nothing comes to the server; turned on: it comes by itself, what is played, asked for and measured, and nothing of the login', async () => {
    const sentry = await createSentry();
    const t = await playing(sentry), h = t.h;
    try {
        const go = async () => {
            await h.req({ cmd: 'search', query: 'my search' });
            const n = h.spawns.length;
            await h.req({ cmd: 'play', tracks: IDS, index: 0 });
            await until(() => h.spawns.length >= n + 3 && h.status().then((s) => s.player.state === 'idle'), 15000, 'three songs over');
        };
        await go();
        assert.deepStrictEqual([sentry.got.length, fs.existsSync(path.join(h.stateDir, 'debug')), (await h.status()).prefs.debugLog], [0, false, false]);
        const a = await h.req({ cmd: 'prefs', debugLog: true });
        assert.deepStrictEqual(P.validateAnswer('prefs', a), []);
        assert.strictEqual(a.prefs.debugLog, true);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h.stateDir, 'prefs.json'), 'utf8')).debugLog, true);
        await go();
        // the app (or a bug in it) hands over the login itself, in a line, an error and a field
        await h.req({ cmd: 'debug', app: '0.1.8', lines: [{ level: 'warn', text: 'cover x: ' + LOGIN.accessToken }, { level: 'error', text: 'Error: ' + LOGIN.refreshToken.slice(20, 70) + ' at tidal.js:1:2' },
            { level: 'info', text: 'screen', data: { screen: 'LIST', title: 'Mix ' + b64u('x' + LOGIN.accessToken), token: LOGIN.accessToken, item_id: LOGIN.userId } }, { level: 'info', text: 'audio: org.example took the speakers: pausing' }] });
        await h.req({ cmd: 'login-start' });
        await h.req({ cmd: 'login-cancel' });
        await h.req({ cmd: 'debug', app: '0.1.8', lines: [{ level: 'info', text: 'the code ABCDE' }] });
        h.online(false); await until(() => h.status().then((s) => !s.online));
        h.online(true); await until(() => h.status().then((s) => s.online));
        const all = () => sentry.got.reduce((l, r) => l.concat(entries(r.text)), []);
        const has = (body, f) => all().some((e) => e.body.indexOf(body) === 0 && Object.keys(f || {}).every((k) => e.attributes[k] && (f[k] === true || e.attributes[k].value === f[k])));
        const want = [['start', { song_id: IDS[0], title: 'Zanzibar Nights 0', artist: 'Ana Pop Quartet', album: 'Harbour Lights', why: 'play', ms: true, codec: 'flac', quality: 'HIGH', from: 'tidal' }], ['start', { song_id: IDS[1], from: 'memory', why: 'queue' }],
            ['played', { song_id: IDS[0], end: 'end', at_s: true, heard_s: true }], ['download', { song_id: IDS[0], kb: undefined, mb: 0.67, kbytes_s: true, breaks: true, kbit_s: true }], ['command', { cmd: 'search', query: 'my search', ok: true, count: 3 }], ['command', { cmd: 'play', count: 3, index: 0 }],
            ['command', { cmd: 'login-start' }], ['http', { host: '[removed]', status: 200, ms: true, connect_ms: true }], ['car', { cores: true, node_version: process.version, kernel: true }], ['settings', { quality: 'HIGH', video_height: 720, equalizer: 'off' }],
            ['sample', { rss_mb: true, load1: true, state: true, free_mb: 4768, client_mb: true }], ['sample', { cpu_service_pct: true, cpu_client_pct: true }], ['internet back', { offline_s: true }], ['app', { version: '0.1.8' }], ['perf', { what: 'answer status', n: true, p50_ms: true, p95_ms: true, max_ms: true }], ['perf', { what: 'service late', n: true }], ['car', { started_ms: true }], ['screen', { source: 'app', screen: 'LIST' }],
            ['audio: org.example took the speakers: pausing', { source: 'app' }], ['track ' + IDS[0] + ': downloaded, 700001 bytes', { source: 'service' }], ['track ' + IDS[0] + ': download broke at byte 300000'], ['cover x: [removed]'], ['the code [removed]']];
        want.forEach((w) => { if (w[1]) Object.keys(w[1]).forEach((k) => { if (w[1][k] === undefined) delete w[1][k]; }); });
        const missing = () => want.filter((w) => !has(w[0], w[1]));
        await until(() => !missing().length, 8000).catch(() => { /* what is missing is told next */ });
        assert.ok(!missing().length, 'not sent: ' + JSON.stringify(missing()) + '\n' + all().map((e) => e.body + ' ' + JSON.stringify(e.attributes)).join('\n').slice(0, 9000));
        const raw = sentry.got.map((r) => r.url + JSON.stringify(Object.assign({}, r.headers, { host: 0 })) + r.text).join('\n');
        [LOGIN.accessToken, LOGIN.refreshToken, String(LOGIN.userId), LOGIN.userName, SIGNED, 'link.tidal.com/ABCDE', os.hostname()].forEach((v) => assert.deepStrictEqual(leaks(raw, v), [], 'sent: ' + v));
        ['"token"', '"QZ"', '10.0.0.2', '10.0.0.1'].forEach((v) => assert.ok(raw.indexOf(v) < 0, 'sent: ' + v));
        // nor on the disk
        const disk = fs.readdirSync(path.join(h.stateDir, 'debug')).map((n) => fs.readFileSync(path.join(h.stateDir, 'debug', n), 'utf8')).join('');
        [LOGIN.accessToken, LOGIN.refreshToken, LOGIN.userName, SIGNED].forEach((v) => assert.deepStrictEqual(leaks(disk, v), [], 'kept: ' + v));
        const r = sentry.got[0];
        assert.deepStrictEqual([r.method, r.url, r.headers['content-type'], r.headers['user-agent']], ['POST', '/api/42/envelope/', 'application/x-sentry-envelope', 'cmocan-tidal']);
        assert.ok(/^Sentry sentry_version=7, /.test(r.headers['x-sentry-auth']) && r.headers['x-sentry-auth'].indexOf('sentry_key=' + KEY) > 0);
        assert.deepStrictEqual(Object.keys(r.headers).sort(), ['accept-encoding', 'connection', 'content-length', 'content-type', 'host', 'user-agent', 'x-sentry-auth'].filter((k) => r.headers[k] !== undefined), 'no other header');
        // off again: gone, and silent
        await h.req({ cmd: 'prefs', debugLog: false });
        assert.strictEqual(fs.existsSync(path.join(h.stateDir, 'debug')), false);
        await sleep(150);
        const n = sentry.got.length;
        await h.req({ cmd: 'play', tracks: IDS, index: 0 });
        await sleep(500);
        assert.strictEqual(sentry.got.length, n);
    } finally { await t.end(); }
}, { timeout: 60000 });

test('the real service: a silence is told with its length and its end; nothing is sent while it lasts; on after a restart', async () => {
    const sentry = await createSentry();
    const player = path.join(tmp(), 'dry.js');
    // sounds, runs dry for 600 ms, goes on
    fs.writeFileSync(player, 'const s=(x)=>console.log("MGU "+JSON.stringify(x));process.stdin.resume();let n=0;s({ev:"open",codec:"aac",rate:44100,channels:2,duration:9});' +
        'setInterval(()=>{n++;s({ev:"tick",pos:n/50,state:n>20&&n<50?"buffering":"playing"});},20);process.stdin.on("end",()=>{});setTimeout(()=>process.exit(0),2500);process.on("SIGTERM",()=>process.exit(0));');
    const t = await playing(sentry, { files: { 'session.json': SESSION, 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true }) },
        service: { clientEnv: { CMOCAN_NETX: NETX }, debugDest: sentry.dest, debugTimes: { sendMs: 20, moreMs: 20, firstMs: 20, statsMs: 50 }, playerArgs: [player] } });
    try {
        await t.h.req({ cmd: 'play', tracks: [IDS[0]], index: 0 });
        await until(() => t.h.status().then((s) => s.player.state === 'buffering'), 5000, 'dry');
        await sleep(80);
        const n = sentry.got.length;
        await sleep(200);
        assert.strictEqual((await t.h.status()).player.state, 'buffering');
        assert.strictEqual(sentry.got.length, n, 'nothing sent meanwhile');
        await until(() => bodies(sentry).some((b) => b === 'silence'), 5000, 'the silence');
        const e = sentry.got.reduce((l, r) => l.concat(entries(r.text)), []).filter((x) => x.body === 'silence')[0].attributes;
        assert.deepStrictEqual([e.song_id.value, e.end.value], [IDS[0], 'playing']);
        assert.ok(e.ms.value > 400 && e.ms.value < 1500, String(e.ms.value));
    } finally { await t.end(); rmrf(path.dirname(player)); }
}, { timeout: 30000 });

/** what was sent, as [name, fields], an install (each time it is turned on, or the login ended) after the other */
function installs(sentry) {
    const by = {}, order = [];
    sentry.got.forEach((r) => entries(r.text).forEach((e) => {
        const i = e.attributes.install.value, a = {};
        Object.keys(e.attributes).forEach((k) => { a[k] = e.attributes[k].value; });
        if (!by[i]) order.push(by[i] = []);
        by[i].push([e.body, a]);
    }));
    return order;
}
const named = (list, m) => list.filter((x) => x[0] === m).map((x) => x[1]);

test('the real service: of the time the log was off, or of the login before, nothing is told: no traffic, no processor time, no answers; what the uplink carries is told while it is on', async () => {
    const sentry = await createSentry();
    const t = await playing(sentry, { files: { 'session.json': SESSION, 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true }) },
        service: { perfMs: 1500, clientEnv: { CMOCAN_NETX: NETX }, debugDest: sentry.dest, debugTimes: { sendMs: 50, moreMs: 20, firstMs: 50, statsMs: 100 }, playerEnv: { FAKE_TICK_MS: '20', FAKE_SECONDS: '30' } } }), h = t.h;
    const GROWN = ['net_in_kb', 'net_out_kb', 'faults', 'span_s', 'cpu_pct', 'cpu_service_pct'];
    // (the one interface every Linux has)
    fs.writeFileSync(h.leasePath, JSON.stringify({ interface: 'lo', ip: '10.0.0.2', dns: ['10.0.0.1'] }));
    const play = () => h.req({ cmd: 'play', tracks: IDS, index: 0 });
    const samples = (n) => until(() => { const l = installs(sentry); return l.length > n && named(l[n], 'sample').length >= 3; }, 8000, 'samples of install ' + n);
    try {
        await play();
        await samples(0);
        await until(() => GROWN.every((k) => named(installs(sentry)[0], 'sample').some((s) => s[k] !== undefined)), 8000, 'what has grown, with the uplink\'s');
        await h.req({ cmd: 'prefs', debugLog: false });
        for (let i = 0; i < 10; i++) await h.ask(Array.from({ length: 50 }, () => ({ id: 1, cmd: 'status' })), 50);
        await sleep(1200);       // (the beat each second goes on)
        await h.req({ cmd: 'prefs', debugLog: true });
        await samples(1);
        await until(() => named(installs(sentry)[1], 'perf').some((p) => p.what === 'answer status') || h.status().then(() => false), 8000, 'the answers since');
        const on = installs(sentry)[1];
        assert.ok(named(on, 'perf').filter((p) => p.what === 'answer status')[0].n < 400, 'answers while off: ' + JSON.stringify(named(on, 'perf')));
        await h.req({ cmd: 'logout' });
        await samples(2);
        [1, 2].forEach((n) => {
            const s = named(installs(sentry)[n], 'sample');
            assert.deepStrictEqual(GROWN.filter((k) => s[0][k] !== undefined), [], 'the first sample of install ' + n);
            assert.ok(s[1].span_s !== undefined && s[1].faults !== undefined, 'and of the next one it is');
        });
    } finally { await t.end(); }
}, { timeout: 60000 });

test('the real service: an answer that failed is not counted among how long they take; what was measured is kept when the service ends', async () => {
    const sentry = await createSentry();
    const t = await playing(sentry, { files: { 'session.json': SESSION, 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true }) },
        service: { clientEnv: { CMOCAN_NETX: NETX }, debugDest: sentry.dest, debugTimes: { sendMs: 60000, moreMs: 60000, firstMs: 60000, statsMs: 50 }, savedSpace: () => Promise.resolve({ kind: 'flash', avail: 5e9 }) } });
    try {
        t.h.cfg.fail = { cover: 'offline' };
        const c = await t.h.req({ cmd: 'cover', coverId: 'abcd' });
        assert.strictEqual(c.ok, false, JSON.stringify(c));
        for (let i = 0; i < 5; i++) await t.h.status();
        await sleep(200);
        await t.h.svc.stop(0);
        const dir = path.join(t.h.stateDir, 'debug'), kept = fs.readdirSync(dir).filter((n) => /jsonl$/.test(n)).reduce((l, n) => l.concat(fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean).map(JSON.parse)), []);
        const perf = kept.filter((e) => e.m === 'perf').map((e) => e.a);
        assert.ok(perf.some((p) => p.what === 'answer status' && p.n === 5), JSON.stringify(perf));
        assert.deepStrictEqual(perf.filter((p) => p.what === 'answer cover'), []);
    } finally { await t.end(); }
}, { timeout: 30000 });

run();

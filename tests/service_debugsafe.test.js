'use strict';
/**
 * The debug log's protections, each by what it does (native/cmocan-tidal/debugclean.js, debuglog.js, service.js): the account's
 * names in every spelling, never forgotten, and titles left out while none is known; what the car, a captive portal or a header
 * may put in a line; that it sends on after off and on; that a logout deletes what is kept; how long the cleaning may take;
 * and who is given the address: service.js as systemd starts it and nobody else. Nothing leaves this computer.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const path = require('path');
const childProcess = require('child_process');
const { test, run } = require('./lib/t');
const { startService, until, sleep, ask } = require('./fakes/service_harness');
const { rmrf } = require('./fakes/fake_tidal_module');
const TOOL = path.join(__dirname, '..', 'native', 'cmocan-tidal');
const { createCleaner } = require(path.join(TOOL, 'debugclean'));
const { createDebugLog } = require(path.join(TOOL, 'debuglog'));

const KEY = '0123456789abcdef0123456789abcdef';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-safe-'));
// made up, of the shape TIDAL's have
const part = (x) => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const TOKEN = [part('{"alg":"ES512"}'), part('{"uid":184736251}'), part('Bq7'.repeat(4) + '~?>' + 'xW2'.repeat(5))].join('.');
const SESSION = { version: 1, tokenType: 'Bearer', accessToken: TOKEN, refreshToken: [part('{"refresh":1}'), part('kD5'.repeat(6))].join('.'), expiresAt: 1795000000000, userId: 184736251, countryCode: 'RO' };
const NAMES = { firstName: 'Ștefănia', lastName: 'Brânzescu', fullName: 'Ștefănia Brânzescu', username: 'stefania77@example.org' };
const write = (dir, s) => fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(s), { mode: 0o600 });
/** of a line: what is sent; '' when it is dropped */
const textOf = (c, l) => { try { return c.text(l, 1000); } catch (e) { return ''; } };

/** the module alone, its requests answered by answer(n) -> a promise */
function alone(x) {
    const o = Object.assign({}, x), root = tmp(), sent = [];
    if (o.session) write(root, o.session);
    const h = { root: root, dir: path.join(root, 'debug'), sent: sent, clock: 1e9, answer: () => Promise.resolve({ status: 200, headers: {} }) };
    h.make = () => createDebugLog(Object.assign({ dir: h.dir, dest: { url: 'http://127.0.0.1:1/', key: KEY }, on: true, version: '9.9.9', mono: () => h.clock, sessionFile: path.join(root, 'session.json'),
        netx: { online: () => true, request: (q) => { sent.push(JSON.parse(q.body.toString().split('\n')[2]).items); return h.answer(sent.length); } },
        busy: () => false, snapshot: () => [], sample: () => ({}), playing: () => true, space: () => Promise.resolve({ kind: 'flash', avail: 5e9 }), sendMs: 10, moreMs: 5, firstMs: 5, statsMs: 1e6 }, o.opts || {}));
    h.dl = h.make();
    h.all = () => sent.reduce((l, i) => l.concat(i), []);
    h.end = () => { h.dl.close(); rmrf(root); };
    return h;
}

/* ---------- the account's names ---------- */
test('the account\'s names are found composed, decomposed, without their marks, URL-encoded, misread as latin1, one alone or run together', () => {
    const dir = tmp();
    write(dir, Object.assign({}, SESSION, { names: NAMES }));
    const c = createCleaner({ sessionFile: path.join(dir, 'session.json') });
    const left = /br(?:â|a\u0302|a|Ã¢|%c3%a2|%e2|a%cc%82)nzescu|(?:ș|s\u0326|s|%c8%99)tef(?:ă|a\u0306|a|%c4%83)nia/i;
    const latin = (v) => Buffer.from(v, 'utf8').toString('latin1');
    ['Brânzescu', 'Ștefănia', 'Ștefănia Brânzescu', 'stefania77'].forEach((v) => {
        [v, v.normalize('NFD'), v.normalize('NFKC'), v.toUpperCase(), v.toLowerCase(), encodeURIComponent(v), encodeURIComponent(encodeURIComponent(v)), encodeURIComponent(v.normalize('NFD')), latin(v), v.normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
            JSON.stringify(v).replace(/[\u0080-\uffff]/g, (ch) => '\\u' + ('000' + ch.charCodeAt(0).toString(16)).slice(-4)), v.replace(/ /g, '_'), v.replace(/ /g, '+'), Buffer.from(v).toString('base64')].forEach((w) => {
            const out = textOf(c, 'Mix for ' + w + ' 2');
            assert.ok(!left.test(out) && out.indexOf(w) < 0 && /^Mix for /.test(out), JSON.stringify([w, out]));
        });
    });
    assert.ok(left.test('Br%C3%A2nzescu') && left.test('ștefănia') && left.test('Brânzescu'.normalize('NFD')), 'the test\'s own eye');
    // short ones whole words only
    write(dir, Object.assign({}, SESSION, { names: { firstName: 'Ana', lastName: 'Li', fullName: 'Ana Li' } }));
    assert.deepStrictEqual(['Mixul: Ana', 'ana\'s list', 'Banana Split', 'by Li, 2009'].map((l) => textOf(c, l)), ['Mixul: [removed]', '[removed]\'s list', 'Banana Split', 'by [removed], 2009']);
    rmrf(dir);
});

test('names and tokens are never forgotten for signed addresses; those are, the oldest first', async () => {
    const h = alone({ session: Object.assign({}, SESSION, { names: { firstName: 'Zoltan' } }) });
    const body = JSON.stringify({ access_token: 'an0ther-opaque-value', user: { firstName: 'Stefania', lastName: 'Branzescu', username: 'stefania77' } });
    const n = h.dl.watch({ request: () => Promise.resolve({ status: 200, headers: {}, body: Buffer.from(body) }), openStream: () => Promise.resolve({ status: 200, headers: {} }) });
    await n.request({ method: 'POST', url: 'https://auth.tidal.com/v1/oauth2/token', headers: { Authorization: 'Bearer 0paque~early.value' }, body: 'refresh_token=r3fresh.value.1' });
    const sig = (i) => 'sIgn-' + i + '-' + 'Qz7'.repeat(3) + i;
    for (let i = 0; i < 200; i++) await n.openStream({ url: 'https://sp-ad-cf.audio.tidal.com/x/0.mp4?Signature=' + sig(i) });
    // whose lists are asked for, also while the account's number is known from nowhere
    await n.request({ method: 'GET', url: 'https://api.tidal.com/v1/users/660011223/favorites/tracks?countryCode=RO' });
    h.dl.line('A Stefania B Branzescu C stefania77 D 0paque~early.value E r3fresh.value.1 F an0ther-opaque-value G ' + sig(199) + ' H');
    h.dl.start();
    const got = () => h.all().filter((e) => /^A /.test(e.body))[0];
    await until(got);
    assert.strictEqual(got().body.replace(/\[removed\]/g, '-'), 'A - B - C - D - E - F - G - H');
    const paths = h.all().filter((e) => e.body === 'http' && e.attributes.host.value === 'api.tidal.com').map((e) => e.attributes.path.value);
    assert.deepStrictEqual(paths, ['/v1/users/-/favorites/tracks']);
    h.end();
});

test('while no name of the account is known: no title from the app and no message; a song\'s title, artist and album stay; known after a restart from the session\'s file', async () => {
    const h = alone({ session: SESSION });
    const say = (n) => { h.dl.app({ version: '1', lines: [{ level: 'info', text: 'screen', data: { screen: 'LIST', list: 'playlist', title: 'Vali\'s list ' + n } }, { level: 'info', text: 'act', data: { act: 'open-playlist', title: 'Vali\'s list ' + n } },
        { level: 'info', text: 'message', data: { message: 'Saved to Vali\'s list ' + n } }] }); h.dl.event('start', { title: 'Song ' + n, artist: 'Band ' + n, album: 'Disc ' + n }); };
    const told = (n) => h.all().filter((e) => JSON.stringify(e).indexOf('list ' + n) >= 0).map((e) => e.body);
    say(1);
    h.dl.start();
    await until(() => h.all().some((e) => e.body === 'start'));
    const start = h.all().filter((e) => e.body === 'start')[0].attributes;
    assert.deepStrictEqual([told(1), start.title.value, start.artist.value, start.album.value], [[], 'Song 1', 'Band 1', 'Disc 1']);
    assert.strictEqual(h.all().filter((e) => e.body === 'screen')[0].attributes.list.value, 'playlist');
    // only a mail address: the name shown is still not known
    write(h.root, Object.assign({}, SESSION, { names: { username: 'x.y@example.org' } }));
    say(2);
    write(h.root, Object.assign({}, SESSION, { names: { firstName: 'Valentin', lastName: 'Pop' } }));
    say(3);
    await until(() => told(3).length === 3);
    assert.deepStrictEqual(told(2), []);
    h.dl.close();
    h.dl = h.make();
    h.dl.app({ version: '1', lines: [{ level: 'info', text: 'act', data: { act: 'open-playlist', title: 'Valentin list 4' } }] });
    h.dl.start();
    await until(() => told(4).length);
    assert.strictEqual(h.all().filter((e) => JSON.stringify(e).indexOf('list 4') >= 0)[0].attributes.title.value, '[removed] list 4');
    // kept with a title, then the names are gone (another login): it is left out when it is sent
    h.answer = () => new Promise(() => {});
    h.dl.line('hold');
    await until(() => h.all().some((e) => e.body === 'hold'));
    h.dl.app({ version: '1', lines: [{ level: 'info', text: 'act', data: { act: 'open-five', title: 'Vali list 5' } }] });
    h.dl.close();
    write(h.root, SESSION);
    h.answer = () => Promise.resolve({ status: 200, headers: {} });
    h.dl = h.make();
    h.dl.start();
    const five = () => h.all().filter((e) => e.body === 'act' && e.attributes.act.value === 'open-five');
    await until(() => five().length);
    assert.deepStrictEqual([told(5), five()[0].attributes.title], [[], undefined]);
    h.end();
});

/* ---------- what a line may hold ---------- */
test('by form: values with spaces, every pair of a cookie, places, national phone numbers, a VIN in groups, a portal\'s names, the user id in groups', () => {
    const dir = tmp();
    write(dir, SESSION);
    const c = createCleaner({ sessionFile: path.join(dir, 'session.json') });
    const gone = { 'password: my secret pass phrase': 'secret|phrase', 'ssid: Familia Mocan Acasa': 'Familia|Mocan|Acasa', 'ssid="Familia Mocan" up': 'Familia|Mocan', '{"ssid":"Familia Mocan","rssi":-60}': 'Familia|Mocan', '{\\"psk\\":\\"two words\\"}': 'two|words',
        'psk=correct horse battery': 'correct|horse|battery', 'SSID Familia Mocan': 'Familia|Mocan', 'wifi name Familia Mocan': 'Familia|Mocan', 'username: Cosmin Mocan': 'Cosmin|Mocan', '{"firstName":"Cosmin","lastName":"Mocan"}': 'Cosmin|Mocan',
        'deviceName=Cosmin iPhone': 'Cosmin|iPhone', '{"sourceName":"iPhone von Ana"}': 'iPhone|Ana', 'Cookie: a=firstval; b=secondval; c=third': 'firstval|secondval|third', 'Set-Cookie: a=b; session=deadbeef; x=y': 'deadbeef', '"Cookie":"a=firstval; b=secondval"': 'firstval|secondval',
        'authorization: tok1 tok2': 'tok1|tok2', 'sid=99aa88bb': '99aa88bb', 'lat=44.4268123 lon=26.1025456': '44.42|26.10', 'lat: 44.4268123, lng: 26.1025456': '44.42|26.10', '{"lat":44.4268123,"lng":26.1025456}': '44.42|26.10', 'lat 44.42 long 26.10': '44.42|26.10', '44.426N 26.102E': '44.42|26.10', 'geo 44.42 26.10': '44.42|26.10',
        '44°25\'36"N 26°6\'9"E': '44|26', 'phone 0744123456': '0744', 'tel 0744 123 456': '0744|123|456', 'Telefon: (0744) 123-456': '0744|123', 'phone number 0744/123456': '0744', 'WBA3A5C50 CF256985': 'WBA3|256985', 'chassis WBA-3A5C50CF256985': 'WBA|256985', '_WBA3A5C50CF256985_': 'WBA3|256985', 'WBA_3A5C50_CF256985': 'WBA|256985',
        'vin5YJ3E1EA7KF317000x': '5YJ3|317000', 'vin F256985': '256985', 'imei 356938035643809': '356938', 'mac aabbccddeeff': 'aabbcc', 'host wlan-hotel.guest.local/login?mac=aabbccddeeff': 'aabbcc', 'link.tidal.com QXWVZ': 'QXWVZ', 'link . tidal . com / QXWVZ': 'QXWVZ',
        'TLS: Hostname/IP does not match certificate\'s altnames: Host: api.tidal.com. is not in the cert\'s altnames: DNS:wifi.hotel-seeblick.de, DNS:*.seeblick.de (api.tidal.com)': 'seeblick|hotel', 'names DNS:wifi.hotel-seeblick.de, IP Address:10.1.2.3': 'seeblick|10.1.2', 'not in the cert\'s altnames: wifi.hotel-seeblick.de': 'seeblick',
        'uid 184-736-251': '736', 'uid 184.736.251': '736', 'uid 184 736 251': '736', 'uid 184_736_251': '736', 'uid 18-47-36-25-1': '47-36', 'uid 0xB02D9FB': 'b02d9fb', ['uid ' + (184736251).toString(16)]: (184736251).toString(16), ['uid ' + (184736251).toString(36)]: (184736251).toString(36) };
    Object.keys(gone).forEach((l) => { const t = textOf(c, l); gone[l].split('|').forEach((x) => assert.ok(t.toLowerCase().indexOf(x.toLowerCase()) < 0, l + ' gave ' + t)); });
    // what looks a little like it and is not
    ['position 44100 of 88200', 'track 17927864: not enough storage available', 'Latitude 9: Long Way Home', 'cover 5b1e0c9a-77d3-4ca1-9a10-123456789012', 'session: 3 songs kept', 'TelePhone Call 2009', 'play: track 17927864 (1 of 12), 2 ahead', 'Vincent 1974 LIVE AT THE BBC 2009', 'mix 0123456789abcdef0123456789abcd'].forEach((l) => assert.strictEqual(textOf(c, l), l));
    rmrf(dir);
});

test('a secret broken up by control characters is not put together again by the cleaning', () => {
    const dir = tmp();
    write(dir, SESSION);
    const c = createCleaner({ sessionFile: path.join(dir, 'session.json') });
    [1, 3, 5, 7].forEach((n) => {
        const parts = TOKEN.match(new RegExp('.{1,' + n + '}', 'g')), out = textOf(c, 'x ' + parts.join('\u0001') + ' y').split('\u0001').join('').replace(/\s/g, '');
        for (let i = 0; i + 8 <= TOKEN.length; i++) assert.ok(out.indexOf(TOKEN.slice(i, i + 8)) < 0, n + ': ' + out);
    });
    rmrf(dir);
});

test('a line of 60000 characters does not stop the service; learning an address costs the same after hundreds of them', () => {
    const dir = tmp();
    const long = 'eyJ' + Array.from({ length: 1000 }, (x, i) => String.fromCharCode(97 + (i * i * 7 + i * 3 + (i >> 4)) % 26)).join('');
    write(dir, Object.assign({}, SESSION, { accessToken: long }));
    const c = createCleaner({ sessionFile: path.join(dir, 'session.json') });
    const ms = (f) => { const a = process.hrtime(); f(); const b = process.hrtime(a); return b[0] * 1e3 + b[1] / 1e6; };
    c.text('x');
    ['a', 'a.', '1', 'a@', '%41', 'A1 ', '44.4 '].forEach((x) => { const t = ms(() => textOf(c, x.repeat(Math.floor(60000 / x.length)))); assert.ok(t < 400, JSON.stringify(x) + ': ' + t + ' ms'); });
    // a secret where the line is cut
    for (let at = 1400; at < 1700; at += 7) { const out = textOf(c, '. '.repeat(at / 2) + long); assert.ok(out.indexOf(long.slice(0, 8)) < 0); }
    // and what only its form gives away, there: a mail address before its @, come into sight because what was before it is gone
    for (let at = 1460; at < 1505; at++) { const out = textOf(c, long + ' ' + '.'.repeat(at - long.length - 1) + ' ana.pop@example.org'); assert.ok(out && out.indexOf('ana') < 0, at + ': ' + out.slice(-30)); }
    // a signed value is forgotten once two dozen newer ones came
    const sig = (i) => 'sIgn-' + i + '-Qz7Qz' + i;
    for (let i = 10; i < 40; i++) c.sign(sig(i));
    assert.deepStrictEqual([textOf(c, 'x ' + sig(39)), textOf(c, 'x ' + sig(10))], ['x [removed]', 'x ' + sig(10)]);
    const crypto = require('crypto');
    const times = [];
    for (let i = 0; i < 300; i++) { const v = crypto.randomBytes(240).toString('base64'); times.push(ms(() => { c.sign(v); c.text('track 5: downloaded, 700001 bytes'); })); }
    const mid = (l) => l.slice().sort((a, b) => a - b)[l.length >> 1];
    assert.ok(mid(times.slice(-50)) < 25 && mid(times.slice(-50)) < mid(times.slice(5, 55)) * 5 + 2, 'first ' + mid(times.slice(5, 55)) + ', last ' + mid(times.slice(-50)) + ' ms');
    assert.strictEqual(textOf(c, 'x ' + long.slice(300, 340)), 'x [removed]');
    rmrf(dir);
});

/* ---------- on, off, out ---------- */
test('a secret in pieces over several lines is not sent; its own lines are not taken in; the folder and its files are the service\'s alone', async () => {
    const h = alone({ session: SESSION });
    ['fine', 'p ' + TOKEN.slice(24, 29), TOKEN.slice(29, 34), TOKEN.slice(34, 39) + ' q', 'debug log: about itself', 'also fine'].forEach((l) => h.dl.line(l));
    h.dl.start();
    await until(() => h.all().length >= 2);
    await until(() => h.all().some((e) => e.body === 'also fine'));
    const b = h.all().map((e) => e.body).filter((x) => x !== 'sample');
    assert.deepStrictEqual(b, ['fine', 'also fine']);
    h.answer = () => new Promise(() => {});
    h.dl.line('one more failed');
    assert.strictEqual(fs.statSync(h.dir).mode & 0o777, 0o700);
    fs.readdirSync(h.dir).forEach((n) => assert.strictEqual(fs.statSync(path.join(h.dir, n)).mode & 0o777, 0o600, n));
    h.end();
});

test('off and on again while an upload hangs: it sends on, before that one ends and after', async () => {
    const h = alone();
    let first = null;
    h.answer = (n) => (n === 1 ? new Promise((r) => { first = r; }) : Promise.resolve({ status: 200, headers: {} }));
    h.dl.line('one'); h.dl.start();
    await until(() => first);
    h.dl.setOn(false); h.dl.setOn(true);
    h.dl.line('two');
    const has = (b) => h.all().some((e) => e.body === b);
    await until(() => has('two'), 3000, 'sent while the first one hangs');
    first({ status: 200, headers: {} });
    await sleep(20);
    h.dl.line('three');
    await until(() => has('three'), 3000, 'sent after its end');
    h.end();
});

test('a logout deletes what is kept, the setting stays, and it goes on with what comes then', async () => {
    const got = [];
    const srv = http.createServer((q, r) => { const b = []; q.on('data', (d) => b.push(d)); q.on('end', () => { got.push(Buffer.concat(b).toString()); r.end('{}'); }); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const h = await startService({ client: true, files: { 'session.json': JSON.stringify(SESSION), 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true }) },
        service: { clientEnv: { CMOCAN_NETX: path.join(TOOL, 'lib', 'netx.js') }, debugDest: { url: 'http://127.0.0.1:' + srv.address().port + '/', key: KEY }, savedSpace: () => Promise.resolve({ kind: 'flash', avail: 5e9 }),
            debugTimes: { sendMs: 600, moreMs: 50, firstMs: 600, statsMs: 1e6 } } });
    const dir = path.join(h.stateDir, 'debug');
    const kept = () => fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('');
    try {
        const line = (t) => h.req({ cmd: 'debug', app: '1', lines: [{ level: 'warn', text: t }] });
        await until(() => line('before the logout').then(() => /before the logout/.test(kept())), 5000);
        const install = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).install;
        assert.strictEqual((await h.req({ cmd: 'logout' })).ok, true);
        assert.ok(!/before the logout/.test(kept()));
        assert.notStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).install, install, 'nothing ties what comes to what was');
        assert.strictEqual((await h.status()).prefs.debugLog, true);
        await line('after the logout with ' + TOKEN.slice(24, 36));      // (a piece no rule knows by its look)
        await until(() => /after the logout/.test(got.join('')), 5000);
        assert.ok(!/before the logout/.test(got.join('')) && got.join('').indexOf(TOKEN.slice(24, 32)) < 0, 'the login that ended stays known');
    } finally { await h.close(); await new Promise((r) => srv.close(r)); }
}, { timeout: 30000 });

/* ---------- what service.js hands to the cleaner, and who gets the address ---------- */
test('the real service gives the cleaner the client\'s id and secret, the kept songs\' key and a login\'s code met half way; of a login\'s commands only that they were asked', async () => {
    const got = [];
    const srv = http.createServer((q, r) => { const b = []; q.on('data', (d) => b.push(d)); q.on('end', () => { JSON.parse(Buffer.concat(b).toString().split('\n')[2]).items.forEach((e) => got.push(e)); r.end('{}'); }); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const C = require(path.join(TOOL, 'lib', 'tidal', 'config'));
    const h = await startService({ client: true, files: { 'session.json': JSON.stringify(SESSION), 'prefs.json': JSON.stringify({ version: 1, quality: 'HIGH', keepSongs: true }) },
        service: { clientEnv: { CMOCAN_NETX: path.join(TOOL, 'lib', 'netx.js') }, debugDest: { url: 'http://127.0.0.1:' + srv.address().port + '/', key: KEY }, savedSpace: () => Promise.resolve({ kind: 'flash', avail: 5e9 }),
            debugTimes: { sendMs: 20, moreMs: 20, firstMs: 20, statsMs: 1e6 } } });
    try {
        const key = fs.readFileSync(path.join(h.stateDir, 'saved', 'key')).toString('hex');
        await h.req({ cmd: 'login-start' });
        assert.strictEqual((await h.status()).login, 'login-pending');
        await h.req({ cmd: 'prefs', debugLog: true });
        await h.req({ cmd: 'login-start', query: 'QXWVZ', index: 7 });
        // pieces no rule knows by their look
        const said = { id: C.CLIENT_ID.slice(1, 13), secret: C.CLIENT_SECRET.slice(2, 14), key: key.slice(10, 22), code: 'ABCDE' };
        await h.req({ cmd: 'debug', app: '1', lines: Object.keys(said).map((k) => ({ level: 'warn', text: 'piece ' + k + ' is ' + said[k] + ' here' })) });
        await until(() => got.filter((e) => /^piece /.test(e.body)).length === 4 && got.some((e) => e.body === 'command' && e.attributes.cmd.value === 'login-start'), 8000, 'sent');
        // (which one only: a failure prints no secret)
        assert.deepStrictEqual(got.filter((e) => /^piece /.test(e.body)).filter((e) => !/^piece \w+ is \[removed\] here$/.test(e.body)).map((e) => e.body.split(' ')[1]), []);
        const cmd = got.filter((e) => e.body === 'command' && e.attributes.cmd.value === 'login-start')[0].attributes;
        assert.deepStrictEqual(Object.keys(cmd).filter((k) => !/^(install|sentry\.)/.test(k)).sort(), ['cmd', 'ms', 'ok', 'source']);
    } finally { await h.close(); await new Promise((r) => srv.close(r)); }
}, { timeout: 30000 });

test('service.js run by systemd has the address (a made-up one here); run in any other way it has none, whatever prefs.json says', async () => {
    // a copy of the tool whose address leads nowhere; and no lease, so nothing is sent in any case
    const root = tmp(), tool = path.join(root, 'tool');
    const copy = (from, to) => { fs.mkdirSync(to); fs.readdirSync(from).forEach((n) => { const a = path.join(from, n), st = fs.statSync(a); if (st.isDirectory()) copy(a, path.join(to, n)); else if (/\.(js|json)$/.test(n)) fs.writeFileSync(path.join(to, n), fs.readFileSync(a)); }); };
    copy(TOOL, tool);
    const dest = fs.readFileSync(path.join(tool, 'debugdest.js'), 'utf8').replace(/^const DSN = .*$/m, 'const DSN = \'https://' + KEY + '@sentry.invalid/42\';');
    assert.ok(/sentry\.invalid/.test(dest) && !/ingest/.test(dest.replace(/^ \*.*$/mg, '')), 'the real address is not in the copy');
    fs.writeFileSync(path.join(tool, 'debugdest.js'), dest);
    const ways = {};
    for (const systemd of [true, false]) {
        const dir = path.join(root, systemd ? 'a' : 'b'), state = path.join(dir, 'state'), sock = path.join(dir, 'c.sock');
        fs.mkdirSync(dir); fs.mkdirSync(state);
        fs.writeFileSync(path.join(state, 'prefs.json'), JSON.stringify({ version: 1, quality: 'HIGH', debugLog: true }));
        const env = Object.assign({}, process.env, { CMOCAN_STATE: state, CMOCAN_LEASE: path.join(dir, 'no-lease.json'), CMOCAN_SOCK: sock });
        delete env.LISTEN_FDS;
        // (made under another name: closing it here, so that only the service answers on it, removes that one)
        const srv = systemd ? net.createServer() : null;
        if (srv) { await new Promise((r) => srv.listen(sock + '.made', r)); fs.renameSync(sock + '.made', sock); env.LISTEN_FDS = '1'; }
        const child = childProcess.spawn(process.execPath, [path.join(tool, 'service.js')], { env: env, stdio: ['ignore', 'pipe', 'pipe'].concat(srv ? [srv._handle.fd] : []) });
        if (srv) srv.close();
        let out = '';
        child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
        const over = new Promise((r) => child.on('exit', r));
        try {
            await until(() => /login: logged out/.test(out), 8000, 'the service: ' + out);
            const a = (await ask(sock, [{ id: 1, cmd: 'status' }]))[0];
            ways[systemd] = [a.state.prefs.debugLog, fs.existsSync(path.join(state, 'debug'))];
        } finally { child.kill('SIGTERM'); await over; }
    }
    assert.deepStrictEqual(ways, { true: [true, true], false: [undefined, false] });
    rmrf(root);
}, { timeout: 30000 });

run();

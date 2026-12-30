'use strict';
/**
 * desktop.test.js - `make desktop` used as a person uses it (tools/desktop-drive.js): the real app in the emulator, the
 * real service, the fake TIDAL, the silent stand-in player, a headless Chromium whose screen is looked at. Runs with
 * DESKTOP=1 (`make test-desktop`; needs Chromium and Python 3); in `make test` it prints one skip line and passes.
 * The pictures are kept in $DESKTOP_SHOTS (build/desktop/shots). Node 8 syntax (the tools it loads need a newer one).
 */
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const t = require('./lib/t');

if (process.env.DESKTOP !== '1') {
    console.log('  skip desktop.test.js: it runs with `make test-desktop`');
    process.exit(0);
}
const desktop = require('../tools/desktop');
const openDrive = require('../tools/desktop-drive').openDrive;
const SHOTS = process.env.DESKTOP_SHOTS || path.join(__dirname, '..', 'build', 'desktop', 'shots');
const slow = { timeout: 90000 };

// where things are on the 1920 x 720 screen (tools/screens.js' pictures): list rows, the bar, the tabs
const row = (n) => [500, 185 + 82 * (n - 1)];
const MENU_FIRST = [1500, 175], BAR = { back: [390, 680], play: [1000, 680], home: [1600, 680] }, TAB = { library: [277, 40], now: [428, 40], settings: [578, 40] };
const KEYS = {};
[['1234567890', 169, 214], ['qwertyuiop', 169, 305], ['asdfghjkl', 222, 396], ['zxcvbnm', 327, 487]].forEach((r) => r[0].split('').forEach((c, i) => { KEYS[c] = [r[1] + Math.round(i * 104.8), r[2]]; }));
// a part of the screen without the clock and the progress
const LIST = { x: 90, y: 90, width: 1800, height: 540 };

let d = null;
const tap = (p) => d.tap(p[0], p[1]).then(() => d.settle());
const shot = (name) => d.shot(path.join(SHOTS, name + '.png'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asked = (re) => d.desktop.fake.log.filter((r) => re.test(r.path)).length;
const favourites = () => d.desktop.fake.data.favoriteTracks;
/** the list part of the screen now; and until it looks as wanted (same: as `was`; else: not as it) */
const look = () => d.shot(null, LIST);
async function until(was, same, what) {
    for (const end = Date.now() + 5000; Date.now() < end; await sleep(100)) if (was.equals(await look()) === same) return;
    throw new Error(what);
}

t.test('options: the defaults, and what is refused', () => {
    assert.strictEqual(desktop.parseArgs([]).real, false);
    assert.strictEqual(desktop.parseArgs(['--real', '--port', '9001']).port, 9001);
    [['--port', 'x'], ['--port', '0'], ['--audio', '/dev/dsp'], ['--players', 'x'], ['--nonsense'], ['--port']].forEach((a) => assert.throws(() => desktop.parseArgs(a), Error, a.join(' ')));
});

t.test('the real account\'s folder: only for this user, TIDAL\'s own addresses, this computer\'s name servers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-real-'));
    try {
        const st = desktop.realState(path.join(dir, 'r'));
        assert.strictEqual(fs.statSync(path.join(dir, 'r')).mode & 0o777, 0o700);
        assert.strictEqual(fs.statSync(st.stateDir).mode & 0o777, 0o700);
        assert.strictEqual(st.baseUrls, undefined, 'lib/tidal.js\' own addresses');
        assert(JSON.parse(fs.readFileSync(st.leasePath, 'utf8')).dns.length >= 1);
    } finally { fs.rmSync(dir, { recursive: true }); }
});

t.test('a port in use is said in words', async () => {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    try { await assert.rejects(desktop.startDesktop({ port: s.address().port, media: false }), /port \d+ is in use/); } finally { s.close(); }
});

t.test('the login screen, and the library once the code is approved', async () => {
    d = await openDrive({ config: { login: true, media: false } });
    try {
        const s = await d.wait((x) => x.loginPending);
        assert.strictEqual(s.login, 'login-pending');
        await d.settle();
        await shot('login');
        const code = await look();
        await d.approve();
        await d.wait('login', 'logged-in');
        await until(code, false, 'the login screen stays');
        await d.settle();
        await shot('login-done');
        assert.deepStrictEqual(d.page.errors, []);
    } finally { await d.close(); d = null; }
}, slow);

t.test('the library opens, its list plays: from a tap to the player', async () => {
    d = await openDrive({ config: {} });
    await shot('library');
    await tap(row(1));
    await d.settle();
    assert(asked(/favorites\/tracks/) > 0, 'the app asked TIDAL for the favourites');
    await shot('tracks');
    await tap(row(2));
    const s = await d.wait('player.state', 'playing');
    assert.strictEqual(s.player.track.id, favourites()[1]);
    const from = s.player.position;
    await d.wait((x) => x.player.position > from);
}, slow);

t.test('now playing, pause and resume from the bar', async () => {
    await tap(TAB.now);
    await sleep(500);
    await shot('now-playing');
    await tap(BAR.play);
    await d.wait('player.state', 'paused');
    await tap(BAR.play);
    await d.wait('player.state', 'playing');
}, slow);

t.test('a row\'s menu: a finger held, "Play next"', async () => {
    await tap(TAB.library);
    await d.settle();
    const list = await look(), was = (await d.status()).player.queueLength;
    await d.hold(row(3)[0], row(3)[1]);
    await until(list, false, 'no menu opened');
    await shot('row-menu-finger');
    await tap(MENU_FIRST);
    await d.wait('player.queueLength', was + 1);
}, slow);

t.test('a row\'s menu: the controller\'s long press; a push left closes it', async () => {
    await d.settle();
    const list = await look(), was = (await d.status()).player.queueLength;
    await d.long();
    await until(list, false, 'no menu opened');
    await shot('row-menu-long-press');
    await d.push('W');
    await until(list, true, 'the menu did not close');
    assert.strictEqual((await d.status()).player.queueLength, was);
    await d.long();
    await until(list, false, 'no menu opened');
    await d.press();
    await d.wait('player.queueLength', was + 1);
}, slow);

t.test('search: typed on the screen\'s keyboard, a result plays', async () => {
    await tap(BAR.home);
    await tap(row(6));
    await d.settle();
    const empty = await look();
    for (const c of 'daft') await d.tap(KEYS[c][0], KEYS[c][1]);
    for (const end = Date.now() + 10000; !asked(/search/); await sleep(100)) assert(Date.now() < end, 'no search asked');
    await d.settle();
    await until(empty, false, 'no results shown');
    const q = d.desktop.fake.log.filter((r) => /search/.test(r.path)).pop().query;
    assert.strictEqual(String(q.query).toLowerCase(), 'daft');
    await shot('search');
    await d.tap(1500, 185 + 82);
    await d.wait((s) => s.player.state === 'playing' && d.desktop.fake.data.searchTracks.indexOf(s.player.track.id) >= 0 && s.player.queueLength <= 4);
}, slow);

t.test('sorted favourites; an artist\'s albums, similar artists and radio under More', async () => {
    const last = (re) => d.desktop.fake.log.filter((r) => re.test(r.path)).pop() || { query: {} };
    const ask = async (re, ok) => { for (const end = Date.now() + 10000; !(asked(re) && (!ok || ok(last(re)))); await sleep(100)) assert(Date.now() < end, 'TIDAL was not asked: ' + re); await d.settle(); };
    const SORT = [1550, 108], MORE = [1612, 108], item = (n) => [1400, 188 + 82 * (n - 1)];
    await tap(BAR.home);
    await tap(row(1));
    await tap(SORT);
    await shot('sort-menu');
    await tap(item(2));
    await ask(/favorites\/tracks/, (r) => r.query.order === 'NAME');
    await shot('sorted');
    // the second row by name is Daft Punk's: its menu's fifth item, Go to artist
    await d.hold(row(2)[0], row(2)[1]);
    await d.settle();
    await tap([1500, 175 + 82 * 4]);
    await ask(/artists\/8847\/toptracks/);
    await tap(MORE);
    await shot('artist-more');
    await tap(item(2));
    await ask(/artists\/8847\/albums/);
    await shot('artist-albums');
    await d.push('W');
    await d.settle();
    await tap(MORE);
    await tap(item(4));
    await ask(/artists\/8847\/similar/);
    await d.push('W');
    await d.settle();
    await tap(MORE);
    await tap(item(1));
    await ask(/artists\/8847\/radio/);
    await d.wait('player.queueLength', 20);
    await d.wait('player.state', 'playing');
}, slow);

t.test('the car\'s arrow puts the app away and its tile opens it again; the music plays on', async () => {
    await d.key('Backspace');
    for (const end = Date.now() + 5000; !(await d.state()).closed; await sleep(50)) assert(Date.now() < end, 'still open');
    await shot('put-away');
    assert.strictEqual((await d.status()).player.state, 'playing');
    await d.key('o');
    for (const end = Date.now() + 5000; !(await d.state()).shown; await sleep(50)) assert(Date.now() < end, 'not open again');
    await tap(TAB.settings);
    await shot('settings');
}, slow);

t.test('Save to... in a track\'s menu: the track is in the user\'s own playlist, the list it came from is back', async () => {
    const data = d.desktop.fake.data, uuid = data.playlists[0].uuid, was = data.playlistTracks[uuid].slice();
    const seen = async (ok, what) => { for (const end = Date.now() + 20000; !ok(); await sleep(100)) assert(Date.now() < end, what); };
    const posts = () => d.desktop.fake.log.filter((r) => r.method === 'POST' && r.path === '/api/v1/playlists/' + uuid + '/items');
    await tap(BAR.home);
    await tap(row(1));
    const list = await look();
    await d.hold(row(3)[0], row(3)[1]);
    await until(list, false, 'no menu opened');
    await d.settle();
    // the menu's last item, Save to...; there the favourites are the first row, the playlist the second
    await tap([1500, 175 + 82 * 5]);
    await seen(() => asked(/users\/\d+\/playlists$/), 'the own playlists were not asked for');
    await d.settle();
    await shot('save-to');
    await tap(row(2));
    await seen(() => data.playlistTracks[uuid].length > was.length, 'no track was added');
    assert.deepStrictEqual(data.playlistTracks[uuid], was.concat(Number(posts()[0].form.trackIds)));
    assert.strictEqual(posts().length, 1);
    await d.settle();
    await shot('saved');
}, slow);

t.test('a folder of the playlists and a mood: each opens the next, a playlist in one plays; push left goes up again', async () => {
    const paths = (re) => d.desktop.fake.log.filter((r) => re.test(r.path)).map((r) => r.method + ' ' + r.path.replace(/^.*\/v[12]\//, ''));
    const seen = async (re, what) => { for (const end = Date.now() + 20000; !paths(re).length; await sleep(100)) assert(Date.now() < end, what); await d.settle(); };
    await tap(BAR.home);
    await tap(row(4));
    await seen(/playlists\/folders$/, 'the folders were not asked for');
    await shot('playlists-folders');
    const playlists = await look();
    await tap([1780, 108]);
    await until(playlists, false, 'the Folders button did nothing');
    await d.settle();
    await shot('folders');
    const folders = await look();
    await tap(row(1));
    await until(folders, false, 'the folder did not open');
    await d.settle();
    await shot('folder');
    await d.push('W');
    await until(folders, true, 'not back at the folders');
    await d.push('W');
    await until(playlists, true, 'not back at the playlists');
    await d.push('W');
    await d.settle();
    // Moods & genres: the eighth row
    await d.turn(4);
    await d.press();
    await seen(/pages\/moods$/, 'the moods were not asked for');
    await shot('moods');
    await tap(row(1));                      // Moods & Activities
    await tap(row(1));                      // Party
    await seen(/pages\/mood_party$/, 'the mood was not asked for');
    await shot('mood');
    await tap(row(1));                      // Party Playlists, all sixty of them
    await seen(/pages\/show\/more\/party$/, 'show more was not asked for');
    await tap(row(2));
    await seen(/playlists\/eeeeeeee[^/]*\/items$/, 'the playlist was not asked for');
    await tap(row(1));
    await d.wait('player.queueLength', 50);  // what the list has loaded (what played before is shorter)
    await d.wait('player.state', 'playing');
    assert.deepStrictEqual(paths(/my-collection/).filter((x) => !/^GET /.test(x)), []);
}, slow);

t.test('the end: nothing is left running, no folder left, no error on the page', async () => {
    const errors = d.page.errors, pids = [d.desktop.emuPid, d.page.pid], sock = d.sock;
    await d.close();
    d = null;
    assert.deepStrictEqual(errors, []);
    pids.forEach((p) => assert.throws(() => process.kill(p, 0), /ESRCH/));
    assert(!fs.existsSync(path.dirname(sock)));
}, slow);

// (a failed test leaves its desktop open for the next ones: closed here)
t.run().then(() => (d ? d.close() : null)).then(() => process.exit());

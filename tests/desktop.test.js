'use strict';
/**
 * desktop.test.js - `make desktop` used as a person uses it (tools/desktop-drive.js): the real app in the emulator, the
 * real service, the fake TIDAL, the silent stand-in player, a headless Chromium whose screen is looked at. Then with the
 * real players where they are built (`make desktop-players`; needs ffmpeg too): their sound in WAVs, a video's picture. Runs with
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
// (how long to wait at most: a picture is drawn by the processor here, slowly on a busy computer; nothing waits longer than it must)
const slow = { timeout: 180000 }, MOST = 20000;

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
    for (const end = Date.now() + MOST; Date.now() < end; await sleep(100)) if (was.equals(await look()) === same) return;
    throw new Error(what);
}

/** a row of My music (null: the one with the focus) opened, its list there (TIDAL answered, the app drew it) */
async function open(p, re) {
    const was = await look(), n = asked(re);
    if (p) await d.tap(p[0], p[1]); else await d.press();
    for (const end = Date.now() + MOST; asked(re) === n; await sleep(50)) assert(Date.now() < end, 'the app asked nothing for ' + re);
    await until(was, false, 'no list opened');
    await d.settle(700, 6000);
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
    d = await openDrive({ config: { login: true, media: false, players: 'fake' } });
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
    d = await openDrive({ config: { players: 'fake' } });
    await shot('library');
    await open(row(1), /favorites\/tracks/);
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

t.test('a page that repaints slowly draws only the newest frame each time, and its picture still comes', async () => {
    // (each repaint kept busy for 150 ms, as drawing without a graphics card does; the app sends its frames meanwhile)
    await d.page.evaluate('window.__n = 0; window.__slow = true; (function f() { if (!window.__slow) return; window.__n++; const t = performance.now(); while (performance.now() - t < 150); requestAnimationFrame(f); })(); 0');
    const at0 = () => d.page.evaluate('Object.assign({ repaints: window.__n }, window.emu.state())');
    const a = await at0();
    await sleep(3000);
    const b = await at0();
    await shot('slow-page');
    await d.page.evaluate('window.__slow = false');
    assert(b.frames - a.frames > 3, 'the app sent frames');
    assert(b.drawn - a.drawn <= b.repaints - a.repaints + 1, (b.drawn - a.drawn) + ' draws in ' + (b.repaints - a.repaints) + ' repaints');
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
    for (const end = Date.now() + MOST; !asked(/search/); await sleep(100)) assert(Date.now() < end, 'no search asked');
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
    for (const end = Date.now() + MOST; !(await d.state()).closed; await sleep(50)) assert(Date.now() < end, 'still open');
    await shot('put-away');
    assert.strictEqual((await d.status()).player.state, 'playing');
    await d.key('o');
    for (const end = Date.now() + MOST; !(await d.state()).shown; await sleep(50)) assert(Date.now() < end, 'not open again');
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
    await open(row(4), /playlistsAndFavoritePlaylists/);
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
    await open(null, /pages\/moods$/);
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

t.test('songs kept in the car: turned on in Settings, a song heard twice is kept; with no internet it plays from "Available offline"', async () => {
    const fake = d.desktop.fake, lease = fs.readFileSync(d.desktop.leasePath);
    let t0 = null, was = 0;
    try {
        await tap(TAB.settings); await d.turn(20); await d.settle();
        await tap([1810, 421]);
        await d.wait('prefs.keepSongs', 'true');
        await shot('keep-songs');
        await tap([1800, 126]); await tap(BAR.home); await tap(TAB.library);
        await tap(row(1)); await d.settle(700, 6000);
        // (whichever song the list, sorted by the scenarios before, has first; made short, so that it is heard to its end)
        await tap(row(1));
        const id = (await d.wait((x) => x.player.queueIndex === 0 && x.player.state === 'playing')).player.track.id;
        t0 = fake.data.tracks.filter((x) => x.id === id)[0];
        was = t0.duration; t0.duration = 2;
        for (let i = 0; i < 2; i++) {
            await d.tap(...row(1));
            await d.wait((x) => x.player.queueIndex === 0);
            await d.wait((x) => x.player.queueIndex === 1 && x.player.state === 'playing');
        }
        const s = await d.wait((x) => x.cache.keptBytes > 0);
        assert.strictEqual(s.cache.keptLimit, 2 * 1024 * 1024 * 1024);
        await tap(BAR.home); await tap(row(1)); await d.settle(700, 6000);
        await shot('kept-mark');
        await tap(BAR.home);
        fs.unlinkSync(d.desktop.leasePath);
        await d.wait('online', 'false');
        await d.settle(700, 6000);
        await shot('no-internet');
        const n = fake.log.length, before = await look();
        await d.tap(780, 487);
        await until(before, false, 'the list did not open');
        await d.settle();
        await shot('available-offline');
        await tap(row(1));
        await d.wait((x) => x.player.track && x.player.track.id === id && x.player.state === 'playing' && x.player.queueLength === 1);
        await d.wait('player.state', 'idle');
        assert.deepStrictEqual(fake.log.slice(n), [], 'nothing asked');
    } finally { if (t0) t0.duration = was; fs.writeFileSync(d.desktop.leasePath, lease); }
}, slow);

t.test('the end: nothing is left running, no folder left, no error on the page', async () => {
    const errors = d.page.errors, pids = [d.desktop.emuPid, d.page.pid], sock = d.sock;
    await d.close();
    d = null;
    assert.deepStrictEqual(errors, []);
    pids.forEach((p) => assert.throws(() => process.kill(p, 0), /ESRCH/));
    assert(!fs.existsSync(path.dirname(sock)));
}, slow);

/* ---------- the real players: what is heard (WAV files in place of the loudspeaker) and a video's picture ---------- */

const built = desktop.findPlayers(), wavDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-wav-'));
process.on('exit', () => fs.rmSync(wavDir, { recursive: true, force: true }));
const wavs = () => fs.readdirSync(wavDir).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
const size = (name) => fs.statSync(path.join(wavDir, name)).size;
/** how loud `hz` is in the second of 48 kHz stereo sound `from` seconds into a WAV (0..1, one channel) */
function level(name, from, hz) {
    const b = fs.readFileSync(path.join(wavDir, name)), at0 = 44 + Math.floor(from * 48000) * 4, n = 48000;
    assert(b.length >= at0 + n * 4, name + ': ' + (b.length / 192000).toFixed(1) + ' s of sound, wanted ' + (from + 1));
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const v = b.readInt16LE(at0 + i * 4) / 32768, a = 2 * Math.PI * hz * i / 48000; re += v * Math.cos(a); im += v * Math.sin(a); }
    return 2 * Math.sqrt(re * re + im * im) / n;
}
/** the newest player's WAV sounds, a second into it, with exactly these notes of the media's */
async function heard(chord) {
    for (const end = Date.now() + MOST; size(wavs().pop()) < 44 + 2 * 192000; await sleep(100)) assert(Date.now() < end, 'no sound');
    const name = wavs().pop();
    [220, 277, 330, 247, 311, 370, 262, 392, 196, 294].forEach((hz) => {
        const l = level(name, 1, hz);
        assert(chord.indexOf(hz) >= 0 ? l > 0.03 : l < 0.005, name + ': ' + hz + ' Hz is ' + l.toFixed(4) + ', the track has ' + chord);
    });
}
const chordOf = (id) => require('../tools/desktop_media').chordOf(d.desktop.fake, id);
/** the colour of one point of the screen: a 1 x 1 PNG's only pixel is the same under every PNG filter */
async function colour(x, y) {
    const png = await d.shot(null, { x: x, y: y, width: 1, height: 1 }), idat = [];
    for (let o = 8; o < png.length;) { const n = png.readUInt32BE(o); if (png.toString('latin1', o + 4, o + 8) === 'IDAT') idat.push(png.slice(o + 8, o + 8 + n)); o += 12 + n; }
    return Array.from(require('zlib').inflateSync(Buffer.concat(idat)).slice(1, 4));
}
async function waitColour(x, y, want) {
    let c = null;
    for (const end = Date.now() + MOST; Date.now() < end; await sleep(100)) { c = await colour(x, y); if (c.every((v, i) => Math.abs(v - want[i]) < 40)) return; }
    throw new Error('at ' + x + ',' + y + ': ' + c + ', wanted ' + want);
}

if (!built.player || !built.video) console.log('  skip the real players: not built (make desktop-players)');
else {
    t.test('real players: a track is heard, and paused it is silent', async () => {
        d = await openDrive({ config: { players: 'auto', audio: 'wav:' + wavDir } });
        assert.deepStrictEqual(d.desktop.notes, []);
        await open(row(1), /favorites\/tracks/);
        await tap(row(2));
        const s = await d.wait((x) => x.player.state === 'playing' && x.player.position > 3);
        assert.strictEqual(wavs().length, 1);
        await heard(chordOf(s.player.track.id));
        await tap(TAB.now);
        await tap(BAR.play);
        await d.wait('player.state', 'paused');
        await sleep(300);
        const n = size(wavs()[0]);
        await sleep(1000);
        assert.strictEqual(size(wavs()[0]), n, 'sound while paused');
        await tap(BAR.play);
        await d.wait('player.state', 'playing');
        for (const end = Date.now() + MOST; size(wavs()[0]) <= n; await sleep(50)) assert(Date.now() < end, 'no sound after the pause');
    }, slow);

    t.test('real players: a tap on the progress line seeks', async () => {
        await d.tap(1270, 409);          // (its middle)
        const s = await d.wait((x) => x.player.state === 'playing' && x.player.position > 25);
        assert(s.player.position < 50, 'at ' + s.player.position + ' s of 60');
        await shot('real-player-now-playing');
        assert(wavs().length >= 2, 'a seek is a new player');
        await heard(chordOf(s.player.track.id));
    }, slow);

    t.test('real players: the queue goes on to the next track', async () => {
        const id = (await d.status()).player.track.id;
        await d.tap(1800, 409);          // near the end
        const s = await d.wait((x) => x.player.track && x.player.track.id !== id && x.player.position > 2.5, null, 30);
        await heard(chordOf(s.player.track.id));
    }, slow);

    t.test('real players: a music video\'s picture is on the screen, and moves', async () => {
        await tap(TAB.library);
        await tap(BAR.home);
        await d.turn(9);                 // (the last row is Now playing; over it Moods & genres, and Videos)
        await d.turn(-2);
        await d.settle();
        await shot('library-end');
        await open(null, /favorites\/videos/);
        await d.press();
        await d.wait((x) => x.player.state === 'playing' && x.player.video);
        await d.tap(TAB.now[0], TAB.now[1]);
        // FFmpeg's testsrc2: its bars, the picture 720 high in the middle of the screen
        await waitColour(400, 330, [255, 25, 0]);
        await waitColour(1500, 330, [0, 230, 255]);
        await shot('video-controls');
        const was = await look();
        await until(was, false, 'the picture stands still');
        await d.settle(10000, 5000);     // (the controls go after 4 s)
        await shot('video');
        const w = wavs();
        assert(level(w[w.length - 1], 1, 330) > 0.05, 'the video\'s 330 Hz');
    }, slow);

    t.test('real players: the end leaves none running and no frame file', async () => {
        const errors = d.page.errors;
        const mine = fs.readdirSync('/dev/shm').filter((f) => f.indexOf('mgu-video-tidal-desktop-' + process.pid) === 0);
        assert.strictEqual(mine.length, 1);
        await d.close();
        d = null;
        assert.deepStrictEqual(errors, []);
        assert(!fs.existsSync('/dev/shm/' + mine[0]));
        const left = fs.readdirSync('/proc').filter((p) => { try { return /tidal-(player|video)$/.test(fs.readlinkSync('/proc/' + p + '/exe')) && fs.readFileSync('/proc/' + p + '/stat', 'utf8').split(' ')[3] === String(process.pid); } catch (e) { return false; } });
        assert.deepStrictEqual(left, []);
    }, slow);
}

// (a failed test leaves its desktop open for the next ones: closed here)
t.run().then(() => (d ? d.close() : null)).then(() => process.exit());

'use strict';
/**
 * desktop.js - the app and its service on this computer (docs/DESKTOP.md; `make desktop`): the real service
 * (native/cmocan-tidal/service.js, with its client.js child), the app in the kit's emulator (kit/tools/emu.js) and a
 * browser window with the car's screen. No Docker, no npm packages; Node 16 or newer and Python 3.
 *
 *   node tools/desktop.js [--real] [--login] [--players auto|fake] [--audio alsa:default] [--port 8077] [--no-open]
 *   node tools/desktop.js --logout        deletes the real account's session on this computer (reference/desktop)
 *
 * TIDAL: the fake one (tests/fakes/fake_tidal.js, logged in; --login: logged out, Enter in the terminal approves the
 * code), or with --real the real one, logged in from the app's own login screen. The real session, the queue and the
 * covers are in reference/desktop (git ignores reference/; only this user can read it).
 * The players: native/tidal-player and native/tidal-video as `make desktop-players` builds them, playing to --audio;
 * where they are not built (or --players fake) tests/fakes/fake_player.js, which plays no sound and shows no picture.
 *
 * startDesktop(config) is the same for a script: tools/desktop-drive.js.
 */
const cp = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SVC = path.join(ROOT, 'native', 'cmocan-tidal');
const BUILD = path.join(ROOT, 'build', 'desktop');
const REAL_DIR = path.join(ROOT, 'reference', 'desktop');
const RUNNING = path.join(BUILD, 'running.json');
const FAKE_PLAYER = path.join(ROOT, 'tests', 'fakes', 'fake_player.js');
const MIN_NODE = 16;

/* ---------- what is asked for, and what is here ---------- */

function parseArgs(argv) {
    const o = { real: false, login: false, logout: false, players: 'auto', audio: 'alsa:default', port: 8077, open: true };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i], value = () => { if (++i >= argv.length) throw new Error(a + ' needs a value'); return argv[i]; };
        if (a === '--real') o.real = true;
        else if (a === '--login') o.login = true;
        else if (a === '--logout') o.logout = true;
        else if (a === '--no-open') o.open = false;
        else if (a === '--players') o.players = value();
        else if (a === '--audio') o.audio = value();
        else if (a === '--port') o.port = Number(value());
        else throw new Error('unknown option ' + a);
    }
    if (['auto', 'fake'].indexOf(o.players) < 0) throw new Error('--players is auto or fake');
    if (!/^(alsa:.+|wav:.+|null)$/.test(o.audio)) throw new Error('--audio is alsa:<device>, wav:<folder> or null');
    if (!(o.port >= 1 && o.port <= 65535 && o.port % 1 === 0)) throw new Error('--port is a number from 1 to 65535');
    return o;
}

/** the players that start on this computer: { player, video } (paths, or null) */
function findPlayers() {
    const runs = (bin) => { try { return fs.existsSync(bin) && cp.spawnSync(bin, ['--version'], { timeout: 5000 }).status === 0; } catch (e) { return false; } };
    const find = (name) => [path.join(BUILD, 'players', 'out', name)].filter(runs)[0] || null;       // tools/desktop-players.sh
    return { player: find('tidal-player'), video: find('tidal-video') };
}

/** a player's source changed after it was built here (a `git pull`): in words, or null */
function oldPlayers(found) {
    const newest = (dir) => fs.readdirSync(dir).reduce((t, f) => { const st = fs.statSync(path.join(dir, f)); return st.isFile() ? Math.max(t, st.mtimeMs) : t; }, 0);
    const common = newest(path.join(ROOT, 'native', 'common'));
    const old = [['tidal-player', found.player], ['tidal-video', found.video]]
        .filter((x) => x[1] && Math.max(common, newest(path.join(ROOT, 'native', x[0], 'src'))) > fs.statSync(x[1]).mtimeMs).map((x) => x[0]);
    return old.length ? 'the source of ' + old.join(' and ') + ' is newer than what is built: make desktop-players' : null;
}

function portFree(port) {
    return new Promise((resolve) => {
        const s = net.createServer();
        s.once('error', () => resolve(false));
        s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
    });
}
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}

/** why this computer cannot run it, in words, or null */
function missing() {
    if (Number(process.versions.node.split('.')[0]) < MIN_NODE) return 'Node ' + process.version + ' is too old: Node ' + MIN_NODE + ' or newer is needed.';
    if (process.platform === 'win32') return 'Windows is not supported (use WSL).';
    const py = cp.spawnSync('python3', ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))']);
    if (py.error) return 'python3 is missing (it builds the app). Arch: sudo pacman -S python; Debian: sudo apt install python3';
    if (py.status !== 0) return 'Python 3.8 or newer is needed (python3 --version).';
    return null;
}

/* ---------- the real account's folder ---------- */

function realState(dir) {
    const d = dir || REAL_DIR;
    fs.mkdirSync(path.join(d, 'state'), { recursive: true, mode: 0o700 });
    fs.chmodSync(d, 0o700);
    fs.chmodSync(path.join(d, 'state'), 0o700);
    let resolv = '';
    try { resolv = fs.readFileSync('/etc/resolv.conf', 'utf8'); } catch (e) { /* the default server */ }
    fs.writeFileSync(path.join(d, 'lease.json'), JSON.stringify({ ip: '0.0.0.0', dns: require('./live-check').dnsFromResolvConf(resolv) }));
    return { stateDir: path.join(d, 'state'), leasePath: path.join(d, 'lease.json'), appData: path.join(d, 'app'), logFile: path.join(d, 'service.log'), baseUrls: undefined, fake: null };
}

/* ---------- the fake TIDAL ---------- */

/** more favourites than fit a screen: copies of the catalogue's own tracks */
function longList(fake) {
    const d = fake.data, from = d.tracks.filter((t) => t && t.streamReady && t.album);
    for (let i = 0; i < 60; i++) {
        const t = JSON.parse(JSON.stringify(from[i % from.length]));
        t.id = 90000001 + i;
        t.title = 'Test track ' + (i + 1);
        d.tracks.push(t);
        d.favoriteTracks.push(t.id);
    }
}

/** what an artist's and an album's menus open: radio, albums, singles, videos, similar ones */
function browseData(fake) {
    const d = fake.data, ids = (list) => list.filter((x) => x && x.id).map((x) => x.id), artists = ids(d.artists), albums = ids(d.albums);
    const of = (kind, all) => all.forEach((id) => { d[kind][id] = all.filter((x) => x !== id); });
    artists.forEach((id) => {
        d.artistRadio[id] = d.favoriteTracks.slice(-20);
        d.artistAlbums[id] = { ALBUMS: albums, EPSANDSINGLES: albums.slice(-1) };
        d.artistVideos[id] = ids(d.videos);
    });
    of('similarArtists', artists);
    of('similarAlbums', albums);
}

/** the first playlist is the user's own: "Save to..." has one to offer */
function ownPlaylist(fake) { fake.data.playlists[0].creator = { id: fake.data.userId }; }

function fakeState(tmp, o, log) {
    const F = require(path.join(ROOT, 'tests', 'fakes', 'fake_tidal.js'));
    const media = o.media === false ? null : require('./desktop_media').make(path.join(BUILD, 'media'), { log: log });
    return F.createFakeTidal({ dns: true, loginInterval: 1 }).then((fake) => {
        longList(fake);
        browseData(fake);
        ownPlaylist(fake);
        F.browsePages(fake.data);           // moods and genres
        fake.data.folders = [{ id: 'dddddddd-0000-4000-8000-000000000001', name: 'Car', playlists: fake.data.playlists.map((p) => p.uuid) }];
        if (media) require('./desktop_media').give(fake, media);
        else fake.data.tracks.forEach((t) => { if (t && t.id) fake.files[t.id + '.m4a'] = Buffer.alloc(4096, 1); });
        const stateDir = path.join(tmp, 'state'), leasePath = path.join(tmp, 'lease.json');
        fs.mkdirSync(stateDir, { mode: 0o700 });
        fs.writeFileSync(leasePath, JSON.stringify({ ip: '127.0.0.1', dns: [fake.dnsServer] }));
        if (!o.login) {
            const t = fake.issueTokens();
            fs.writeFileSync(path.join(stateDir, 'session.json'), JSON.stringify({ version: 1, tokenType: 'Bearer', accessToken: t.accessToken, refreshToken: t.refreshToken,
                expiresAt: Date.now() + 7 * 86400 * 1000, userId: fake.data.userId, countryCode: fake.data.countryCode }), { mode: 0o600 });
        }
        return { stateDir: stateDir, leasePath: leasePath, appData: path.join(tmp, 'app'), logFile: path.join(BUILD, 'service.log'), baseUrls: fake.baseUrls, fake: fake, media: !!media };
    });
}

/* ---------- all of it ---------- */

/**
 * config: parseArgs' object, and for a script: tmp-free defaults (port 0: any free one), realDir, media: false (no
 * ffmpeg media), print (lines for the user), onExit(why) (the emulator or the service ended by itself).
 * -> Promise<{ url, port, sock, service, fake, players, notes, stop() }>
 */
async function startDesktop(config) {
    const o = Object.assign({ players: 'auto', audio: 'alsa:default', port: 0, print: () => {}, onExit: () => {} }, config);
    const why = missing();
    if (why) throw new Error(why);
    const port = o.port || await freePort();
    if (!await portFree(port)) throw new Error('port ' + port + ' is in use (another `make desktop`?): stop it, or use another: make desktop PORT=' + (port + 1));
    fs.mkdirSync(BUILD, { recursive: true });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tidal-desktop-'));
    const videoName = 'tidal-desktop-' + process.pid + '-' + port;
    const h = { url: 'http://localhost:' + port + '/', port: port, sock: path.join(tmp, 'service.sock'), service: null, fake: null, players: null, notes: [] };
    let emu = null, stopping = null, logFd = -1;

    h.stop = () => {
        if (stopping) return stopping;
        stopping = (async () => {
            if (emu && emu.exitCode === null && emu.signalCode === null) {
                const gone = new Promise((r) => emu.once('exit', r));
                emu.kill('SIGTERM');
                const hard = setTimeout(() => emu.kill('SIGKILL'), 3000);
                await gone;
                clearTimeout(hard);
            }
            if (h.service) await h.service.stop(0);
            if (h.fake) await h.fake.close();
            if (logFd >= 0) fs.closeSync(logFd);
            logFd = -1;
            fs.rmSync(tmp, { recursive: true, force: true });
            fs.rmSync('/dev/shm/mgu-video-' + videoName, { force: true });
        })();
        return stopping;
    };

    try {
        const st = o.real ? realState(o.realDir) : await fakeState(tmp, o, o.print);
        h.fake = st.fake;
        h.leasePath = st.leasePath;
        h.stateDir = st.stateDir;
        logFd = fs.openSync(st.logFile, 'w', 0o600);
        h.logFile = st.logFile;

        const found = o.players === 'fake' ? { player: null, video: null } : findPlayers();
        // the fake TIDAL without its sound has nothing a real player could decode
        if (!o.real && !st.media && (found.player || found.video)) { h.notes.push('ffmpeg is missing or failed: the fake TIDAL has no sound to play'); found.player = found.video = null; }
        h.players = found;
        if (o.players !== 'fake' && !found.player) h.notes.push('no sound: the music player is not built (make desktop-players)');
        if (o.players !== 'fake' && !found.video) h.notes.push('no video: the video player is not built (make desktop-players)');

        const old = oldPlayers(found);
        if (old) h.notes.push(old);

        const seconds = (id, kind) => {
            const list = h.fake ? h.fake.data[kind === 'video' ? 'videos' : 'tracks'] : [];
            const x = list.filter((t) => t && t.id === id)[0] || (h.service.status().player || {}).track;
            return (x && x.duration) || 240;
        };
        let wavs = 0;
        const audio = (id) => (/^wav:/.test(o.audio) ? 'wav:' + path.join(path.resolve(o.audio.slice(4)), (++wavs) + '-' + id + '.wav') : o.audio);
        if (/^wav:/.test(o.audio)) fs.mkdirSync(path.resolve(o.audio.slice(4)), { recursive: true });
        // PipeWire's and PulseAudio's ALSA plugins find the user's session by these
        const session = {};
        ['HOME', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'DBUS_SESSION_BUS_ADDRESS', 'PIPEWIRE_REMOTE', 'PULSE_SERVER', 'ALSA_CONFIG_PATH'].forEach((k) => { if (process.env[k]) session[k] = process.env[k]; });

        h.service = require(path.join(SVC, 'service.js')).createService({
            stateDir: st.stateDir, leasePath: st.leasePath, uid: null,
            log: (l) => { if (logFd >= 0) fs.writeSync(logFd, new Date().toISOString() + ' ' + l + '\n'); },
            exit: (code) => { if (!stopping) o.onExit('the service ended (' + code + ')'); },
            storageProbe: () => {},
            // (the fake TIDAL's folder is in the temp folder, often memory: there the kept songs are told of a roomy disk)
            savedSpace: o.real ? undefined : () => Promise.resolve({ kind: 'flash', avail: 8 * 1024 * 1024 * 1024 }),
            createTidal: (x) => require(path.join(SVC, 'lib', 'tidal.js')).createTidal(Object.assign({}, x, st.baseUrls ? { baseUrls: st.baseUrls } : {})),
            playerBin: found.player || process.execPath, playerArgs: found.player ? [] : [FAKE_PLAYER],
            videoBin: found.video || process.execPath, videoArgs: found.video ? [] : [FAKE_PLAYER],
            videoName: videoName, videoDecoder: 'sw',
            playerEnv: (id, kind) => Object.assign({ MGU_AUDIO: audio(id) }, session, (kind === 'video' ? found.video : found.player) ? {} : { FAKE_SECONDS: String(seconds(id, kind)) }),
        });
        await h.service.listen(h.sock);
        h.service.start();

        const args = [path.join(ROOT, 'kit', 'tools', 'emu.js'), 'cmocan_tidal', '--port', String(port), '--preview-only', '--data', st.appData];
        emu = cp.spawn(process.execPath, args, { cwd: ROOT, env: Object.assign({}, process.env, { CMOCAN_TIDAL_SOCK: h.sock }), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
        h.emuPid = emu.pid;
        let said = '';
        const keep = (d) => { said = (said + d).slice(-4000); if (o.verbose) o.print(String(d).trimEnd()); };
        emu.stdout.on('data', keep);
        emu.stderr.on('data', keep);
        await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('the app did not start in 60 s:\n' + said)), 60000);
            emu.on('message', (m) => {
                if (m.t !== 'status') return;
                if (m.s === 'running') { clearTimeout(t); resolve(); }
                if (m.s === 'build-error') { clearTimeout(t); reject(new Error('the app was not built:\n' + m.text)); }
                if (m.s === 'exited') o.print('the app exited: see the page\'s log (P shows the panel)');
            });
            emu.on('exit', (code, sig) => {
                clearTimeout(t);
                reject(new Error('the emulator ended:\n' + said));
                // (Ctrl-C reaches it too, perhaps before us)
                setTimeout(() => { if (!stopping) o.onExit('the emulator ended (' + (sig || code) + ')'); }, 200);
            });
        });
        return h;
    } catch (e) { await h.stop(); throw e; }
}

/* ---------- the window ---------- */

const BROWSERS = ['chromium', 'google-chrome-stable', 'google-chrome', 'chromium-browser', 'brave', 'brave-browser', 'vivaldi-stable', 'microsoft-edge-stable',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
/** a Chromium-family browser ($BROWSER_BIN first), or null */
function findBrowser() {
    const dirs = (process.env.PATH || '').split(path.delimiter);
    const isThere = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch (e) { return false; } };
    const list = (process.env.BROWSER_BIN ? [process.env.BROWSER_BIN] : []).concat(BROWSERS);
    for (const b of list) {
        const hit = (path.isAbsolute(b) ? [b] : dirs.map((d) => path.join(d, b))).filter(isThere)[0];
        if (hit) return hit;
    }
    return null;
}
/** an app window of its own (its own browser profile, so it ends with us); null: none to open */
function openWindow(url) {
    const bin = findBrowser();
    if (!bin || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)) return null;
    return cp.spawn(bin, ['--app=' + url + '?panel=none', '--window-size=1600,680', '--user-data-dir=' + path.join(BUILD, 'browser'),
        // (WebGL also where the browser finds no usable graphics card: drawn by the processor)
        '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader'], { stdio: 'ignore' });
}

/* ---------- the command ---------- */

async function main(argv) {
    const say = (l) => process.stdout.write(l + '\n');
    const o = parseArgs(argv);
    if (o.logout) {
        fs.rmSync(REAL_DIR, { recursive: true, force: true });
        say('The TIDAL session on this computer is deleted (' + REAL_DIR + ').');
        say('To end it at TIDAL too: your TIDAL account settings, authorised devices.');
        return;
    }
    let h = null, win = null, ending = false, starting = Promise.resolve(null);
    const end = async (code, why) => {
        if (ending) return;
        ending = true;
        if (why) process.stderr.write(why + '\n');
        const hard = setTimeout(() => process.exit(code || 1), 12000);
        try { fs.unlinkSync(RUNNING); } catch (e) { /* none */ }
        if (win && win.exitCode === null) win.kill('SIGTERM');
        try { const x = h || await starting.catch(() => null); if (x) await x.stop(); } catch (e) { process.stderr.write(e.stack + '\n'); code = code || 1; }
        clearTimeout(hard);
        process.exit(code);
    };
    ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((s) => process.on(s, () => { say(''); end(0); }));
    process.on('uncaughtException', (e) => end(1, e.stack));
    process.on('unhandledRejection', (e) => end(1, String((e && e.stack) || e)));

    starting = startDesktop(Object.assign(o, { print: say, onExit: (why) => end(1, why) }));
    try { h = await starting; } catch (e) { return end(1, 'make desktop: ' + e.message); }
    if (ending) return undefined;
    fs.writeFileSync(RUNNING, JSON.stringify({ pid: process.pid, url: h.url, sock: h.sock }));
    say('TIDAL:   ' + (o.real ? 'the real one; the session is in reference/desktop (make desktop-logout deletes it)' : 'the fake one (make desktop REAL=1 for your account)'));
    say('sound:   ' + (h.players.player ? 'the real player, to ' + o.audio : 'none (the silent stand-in player)'));
    say('video:   ' + (h.players.video ? 'the real player' : 'no picture'));
    h.notes.forEach((n) => say('note:    ' + n));
    say('log:     ' + path.relative(ROOT, h.logFile));
    say('keys:    wheel or [ ] turn, Enter press, L long press, arrows push, Backspace back, H home, O open, P panel; the mouse is the finger');
    if (o.open) win = openWindow(h.url);
    if (win) win.on('error', (e) => say('the browser did not start: ' + e.message));
    if (win) win.on('exit', () => { if (!ending) say('The window is closed; everything still runs: ' + h.url + ' (Ctrl-C ends it)'); });
    say((win ? 'open:    ' : 'open in a browser: ') + h.url + '   Ctrl-C ends everything');
    if (!o.real && o.login) {
        say('The fake TIDAL waits for its login: Enter here approves the code on the screen.');
        process.stdin.on('data', () => { h.fake.approve(); say('approved'); });
    }
    return undefined;
}

module.exports = { startDesktop: startDesktop, parseArgs: parseArgs, findPlayers: findPlayers, findBrowser: findBrowser, realState: realState, RUNNING: RUNNING };
if (require.main === module) main(process.argv.slice(2)).catch((e) => { process.stderr.write('make desktop: ' + e.message + '\n'); process.exit(1); });

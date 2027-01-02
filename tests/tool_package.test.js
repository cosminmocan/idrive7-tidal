'use strict';
/**
 * C8: the tool's package (native/cmocan-tidal) in mgu-store's format (deploy/README.md, "Artifacts"): component.json,
 * the systemd socket and service, cleanup.js, check.js, sockgroup.js. Rules R3 (limits, no core dump, a start limit,
 * enabled only as a socket), R6 and R11 (removal leaves nothing).
 */
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { test, run } = require('./lib/t');
const { startService, ROOT } = require('./fakes/service_harness');
const { rmrf } = require('./fakes/fake_tidal_module');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const DIR = path.join(ROOT, 'native', 'cmocan-tidal');
const comp = () => JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8'));

/** a unit file as { section: { key: [values] } } */
function unit(name) {
    const out = {};
    let sec = null;
    fs.readFileSync(path.join(DIR, 'systemd', name), 'utf8').split('\n').forEach((l) => {
        const line = l.trim();
        if (!line || line[0] === '#') return;
        const m = /^\[(\w+)\]$/.exec(line);
        if (m) { sec = m[1]; out[sec] = out[sec] || {}; return; }
        const i = line.indexOf('=');
        const k = line.slice(0, i), v = line.slice(i + 1);
        (out[sec][k] = out[sec][k] || []).push(v);
    });
    return out;
}

test('component.json: a tool for iDrive 7 with internet for uid 13150, its requirements and hooks', () => {
    const c = comp();
    const svc = require(path.join(DIR, 'service.js'));
    assert.strictEqual(c.id, 'cmocan-tidal');
    assert.strictEqual(c.kind, 'tool');
    assert.ok(/^\d+\.\d+\.\d+$/.test(c.version));
    assert.strictEqual(c.version, svc.VERSION, 'component.json and service.js have the same version');
    assert.strictEqual(c.license, 'GPL-3.0-or-later');
    assert.deepStrictEqual(c.mguHmi, ['ID7']);
    assert.strictEqual(c.internet, true);
    assert.deepStrictEqual(c.uids, [13150]); assert.strictEqual(svc.NET_UID, 13150);
    assert.ok(c.requires && c.requires['mgu-deploy'] && c.requires['mgu-uplink'], 'requires mgu-deploy and mgu-uplink');
    assert.deepStrictEqual(c.check, ['check.js']);
    // the Store runs it on an undo and when another source replaces the tool too, with the socket unit still listening and
    // maybe a video playing: nothing may be removed there. An uninstall stops the units, and that cleans up (cleanup.js)
    assert.strictEqual(c.deactivate, undefined);
    // the Store skips every .socket in this list, and restarts the service only if it runs: without it an update leaves the
    // old program running
    assert.deepStrictEqual(c.restart, ['cmocan-tidal.service']);
    assert.ok(c.crashNames.indexOf('tidal-player') >= 0, 'the player is in crashNames');
    assert.ok(c.crashNames.indexOf('tidal-video') >= 0, 'the video player is in crashNames');
    assert.deepStrictEqual(c.units.map((u) => u.name).sort(), ['cmocan-tidal.service', 'cmocan-tidal.socket']);
    assert.ok(c.units.every((u) => !u.runsInSafeMode), 'nothing of ours runs in safe mode');
    assert.deepStrictEqual(c.enable, [{ unit: 'cmocan-tidal.socket', target: 'sockets.target' }], 'only the socket is enabled');
    assert.ok(c.recmgr.indexOf('cmocan-tidal') >= 0);
    assert.ok(!c.activate && !c.postInstall && !c.dropins, 'no install step and no change to units it does not own');
});

// what `make player` builds (native/tidal-player/build.mk, build.sh), and the video player's build
// (native/tidal-video/build/out): git ignores them, so a checkout has them only after a build; every other file the
// tool ships is in the repository
const PLAYER_BUILD = { 'tidal-player': '../tidal-player/build/out/tidal-player', 'FFMPEG-LICENSE': '../tidal-player/build/FFMPEG-LICENSE',
    'tidal-video': '../tidal-video/build/out/tidal-video' };

test('the players (tidal-player, tidal-video) and the FFmpeg licence are shipped from where their builds put them', () => {
    const c = comp();
    Object.keys(PLAYER_BUILD).forEach((p) => {
        const f = c.files.filter((x) => x.path === p)[0];
        assert.ok(f, p + ' is shipped');
        assert.strictEqual(f.from, PLAYER_BUILD[p], p + ' comes from the player\'s build output');
    });
});

test('every file component.json names exists (the player\'s build output once `make player` has run)', () => {
    const c = comp();
    const pending = [];
    const buildOutputs = Object.keys(PLAYER_BUILD).map((k) => PLAYER_BUILD[k]);
    c.files.forEach((f) => {
        assert.ok(/^[0-7]{4}$/.test(f.mode), f.path + ': mode');
        assert.ok(f.path.indexOf('..') < 0 && f.path[0] !== '/', f.path + ': a path inside the version folder');
        const there = fs.existsSync(path.join(DIR, f.from)) && fs.statSync(path.join(DIR, f.from)).isFile();
        if (there) return;
        assert.ok(buildOutputs.indexOf(f.from) >= 0, f.from + ' is missing');
        pending.push(f.from);
    });
    c.units.forEach((u) => assert.ok(fs.existsSync(path.join(DIR, u.from)), u.from + ' is missing'));
    c.check.concat('cleanup.js').forEach((s) => assert.ok(c.files.some((f) => f.path === s), s + ' is shipped'));
    const exec = c.files.filter((f) => f.mode === '0755').map((f) => f.path);
    assert.deepStrictEqual(exec, ['tidal-player', 'tidal-video'], 'the two players are the only executables');
    if (pending.length) console.log('       (not built yet, run `make player`: ' + pending.join(', ') + ')');
});

test('every module the service loads is in the package', () => {
    const c = comp();
    const shipped = c.files.map((f) => f.path);
    const own = ['service.js', 'client.js', 'player.js', 'playback.js', 'state.js', 'log.js', 'sockgroup.js', 'cleanup.js', 'check.js'];
    own.forEach((f) => assert.ok(shipped.indexOf(f) >= 0, f + ' is shipped'));
    ['lib/netx.js', 'lib/tidal.js', 'cacert.pem', 'tidal-player', 'tidal-video', 'README.md'].forEach((f) => assert.ok(shipped.indexOf(f) >= 0, f + ' is shipped'));
    // every require('./...') in our files names a shipped file
    own.forEach((f) => {
        const src = fs.readFileSync(path.join(DIR, f), 'utf8');
        const re = /require\('(\.\/[^']+)'\)/g;
        let m;
        while ((m = re.exec(src))) {
            const p = path.normalize(m[1]).replace(/^\.\//, '');
            assert.ok(shipped.indexOf(p) >= 0 || shipped.indexOf(p + '.js') >= 0, f + ' requires ' + m[1] + ', which is not shipped');
        }
    });
    // stream A's modules, once merged: each one under lib/ is shipped
    const lib = [];
    (function walk(d, rel) {
        let names;
        try { names = fs.readdirSync(d); } catch (e) { return; }
        names.forEach((n) => { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p, rel + n + '/'); else if (/\.js$/.test(n)) lib.push(rel + n); });
    })(path.join(DIR, 'lib'), 'lib/');
    lib.forEach((f) => assert.ok(shipped.indexOf(f) >= 0, f + ' exists but component.json does not ship it'));
});

test('the service unit: LimitCORE=1, memory, CPU and task limits, a start limit, no "+" commands, never at boot (R3)', () => {
    const s = unit('cmocan-tidal.service');
    assert.deepStrictEqual(s.Service.LimitCORE, ['1']);
    assert.ok(/^\d+M$/.test(s.Service.MemoryLimit[0]), 'MemoryLimit');
    assert.ok(/^\d+%$/.test(s.Service.CPUQuota[0]), 'CPUQuota');
    // video (tidal-video in the same unit): decoding and the NV12 to I420 copy, or software decoding when the Media SDK
    // fails; tvh-player needs 2 of the 4 cores, and a 1080p frame file is 9.3 MB
    assert.ok(parseInt(s.Service.CPUQuota[0], 10) >= 200, 'CPUQuota at least 200% for video');
    assert.ok(parseInt(s.Service.MemoryLimit[0], 10) >= 256, 'MemoryLimit at least 256M for video');
    assert.ok(parseInt(s.Service.CPUQuota[0], 10) <= 300, 'never more than 3 of the 4 cores: the HMI and CarPlay come first');
    assert.ok(/^\d+$/.test(s.Service.TasksMax[0]), 'TasksMax');
    assert.ok(Number(s.Unit.StartLimitBurst[0]) > 0 && Number(s.Unit.StartLimitIntervalSec[0]) > 0, 'a start limit');
    assert.deepStrictEqual(s.Unit.Requires, ['cmocan-tidal.socket']);
    assert.ok(!s.Install, 'no [Install]: the service is never enabled, it starts from its socket');
    Object.keys(s.Service).filter((k) => /^Exec/.test(k)).forEach((k) => s.Service[k].forEach((v) => {
        assert.ok(!/^[-@:]*[+!]/.test(v), k + ' runs without the limits: ' + v);
        assert.ok(/\/var\/opt\/cmocan-tidal\//.test(v) || /^-?\/bin\/sh -c 'mkdir -p \/var\/opt\/cmocan-tidal\/state/.test(v), k + ': ' + v);
    }));
    assert.ok(s.Service.ExecStart[0].indexOf('/usr/bin/node') >= 0 && /current\/service\.js$/.test(s.Service.ExecStart[0]));
    assert.deepStrictEqual(s.Service.Environment.filter((e) => /^CMOCAN_STATE=/.test(e)), ['CMOCAN_STATE=/var/opt/cmocan-tidal/state']);
    assert.ok(s.Service.ExecStopPost[0].indexOf('cleanup.js') >= 0);
    assert.ok(s.Service.ExecStopPost[0].indexOf('--remove') < 0, 'the service\'s stop keeps the socket');
    assert.deepStrictEqual(s.Service.Restart, ['on-failure'], 'an idle end (exit 0) is not restarted');
});

test('the socket unit: /run/cmocan-tidal.sock, root\'s until sockgroup.js, removed on stop, enabled in sockets.target', () => {
    const s = unit('cmocan-tidal.socket');
    assert.deepStrictEqual(s.Socket.ListenStream, ['/run/cmocan-tidal.sock']);
    assert.deepStrictEqual(s.Socket.SocketMode, ['0600']);
    assert.deepStrictEqual(s.Socket.RemoveOnStop, ['yes']);
    assert.deepStrictEqual(s.Socket.LimitCORE, ['1']);
    assert.ok(/ulimit -c 1; exec \/usr\/bin\/node \/var\/opt\/cmocan-tidal\/current\/sockgroup\.js/.test(s.Socket.ExecStartPost[0]));
    assert.ok(!/^[-@:]*[+!]/.test(s.Socket.ExecStartPost[0]));
    assert.deepStrictEqual(s.Install.WantedBy, ['sockets.target']);
});

test('no file in the package comes from oap-sdk, and nothing requires it', () => {
    const c = comp();
    c.files.concat(c.units).forEach((f) => assert.ok(f.from.indexOf('oap-sdk') < 0, f.from));
    c.files.filter((f) => /\.js$/.test(f.from) && fs.existsSync(path.join(DIR, f.from))).forEach((f) => {
        assert.ok(!/oap-sdk/.test(fs.readFileSync(path.join(DIR, f.from), 'utf8')), f.from + ' names oap-sdk');
    });
});

/* ---------- cleanup.js (rule R11) ---------- */

function listAll(d) {
    const out = {};
    (function walk(p) {
        let names;
        try { names = fs.readdirSync(p); } catch (e) { return; }
        names.forEach((n) => { const q = path.join(p, n); const s = fs.lstatSync(q); out[path.relative(d, q)] = s.isDirectory() ? 'dir' : s.size; if (s.isDirectory()) walk(q); });
    })(d);
    return out;
}
function cleanup(args, env) {
    return childProcess.spawnSync(process.execPath, [path.join(DIR, 'cleanup.js')].concat(args), { env: Object.assign({}, process.env, env), encoding: 'utf8' });
}

test('cleanup.js (the service\'s ExecStopPost), with any argument, twice as once: the service\'s leftovers go, the socket and all else stay', () => {
    [[], ['--remove']].forEach((args) => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-clean-'));
        try {
            const sock = path.join(d, 'run', 'cmocan-tidal.sock');
            const state = path.join(d, 'opt', 'state');
            // the video player's frame file (docs/PROTOCOL.md section 2, MGU_VIDEO=shm:cmocan-tidal), and another one
            const frame = path.join(d, 'run', 'mgu-video-cmocan-tidal');
            fs.mkdirSync(path.join(d, 'run')); fs.mkdirSync(path.join(d, 'opt')); fs.mkdirSync(state);
            fs.writeFileSync(sock, ''); fs.writeFileSync(path.join(d, 'run', 'other.sock'), '');
            fs.writeFileSync(path.join(state, 'queue.json.tmp'), '{"vers');
            fs.writeFileSync(path.join(state, 'prefs.json'), '{"version":1,"quality":"HIGH"}');
            fs.writeFileSync(frame, 'MGVF'); fs.writeFileSync(path.join(d, 'run', 'mgu-video-other'), 'MGVF');
            const env = { CMOCAN_SOCK: sock, CMOCAN_STATE: state, CMOCAN_FRAME: frame };
            for (let i = 0; i < 2; i++) {
                const r = cleanup(args, env);
                assert.strictEqual(r.status, 0, r.stdout + r.stderr);
                assert.deepStrictEqual(Object.keys(listAll(d)).sort(),
                    ['opt', 'opt/state', 'opt/state/prefs.json', 'run', 'run/cmocan-tidal.sock', 'run/mgu-video-other', 'run/other.sock'], args.join(' ') + ', run ' + (i + 1));
            }
        } finally { rmrf(d); }
    });
    // no state folder: the frame file a video left goes all the same, and with that gone too it still does not fail
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-clean-'));
    try {
        const sock = path.join(d, 'cmocan-tidal.sock'), frame = path.join(d, 'mgu-video-cmocan-tidal');
        fs.writeFileSync(sock, ''); fs.writeFileSync(frame, 'MGVF');
        for (let i = 0; i < 2; i++) {
            const r = cleanup([], { CMOCAN_SOCK: sock, CMOCAN_STATE: path.join(d, 'nothing', 'here'), CMOCAN_FRAME: frame });
            assert.strictEqual(r.status, 0, r.stdout + r.stderr);
            assert.deepStrictEqual(fs.readdirSync(d), ['cmocan-tidal.sock']);
        }
    } finally { rmrf(d); }
    // nor the real one, whose path no test can look at: its code names no socket
    assert.ok(!/sock/i.test(fs.readFileSync(path.join(DIR, 'cleanup.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')), 'cleanup.js names a socket');
});

/* ---------- check.js ---------- */

/** check.js against a socket: { code, out } */
function checked(sock, env) {
    return new Promise((resolve) => {
        const c = childProcess.spawn(process.execPath, [path.join(DIR, 'check.js'), sock], { stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, env) });
        let out = '';
        c.stdout.on('data', (x) => { out += x; }); c.stderr.on('data', (x) => { out += x; });
        c.on('exit', (code) => resolve({ code: code, out: out }));
    });
}
const QUICK = { CMOCAN_CHECK_TRIES: '3', CMOCAN_CHECK_WAIT_MS: '50' };

test('check.js: exit 0 when the service of this package answers status on its socket, 1 when nothing answers', async () => {
    const h = await startService();
    try {
        const r = await checked(h.sock);
        assert.strictEqual(r.code, 0, r.out);
        assert.ok(r.out.indexOf('cmocan-tidal ' + comp().version + ' answers') >= 0, r.out + ' (the service says component.json\'s version)');
    } finally { await h.close(); }
    const r = await checked(path.join(os.tmpdir(), 'cmocan-none.sock'), QUICK);
    assert.strictEqual(r.code, 1, r.out);
});

test('check.js: another version answers (an update that left the old one running): tried again, then exit 1; this one at last: 0', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-check-'));
    const sock = path.join(d, 's.sock');
    let asked = 0, version = () => '0.0.1';
    const srv = net.createServer((c) => { c.on('error', () => {}); c.once('data', () => { asked++; c.end(JSON.stringify({ id: 1, ok: true, state: { version: version(), login: 'logged-out', online: false } }) + '\n'); }); });
    await new Promise((r) => srv.listen(sock, r));
    try {
        const old = await checked(sock, QUICK);
        assert.deepStrictEqual([old.code, asked], [1, 3], old.out);
        assert.ok(old.out.indexOf('version 0.0.1 answers, not ' + comp().version) >= 0, old.out);
        asked = 0; version = () => (asked < 3 ? '0.0.1' : comp().version);
        const late = await checked(sock, QUICK);
        assert.deepStrictEqual([late.code, asked], [0, 3], late.out);
    } finally { await new Promise((r) => srv.close(r)); rmrf(d); }
});

/* ---------- sockgroup.js ---------- */

test('sockgroup.js: the socket gets the app\'s own group (0660), or stays root\'s (0600) while the app is not installed', () => {
    const { apply, appGid, APP } = require(path.join(DIR, 'sockgroup.js'));
    assert.strictEqual(APP, 'cmocan_tidal');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-oap-'));
    try {
        const oap = path.join(d, 'oap');
        fs.mkdirSync(oap);
        const sock = path.join(d, 's.sock');
        fs.writeFileSync(sock, '');
        assert.strictEqual(appGid(APP, oap), null);
        const root = process.getuid && process.getuid() === 0;
        if (root) {
            assert.strictEqual(apply(sock, oap), null);
            assert.strictEqual(fs.statSync(sock).mode & 0o777, 0o600);
            fs.mkdirSync(path.join(oap, 'oap_12345')); fs.mkdirSync(path.join(oap, 'oap_12345', 'source'));
            fs.writeFileSync(path.join(oap, 'oap_12345', 'source', 'package.json'), JSON.stringify({ name: 'other_app' }));
            fs.mkdirSync(path.join(oap, 'oap_12346')); fs.mkdirSync(path.join(oap, 'oap_12346', 'source'));
            fs.writeFileSync(path.join(oap, 'oap_12346', 'source', 'package.json'), JSON.stringify({ name: 'cmocan_tidal' }));
            fs.chownSync(path.join(oap, 'oap_12346'), 12346, 12346);
            assert.strictEqual(apply(sock, oap), 12346);
            assert.strictEqual(fs.statSync(sock).gid, 12346);
            assert.strictEqual(fs.statSync(sock).uid, 0);
            assert.strictEqual(fs.statSync(sock).mode & 0o777, 0o660);
        } else console.log('       (not root: chown not checked)');
        const r = childProcess.spawnSync(process.execPath, [path.join(DIR, 'sockgroup.js'), path.join(d, 'missing.sock')], { encoding: 'utf8' });
        assert.strictEqual(r.status, 0, 'never fails: ' + r.stdout + r.stderr);
    } finally { rmrf(d); }
});

test('the README says where the code comes from', () => {
    const t = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8');
    assert.ok(/aurelm-tvhplayer/.test(t) && /aurelm-emby/.test(t) && /GPL-3\.0-or-later/.test(t));
});

run();

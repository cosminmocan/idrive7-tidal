'use strict';
/**
 * C0 (phase 5): the storage probe. Once per start, after the service is up, the service logs a few short lines
 * (`storage: ...`, at most 5, each at most 300 characters) that tell where a cache could live (C1): for each place
 * it may write, its kind (RAM or flash), its filesystem, its device, its free space and size, and who can write to
 * it (root, uid 13150, nobody); and the memory: the head unit's, and the service's own cgroup limit and use.
 *
 * Every probe is guarded: a missing /proc file, a failing or hanging df, an fs that throws give "?" for that field;
 * nothing is thrown, nothing is written into the places looked at (writability is fs.accessSync W_OK and the mode
 * bits), and the start is never held up (the probe runs on a timer after start).
 */
const assert = require('assert');
const fs = require('fs');
const { test, run } = require('./lib/t');
const SP = require('../native/cmocan-tidal/storage_probe');
const { startService, until } = require('./fakes/service_harness');

process.on('uncaughtException', (e) => { console.log('uncaught: ' + (e && e.stack)); process.exit(1); });

const STATE = '/var/opt/cmocan-tidal/state';

const MOUNTS = [
    '/dev/root / ext4 ro,relatime 0 0',
    'proc /proc proc rw,nosuid,nodev,noexec 0 0',
    'sysfs /sys sysfs rw,nosuid,nodev,noexec 0 0',
    'devtmpfs /dev devtmpfs rw,size=1000k 0 0',
    'tmpfs /dev/shm tmpfs rw,nosuid,nodev 0 0',
    'tmpfs /run tmpfs rw,nosuid,nodev,mode=755 0 0',
    'cgroup /sys/fs/cgroup/memory cgroup rw,memory 0 0',
    'tmpfs /tmp tmpfs rw,nosuid,nodev 0 0',
    '/dev/mmcblk0p12 /var/opt ext4 rw,noatime 0 0',
    '/dev/mmcblk0p13 /persistence ext4 rw,noatime 0 0',
    '/dev/mmcblk0p14 /mnt/my\\040data ext4 ro 0 0',
].join('\n') + '\n';

const MEMINFO = 'MemTotal:        3884512 kB\nMemFree:          812340 kB\nMemAvailable:    2202008 kB\nBuffers:           10000 kB\n';
const CGROUP = '11:cpu,cpuacct:/system.slice/cmocan-tidal.service\n7:memory:/system.slice/cmocan-tidal.service\n1:name=systemd:/system.slice/cmocan-tidal.service\n';
const CG = '/sys/fs/cgroup/memory/system.slice/cmocan-tidal.service/';

const DF_ROWS = {
    [STATE]: '/dev/mmcblk0p12 7700000 1200000 6500000 16% /var/opt',
    '/tmp': 'tmpfs 1945600 100 1945500 1% /tmp',
    '/dev/shm': 'tmpfs 1945600 2048 1943552 1% /dev/shm',
    '/var/opt': '/dev/mmcblk0p12 7700000 1200000 6500000 16% /var/opt',
    '/var/opt/cmocan-tidal': '/dev/mmcblk0p12 7700000 1200000 6500000 16% /var/opt',
    '/persistence': '/dev/mmcblk0p13 516096 400000 116096 78% /persistence',
    '/run': 'tmpfs 1945600 1000 1944600 1% /run',
};
const DF_HEAD = 'Filesystem     1024-blocks    Used Available Capacity Mounted on';

const DIR = 0o040000;
function enoent(p) { const e = new Error('ENOENT: no such file or directory, ' + p); e.code = 'ENOENT'; return e; }

/** a stand-in fs: files (path -> text), dirs (path -> { mode, uid, gid }), writable (path -> bool, for root) */
function fakeFs(x) {
    const files = Object.assign({ '/proc/mounts': MOUNTS, '/proc/meminfo': MEMINFO, '/proc/self/cgroup': CGROUP,
        [CG + 'memory.limit_in_bytes']: '268435456\n', [CG + 'memory.usage_in_bytes']: '39845888\n' }, (x && x.files) || {});
    const dirs = Object.assign({
        '/': { mode: DIR | 0o755, uid: 0, gid: 0 },
        [STATE]: { mode: DIR | 0o700, uid: 0, gid: 0 },
        '/tmp': { mode: DIR | 0o1777, uid: 0, gid: 0 },
        '/dev/shm': { mode: DIR | 0o1777, uid: 0, gid: 0 },
        '/var/opt': { mode: DIR | 0o755, uid: 0, gid: 0 },
        '/var/opt/cmocan-tidal': { mode: DIR | 0o755, uid: 0, gid: 0 },
        '/persistence': { mode: DIR | 0o755, uid: 0, gid: 0 },
        '/run': { mode: DIR | 0o755, uid: 0, gid: 0 },
        '/mnt/my data': { mode: DIR | 0o777, uid: 0, gid: 0 },
    }, (x && x.dirs) || {});
    const writable = Object.assign({ '/mnt/my data': false }, (x && x.writable) || {});
    const calls = [];
    const f = {
        calls: calls,
        constants: fs.constants,
        readFileSync: (p) => { calls.push('read ' + p); if (files[p] === undefined || files[p] === null) throw enoent(p); return files[p]; },
        statSync: (p) => { calls.push('stat ' + p); const d = dirs[p]; if (!d) throw enoent(p); return { mode: d.mode, uid: d.uid, gid: d.gid, isDirectory: () => !d.file }; },
        accessSync: (p, mode) => {
            calls.push('access ' + p + ' ' + mode);
            if (!dirs[p]) throw enoent(p);
            if (mode & fs.constants.W_OK && writable[p] === false) { const e = new Error('EROFS'); e.code = 'EROFS'; throw e; }
        },
        realpathSync: (p) => { if (!dirs[p]) throw enoent(p); return p; },
        readdirSync: (p) => { calls.push('readdir ' + p); if (p !== '/') throw enoent(p); return ['bin', 'persistence', 'proc', 'tmp', 'var']; },
    };
    // anything that writes is a failure of the test
    ['writeFileSync', 'openSync', 'mkdirSync', 'appendFileSync', 'unlinkSync', 'renameSync'].forEach((n) => {
        f[n] = () => { throw new Error('the probe must not write: ' + n); };
    });
    return f;
}

/** a stand-in execFile for df: answers the rows of the dirs it is given, in order */
function fakeDf(x) {
    const calls = [];
    const ex = (cmd, args, opts, cb) => {
        calls.push({ cmd: cmd, args: args, opts: opts });
        if (x && x.hang) return { kill: () => { calls.killed = true; } };
        if (x && x.throws) throw new Error('spawn ENOMEM');
        const dirs = args.filter((a) => a[0] === '/');
        const out = [DF_HEAD].concat(dirs.map((d) => DF_ROWS[d]).filter(Boolean)).join('\n') + '\n';
        setImmediate(() => {
            if (x && x.fail) cb(new Error('df: exited 1'), '', 'df: not found');
            else cb(null, out, '');
        });
        return { kill: () => {} };
    };
    ex.calls = calls;
    return ex;
}

const opts = (f, df, more) => Object.assign({ fs: f, execFile: df, stateDir: STATE, timeoutMs: 300 }, more || {});

const WANT_MEM = 'storage: mem 3.7G avail 2.1G; cgroup limit 256M used 38M';
const WANT_DIRS = 'storage: /var/opt/cmocan-tidal/state=flash,ext4,mmcblk0p12,6.2G/7.3G,w:R /tmp=ram,tmpfs,tmpfs,1.9G/1.9G,w:R1N' +
    ' /dev/shm=ram,tmpfs,tmpfs,1.9G/1.9G,w:R1N /var/opt=flash,ext4,mmcblk0p12,6.2G/7.3G,w:R' +
    ' /var/opt/cmocan-tidal=flash,ext4,mmcblk0p12,6.2G/7.3G,w:R /var/opt/public=none';
const WANT_DIRS2 = 'storage: /persistence=flash,ext4,mmcblk0p13,113M/504M,w:R /run=ram,tmpfs,tmpfs,1.9G/1.9G,w:R';

test('the probe: memory, then each place: kind, filesystem, device, free/size, who can write', async () => {
    const f = fakeFs(), df = fakeDf();
    const lines = await SP.probe(opts(f, df));
    assert.deepStrictEqual(lines, [WANT_MEM, WANT_DIRS, WANT_DIRS2]);
    // one df for all the places that are there, -kP (POSIX, KiB)
    assert.strictEqual(df.calls.length, 1);
    assert.strictEqual(df.calls[0].cmd, 'df');
    assert.deepStrictEqual(df.calls[0].args, ['-kP', STATE, '/tmp', '/dev/shm', '/var/opt', '/var/opt/cmocan-tidal', '/persistence', '/run']);
    assert.ok(df.calls[0].opts.timeout > 0, 'df has a timeout');
});

test('each line is short (at most 300 characters), at most 5 lines, even with many mounts', async () => {
    let mounts = MOUNTS;
    const dirs = {};
    for (let i = 0; i < 40; i++) { mounts += '/dev/sdz' + i + ' /media/a-rather-long-mount-point-name-' + i + ' vfat rw 0 0\n'; dirs['/media/a-rather-long-mount-point-name-' + i] = { mode: DIR | 0o755, uid: 0, gid: 0 }; }
    const lines = await SP.probe(opts(fakeFs({ files: { '/proc/mounts': mounts }, dirs: dirs }), fakeDf()));
    assert.ok(lines.length <= 5, lines.length + ' lines');
    lines.forEach((l) => assert.ok(l.length <= 300, l.length + ': ' + l));
    lines.forEach((l) => assert.ok(/^storage: /.test(l), l));
    assert.ok(/ \+\d+ more$/.test(lines[lines.length - 1]), 'what does not fit is counted: ' + lines[lines.length - 1]);
});

test('a mount that is a file (a container\'s /etc/hostname) is no place for a cache: left out', async () => {
    const lines = await SP.probe(opts(fakeFs({ files: { '/proc/mounts': MOUNTS + '/dev/vdb1 /etc/hostname ext4 rw 0 0\n' },
        dirs: { '/etc/hostname': { mode: 0o100644, uid: 0, gid: 0, file: true } } }), fakeDf()));
    assert.ok(lines.join(' ').indexOf('/etc/hostname') < 0, lines.join('\n'));
});

test('a missing /proc/mounts gives "?" for the kind, filesystem and device; df still gives the space', async () => {
    const lines = await SP.probe(opts(fakeFs({ files: { '/proc/mounts': null } }), fakeDf()));
    assert.ok(lines[1].indexOf(' /tmp=?,?,?,1.9G/1.9G,w:R1N ') > 0, lines[1]);
    assert.ok(lines.join(' ').indexOf('/run=') < 0, 'with no mount list no other mount is known');
});

test('a missing /proc/meminfo and cgroup give "?"', async () => {
    const lines = await SP.probe(opts(fakeFs({ files: { '/proc/meminfo': null, '/proc/self/cgroup': null } }), fakeDf()));
    assert.strictEqual(lines[0], 'storage: mem ? avail ?; cgroup limit ? used ?');
});

test('cgroup v2 (memory.max, memory.current), and no limit', async () => {
    const f = fakeFs({ files: { '/proc/self/cgroup': '0::/system.slice/x.service\n',
        '/sys/fs/cgroup/system.slice/x.service/memory.max': 'max\n', '/sys/fs/cgroup/system.slice/x.service/memory.current': '1048576\n' } });
    assert.strictEqual((await SP.probe(opts(f, fakeDf())))[0], 'storage: mem 3.7G avail 2.1G; cgroup limit none used 1M');
    const g = fakeFs({ files: { [CG + 'memory.limit_in_bytes']: '9223372036854771712\n' } });
    assert.strictEqual((await SP.probe(opts(g, fakeDf())))[0], 'storage: mem 3.7G avail 2.1G; cgroup limit none used 38M');
});

test('a failing df, a df that throws, a df that hangs: "?/?" for the space, and the probe still ends', async () => {
    for (const df of [fakeDf({ fail: true }), fakeDf({ throws: true }), fakeDf({ hang: true })]) {
        const t0 = Date.now();
        const lines = await SP.probe(opts(fakeFs(), df));
        assert.ok(Date.now() - t0 < 2000, 'ended within its timeout');
        assert.ok(lines[1].indexOf(' /tmp=ram,tmpfs,tmpfs,?/?,w:R1N ') > 0, lines[1]);
        assert.strictEqual(lines[0], WANT_MEM);
    }
});

test('an fs that throws everywhere: lines of "?", nothing thrown', async () => {
    const bad = { constants: fs.constants };
    ['readFileSync', 'statSync', 'accessSync', 'realpathSync', 'readdirSync'].forEach((n) => { bad[n] = () => { throw new TypeError('broken'); }; });
    const lines = await SP.probe(opts(bad, fakeDf({ fail: true })));
    assert.strictEqual(lines[0], 'storage: mem ? avail ?; cgroup limit ? used ?');
    assert.ok(lines[1].indexOf('/tmp=? ') > 0, lines[1]);
    // even no fs at all and no execFile
    const l2 = await SP.probe({ fs: {}, execFile: null, stateDir: STATE, timeoutMs: 100 });
    assert.ok(l2.length >= 2 && l2.every((l) => /^storage: /.test(l)), l2.join('\n'));
});

test('nothing is written: writability is access W_OK and the mode bits', async () => {
    const f = fakeFs();
    await SP.probe(opts(f, fakeDf()));   // a write would have thrown inside, so check the calls too
    assert.ok(f.calls.every((c) => /^(read|stat|access|readdir) /.test(c)), f.calls.join(', '));
    assert.ok(f.calls.indexOf('access /tmp ' + fs.constants.W_OK) >= 0);
});

test('schedule: nothing at once; the lines are logged after the delay, once', async () => {
    const timers = [];
    const logged = [];
    const s = SP.schedule(opts(fakeFs(), fakeDf(), { log: (l) => logged.push(l), delayMs: 5000,
        setTimeout: (fn, ms) => { timers.push({ fn: fn, ms: ms }); return { unref: () => { timers[timers.length - 1].unref = true; } }; } }));
    assert.strictEqual(logged.length, 0, 'not during start');
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].ms, 5000);
    assert.ok(timers[0].unref, 'the timer does not keep the service alive');
    timers[0].fn();
    const lines = await s.done;
    assert.deepStrictEqual(logged, [WANT_MEM, WANT_DIRS, WANT_DIRS2]);
    assert.deepStrictEqual(lines, logged);
    timers[0].fn();   // a second firing does not log again
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(logged.length, 3);
});

test('schedule: a log that throws, a cancel before the timer: nothing thrown', async () => {
    let fire = null;
    const st = (fn) => { fire = fn; return {}; };
    const s = SP.schedule(opts(fakeFs(), fakeDf(), { log: () => { throw new Error('journal gone'); }, setTimeout: st }));
    fire();
    await s.done;
    const logged = [];
    const c = SP.schedule(opts(fakeFs(), fakeDf(), { log: (l) => logged.push(l), setTimeout: st, clearTimeout: () => {} }));
    c.cancel();
    fire();
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(logged.length, 0, 'cancelled');
});

test('the real probe on this computer: plausible lines, nothing thrown', async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'c0-probe-'));
    try {
        const lines = await SP.probe({ stateDir: dir, timeoutMs: 3000 });
        if (process.env.T_LOG) lines.forEach((l) => console.log('    ' + l));
        assert.ok(lines.length >= 2 && lines.length <= 5, lines.join('\n'));
        lines.forEach((l) => assert.ok(/^storage: /.test(l) && l.length <= 300, l));
        assert.ok(/^storage: mem \S+ avail \S+; cgroup limit \S+ used \S+$/.test(lines[0]), lines[0]);
        assert.ok(lines.join(' ').indexOf(' /tmp=') > 0, 'the /tmp entry');
        assert.deepStrictEqual(fs.readdirSync(dir), [], 'nothing written into the state folder');
    } finally { fs.rmdirSync(dir); }
});

test('the service runs the probe once, after start, and its lines reach the `log` command', async () => {
    const calls = [];
    let started = false;
    const h = await startService({ service: { storageProbe: (ctx) => {
        calls.push(ctx);
        started = true;
        setTimeout(() => ctx.log('storage: probe line'), 10);
        return { cancel: () => {} };
    } } });
    try {
        assert.ok(started, 'scheduled by start');
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].stateDir, h.stateDir);
        assert.strictEqual(typeof calls[0].log, 'function');
        await until(() => h.req({ cmd: 'log' }).then((a) => (a.lines.some((l) => / storage: probe line$/.test(l)) ? a : null)), 3000, 'the probe\'s line in the log');
        h.svc.tick();
        assert.strictEqual(calls.length, 1, 'once per start');
    } finally { await h.close(); }
});

test('the service: a probe that throws does not stop the start', async () => {
    const h = await startService({ service: { storageProbe: () => { throw new Error('probe broke'); } } });
    try {
        const s = await h.status();
        assert.ok(s && s.login, 'the service answers');
        const a = await h.req({ cmd: 'log' });
        assert.ok(a.lines.some((l) => / storage: \?/.test(l)), a.lines.join('\n'));
    } finally { await h.close(); }
});

run();

'use strict';
/**
 * storage_probe.js - C0: where a cache could live (WORKPLAN.md, phase 5, C1). Once per start, a few seconds after
 * the service is up, the service logs at most 5 lines, each at most 300 characters, so they fit the app's QR log:
 *
 *   storage: mem 3.7G avail 2.1G; cgroup limit 256M used 38M
 *   storage: /var/opt/cmocan-tidal/state=flash,ext4,mmcblk0p12,6.2G/7.3G,w:R /tmp=ram,tmpfs,tmpfs,1.9G/1.9G,w:R1N ...
 *
 *   mem, avail        /proc/meminfo MemTotal, MemAvailable
 *   cgroup            the service's own memory cgroup (/proc/self/cgroup; v1 memory.limit_in_bytes and
 *                     memory.usage_in_bytes, or v2 memory.max and memory.current); "none" for no limit
 *   <dir>=kind,fs,dev,free/size,w:who
 *     kind            ram (tmpfs, ramfs, a zram or ram device), flash (a block device or a flash filesystem), ? else
 *     fs, dev         from /proc/mounts, the mount the folder is on (dev without /dev/)
 *     free/size       from one `df -kP` for all the folders (Node 8 has no statfs)
 *     who             R root (this service: fs.accessSync W_OK on a mount that is not ro), 1 uid 13150 (client.js),
 *                     N nobody (the players), from the folder's mode bits (13150's group taken as gid 13150);
 *                     - nobody of them
 *   <dir>=none        not there; <dir>=? could not be looked at
 * The folders: the state folder, /tmp, /dev/shm, /var/opt, /var/opt/cmocan-tidal (where the Store installs the
 * tool), /var/opt/public, /persistence and every /persist* at the root, then every other mount (a folder) that is rw and
 * that root may write to (no /proc, /sys, /dev but /dev/shm, no cgroup or other kernel filesystems). What does not fit
 * the lines is counted: "+N more".
 *
 * Nothing is written anywhere: writability is accessSync and the mode bits. A field that cannot be read is "?";
 * nothing is thrown; df has a timeout, and the probe ends after timeoutMs whatever df does.
 *
 *   probe({ fs, execFile, stateDir, timeoutMs }) -> Promise of the lines (never rejected)
 *   schedule({ log, delayMs, setTimeout, clearTimeout, ...probe's }) -> { cancel(), done }   the probe once, after
 *       delayMs (an unref'd timer), each line to log; done: a Promise of the lines logged
 *
 *   space(dir) -> Promise<{ kind, avail (bytes) } | null>   the room for the kept songs (saved.js)
 *
 * Node 8.9.4.
 */

const LINE_MAX = 300;
const DIR_LINES = 4;           // and the memory line: 5 at most
const PREFIX = 'storage: ';
const DELAY_MS = 5000;         // after the start: the app's first requests go first
const TIMEOUT_MS = 4000;
const NET_UID = 13150;
const NOBODY = 65534;
const NO_LIMIT = Math.pow(2, 60);   // cgroup v1 says "no limit" with a number near 2^63
const W_OK = 2;
const STORE_DIR = '/var/opt/cmocan-tidal';
const FIXED = ['/tmp', '/dev/shm', '/var/opt', STORE_DIR, '/var/opt/public', '/persistence'];
const RAM_FS = ['tmpfs', 'ramfs', 'devtmpfs'];
const FLASH_FS = ['ext2', 'ext3', 'ext4', 'f2fs', 'ubifs', 'jffs2', 'yaffs2', 'vfat', 'exfat', 'btrfs', 'xfs', 'squashfs', 'qnx6'];
// kernel filesystems: never a place for a file
const PSEUDO_FS = ['proc', 'sysfs', 'cgroup', 'cgroup2', 'devpts', 'debugfs', 'securityfs', 'pstore', 'mqueue', 'hugetlbfs',
    'configfs', 'tracefs', 'bpf', 'autofs', 'fusectl', 'binfmt_misc', 'devtmpfs', 'efivarfs', 'selinuxfs', 'rpc_pipefs', 'nsfs'];

function safe(fn, fallback) { try { const v = fn(); return v === undefined ? fallback : v; } catch (e) { return fallback; } }

/** KiB as a short size: 512K, 6.2G, 504M */
function size(kib) {
    if (typeof kib !== 'number' || !isFinite(kib) || kib < 0) return '?';
    const units = [['T', 1024 * 1024 * 1024], ['G', 1024 * 1024], ['M', 1024]];
    for (let i = 0; i < units.length; i++) {
        if (kib >= units[i][1]) {
            const v = kib / units[i][1];
            return (v < 10 ? String(Math.round(v * 10) / 10) : String(Math.round(v))) + units[i][0];
        }
    }
    return Math.round(kib) + 'K';
}

/** /proc/mounts: [{ dev, dir, type, ro }]; \040 and the like decoded */
function parseMounts(text) {
    const un = (s) => s.replace(/\\([0-7]{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));
    return String(text).split('\n').map((l) => l.split(' ')).filter((p) => p.length >= 4 && p[1]).map((p) => ({
        dev: un(p[0]), dir: un(p[1]), type: p[2], ro: p[3].split(',').indexOf('ro') >= 0,
    }));
}
/** the mount a path is on: the last mounted at its longest prefix */
function mountOf(mounts, p) {
    let best = null;
    mounts.forEach((m) => {
        const inside = m.dir === '/' || p === m.dir || p.indexOf(m.dir + '/') === 0;
        if (inside && (!best || m.dir.length >= best.dir.length)) best = m;
    });
    return best;
}
function kindOf(m) {
    if (!m) return '?';
    if (RAM_FS.indexOf(m.type) >= 0 || /^\/dev\/(zram|ram)\d/.test(m.dev)) return 'ram';
    if (FLASH_FS.indexOf(m.type) >= 0 || /^\/dev\//.test(m.dev) || /^ubi\d/.test(m.dev)) return 'flash';
    return '?';
}

/** `df -kP` rows: [{ total, avail, on }] (KiB) */
function parseDf(text) {
    return String(text || '').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 6 && /^\d+$/.test(p[1]))
        .map((p) => ({ total: Number(p[1]), avail: Number(p[3]), on: p.slice(5).join(' ') }));
}

/** one df for all the folders; resolves with the output ('' on any failure), within timeoutMs */
function runDf(execFile, dirs, timeoutMs) {
    return new Promise((resolve) => {
        if (!dirs.length || typeof execFile !== 'function') return resolve('');
        let done = false, child = null;
        const end = (out) => { if (!done) { done = true; clearTimeout(t); resolve(out || ''); } };
        const t = setTimeout(() => { safe(() => child && child.kill('SIGKILL')); end(''); }, timeoutMs);
        try {
            // df exits 1 when one folder fails, and still prints the others
            child = execFile('df', ['-kP'].concat(dirs), { timeout: Math.max(100, timeoutMs - 200), killSignal: 'SIGKILL', env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C' } },
                (err, stdout) => end(stdout ? String(stdout) : ''));
        } catch (e) { end(''); }
    });
}

function readNum(fs, p) {
    const s = safe(() => String(fs.readFileSync(p, 'utf8')).trim(), null);
    if (s === null) return null;
    if (s === 'max') return Infinity;
    return /^\d+$/.test(s) ? Number(s) : null;
}

function memLine(fs) {
    const info = safe(() => String(fs.readFileSync('/proc/meminfo', 'utf8')), '');
    const kb = (name) => { const m = new RegExp('^' + name + ':\\s+(\\d+)', 'm').exec(info); return m ? Number(m[1]) : null; };
    let limit = null, used = null;
    const cg = safe(() => String(fs.readFileSync('/proc/self/cgroup', 'utf8')), '');
    const v1 = /^\d+:(?:[^:\n]*,)?memory(?:,[^:\n]*)?:(.*)$/m.exec(cg);
    const v2 = /^0::(.*)$/m.exec(cg);
    if (v1) {
        const base = '/sys/fs/cgroup/memory' + (v1[1] === '/' ? '' : v1[1]) + '/';
        limit = readNum(fs, base + 'memory.limit_in_bytes');
        used = readNum(fs, base + 'memory.usage_in_bytes');
    } else if (v2) {
        const base = '/sys/fs/cgroup' + (v2[1] === '/' ? '' : v2[1]) + '/';
        limit = readNum(fs, base + 'memory.max');
        used = readNum(fs, base + 'memory.current');
    }
    const bytes = (b) => (b === null ? '?' : size(b / 1024));
    const lim = limit === null ? '?' : (limit >= NO_LIMIT ? 'none' : bytes(limit));
    return PREFIX + 'mem ' + size(kb('MemTotal') === null ? NaN : kb('MemTotal')) + ' avail ' + size(kb('MemAvailable') === null ? NaN : kb('MemAvailable')) +
        '; cgroup limit ' + lim + ' used ' + bytes(used);
}

/** who of root (R), 13150 (1) and nobody (N) may write into a folder */
function writers(fs, p, st, mount) {
    if (mount && mount.ro) return '-';
    let who = '';
    const rootOk = safe(() => { fs.accessSync(p, (fs.constants && fs.constants.W_OK) || W_OK); return true; }, false);
    if (rootOk) who += 'R';
    const can = (uid, gid) => {
        if (st.uid === uid) return !!(st.mode & 0o200);
        if (st.gid === gid) return !!(st.mode & 0o020);
        return !!(st.mode & 0o002);
    };
    if (typeof st.mode === 'number') {
        if (can(NET_UID, NET_UID)) who += '1';
        if (can(NOBODY, NOBODY)) who += 'N';
    }
    return who || '-';
}

function entry(fs, mounts, p, sizes) {
    let st;
    try { st = fs.statSync(p); } catch (e) { return p + '=' + (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'none' : '?'); }
    if (!st) return p + '=?';
    const real = safe(() => fs.realpathSync(p), p) || p;
    const m = mounts ? mountOf(mounts, real) : null;
    const dev = m ? String(m.dev).replace(/^\/dev\//, '').slice(0, 24) : '?';
    const sz = sizes[p] || {};
    return p + '=' + [kindOf(m), m ? m.type : '?', dev, size(sz.avail) + '/' + size(sz.total), 'w:' + safe(() => writers(fs, p, st, m), '?')].join(',');
}

/** the lines of `items` with the prefix, each at most LINE_MAX, at most DIR_LINES; the rest counted */
function pack(items) {
    const lines = [];
    let cur = '', i = 0;
    for (; i < items.length; i++) {
        const it = items[i].slice(0, LINE_MAX - PREFIX.length);
        if (cur && PREFIX.length + cur.length + 1 + it.length > LINE_MAX) {
            if (lines.length + 1 >= DIR_LINES) break;
            lines.push(PREFIX + cur);
            cur = '';
        }
        cur = cur ? cur + ' ' + it : it;
    }
    if (i < items.length) {
        // room for the count on the last line
        let more = ' +' + (items.length - i) + ' more';
        let parts = cur.split(' ');
        while (parts.length > 1 && PREFIX.length + parts.join(' ').length + more.length > LINE_MAX) { parts.pop(); i--; more = ' +' + (items.length - i) + ' more'; }
        cur = parts.join(' ') + more;
    }
    if (cur) lines.push((PREFIX + cur).slice(0, LINE_MAX));
    return lines;
}

function probe(opts) {
    const o = opts || {};
    return new Promise((resolve) => {
        const fs = o.fs || require('fs');
        const execFile = o.execFile === undefined ? safe(() => require('child_process').execFile, null) : o.execFile;
        const timeoutMs = o.timeoutMs || TIMEOUT_MS;
        let mem;
        try { mem = memLine(fs); } catch (e) { mem = PREFIX + 'mem ? avail ?; cgroup limit ? used ?'; }
        const mounts = safe(() => parseMounts(fs.readFileSync('/proc/mounts', 'utf8')), null);
        // the folders: ours, the fixed ones, /persist*, then every other mount root may write to
        const dirs = [];
        const add = (p) => { if (p && dirs.indexOf(p) < 0) dirs.push(p); };
        add(o.stateDir);
        FIXED.forEach(add);
        safe(() => fs.readdirSync('/').filter((n) => /^persist/.test(n)).sort().forEach((n) => add('/' + n)), null);
        (mounts || []).forEach((m) => {
            if (PSEUDO_FS.indexOf(m.type) >= 0 || m.ro || m.dir === '/') return;
            if (/^\/(proc|sys)(\/|$)/.test(m.dir) || (/^\/dev(\/|$)/.test(m.dir) && m.dir !== '/dev/shm')) return;
            if (!safe(() => fs.statSync(m.dir).isDirectory(), false)) return;   // a file bound over (a container's /etc/hosts)
            if (safe(() => { fs.accessSync(m.dir, (fs.constants && fs.constants.W_OK) || W_OK); return true; }, false)) add(m.dir);
        });
        const there = dirs.filter((p) => safe(() => !!fs.statSync(p), false));
        runDf(execFile, there, timeoutMs).then((out) => {
            const rows = safe(() => parseDf(out), []);
            const sizes = {};
            if (rows.length === there.length) there.forEach((p, k) => { sizes[p] = rows[k]; });
            else if (mounts) there.forEach((p) => {   // a folder df could not do: match the rest by mount point
                const m = mountOf(mounts, safe(() => fs.realpathSync(p), p) || p);
                const r = m && rows.filter((x) => x.on === m.dir)[0];
                if (r) sizes[p] = r;
            });
            const items = dirs.map((p) => safe(() => entry(fs, mounts, p, sizes), p + '=?'));
            resolve([mem].concat(safe(() => pack(items), [PREFIX + '?'])));
        }).catch(() => resolve([mem, PREFIX + '?']));
    }).catch(() => [PREFIX + '?']);
}

function schedule(opts) {
    const o = opts || {};
    const log = typeof o.log === 'function' ? o.log : () => {};
    const st = o.setTimeout || setTimeout, ct = o.clearTimeout || clearTimeout;
    let fired = false, cancelled = false, timer = null, finish;
    const done = new Promise((r) => { finish = r; });
    function go() {
        if (fired || cancelled) return;
        fired = true;
        probe(o).then((lines) => {
            lines.forEach((l) => { try { log(l); } catch (e) { /* the journal is gone */ } });
            finish(lines);
        });
    }
    try {
        timer = st(go, o.delayMs === undefined ? DELAY_MS : o.delayMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    } catch (e) { finish([]); }
    return { done: done, cancel: () => { cancelled = true; try { ct(timer); } catch (e) { /* none */ } finish([]); } };
}

/** the room on the storage `dir` is on: { kind: 'ram'|'flash'|'?', avail (bytes) }, or null when it cannot be told */
function space(dir, opts) {
    const o = opts || {}, fs = o.fs || require('fs');
    return runDf(o.execFile || require('child_process').execFile, [dir], o.timeoutMs || TIMEOUT_MS).then((out) => {
        const row = parseDf(out)[0], mounts = safe(() => parseMounts(fs.readFileSync('/proc/mounts', 'utf8')), null);
        return row && mounts ? { kind: kindOf(mountOf(mounts, safe(() => fs.realpathSync(dir), dir))), avail: row.avail * 1024 } : null;
    });
}

module.exports = { probe: probe, space: space, schedule: schedule, size: size, parseMounts: parseMounts, parseDf: parseDf, pack: pack };

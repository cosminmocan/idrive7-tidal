'use strict';
/**
 * debugcar.js - the head unit, for the debug log: what a few files of /proc, /sys and /etc say, read only; what is not there is
 * left out. No other app's processes are looked at, and no serial number, VIN, network name or place.
 *
 *   const car = createCar({ fs, pids: () => ({ service, client, player }), mono });
 *   car.snapshot()     what does not change (once, at the start)
 *   car.sample()       load, memory, temperature, and the CPU since the last sample (in % of one core for our processes, of all
 *                      cores together for the whole unit)
 *
 * Node 8.9.4.
 */
const os = require('os');

const MB = 1024 * 1024;

function createCar(o) {
    const fs = o.fs || require('fs');
    const read = (p) => { try { return String(fs.readFileSync(p, 'utf8')).replace(/\0/g, '').trim(); } catch (e) { return null; } };
    const list = (p) => { try { return fs.readdirSync(p); } catch (e) { return []; } };
    const num = (p) => { const s = read(p); return s !== null && /^-?\d+$/.test(s) ? Number(s) : null; };
    const kb = (text, name) => { const m = new RegExp('^' + name + ':\\s+(\\d+)', 'm').exec(text || ''); return m ? Number(m[1]) / 1024 : null; };
    const cores = os.cpus().length || 1;

    /** our memory cgroup: { used, limit } (bytes, null: none or not known) */
    function cgroup() {
        const cg = read('/proc/self/cgroup') || '';
        const v1 = /^\d+:(?:[^:\n]*,)?memory(?:,[^:\n]*)?:(.*)$/m.exec(cg), v2 = /^0::(.*)$/m.exec(cg);
        const base = v1 ? '/sys/fs/cgroup/memory' + v1[1] : '/sys/fs/cgroup' + (v2 ? v2[1] : '');
        const limit = num(base + (v1 ? '/memory.limit_in_bytes' : '/memory.max'));
        return { used: num(base + (v1 ? '/memory.usage_in_bytes' : '/memory.current')), limit: limit !== null && limit < Math.pow(2, 60) ? limit : null };
    }
    const zones = list('/sys/class/thermal').filter((n) => /^thermal_zone\d+$/.test(n)).slice(0, 12);
    const temps = () => zones.map((z) => [read('/sys/class/thermal/' + z + '/type') || z, num('/sys/class/thermal/' + z + '/temp')]).filter((t) => t[1] !== null).map((t) => [t[0], Math.round(t[1] / 1000)]);

    function snapshot() {
        const cpu = read('/proc/cpuinfo') || '', rel = read('/etc/os-release') || '';
        const model = /^(?:model name|Hardware|Processor)\s*:\s*(.+)$/m.exec(cpu) || /^CPU part\s*:\s*(.+)$/m.exec(cpu);
        const name = /^PRETTY_NAME="?([^"\n]*)/m.exec(rel) || /^VERSION="?([^"\n]*)/m.exec(rel);
        const limit = /^Max open files\s+(\d+)/m.exec(read('/proc/self/limits') || ''), cg = cgroup();
        const s = { cpu_model: model ? model[1] : undefined, cores: cores, arch: os.arch(), kernel: os.release(), os: [name && name[1], (read('/etc/version') || '').split('\n')[0]].filter(Boolean).join(' ') || undefined,
            board: read('/proc/device-tree/model') || read('/sys/class/dmi/id/board_name') || undefined, node_version: process.version, system_up_min: Math.round(os.uptime() / 60),
            mem_total_mb: Math.round(os.totalmem() / MB), cgroup_limit_mb: cg.limit === null ? undefined : Math.round(cg.limit / MB), files_limit: limit ? Number(limit[1]) : undefined,
            screen_size: (read('/sys/class/graphics/fb0/virtual_size') || '').replace(',', 'x') || undefined, zones: temps().map((t) => t[0]).join(' ') || undefined };
        const mmc = list('/sys/class/block').filter((n) => /^mmcblk\d+$/.test(n))[0];
        if (mmc) {
            const d = '/sys/class/block/' + mmc + '/device/';
            s.emmc = read(d + 'name') || undefined; s.emmc_life = read(d + 'life_time') || undefined; s.emmc_eol = read(d + 'pre_eol_info') || undefined;
        }
        return s;
    }

    /** a process's CPU time (ticks) and memory; its name is not looked at */
    function proc(pid) {
        const t = pid ? read('/proc/' + pid + '/stat') : null;
        if (!t) return null;
        const f = t.slice(t.lastIndexOf(')') + 2).split(' ');
        return { pid: pid, ticks: Number(f[11]) + Number(f[12]), mb: Math.round((kb(read('/proc/' + pid + '/status'), 'VmRSS') || 0) * 10) / 10 };
    }
    let before = null;
    function sample() {
        const load = (read('/proc/loadavg') || '').split(' ').map(Number), cg = cgroup(), hot = temps().map((t) => t[1]), hz = num('/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq');
        const st = /^cpu\s+(.*)$/m.exec(read('/proc/stat') || ''), t = st ? st[1].split(/\s+/).slice(0, 8).map(Number) : null;
        const now = { all: t ? t.reduce((a, b) => a + b, 0) : 0, idle: t ? t[3] + (t[4] || 0) : 0, p: {} };
        const s = { load1: load[0], load5: load[1], load15: load[2], mem_free_mb: Math.round(kb(read('/proc/meminfo'), 'MemAvailable') || 0) || undefined,
            cgroup_mb: cg.used === null ? undefined : Math.round(cg.used / MB * 10) / 10, files: list('/proc/self/fd').length || undefined, temp_c: hot.length ? Math.max.apply(null, hot) : undefined,
            freq_mhz: hz === null ? undefined : Math.round(hz / 1000), rss_mb: Math.round(process.memoryUsage().rss / MB * 10) / 10, heap_mb: Math.round(process.memoryUsage().heapUsed / MB * 10) / 10 };
        const pids = o.pids();
        const span = before ? now.all - before.all : 0;
        if (span > 0) s.cpu_pct = Math.round((1 - (now.idle - before.idle) / span) * 1000) / 10;
        Object.keys(pids).forEach((k) => {
            const p = proc(pids[k]);
            if (!p) return;
            now.p[k] = p;
            if (k !== 'service') s[k + '_mb'] = p.mb;
            const b = before && before.p[k];
            // (a player started since: its whole time, which was all in it)
            if (span > 0) s['cpu_' + k + '_pct'] = Math.round((p.ticks - (b && b.pid === p.pid ? b.ticks : 0)) / span * cores * 1000) / 10;
        });
        before = now;
        return s;
    }
    return { snapshot: snapshot, sample: sample };
}

module.exports = { createCar: createCar };

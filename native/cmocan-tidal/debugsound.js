'use strict';
/**
 * debugsound.js - for the debug log: how the sound device does while a song plays, and whether the head unit slept. It only
 * looks; nothing is connected, started or changed by it.
 *
 *   const s = createSound({ event(name, fields), load() -> fields, mono });
 *   s.tick(ev, eq)   eq: the equalizer's bands as text, or 'off'. ev: a player's tick (docs/PROTOCOL.md, contract 9): one that is not as it should be is told, with the unit's load
 *                    then; at most one every 5 s and 60 a song, the ones between counted in it
 *   s.end()          the song's sum, or null when its player told nothing of a device; in it what the player and its equalizer
 *                    alone took of the processor while it sounded (% of one core), and the equalizer ('changed': not the same all along)
 *
 *   const w = createWake({ event, log, mono, now, boot() -> ms since the unit's start, asleep too });
 *   w.check()        every few seconds: asleep (the boot clock went on, the monotonic one stood), standing still (we were not
 *                    run), the time of day set
 *   w.reset()        not looked at for a while (the debug log is off): begins anew
 *   w.fields()       after a wake: { awake_min, old_route: true until routed() }
 *   w.routed()       a new connection to the speakers was made
 *   w.slept()        ms asleep since the unit's start
 *
 * What counts as not right is our guess, not measured in the car: any xrun or lost frame, the output thread more than LATE ms
 * late, less than LOW ms held, a rate more than OFF from 48000 over WINDOW ms. Writes not taken (`again`, `part`) are only
 * told: a full buffer says that too. Node 8.9.4.
 */
const LATE = 20, LOW = 5, OFF = 0.01, WINDOW = 10000;
const EVERY = 5000, A_SONG = 60, SETTLED = 4;   // (the first ticks fill the device)
const ASLEEP = 5000, STILL = 60000, JUMP = 5000;

function createSound(o) {
    const fresh = () => ({ ticks: 0, bad: 0, told: 0, toldAt: -Infinity, x: 0, d: 0, taken: 0, ms: 0, late: 0, min: null, max: null, again: 0, part: 0, w: { taken: 0, ms: 0 }, now: null, eq: undefined, cpu: { ms: 0, all: 0, eq: 0 } });
    let s = fresh();
    const add = (t, ev, dx, dd) => {
        t.xruns += dx; t.dropped += dd; t.again += ev.again || 0; t.part += ev.part || 0; t.late_ms = Math.max(t.late_ms, ev.late_ms || 0); t.ticks++;
        if (ev.delay_min_ms !== undefined) { t.delay_min_ms = Math.min(t.delay_min_ms === undefined ? Infinity : t.delay_min_ms, ev.delay_min_ms); t.delay_max_ms = Math.max(t.delay_max_ms || 0, ev.delay_max_ms); }
    };
    const pct = (x) => Math.round(x * 10000) / 100;
    const none = () => ({ xruns: 0, dropped: 0, again: 0, part: 0, late_ms: 0, ticks: 0 });
    function tick(ev, eq) {
        if (ev.taken_ms === undefined) return;
        const dx = Math.max(0, ev.xruns - s.x), dd = Math.max(0, (ev.dropped || 0) - s.d);
        s.x = ev.xruns; s.d = ev.dropped || 0;
        if (ev.state !== 'playing') { s.w = { taken: 0, ms: 0 }; return; }
        s.sum = s.sum || none();
        add(s.sum, ev, dx, dd);
        s.eq = s.eq === undefined || s.eq === eq ? eq : 'changed';
        // (a player's first tick has no time yet, but all of its start)
        if (ev.cpu_ms !== undefined && ev.taken_ms > 0) { s.cpu.ms += ev.taken_ms; s.cpu.all += ev.cpu_ms; s.cpu.eq += ev.eq_ms; }
        if (++s.ticks >= SETTLED) { s.taken += ev.taken; s.ms += ev.taken_ms; s.w.taken += ev.taken; s.w.ms += ev.taken_ms; }
        let rate = null;
        if (s.w.ms >= WINDOW) { rate = s.w.taken / s.w.ms * 1000; s.w = { taken: 0, ms: 0 }; }
        const bad = dx > 0 || dd > 0 || ev.late_ms > LATE || (s.ticks >= SETTLED && ev.delay_min_ms < LOW) || (rate !== null && Math.abs(rate / 48000 - 1) > OFF);
        if (bad) { s.bad++; s.now = s.now || none(); add(s.now, ev, dx, dd); if (rate !== null) s.now.rate_hz = Math.round(rate); }
        if (!s.now || s.told >= A_SONG || o.mono() - s.toldAt < EVERY) return;
        s.told++; s.toldAt = o.mono();
        const f = s.now;
        s.now = null;
        o.event('sound', Object.assign(f, { at_s: ev.pos, buffered_s: ev.buffered }, o.load()));
    }
    function end() {
        const e = s;
        s = fresh();
        if (!e.sum) return null;
        return Object.assign(e.sum, { abnormal: e.bad, rate_hz: e.ms > 0 ? Math.round(e.taken / e.ms * 1000) : undefined },
            e.cpu.ms > 0 ? { player_cpu_pct: pct(e.cpu.all / e.cpu.ms), eq_cpu_pct: pct(e.cpu.eq / e.cpu.ms), equalizer: e.eq } : {});
    }
    return { tick: tick, end: end };
}

function createWake(o) {
    let last = null, wokeAt = null, old = false;
    function check() {
        const n = { mono: o.mono(), boot: o.boot(), now: o.now() }, p = last;
        last = n;
        if (!p || n.boot === null || p.boot === null) return;
        const asleep = (n.boot - p.boot) - (n.mono - p.mono), still = n.mono - p.mono, jump = (n.now - p.now) - (n.boot - p.boot);
        if (asleep > ASLEEP) {
            wokeAt = n.mono; old = true;
            o.log('woke after ' + Math.round(asleep / 60000) + ' min asleep');
            o.event('woke', { asleep_min: asleep / 60000, jump_s: jump / 1000 });
        } else if (still > STILL) {
            // not run for so long with the clock going on: stopped some other way, the route may be as old
            wokeAt = n.mono; old = true;
            o.event('stood still', { gap_s: still / 1000, jump_s: jump / 1000 });
        } else if (Math.abs(jump) > JUMP) o.event('time set', { jump_s: jump / 1000 });
    }
    return { check: check, reset: () => { last = null; }, routed: () => { old = false; }, slept: () => { const b = o.boot(); return b === null ? null : Math.max(0, b - o.mono()); },
        fields: () => (wokeAt === null ? {} : { awake_min: Math.round((o.mono() - wokeAt) / 6000) / 10, old_route: old }) };
}

module.exports = { createSound: createSound, createWake: createWake };

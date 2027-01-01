'use strict';
/**
 * measures.js - how long things take, for the debug log: gathered, and told every few minutes as one line each, so that one
 * release can be compared with the next (tools/perf-report.js). The same file in the app and in the service
 * (apps/cmocan_tidal/measures.js, native/cmocan-tidal/measures.js): tests/measures.test.js holds them equal.
 *
 *   const m = createMeasures();
 *   m.add(what, ms)     one more; what is no time of 0 or more is not counted, nor a name after the WHATS-th
 *   m.beat(what, t, every)   called every `every` ms with the clock's t (one that only goes forward): how much later than that it
 *                       came is added; more than SLEPT ms since the last one: the unit slept, which is told elsewhere
 *   m.take() -> [{ what, n, p50_ms, p95_ms, max_ms }], and begins anew
 *   m.forget()          all of it, and the last beats: what was before the debug log was turned on is not told
 *
 * Of each at most KEEP values are held, picked evenly from all there were. Node 8.9.4.
 */
const KEEP = 200, WHATS = 24, SLEPT = 60000;

function createMeasures() {
    let all = {}, last = {};
    function add(what, ms) {
        if (typeof ms !== 'number' || !(ms >= 0) || ms === Infinity) return;
        const a = all[what] || (Object.keys(all).length < WHATS ? (all[what] = { n: 0, max: 0, v: [] }) : null);
        if (!a) return;
        a.n++; a.max = Math.max(a.max, ms);
        if (a.v.length < KEEP) a.v.push(ms);
        else { const i = Math.floor(Math.random() * a.n); if (i < KEEP) a.v[i] = ms; }
    }
    function beat(what, t, every) {
        const d = last[what] === undefined ? Infinity : t - last[what];
        last[what] = t;
        if (d < SLEPT) add(what, Math.max(0, d - every));
    }
    function take() {
        const was = all, round = (x) => Math.round(x * 10) / 10;
        all = {};
        return Object.keys(was).map((k) => {
            const v = was[k].v.sort((a, b) => a - b), at = (p) => round(v[Math.ceil(v.length * p) - 1]);
            return { what: k, n: was[k].n, p50_ms: at(0.5), p95_ms: at(0.95), max_ms: round(was[k].max) };
        });
    }
    function forget() { all = {}; last = {}; }
    return { add: add, beat: beat, take: take, forget: forget };
}

module.exports = { createMeasures: createMeasures, KEEP: KEEP, WHATS: WHATS };

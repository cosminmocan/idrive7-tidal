'use strict';
/**
 * measures.js - how long things take, for the debug log: gathered, and told every few minutes as one line each, so that one
 * release can be compared with the next (tools/perf-report.js). The same file in the app and in the service
 * (apps/cmocan_tidal/measures.js, native/cmocan-tidal/measures.js): tests/measures.test.js holds them equal.
 *
 *   const m = createMeasures();
 *   m.add(what, ms)     one more; what is no time of 0 or more is not counted, nor a name after the WHATS-th
 *   m.take() -> [{ what, n, p50_ms, p95_ms, max_ms }], and begins anew
 *
 * Of each at most KEEP values are held, picked evenly from all there were. Node 8.9.4.
 */
const KEEP = 200, WHATS = 24;

function createMeasures() {
    let all = {};
    function add(what, ms) {
        if (typeof ms !== 'number' || !(ms >= 0) || ms === Infinity) return;
        const a = all[what] || (Object.keys(all).length < WHATS ? (all[what] = { n: 0, max: 0, v: [] }) : null);
        if (!a) return;
        a.n++; a.max = Math.max(a.max, ms);
        if (a.v.length < KEEP) a.v.push(ms);
        else { const i = Math.floor(Math.random() * a.n); if (i < KEEP) a.v[i] = ms; }
    }
    function take() {
        const was = all, round = (x) => Math.round(x * 10) / 10;
        all = {};
        return Object.keys(was).map((k) => {
            const v = was[k].v.sort((a, b) => a - b), at = (p) => round(v[Math.ceil(v.length * p) - 1]);
            return { what: k, n: was[k].n, p50_ms: at(0.5), p95_ms: at(0.95), max_ms: round(was[k].max) };
        });
    }
    return { add: add, take: take };
}

module.exports = { createMeasures: createMeasures, KEEP: KEEP, WHATS: WHATS };

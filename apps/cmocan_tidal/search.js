'use strict';
/**
 * search.js - results as the text is typed, without flooding the service (task S3): the search page asks for a
 * text's results only once the typing has rested for DELAY_MS. Pure but for the timer it is given; no require.
 *
 *   wanted(state)      what the search page should show and does not yet: { query, kind } (the text typed, trimmed, and
 *                      the kind chosen, when they are not what its list is of), else null (also off the search page)
 *   const d = createDebounce({ submit, delayMs, setTimeout, clearTimeout });
 *   d.update(state)    after every change of the state: starts the wait anew when what is wanted changed, drops it
 *                      when nothing is wanted any more (the text taken back, the page left); when the wait is over,
 *                      submit() (the app dispatches the model's `search-submit`: the list becomes that text's, and
 *                      loads). An emptied text is submitted at once: its results go away, nothing is asked.
 *   d.cancel()
 * Node 8.9.4 syntax.
 */
const DELAY_MS = 700;

function wanted(s) {
    if (!s || s.screen !== 'LIST' || !s.stack || !s.stack.length || !s.search) return null;
    const f = s.stack[s.stack.length - 1];
    if (!f || f.kind !== 'search' || !f.source || !f.source.params) return null;
    const q = String(s.search.query || '').trim();
    if (q === f.source.params.query && s.search.kind === f.source.params.kind) return null;
    return { query: q, kind: s.search.kind };
}

function createDebounce(o) {
    const set = o.setTimeout || setTimeout, clear = o.clearTimeout || clearTimeout;
    const delay = typeof o.delayMs === 'number' && o.delayMs >= 0 ? o.delayMs : DELAY_MS;
    let waiting = null, timer = null;
    function cancel() { if (timer !== null) clear(timer); timer = null; waiting = null; }
    function update(s) {
        const w = wanted(s), key = w ? w.kind + '|' + w.query : null;
        if (key === waiting) return;
        cancel();
        if (!w) return;
        if (!w.query) { o.submit(); return; }
        waiting = key;
        timer = set(() => { timer = null; waiting = null; o.submit(); }, delay);
    }
    return { update: update, cancel: cancel };
}

module.exports = { DELAY_MS: DELAY_MS, wanted: wanted, createDebounce: createDebounce };

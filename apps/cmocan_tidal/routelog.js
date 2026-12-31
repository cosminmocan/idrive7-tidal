'use strict';
/**
 * routelog.js - for the debug log: our connection to the speakers (car_audio.js, source 287) and what else the audio manager
 * has connected. It listens to what car_audio.js asks anyway; it asks, connects and changes nothing itself.
 *
 *   const r = createRouteLog({ event(name, fields), now });
 *   r.wrap(signals)     the signals for car_audio.js, their answers seen on the way
 *   r.update(state)     audio.state() after each status: lost, taken by another app, given back
 *   r.next(why)         the next list of connections is told also when it is the same (a play, a wake)
 *
 * Node 8.9.4 syntax.
 */
const LONG = 700;
const SHOWN = ['mainConnectionID', 'sourceID', 'sinkID', 'delay', 'connectionState'];

function createRouteLog(o) {
    let id = null, since = null, was = '', why = 'start', before = {};
    const age = () => (since === null ? undefined : (o.now() - since) / 60000);
    const okOf = (r) => !!r && (r.amError === 'E_OK' || r.amError === 0);
    const list = (r) => (Array.isArray(r) ? r : (r && Object.keys(r).map((k) => r[k]).filter(Array.isArray)[0]) || []);
    const state = (v) => typeof v === 'string' && /^[A-Z]{1,3}_[A-Z_]{1,30}$/.test(v);
    /** a connection: these fields, numbers and states only (another one may be a phone's name): "mainConnectionID=7 sourceID=287 connectionState=CS_CONNECTED" */
    const words = (c) => SHOWN.filter((k) => c && (typeof c[k] === 'number' || state(c[k]))).map((k) => k + '=' + c[k]).join(' ');
    function seen(method, args, r, error) {
        if (method === 'connect') {
            const ok = okOf(r) && r.mainConnectionID != null;
            if (ok) { id = r.mainConnectionID; since = o.now(); }
            o.event('route', { act: 'connect', connection: ok ? id : undefined, ok: ok, error: ok ? undefined : error || (r && (state(r.amError) || typeof r.amError === 'number') ? String(r.amError) : 'no answer') });
            next('connect');
        } else if (method === 'disconnect') {
            const ours = args.mainConnectionID === id;
            o.event('route', { act: 'disconnect', connection: args.mainConnectionID, own: ours, age_min: ours ? age() : undefined, ok: !error && okOf(r), error: error });
            if (ours) { id = null; since = null; }
            next('disconnect');
        } else if (method === 'getListMainConnections') {
            const l = list(r), text = error ? '' : l.map(words).join('; ');
            if (!why && text === was && !error) return;
            const other = l.filter((c) => c && c.mainConnectionID !== id).map((c) => c.sourceID).filter((x) => typeof x === 'number');
            o.event('connections', { why: why || 'changed', connections: text.slice(0, LONG), count: l.length, connection: id === null ? undefined : id, age_min: age(), others: other.join(' '), error: error });
            was = text; why = null;
        }
    }
    function wrap(signals) {
        if (!signals || !signals.call) return signals;
        return Object.assign({}, signals, { call: (p, method, args) => {
            const look = (r, e) => { try { seen(method, args || {}, r, e); } catch (x) { /* the sound goes on */ } };
            return signals.call(p, method, args).then((r) => { look(r); return r; }, (e) => { look(null, String(e)); throw e; });
        } });
    }
    function next(w) { why = w; }
    function update(s) {
        const b = before;
        before = s;
        [['lost', s.lost && !b.lost], ['taken', s.taken && !b.taken]].forEach((x) => {
            if (!x[1]) return;
            o.event('route', { act: x[0], by: s.yieldedTo || undefined, connection: id === null ? undefined : id, age_min: age() });
            next(x[0]);
        });
        if (s.lost) { id = null; since = null; }
        if (s.error && s.error !== b.error) o.event('route', { act: 'error', error: s.error });
    }
    return { wrap: wrap, update: update, next: next };
}

module.exports = { createRouteLog: createRouteLog };

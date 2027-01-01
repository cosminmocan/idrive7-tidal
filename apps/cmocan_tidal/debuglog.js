'use strict';
/**
 * debuglog.js - the app's side of the debug log (docs/PROTOCOL.md, contract 9; the service's debuglog.js records, cleans and
 * sends it). The setting "Debug log" is off, and not in Settings at all until WORD is typed into the app's search (that word
 * is then not searched for), and only with a service that has somewhere to send it to (its prefs carry debugLog).
 *
 *   const dl = createDebugLog({ log, settings, version, about() -> fields, how() -> fields, now });
 *   dl.log                   the app's log as before; while the debug log is on its lines are also kept for the service
 *   dl.on()                  shown, and ticked
 *   dl.event(name, fields)   something done or shown (the fields' names: the service's debugclean.js FIELDS)
 *   dl.measure(what, ms)     how long something took; told every PERF_MS, a line each (measures.js)
 *   dl.beat(what, t, every)  how late something that is to come every so often came (measures.js)
 *   dl.screen(state)         the screen and list on it, told when it is another
 *   dl.input(ev)             a step of the controller, a tap, a button (turns are only counted, told with the next)
 *   dl.word(text, prefs)     true: it was the word, and the setting is there now
 *   dl.poll(prefs, ask)      with each status: the setting sent while the service has another (every AGAIN_MS), then the lines kept
 *   dl.changed(key, prefs, ask)   a setting was changed
 *
 * about(): what the app runs on, told once; how(): how it does, once a minute. Node 8.9.4 syntax.
 */
const { createMeasures } = require('./measures');
const WORD = 'debuglog';
const KEPT = 60, LINE_MAX = 300, STACK_MAX = 900;
const SEND_MAX = 40000;              // characters a request: the service takes 64 KB
const AGAIN_MS = 2000;               // a setting the service did not take (it had just ended, say) is sent again
const HOW_MS = 60000, PERF_MS = 5 * 60000, MB = 1024 * 1024;

/** a line of car_audio.js or car_volume.js: of what the audio manager answered only numbers and states (it has names of phones too) */
function known(text) {
    const at = /^car (?:audio|volume)\b/.test(text) ? text.search(/[[{]/) : -1;
    if (at < 0) return text;
    const kept = text.slice(at).match(/"(?:mainConnectionID|sourceID|sinkID|connectionState|delay|amError|volume|muteState)":(?:-?\d{1,9}|"[A-Z]{1,3}_[A-Z_]{1,30}")(?=[,}\]])/g) || [];
    return text.slice(0, at) + kept.map((x) => x.replace(/"/g, '').replace(':', '=')).join(' ');
}

function createDebugLog(o) {
    const set = o.settings;
    const has = (prefs) => !!prefs && typeof prefs.debugLog === 'boolean';
    const on = () => set.get('debugShown') === true && set.get('debugLog') === true;
    const now = o.now || Date.now;
    let lines = [], sentAt = null, told = false, howAt = 0, cpu = null, where = null, turns = 0;
    const perf = createMeasures();
    let perfAt = null;
    let run = 0;                     // another one each time it is turned on or off

    function keep(level, args) {
        if (!on()) return;
        const text = known(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' '));
        // the service's own lines, copied into the app's log for the QR log (svclog.js): it has them
        if (text.slice(0, 5) === 'svc: ') return;
        push({ level: level, text: text.slice(0, level === 'info' ? LINE_MAX : STACK_MAX) });
    }
    function push(l) { lines.push(l); if (lines.length > KEPT) lines.shift(); }
    function event(name, fields) { if (on()) push({ level: 'info', text: name, data: fields }); }
    function measure(what, ms) { if (on()) perf.add(what, ms); }
    function beat(what, t, every) { if (on()) perf.beat(what, t, every); }
    function screen(s) {
        if (!on()) return;
        const f = s.screen === 'LIST' && s.stack ? s.stack[s.stack.length - 1] : null, key = s.screen + '|' + (f ? f.key : '');
        if (key === where) return;
        where = key;
        event('screen', { screen: s.screen, list: f ? f.kind : undefined, title: f ? f.title : undefined });
    }
    function input(ev) {
        if (!on()) return;
        if (ev.knob) { turns += Math.abs(ev.knob); return; }
        const k = Object.keys(ev)[0];
        event('input', { input: k, id: typeof ev[k] === 'string' ? ev[k] : undefined, turns: turns || undefined });
        turns = 0;
    }
    /** once a minute: this process, and what the app says of itself */
    function sample() {
        const t = now(), c = process.cpuUsage(), m = process.memoryUsage();
        if (perfAt === null) perfAt = t;
        if (t - perfAt >= (o.perfMs || PERF_MS)) { perfAt = t; perf.take().forEach((x) => event('perf', Object.assign(x, { version: o.version }))); }
        if (!told) { told = true; event('app about', Object.assign({ version: o.version }, o.about ? o.about() : {})); }
        if (howAt && t - howAt < HOW_MS) return;
        const pct = cpu ? Math.round((c.user + c.system - cpu.user - cpu.system) / (t - howAt) / 10 * 10) / 10 : undefined;
        howAt = t; cpu = c;
        event('app sample', Object.assign({ version: o.version, app_mb: Math.round(m.rss / MB), app_heap_mb: Math.round(m.heapUsed / MB), app_cpu_pct: pct }, o.how ? o.how() : {}));
    }
    /** the oldest ones that fit one request */
    function take() {
        let n = 0, size = 0;
        while (n < lines.length && (size += JSON.stringify(lines[n]).length) < SEND_MAX) n++;
        return lines.splice(0, Math.max(1, n));
    }
    const log = Object.create(o.log);
    ['info', 'warn', 'error'].forEach((k) => { log[k] = function () { const a = Array.from(arguments); try { keep(k, a); } catch (e) { /* the log itself goes on */ } return o.log[k].apply(o.log, a); }; });

    function word(text, prefs) {
        if (String(text).trim().toLowerCase() !== WORD || !has(prefs) || typeof set.set !== 'function') return false;
        set.set('debugShown', true, 'app');
        return true;
    }
    function poll(prefs, ask) {
        if (!prefs) return;
        if (!has(prefs)) {
            // a service without it: nothing to show, and it does not come back on by itself
            lines = [];
            if (typeof set.set === 'function') ['debugLog', 'debugShown'].forEach((k) => { if (set.get(k) === true) set.set(k, false, 'app'); });
            return;
        }
        if (prefs.debugLog === on()) sentAt = null; else if (sentAt === null || now() - sentAt >= AGAIN_MS || now() < sentAt) tell(ask);
        if (!on()) { lines = []; told = false; run++; howAt = 0; cpu = null; where = null; perfAt = null; perf.forget(); return; }
        if (!prefs.debugLog) return;
        try { sample(); } catch (e) { /* the rest goes */ }
        if (lines.length) hand(ask);
    }
    /** the oldest lines to the service; ones it did not get (the connection broke) wait for the next status */
    function hand(ask) {
        const l = take(), r = run;
        ask('debug', { app: o.version, lines: l }).then((a) => { if (!a.ok && a.error !== 'bad-request' && r === run && on()) lines = l.concat(lines).slice(-KEPT); });
    }
    function tell(ask) { sentAt = now(); ask('prefs', { debugLog: on() }); }
    function changed(key, prefs, ask) { if ((key === 'debugLog' || key === 'debugShown') && has(prefs)) { run++; lines = []; howAt = 0; cpu = null; perfAt = null; perf.forget(); tell(ask); } }
    return { log: log, on: on, event: event, measure: measure, beat: beat, screen: screen, input: input, word: word, poll: poll, changed: changed };
}

module.exports = { WORD: WORD, createDebugLog: createDebugLog };

'use strict';
/**
 * equalizer.js - the ten-band equalizer: its page under Settings, what is kept of it, and the levels the service is given
 * (prefs {eq}, contract 10).
 *
 *   BANDS            what stands under each slider; MAX: the most a band is raised or lowered by, in dB
 *   parse(text)      the levels kept in the setting `eq` ("3 0 0 0 0 0 0 0 0 -2") -> ten whole numbers; anything else: all 0
 *   createEqualizer({ settings, send, event?, note?, now?, sendMs?, keepMs? }) -> eq
 *     event(name, fields)   for the debug log: the page opened, and the levels: once they rest, or changed from elsewhere
 *     note()         what the page says in place of its title (a service too old for it), or null
 *     eq.levels()    what the service is to play with: the sliders' levels, all 0 while it is off
 *     eq.changed(k)  a setting changed: taken over and sent when it is one of these (-> true) and not the page's own doing
 *     eq.row         for ctx.settingsRow: the row "Equalizer" in Settings, its page behind it
 *     eq.stop()      the app ends: a change not kept yet is kept
 *
 * Settings: `eq` (the levels) and `eqOn`, both hidden. While a slider moves, send(levels) at most every 250 ms; the
 * settings are written once it has been still for a second.
 * Node 8.9.4 syntax.
 */

const BANDS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
const N = BANDS.length, MAX = 12;
const SEND_MS = 250, KEEP_MS = 1000;
// the page (1600 x 520, and r.extra below): a column a band
const X0 = 160, STEP = 145, TOP = 46, TRACK = TOP + 124, FOOT = 512 - 62;
const BUTTONS = 3;      // the controller's places: On / Off, Flat, Back, then the ten bands

const none = () => BANDS.map(() => 0);
function parse(text) {
    const l = typeof text === 'string' ? text.split(' ') : [];
    return l.length === N && l.every((x) => /^-?\d{1,2}$/.test(x) && Math.abs(x) <= MAX) ? l.map((x) => Number(x) || 0) : none();
}
/** a colour (#rrggbb) at a part of its strength */
function withAlpha(c, a) { const v = Math.round(a * 255); return String(c).slice(0, 7) + (v < 16 ? '0' : '') + v.toString(16); }
const signed = (v) => (v > 0 ? '+' : '') + v;

function createEqualizer(o) {
    const now = o.now || Date.now, settings = o.settings;
    let db = none(), on = false, sendTimer = null, keepTimer = null, sentAt = -Infinity, keeping = false;
    const load = () => { db = parse(settings.get('eq')); on = settings.get('eqOn') === true; };
    const levels = () => (on ? db.slice() : none());
    const tell = (name, f) => { if (o.event) o.event(name, Object.assign(f, { equalizer: on ? db.join(' ') : 'off' })); };
    const clear = () => { clearTimeout(sendTimer); clearTimeout(keepTimer); sendTimer = keepTimer = null; };
    function send() { clearTimeout(sendTimer); sendTimer = null; sentAt = now(); o.send(levels()); }
    function keep() {
        clearTimeout(keepTimer); keepTimer = null;
        keeping = true;     // ('app': the settings' history makes one entry of a tuning, and keeps the driver's other changes)
        try {
            if (settings.get('eq') !== db.join(' ')) settings.set('eq', db.join(' '), 'app');
            if ((settings.get('eqOn') === true) !== on) settings.set('eqOn', on, 'app');
        } finally { keeping = false; }
        tell('equalizer', {});
    }
    /** something moved on the page */
    function touched() {
        const wait = sentAt + (o.sendMs || SEND_MS) - now();
        if (wait <= 0) send(); else if (!sendTimer) sendTimer = setTimeout(send, wait);
        clearTimeout(keepTimer);
        keepTimer = setTimeout(keep, o.keepMs || KEEP_MS);
    }
    function setBand(i, v) {
        const to = Math.max(-MAX, Math.min(MAX, Math.round(v)));
        if (to === db[i] && on) return;
        db[i] = to; on = true;      // (a slider moved while it is off: it is wanted)
        touched();
    }
    const flip = () => { on = !on; touched(); };
    const flat = () => { if (db.some((v) => v !== 0)) { db = none(); touched(); } };

    function page() {
        let focus = BUTTONS, controller = false, editing = false, drag = null, foot = FOOT;
        const levelAt = (y) => MAX - (y - TRACK) / (foot - TRACK) * 2 * MAX;
        const bandAt = (x) => { const i = Math.round((x - X0) / STEP); return i >= 0 && i < N ? i : -1; };
        tell('screen', { screen: 'EQUALIZER' });
        const buttons = [() => { flip(); return null; }, () => { flat(); return null; }, () => 'close'];
        return {
            title: 'Equalizer',
            draw(r, t) {
                const S = t.sel || t.accent, targets = [], bar = on ? S : '#55585f';
                const y = (v) => TRACK + (MAX - v) / (2 * MAX) * (foot - TRACK);
                foot = FOOT + (r.extra || 0);
                r.clear(t.bg);
                const note = o.note && o.note();
                if (note) r.text(note, 44, TOP + 40, 24, t.warn || t.text); else r.text('Equalizer', 44, TOP + 42, 32, t.text, { font: 'bold' });
                [{ label: on ? 'On' : 'Off', x: 1030 }, { label: 'Flat', x: 1220 }, { label: 'Back', x: 1410 }].forEach((b, i) => {
                    const here = controller && focus === i;
                    const lit = i === 0 && on;
                    r.roundRect(b.x, TOP + 8, 150, 46, 23, lit ? S : withAlpha('#ffffff', 0.08));
                    r.strokeRoundRect(b.x, TOP + 8, 150, 46, 23, here ? 3 : 1.5, here ? '#ffffff' : withAlpha('#ffffff', 0.22));
                    r.text(b.label, b.x + 75, TOP + 40, 24, lit ? '#ffffff' : t.text, { align: 'center', font: 'bold', spacing: 1 });
                    targets.push({ x: b.x - 15, y: TOP, w: 180, h: 60, act: () => { controller = editing = false; return buttons[i](); } });
                });
                [MAX, 0, -MAX].forEach((v) => {
                    r.fillRect(X0 - 62, y(v) - 1, STEP * (N - 1) + 124, 2, withAlpha('#ffffff', v ? 0.08 : 0.2));
                    r.text(signed(v), X0 - 76, y(v) + 7, 20, t.dim, { align: 'right', literal: true });
                });
                BANDS.forEach((name, i) => {
                    const x = X0 + i * STEP, v = db[i], ky = y(v), here = controller && focus === BUTTONS + i, held = (here && editing) || drag === i;
                    if (here) {
                        r.roundRect(x - 62, TRACK - 52, 124, foot - TRACK + 106, 16, withAlpha(S, editing ? 0.3 : 0.14));
                        r.strokeRoundRect(x - 62, TRACK - 52, 124, foot - TRACK + 106, 16, 2, S);
                    }
                    r.roundRect(x - 4, TRACK, 8, foot - TRACK, 4, withAlpha('#ffffff', 0.14));
                    if (v) r.fillRect(x - 4, Math.min(ky, y(0)), 8, Math.abs(ky - y(0)), bar);
                    r.roundRect(x - 30, ky - 12, 60, 24, 12, held ? '#ffffff' : bar);
                    if (!held) r.roundRect(x - 20, ky - 1.5, 40, 3, 1.5, withAlpha('#ffffff', 0.9));
                    r.text(signed(v), x, TRACK - 24, 26, on ? t.text : t.dim, { align: 'center', font: 'bold', literal: true });
                    r.text(name, x, foot + 42, 24, t.dim, { align: 'center', literal: true });
                    targets.push({ x: x - STEP / 2, y: TRACK - 16, w: STEP, h: foot - TRACK + 32, act: (tx, ty) => { controller = editing = false; focus = BUTTONS + i; setBand(i, levelAt(ty)); return null; } });
                });
                return targets;
            },
            /** the knob goes along the places, or moves the band it is in; the controller pushed up or down: to the buttons and back */
            move(d, tilt) {
                controller = true;
                if (editing) { setBand(focus - BUTTONS, db[focus - BUTTONS] + (tilt ? -d : d)); return; }
                if (tilt) { focus = d < 0 ? 0 : Math.max(focus, BUTTONS); return; }
                focus = Math.max(0, Math.min(BUTTONS + N - 1, focus + d));
            },
            press() {
                controller = true;
                if (focus < BUTTONS) return buttons[focus]();
                editing = !editing;
                return null;
            },
            back() { if (editing) { editing = false; return null; } return 'close'; },
            top: () => focus < BUTTONS,
            /** a finger moved up or down from `at` ({ x, y0: where it came down, y: where it is }): that band goes with it */
            scroll(dy, at) {
                if (drag === null) drag = at && at.y0 >= TRACK - 40 && at.y0 <= foot + 40 ? bandAt(at.x) : -1;
                if (drag < 0) return;
                controller = editing = false; focus = BUTTONS + drag;
                setBand(drag, levelAt(at.y));
            },
            release() { drag = null; },
        };
    }

    load();
    return {
        levels: levels,
        changed(k) {
            if (k !== 'eq' && k !== 'eqOn') return false;
            if (!keeping) { clear(); load(); send(); tell('equalizer', {}); }
            return true;
        },
        row: { label: 'Equalizer', value: () => (on ? 'On' : 'Off'), open: page },
        stop() { if (keepTimer) keep(); clear(); },
    };
}

module.exports = { createEqualizer: createEqualizer, parse: parse, BANDS: BANDS, MAX: MAX };

'use strict';
/**
 * listtouch.js - a finger on a list (task U2): the list follows it, a flick glides on a little, a touch that hardly
 * moved is a tap on the row where it came down. Pure but for the timers it is handed.
 *
 * Where the kit runs the screen (mgu-render/1, kit/runtime/display.js _touch) the app gets down, move and up only
 * through ctx.onTouch, and only for the gestures it takes on the down; any other gesture is the kit's, which knows
 * taps on targets and nothing more for a page like ours. So the list takes every gesture that comes down on its
 * rows, and does the tap itself.
 *
 *   const lt = createListTouch({ where, cursor, skip, move, changed, tap, hold, now, setTimeout, clearTimeout });
 *     where()    the list on the screen (the last frame's info.list, screens.js): { key, x, y, w, h, rowH, vis,
 *                count }, or null
 *     cursor()   the model's { sel, top } of that list;  skip(): fn(i), true for rows the knob passes over
 *     move(c)    put the model's cursor at c = { sel, top } (the selection always one of the rows shown)
 *     changed()  draw again;  tap(x, y): a tap at the place the finger came down
 *     hold(x, y) optional (F3): the finger rested there HOLD_MS without moving; true when it was taken (Play next on
 *                a track row): that touch is then neither a tap nor a drag. Not taken: the lift is a tap as before
 *   lt.touch(phase, x, y)   for ctx.onTouch: phase 1 down, 2 move, 3 up; true on a down the list takes
 *   lt.shift()              { key, px } while the list stands between two rows: its rows drawn px higher; else null
 *   lt.stop()
 *
 * The list's place is pos = top x rowH + shift, from 0 to (count - vis) x rowH. A drag sets pos to where it was at
 * the down less the finger's way down (y only), once the finger moved SLOP px in any direction; under that it is a
 * tap. When the finger lifts at speed (its last 100 ms) the list glides on at that speed, which falls off with a time
 * constant of TAU_MS (a flick of 1 px/ms goes about 200 px further, three rows), at most MAX_V; then, or right away
 * after a slow lift, it settles on the nearest row. Frames every FRAME_MS, as the kit's own sheets glide. A finger on
 * a moving list holds it (and that touch is no tap); the controller moving the cursor, or another screen, ends it.
 * The selection is kept while its row is shown, else it goes to the nearest row shown that the knob may land on.
 * Node 8.9.4 syntax.
 */
const SLOP = 12;
const HOLD_MS = 600;
const FRAME_MS = 33;
const TAU_MS = 200;
const WINDOW_MS = 100;
const MIN_V = 0.3, STOP_V = 0.05, MAX_V = 3;     // px per ms

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isNum = (v) => typeof v === 'number' && isFinite(v);

function createListTouch(o) {
    const now = o.now || Date.now;
    const later = o.setTimeout || setTimeout, never = o.clearTimeout || clearTimeout;
    let key = null, pos = 0;            // the list being moved, and where it is
    let finger = null;                  // { x, y, pos, moved, caught, samples } while a finger is down on it
    let timer = null, v = 0, lastT = 0, mode = null;   // mode: 'glide' | 'settle'
    let mine = null;                    // the cursor as this module set it last
    let holdTimer = null;
    function noHold() { if (holdTimer) { never(holdTimer); holdTimer = null; } }

    function geo() { let g = null; try { g = o.where(); } catch (e) { g = null; } return g && isNum(g.rowH) && g.rowH > 0 && isNum(g.count) ? g : null; }
    function cur() { let c = null; try { c = o.cursor(); } catch (e) { c = null; } return c && typeof c === 'object' ? c : { sel: 0, top: 0 }; }
    function skipFn() { let f = null; try { f = o.skip && o.skip(); } catch (e) { f = null; } return typeof f === 'function' ? f : () => false; }
    function draw() { if (o.changed) { try { o.changed(); } catch (e) { /* the app's own */ } } }
    const maxPos = (g) => Math.max(0, g.count - g.vis) * g.rowH;
    const shiftOf = (g, p) => p - Math.floor(p / g.rowH + 1e-6) * g.rowH;

    function halt() { if (timer) { never(timer); timer = null; } mode = null; v = 0; }
    /** the gesture, the glide or the settling is over: no shift drawn any more */
    function end() {
        noHold();
        const had = key != null && shiftOf(geo() || { rowH: 1 }, pos) > 0.01;
        halt();
        key = null; finger = null; mine = null;
        if (had) draw();
    }
    const ours = (g) => !!g && g.key === key;
    /** the cursor moved by anything else (the knob) since this module set it */
    function moved() { const c = cur(); return !mine || c.sel !== mine.sel || c.top !== mine.top; }

    /** the selection for the rows shown from top (shifted by sh): kept when shown, else the nearest row shown */
    function inView(sel, top, sh, g) {
        const skip = skipFn();
        let lo = top + (sh > g.rowH / 2 ? 1 : 0);
        const hi = Math.min(g.count - 1, top + g.vis - 1);
        if (lo > hi) lo = hi;
        const want = clamp(isNum(sel) ? sel : 0, lo, hi);
        if (!skip(want)) return want;
        for (let d = 1; d <= hi - lo; d++) {
            if (want - d >= lo && !skip(want - d)) return want - d;
            if (want + d <= hi && !skip(want + d)) return want + d;
        }
        return want;
    }
    /** the list to p (clamped); false when it is not on the screen any more */
    function place(p) {
        const g = geo();
        if (!ours(g)) { end(); return false; }
        pos = clamp(p, 0, maxPos(g));
        const top = Math.min(Math.floor(pos / g.rowH + 1e-6), Math.max(0, g.count - g.vis));
        const c = cur(), sel = inView(c.sel, top, pos - top * g.rowH, g);
        if (sel !== c.sel || top !== c.top) { try { o.move({ sel: sel, top: top }); } catch (e) { /* the app's own */ } }
        mine = { sel: sel, top: top };
        draw();
        return true;
    }

    function frame() {
        timer = null;
        if (moved()) { end(); return; }
        const g = geo();
        if (!ours(g)) { end(); return; }
        const t = now(), dt = Math.max(1, t - lastT);
        lastT = t;
        if (mode === 'glide') {
            const was = pos;
            place(pos + v * dt);
            if (key == null) return;
            v *= Math.exp(-dt / TAU_MS);
            if (Math.abs(v) < STOP_V || pos === was) mode = 'settle';
        } else {
            const goal = clamp(Math.round(pos / g.rowH) * g.rowH, 0, maxPos(g));
            const next = Math.abs(goal - pos) < 1 ? goal : pos + (goal - pos) * 0.4;
            place(next);
            if (key == null) return;
            if (next === goal) { halt(); key = null; mine = null; draw(); return; }
        }
        timer = later(frame, FRAME_MS);
    }
    function release(t) {
        // the finger's speed over its last WINDOW_MS (0 when it rested before it lifted)
        const s = finger.samples.filter((q) => q.t >= t - WINDOW_MS);
        let fv = 0;
        if (s.length >= 2 && s[s.length - 1].t > s[0].t) fv = (s[s.length - 1].y - s[0].y) / (s[s.length - 1].t - s[0].t);
        finger = null;
        v = clamp(-fv, -MAX_V, MAX_V);
        mode = Math.abs(v) >= MIN_V ? 'glide' : 'settle';
        lastT = t;
        frame();
    }

    function touch(phase, x, y) {
        if (phase === 1) {
            const g = geo();
            const on = !!g && g.count > 0 && x >= g.x && x < g.x + g.w && y >= g.y && y < g.y + g.h;
            if (!on) return false;
            const busy = ours(g) && mode != null && !moved();
            halt();
            if (!busy) { key = g.key; const c = cur(); pos = clamp((isNum(c.top) ? c.top : 0) * g.rowH, 0, maxPos(g)); mine = { sel: c.sel, top: c.top }; }
            finger = { x: x, y: y, pos: pos, moved: false, caught: busy, held: false, samples: [{ t: now(), y: y }] };
            noHold();
            if (o.hold && !busy) {
                const f = finger;
                holdTimer = later(() => {
                    holdTimer = null;
                    if (finger !== f || f.moved) return;
                    let taken = false;
                    try { taken = !!o.hold(f.x, f.y); } catch (e) { taken = false; }
                    if (taken) f.held = true;
                }, HOLD_MS);
            }
            return true;
        }
        if (!finger) return false;
        if (phase !== 2 && phase !== 3) return true;
        const f = finger, t = now();
        f.samples.push({ t: t, y: y });
        if (f.samples.length > 30) f.samples.shift();
        // a hold that was taken: the rest of the touch is its
        if (f.held) { if (phase === 3) end(); return true; }
        if (!f.moved && (Math.abs(y - f.y) >= SLOP || Math.abs(x - f.x) >= SLOP)) { f.moved = true; noHold(); }
        if (phase === 3) noHold();
        if (!ours(geo())) { if (phase === 3) end(); return true; }
        if (f.moved) place(f.pos - (y - f.y));
        if (phase === 3) {
            if (!f.moved && !f.caught) {
                end();
                try { o.tap(f.x, f.y); } catch (e) { /* the app's own */ }
            } else release(t);
        }
        return true;
    }

    function shift() {
        if (key == null) return null;
        const g = geo();
        if (!ours(g)) return null;
        const px = shiftOf(g, pos);
        return px > 0.01 ? { key: key, px: px } : null;
    }

    return { touch: touch, shift: shift, stop: end };
}

/** one ctx.onTouch for several: the first that takes the down (returns true) gets the rest of that gesture */
function firstTaker() {
    const hs = Array.prototype.slice.call(arguments);
    let who = null;
    return function onTouch(phase, x, y) {
        if (phase === 1) {
            who = null;
            for (let i = 0; i < hs.length && !who; i++) { if (hs[i](1, x, y)) who = hs[i]; }
            return !!who;
        }
        if (!who) return false;
        const w = who;
        if (phase === 3) who = null;
        w(phase, x, y);
        return true;
    };
}

module.exports = { createListTouch: createListTouch, firstTaker: firstTaker, SLOP: SLOP, FRAME_MS: FRAME_MS, TAU_MS: TAU_MS, HOLD_MS: HOLD_MS };

'use strict';
/**
 * kitvideo.js - the whole screen for a video's picture where the kit runs the screen (task V2; the owner: "when video
 * is playing the buttons should disappear until touched again").
 *
 * With the Store's renderer (mgu-render/1, full-screen layout) the kit's display (kit/runtime/display.js) puts its
 * header (the app's name, the tabs) and its slim bar over every frame of the app (_compose, _drawChrome), leaves the
 * HMI's back column and status corner see-through and unclaimed (_claimTabs: a touch there is the HMI's, and the
 * renderer then hides the app), and presses tabs, bar buttons and page targets under a finger itself (_touch).
 *
 * Three small hooks on that display object, as kitfocus.js has its two (the kit's files stay as they are). While
 * o.hidden() says the app's last frame was the picture alone:
 *   _drawChrome  draws onto nothing: no header, no bar, no see-through corner in the frame, so the app's frame (the
 *                picture over the renderer's whole surface) is all there is. The kit's own notes of the header (its
 *                tabs' rects, its end) stay current, for the frame in which it is back.
 *   _claimTabs   claims the whole surface, and no tab is under a finger: a touch anywhere comes to the app.
 *   _touch       a finger put down only calls o.wake() (the controls come back); that whole touch, to its lifting,
 *                goes nowhere else: it presses no bar button, opens no tab, runs no target, seeks nothing.
 * Never while one of the kit's sheets is open (the settings, the QR log), nor where the kit does not run the screen.
 *
 *   const kv = hookVideoView(display, { hidden(), wake(), left(screen) });   // null when the display has no such parts
 *   kv.can()       the kit runs the screen now: the picture can have the whole surface (video.js viewBox(place))
 *   kv.clip()      with the controls shown: the surface right of the HMI's back column (o.left(screen) px wide; the
 *                  kit keeps it see-through down to the bar), in the page's units; null when there is none
 *   kv.sheet()     one of the kit's sheets is open
 * Node 8.9.4 syntax.
 */
function hookVideoView(disp, o) {
    if (!disp || typeof disp._drawChrome !== 'function' || typeof disp._claimTabs !== 'function' || typeof disp._touch !== 'function') return null;
    function can() {
        try { return typeof disp.own === 'function' && !!disp.own() && !!disp.place && disp.place.full === true && disp.place.scale > 0; } catch (e) { return false; }
    }
    function hidden() {
        try { return can() && !disp.sheet && !!o.hidden(); } catch (e) { return false; }
    }

    const chrome0 = disp._drawChrome.bind(disp);
    disp._drawChrome = (r) => {
        if (!hidden()) return chrome0(r);
        const nothing = { chrome: r.chrome, xf: () => nothing, append: () => nothing };
        return chrome0(nothing);
    };

    const claim0 = disp._claimTabs.bind(disp);
    disp._claimTabs = (rects, r) => {
        if (!hidden() || !disp.gpu) return claim0(rects, r);
        const pl = disp.place;
        disp.tabs = [];
        disp.gpu.claim([{ x: -pl.ox / pl.scale, y: -pl.oy / pl.scale, w: pl.w / pl.scale, h: pl.h / pl.scale }]);
        return undefined;
    };

    const touch0 = disp._touch.bind(disp);
    let swallowing = false;
    disp._touch = (phase, x, y) => {
        if (phase === 1) {
            swallowing = hidden();
            if (swallowing) { try { o.wake(); } catch (e) { /* the app's matter */ } }
        }
        if (!swallowing) return touch0(phase, x, y);
        if (phase === 3) swallowing = false;
        return undefined;
    };

    function clip() {
        if (!can()) return null;
        let left = 0;
        try { left = typeof o.left === 'function' ? Number(o.left(disp.gpu && disp.gpu.screen)) || 0 : 0; } catch (e) { left = 0; }
        const pl = disp.place, x0 = (left - (pl.x || 0) - pl.ox) / pl.scale, x1 = (pl.w - pl.ox) / pl.scale;
        if (!(left > 0) || !(x1 > x0)) return null;
        return { x: x0, y: -pl.oy / pl.scale, w: x1 - x0, h: pl.h / pl.scale };
    }

    return { can: can, clip: clip, sheet: () => !!disp.sheet };
}

module.exports = { hookVideoView: hookVideoView };

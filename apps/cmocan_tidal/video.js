'use strict';
/**
 * video.js - a music video's picture on now playing (contract 4, docs/PROTOCOL.md): status.player.video names the
 * frame file the service's video player writes (/dev/shm/mgu-video-cmocan-tidal, mgu-render's "Video"); mgu-render
 * draws its newest frame where the app's frame has op 19 (kit/runtime/renderd.js videoOp). Pure (no I/O).
 *
 * (status.player.video is cleaned by model.js cleanVideo: { file, width, height } or null)
 *   fit(w, h, box)            the picture's rect inside box { x, y, w, h }: aspect kept, centred (the bars around it)
 *   rect(w, h, box, mode)     the picture's rect for a scale mode (V2), aspect kept and centred in every one:
 *                             'fit'  Best fit: all of the picture inside the box, bars beside it (fit());
 *                             'fill' the box filled, the overflow outside it (16:9 on 1920 x 720: a third of the height);
 *                             'zoom' the scale half way between those two.
 *                             A rect larger than the box is cut by the renderer at its surface's edges (mgu-render does
 *                             that for op 19: tests/render_video.test.js), so the app only names the rect
 *   MODES, MODE_LABELS        the modes in the order the overlay's button steps through them, and their names
 *   mode(v) / nextMode(v)     v as a mode ('fit' for anything else) / the one after it
 *   viewBox(place)            the renderer's whole surface in the page's units, from the kit's placement
 *                             { w, h, scale, ox, oy } (screen px = unit * scale + (ox, oy)); without one: the page
 *   decide({ video, renderer, parkedOnly, moving })   { show, note }: show the picture, or the cover view with note
 *                             (null: no line). renderer: 'video' (mgu-render/1 that shows video), 'old' (mgu-render/1
 *                             without video), 'none' (the software path)
 *   OVERLAY_MS                how long the controls stay over the picture after a touch or a controller step
 *   createControls(now)       when the controls show over a playing video's picture (V2: everything but the picture
 *                             goes after OVERLAY_MS):
 *       update({ picture, playing, seeking }) -> shown   for each frame drawn. They show while there is no picture,
 *                             while it does not play (paused, loading, an error) or a seek is under way, and
 *                             OVERLAY_MS after any of that ended or after the last input
 *       input() -> swallowed  a touch or a controller step came: the controls show (again) for OVERLAY_MS; true when
 *                             the last frame had none: that input only brings them back and presses nothing
 *       wake()                show them for OVERLAY_MS (no input)
 *       shown() / until()     as the last frame was drawn / when they go
 *
 * Where the picture shows is the app's matter (the owner, 2026-11-28): the setting "Picture only while parked" hides
 * it while the car moves, the sound plays on. It is on by default (P0, the owner 2026-11-28: "by default ... not
 * playing video while driving ticked on"); unticked, and that choice is kept, the picture shows while driving too.
 * Node 8.9.4 syntax.
 */
const OVERLAY_MS = 4000;
const NOTES = {
    none: 'Video picture needs the GPU renderer',
    old: 'Video picture needs a newer mgu-render',
    parked: 'The picture shows while the car is parked',
};

function fit(w, h, box) { return rect(w, h, box, 'fit'); }

const MODES = ['fit', 'fill', 'zoom'];
const MODE_LABELS = { fit: 'Best fit', fill: 'Fill', zoom: 'Zoom' };
const mode = (v) => (MODES.indexOf(v) >= 0 ? v : 'fit');
const nextMode = (v) => MODES[(MODES.indexOf(mode(v)) + 1) % MODES.length];

function rect(w, h, box, m) {
    const kFit = Math.min(box.w / w, box.h / h), kFill = Math.max(box.w / w, box.h / h);
    const md = mode(m), k = md === 'fill' ? kFill : md === 'zoom' ? (kFit + kFill) / 2 : kFit;
    const rw = w * k, rh = h * k;
    return { x: box.x + (box.w - rw) / 2, y: box.y + (box.h - rh) / 2, w: rw, h: rh };
}

const PAGE = { w: 1600, h: 520 };
function viewBox(pl) {
    const ok = (v) => typeof v === 'number' && isFinite(v);
    if (!pl || typeof pl !== 'object' || !(ok(pl.w) && pl.w > 0 && ok(pl.h) && pl.h > 0 && ok(pl.scale) && pl.scale > 0 && ok(pl.ox) && ok(pl.oy))) return { x: 0, y: 0, w: PAGE.w, h: PAGE.h };
    return { x: -pl.ox / pl.scale, y: -pl.oy / pl.scale, w: pl.w / pl.scale, h: pl.h / pl.scale };
}

function decide(o) {
    if (!o || !o.video) return { show: false, note: null };
    if (o.parkedOnly && o.moving) return { show: false, note: NOTES.parked };
    if (o.renderer !== 'video') return { show: false, note: o.renderer === 'old' ? NOTES.old : NOTES.none };
    return { show: true, note: null };
}

function createControls(now) {
    let until = null, shown = true;         // (until null: nothing drawn yet, the first frame has them)
    return {
        update(o) {
            const held = !o || !o.picture || !o.playing || !!o.seeking;
            if (held || until === null) until = now() + OVERLAY_MS;
            shown = held || now() < until;
            return shown;
        },
        input() { const swallowed = !shown; until = now() + OVERLAY_MS; return swallowed; },
        wake() { until = now() + OVERLAY_MS; },
        shown: () => shown,
        until: () => until,
    };
}

module.exports = { fit: fit, rect: rect, MODES: MODES, MODE_LABELS: MODE_LABELS, mode: mode, nextMode: nextMode, viewBox: viewBox, decide: decide, NOTES: NOTES,
    OVERLAY_MS: OVERLAY_MS, createControls: createControls };

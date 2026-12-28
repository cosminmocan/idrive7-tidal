'use strict';
/**
 * widget.js - the home screen's widget (app.json "startWidget", kit/runtime/mgu.js Widget): what plays. A tap opens the
 * app (the HMI and the kit do that). The big widget is a picture: the cover, the title, the artist, the progress bar;
 * the small one has the layout's own text lines and progress bar.
 *
 *   createWidget({ widget, spec, Canvas, player(), where(), request, decode, stopped(), log, now })
 *       widget: ctx.widget (null, or without placed widgets: nothing is done); spec: app.json startWidget;
 *       player(): status.player; where(): { pos, dur } (progress.js at()); request('cover', { coverId }) and
 *       decode(jpeg): as covers.js takes them
 *       -> { draw(inst) }                   what the kit's loop calls once a second for every placed widget: the
 *                                           picture when it changed (or REFRESH_MS passed), else null
 *   forApp(ctx, kit, { request, player, where, stopped })    the same for tidal.js
 *   infoOf(player, at)      { title, artist, coverId, note, fill } note: 'Paused' or '', fill: 0..1 or null (no duration)
 *   render(info, cover, Canvas, spec)       the big widget's picture
 *   cells(info, small)      the small widget's cells: { name: [value, type] } (a big one: empty, so nothing is over it)
 *
 * Every picture goes to the HMI as a PNG, so it is sent only when something on it changed: the bar moves in STEPS steps,
 * no times are written. The HMI scales the picture and crops its edges: everything stays inside spec.safe.
 * The cells are sent when they changed, and all again after the widget was placed, resized or shown again.
 * Whether BMW's HMI shows it as meant is for the car to say. Node 8.9.4 syntax.
 */
const { createCovers } = require('./covers');
const { fit } = require('./text');
const I = require('./i18n');

const STEPS = 60;
const REFRESH_MS = 60000;
const ON = ['loading', 'playing', 'buffering', 'paused'];
const BG = [10, 12, 16, 255], TEXT = [255, 255, 255, 255], SOFT = [255, 255, 255, 190], NO_COVER = [44, 50, 58, 255], GROOVE = [255, 255, 255, 60];
const COVER = 96;
const isNum = (v) => typeof v === 'number' && isFinite(v);

function infoOf(p, at) {
    const t = p && typeof p === 'object' ? p.track : null;
    if (!t || typeof t !== 'object' || ON.indexOf(p.state) < 0) return null;
    const known = at && isNum(at.pos) && isNum(at.dur) && at.dur > 0;
    return {
        title: typeof t.title === 'string' ? t.title : '',
        artist: Array.isArray(t.artists) ? t.artists.filter((a) => typeof a === 'string').join(', ') : '',
        coverId: typeof t.coverId === 'string' && t.coverId ? t.coverId : null,
        note: p.state === 'paused' ? 'Paused' : '',
        fill: known ? Math.round(Math.max(0, Math.min(1, at.pos / at.dur)) * STEPS) / STEPS : null,
    };
}

function render(info, cover, Canvas, spec) {
    const size = spec.size || [384, 256], safe = spec.safe || [0.09, 0.17];
    const cv = new Canvas(size[0], size[1]).clear(BG);
    const x = Math.ceil(cv.w * safe[0]), y = Math.ceil(cv.h * safe[1]), w = cv.w - 2 * x, bottom = cv.h - y;
    const line = (s, tx, ty, px, c, room) => { const f = s ? fit(cv, s, px, room, 'label') : ''; if (f) cv.text(f, tx, ty, px, c, { literal: true }); };
    if (cover) cv.drawImage(cover.d, cover.w, cover.h, x, y, COVER, COVER);
    else cv.roundRect(x, y, COVER, COVER, 8, NO_COVER);
    const tx = x + COVER + 14, tw = w - COVER - 14;
    cv.text('TIDAL', tx, y + 18, 18, SOFT, { font: 'bold', literal: true });
    if (!info) { line(I.t('Nothing is playing'), x, bottom - 14, 26, SOFT, w); return cv; }
    line(info.note ? I.t(info.note) : '', tx, y + 52, 22, SOFT, tw);
    line(info.artist, tx, y + COVER - 6, 22, SOFT, tw);
    line(info.title, x, y + COVER + 36, 30, TEXT, w);
    if (info.fill !== null) {
        cv.fillRect(x, bottom - 8, w, 6, GROOVE);
        if (info.fill > 0) cv.fillRect(x, bottom - 8, Math.round(w * info.fill), 6, TEXT);
    }
    return cv;
}

function cells(info, small) {
    const on = small && !!info, bar = on && info.fill !== null;
    return {
        Title: [on ? info.title : small ? 'TIDAL' : '', 'Text'],
        TextRecordings: [on ? info.artist : small ? I.t('Nothing is playing') : '', 'Text'],
        TextCam: [on && info.note ? I.t(info.note) : '', 'Text'],
        ProgressbarVisible: [bar, 'Bool'],
        Progress: [bar ? Math.round(info.fill * 100) / 100 : 0, 'Float'],
    };
}

function createWidget(o) {
    const wg = o.widget, now = o.now || Date.now, spec = o.spec || {};
    if (!wg || !o.Canvas || typeof wg.loop !== 'function') return { draw: () => null };
    const sent = {}, drawn = {}, pixels = {};
    const covers = createCovers({ request: o.request, decode: o.decode, size: COVER, slots: 2, baseId: 1, log: { info() {}, warn() {} },
        setImage: (id, w, h, d) => { pixels[id] = { w: w, h: h, d: d }; } });
    const coverOf = (id) => { const c = id ? covers.get(id) : null; return c && pixels[c.id] ? pixels[c.id] : null; };

    function sendCells(inst, info) {
        const c = cells(info, !inst.big), was = sent[inst.spawnId] || (sent[inst.spawnId] = {});
        Object.keys(c).forEach((k) => {
            if (was[k] === c[k][0]) return;
            was[k] = c[k][0];
            wg.set(inst.spawnId, k, c[k][0], c[k][1]);
        });
    }
    function draw(inst) {
        if (o.stopped && o.stopped()) return null;
        const info = infoOf(o.player(), o.where());
        sendCells(inst, info);
        if (!inst.big) return null;
        const cover = info ? coverOf(info.coverId) : null, was = drawn[inst.spawnId];
        const key = JSON.stringify([info, !!cover, I.language()]);
        if (was && was.key === key && now() - was.at < REFRESH_MS) return null;
        drawn[inst.spawnId] = { key: key, at: now() };
        return render(info, cover, o.Canvas, spec);
    }
    // placed, resized, shown again, gone: everything is sent again
    if (wg.onChange) wg.onChange(() => [sent, drawn].forEach((m) => Object.keys(m).forEach((k) => { delete m[k]; })));
    wg.loop(1, draw);
    return { draw: draw };
}

function forApp(ctx, kit, x) {
    return createWidget({ widget: ctx.widget, spec: ctx.spec && ctx.spec.startWidget, Canvas: kit.Canvas, decode: kit.decodeJpeg, log: ctx.log,
        request: x.request, player: x.player, where: x.where, stopped: x.stopped });
}

module.exports = { createWidget: createWidget, forApp: forApp, infoOf: infoOf, render: render, cells: cells, COVER: COVER, REFRESH_MS: REFRESH_MS };

'use strict';
/**
 * screens.js - draws the app's screens from the model's state (model.js), as the approved pictures of task U1
 * (docs/ui-mock/a-*.png, docs/ui-redesign.md section 3). No kit require: the canvas and the colour theme come in,
 * so the same code draws on the car (the kit's recorder), in the preview and in the tests.
 *
 *   const info = draw(cv, theme, state, ui)
 *     ui:   { now, act(a), cover(id), thumb(id), position, duration, seeking, volume, toastUntil, video, videoNote }
 *           act: called by the canvas's touch targets (cv.target); cover / thumb: a decoded cover for now playing
 *           (400 px) / a list row (small), or null; position, duration: the progress line's (seconds); seeking: the
 *           position is a target the user is choosing (seek.js); volume: the car's volume popup; toastUntil: a
 *           message shows until then; video: a music video's picture on now playing, { w, h, mode, view, clip, overlay,
 *           draw(cv, x, y, w, h) } (tidal.js: the GPU renderer draws its frames there, op 19): drawn in its scale
 *           mode's rect ('fit', 'fill', 'zoom': video.js) in view (a box in the page's units; none: the page), the
 *           title, the scale button and the seek bar over it while overlay (drawVideo); videoNote: without the
 *           picture, a line on now playing's cover view saying why; listShift: { key, px } a finger holds that list
 *           px further down than its top row (listtouch.js); queueShift: the same for the queue view's rows (F3)
 *     info: { hits: [{ x, y, w, h, key, act, row, bar }], qr, cover, barFocus, focus, video, list, npView }  (video: the picture's rect;
 *           npView: now playing's open view (Q5), { view, box } (box: where it draws, above the button row);
 *           list: the rows' place, { key, x, y, w, h, rowH, vis, count, top, shift }, or null; queueList: the same
 *           for the queue view's rows, queueview.js; rowMenu: a row's or a caption button's menu's plate, rowmenu.js;
 *           caption: where the caption's buttons are, captionbar.js)
 *           focus: where the one highlight was drawn on the page, { key, x, y, w, h } (key: the target's, 'row:3',
 *           'choice:0', 'progress', 'np-scale', 'cap:shuffle' (captionbar.js); on the search page 'key:19', 'kind:1'), or null when the controller is on the bar or the tabs (the kit draws it
 *           there); barFocus: the controller is on now playing's progress line
 *   defaultAct(state, info)      what a press on the page's focused choice does
 *   palette(theme)               the colours drawn, all from the theme: text, dim, focus (theme.sel), plate, warn, off
 *
 * Layout in the app's 1600 x 520 units (the kit scales them onto the screen): margins 40, the caption line at y 72,
 * rows of 70 from y 92 (six), track rows of two lines with a 52 px cover; the search page: searchview.js. The theme's focus colour marks only where
 * the controller is. Every text from the service goes through text.js (the kit's fonts). Node 8.9.4 syntax.
 */
const QR = require('./qr');
const V = require('./video');
const T = require('./text');
const I = require('./i18n');
const L = require('./listview');
const NP = require('./nowplaying');
const M = require('./model');
const P = require('./pages');
const SV = require('./searchview');
const NPB = require('./npbuttons');
// now playing's views (Q5): each draws in the box over the button row (F5: lyrics, F3: the queue)
const NP_VIEWS = { lyrics: require('./lyricsview'), queue: require('./queueview') };
const RM = require('./rowmenu');
const CB = require('./captionbar');

const W = 1600, H = 520;
const LAY = { x: 40, w: 1500, capY: 72, y0: L.Y0, rowH: L.ROW_H };
const DOT = '  ·  ';

/* ---------- colours: all from the theme ---------- */
function alpha(c, a) {
    let h = String(c || '#ffffff');
    if (/^#[0-9a-f]{3}$/i.test(h)) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
    h = h.slice(0, 7);
    const v = Math.max(0, Math.min(255, Math.round(a * 255)));
    return h + (v < 16 ? '0' : '') + v.toString(16);
}
function palette(t) {
    const focus = t.sel || t.accent;
    return {
        bg: t.bg, text: t.text, dim: t.dim, focus: focus, plate: alpha(focus, 0.26), warn: t.warn || t.text,
        off: alpha(t.text, 0.36), offDim: alpha(t.dim, 0.5), hair: alpha(t.text, 0.07), line: alpha(t.text, 0.14),
        tile: alpha(t.text, 0.08), note: alpha(t.text, 0.25), track: alpha(t.text, 0.16), knob: alpha(t.text, 0.6), soft: alpha(t.text, 0.85),
    };
}

/* ---------- pieces ---------- */
function str(v) { return v == null ? '' : String(v); }
/** text, cut to o.w with '...'; returns its width */
function txt(c, s, x, y, size, color, o) {
    const opts = { literal: true, font: (o && o.font) || 'label', align: (o && o.align) || 'left' };
    if (o && o.spacing) opts.spacing = o.spacing;
    const v = o && o.w ? T.fit(c.cv, s, size, o.w, opts.font) : T.clean(s);
    c.cv.text(v, x, y, size, color, opts);
    return c.cv.textWidth(v, size, opts);
}
function target(c, hit, r) {
    c.info.hits.push(hit);
    if (typeof c.cv.target === 'function' && c.ui.act && hit.act) c.cv.target(hit.x, hit.y, hit.w, hit.h, () => c.ui.act(hit.act), hit.key, r == null ? 10 : r);
    return hit;
}
/** the one highlight: the plate filled with the focus colour, lighter, and its edge in the full colour */
function focusPlate(c, key, x, y, w, h, r) {
    c.cv.roundRect(x, y, w, h, r, c.p.plate);
    c.cv.strokeRoundRect(x, y, w, h, r, 2.5, c.p.focus);
    c.info.focus = { key: key, x: x, y: y, w: w, h: h };
}
const onPage = (c) => P.area(c.s) === 'page';
function messageOn(c) { const u = c.ui; return !!c.s.message && (!u.toastUntil || !u.now || u.now < u.toastUntil); }

/* ---------- icons: lines and circles of our own ---------- */
const ICON = {
    heart(cv, x, y, s, c) {
        const k = s / 24, pts = [];
        for (let i = 0; i <= 40; i++) {
            const a = Math.PI * 2 * i / 40;
            pts.push([x + 0.7 * k * 16 * Math.pow(Math.sin(a), 3), y - 0.7 * k * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) - k]);
        }
        cv.stroke(pts, 2.4, c);
    },
    disc(cv, x, y, s, c) { cv.arc(x, y, s * 0.46, s * 0.46 + 2.4, 0, 360, c); cv.arc(x, y, s * 0.12, s * 0.12 + 2.4, 0, 360, c); },
    list(cv, x, y, s, c) { [-0.3, 0, 0.3].forEach((d) => { cv.circle(x - s * 0.42, y + s * d, 2.2, c); cv.line(x - s * 0.22, y + s * d, x + s * 0.46, y + s * d, 2.4, c); }); },
    mix(cv, x, y, s, c) { [[-0.42, 0.18], [-0.21, 0.36], [0, 0.46], [0.21, 0.28], [0.42, 0.14]].forEach((b) => cv.line(x + s * b[0], y - s * b[1], x + s * b[0], y + s * b[1], 2.6, c)); },
    search(cv, x, y, s, c) { cv.arc(x - s * 0.1, y - s * 0.1, s * 0.3, s * 0.3 + 2.6, 0, 360, c); cv.line(x + s * 0.16, y + s * 0.16, x + s * 0.46, y + s * 0.46, 3, c); },
    /** the playing track's mark: three bars of different heights */
    playing(cv, x, y, s, c) { [[-0.3, 0.28], [0, 0.46], [0.3, 0.16]].forEach((b) => cv.line(x + s * b[0], y + s * 0.44, x + s * b[0], y + s * 0.44 - s * b[1] * 2, 3.4, c)); },
    chevron(cv, x, y, s, c) { cv.stroke([[x - s * 0.18, y - s * 0.34], [x + s * 0.16, y], [x - s * 0.18, y + s * 0.34]], 2.4, c); },
    warn(cv, x, y, s, c) { cv.stroke([[x, y - s * 0.46], [x + s * 0.5, y + s * 0.4], [x - s * 0.5, y + s * 0.4], [x, y - s * 0.46]], 3, c); cv.line(x, y - s * 0.14, x, y + s * 0.12, 3.2, c); cv.circle(x, y + s * 0.26, 2.2, c); },
    back(cv, x, y, s, c) { cv.stroke([[x + s * 0.1, y - s * 0.3], [x - s * 0.2, y], [x + s * 0.1, y + s * 0.3]], 2.6, c); cv.line(x - s * 0.2, y, x + s * 0.44, y, 2.6, c); },
    /** something is done: the tick of the kit's fonts */
    tick(cv, x, y, s, c) { cv.text('✓', x, y + s * 0.5, s * 1.4, c, { literal: true, font: 'label', align: 'center' }); },
    /** a music video's mark: a frame with a play triangle in it */
    film(cv, x, y, s, c) {
        cv.strokeRoundRect(x - s * 0.5, y - s * 0.36, s, s * 0.72, s * 0.12, 2.2, c);
        cv.quad([[x - s * 0.12, y - s * 0.18], [x + s * 0.2, y], [x + s * 0.2, y], [x - s * 0.12, y + s * 0.18]], c);
    },
    folder(cv, x, y, s, c) {
        cv.stroke([[x - s * 0.46, y + s * 0.36], [x - s * 0.46, y - s * 0.34], [x - s * 0.14, y - s * 0.34], [x - s * 0.02, y - s * 0.2], [x + s * 0.46, y - s * 0.2], [x + s * 0.46, y + s * 0.36], [x - s * 0.46, y + s * 0.36]], 2.4, c);
    },
    /** an artist: a head over shoulders */
    person(cv, x, y, s, c) {
        cv.arc(x, y - s * 0.2, s * 0.2, s * 0.2 + 2.4, 0, 360, c);
        const pts = [];
        for (let i = 0; i <= 16; i++) { const a = Math.PI * i / 16; pts.push([x - Math.cos(a) * s * 0.42, y + s * 0.46 - Math.sin(a) * s * 0.32]); }
        cv.stroke(pts, 2.4, c);
    },
    play(cv, x, y, s, c) { cv.quad([[x - s * 0.28, y - s * 0.4], [x + s * 0.42, y], [x + s * 0.42, y], [x - s * 0.28, y + s * 0.4]], c); },
    /* now playing's button row (Q5, npbuttons.js) */
    heartFilled(cv, x, y, s, c) {
        const k = s / 24, pts = [];
        for (let i = 0; i < 40; i++) {
            const a = Math.PI * 2 * i / 40;
            pts.push([x + 0.7 * k * 16 * Math.pow(Math.sin(a), 3), y - 0.7 * k * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) - k]);
        }
        cv.fill(pts, c);
        ICON.heart(cv, x, y, s, c);
    },
    shuffle(cv, x, y, s, c) {
        const P = (px, py) => [x + s * px, y + s * py];
        cv.stroke([P(-0.48, -0.26), P(-0.2, -0.26), P(0.16, 0.26), P(0.36, 0.26)], 2.6, c);
        cv.stroke([P(-0.48, 0.26), P(-0.2, 0.26), P(0.16, -0.26), P(0.36, -0.26)], 2.6, c);
        [-0.26, 0.26].forEach((d) => cv.quad([P(0.32, d - 0.13), P(0.5, d), P(0.5, d), P(0.32, d + 0.13)], c));
    },
    /** repeat: two arrows chasing each other round a loop (repeatOne: a 1 in it) */
    repeat(cv, x, y, s, c) {
        const P = (px, py) => [x + s * px, y + s * py];
        cv.stroke([P(-0.46, 0.08), P(-0.46, -0.12), P(-0.34, -0.26), P(0.3, -0.26)], 2.6, c);
        cv.quad([P(0.26, -0.4), P(0.48, -0.26), P(0.48, -0.26), P(0.26, -0.12)], c);
        cv.stroke([P(0.46, -0.08), P(0.46, 0.12), P(0.34, 0.26), P(-0.3, 0.26)], 2.6, c);
        cv.quad([P(-0.26, 0.4), P(-0.48, 0.26), P(-0.48, 0.26), P(-0.26, 0.12)], c);
    },
    repeatOne(cv, x, y, s, c) {
        ICON.repeat(cv, x, y, s, c);
        cv.text('1', x, y + s * 0.17, s * 0.48, c, { literal: true, font: 'bold', align: 'center' });
    },
    /** sorted: lines getting shorter */
    sort(cv, x, y, s, c) { [[-0.3, 0.44], [0, 0.18], [0.3, -0.08]].forEach((l) => cv.line(x - s * 0.44, y + s * l[0], x + s * l[1], y + s * l[0], 2.8, c)); },
    /** moods and genres: four tiles */
    grid(cv, x, y, s, c) { [[-0.42, -0.42], [0.06, -0.42], [-0.42, 0.06], [0.06, 0.06]].forEach((t) => cv.strokeRoundRect(x + s * t[0], y + s * t[1], s * 0.36, s * 0.36, s * 0.08, 2.4, c)); },
    /** kept in the car: an arrow down to a line */
    saved(cv, x, y, s, c) { cv.line(x, y - s * 0.42, x, y + s * 0.16, 2.6, c); cv.stroke([[x - s * 0.24, y - s * 0.08], [x, y + s * 0.18], [x + s * 0.24, y - s * 0.08]], 2.6, c); cv.line(x - s * 0.38, y + s * 0.42, x + s * 0.38, y + s * 0.42, 2.6, c); },
    check(cv, x, y, s, c) { cv.stroke([[x - s * 0.36, y + s * 0.02], [x - s * 0.1, y + s * 0.28], [x + s * 0.4, y - s * 0.28]], 3, c); },
    more(cv, x, y, s, c) { [-0.32, 0, 0.32].forEach((d) => cv.circle(x + s * d, y, 2.8, c)); },
    radio(cv, x, y, s, c) {
        cv.circle(x, y, s * 0.1, c);
        cv.arc(x, y, s * 0.26, s * 0.26 + 2.6, 50, 130, c); cv.arc(x, y, s * 0.26, s * 0.26 + 2.6, 230, 310, c);
        cv.arc(x, y, s * 0.46, s * 0.46 + 2.6, 50, 130, c); cv.arc(x, y, s * 0.46, s * 0.46 + 2.6, 230, 310, c);
    },
    /** lyrics: a speech bubble with lines of words in it */
    lyrics(cv, x, y, s, c) {
        cv.strokeRoundRect(x - s * 0.46, y - s * 0.38, s * 0.92, s * 0.64, s * 0.14, 2.4, c);
        cv.quad([[x - s * 0.26, y + s * 0.24], [x - s * 0.04, y + s * 0.24], [x - s * 0.04, y + s * 0.24], [x - s * 0.3, y + s * 0.46]], c);
        cv.line(x - s * 0.28, y - s * 0.16, x + s * 0.28, y - s * 0.16, 2.4, c);
        cv.line(x - s * 0.28, y + s * 0.02, x + s * 0.12, y + s * 0.02, 2.4, c);
    },
    /** the queue: what comes next, a play mark before the lines */
    queue(cv, x, y, s, c) {
        cv.quad([[x - s * 0.48, y - s * 0.4], [x - s * 0.22, y - s * 0.26], [x - s * 0.22, y - s * 0.26], [x - s * 0.48, y - s * 0.12]], c);
        cv.line(x - s * 0.08, y - s * 0.26, x + s * 0.48, y - s * 0.26, 2.6, c);
        cv.line(x - s * 0.48, y + s * 0.04, x + s * 0.48, y + s * 0.04, 2.6, c);
        cv.line(x - s * 0.48, y + s * 0.32, x + s * 0.48, y + s * 0.32, 2.6, c);
    },
    /** the queue's end: the play mark before the last line */
    queueLast(cv, x, y, s, c) {
        cv.line(x - s * 0.48, y - s * 0.32, x + s * 0.48, y - s * 0.32, 2.6, c);
        cv.line(x - s * 0.48, y - s * 0.04, x + s * 0.48, y - s * 0.04, 2.6, c);
        cv.quad([[x - s * 0.48, y + s * 0.12], [x - s * 0.22, y + s * 0.26], [x - s * 0.22, y + s * 0.26], [x - s * 0.48, y + s * 0.4]], c);
        cv.line(x - s * 0.08, y + s * 0.26, x + s * 0.48, y + s * 0.26, 2.6, c);
    },
    space(cv, x, y, s, c) { cv.stroke([[x - s * 0.4, y - s * 0.02], [x - s * 0.4, y + s * 0.22], [x + s * 0.4, y + s * 0.22], [x + s * 0.4, y - s * 0.02]], 2.4, c); },
    none() {},
};

/** the pieces the parts drawn elsewhere use (captionbar.js, rowmenu.js) */
const PIECES = { txt: txt, target: target, focusPlate: focusPlate, icons: ICON, alpha: alpha, area: P.area };

/** a square for a missing cover: a dim tile with a note on it */
function placeholder(c, x, y, size) {
    const cv = c.cv, k = size / 100, col = c.p.note;
    cv.roundRect(x, y, size, size, Math.max(3, size * 0.06), c.p.tile);
    cv.circle(x + 40 * k, y + 68 * k, 9 * k, col);
    cv.circle(x + 66 * k, y + 62 * k, 9 * k, col);
    cv.fillRect(x + 46 * k, y + 28 * k, 3.5 * k, 40 * k, col);
    cv.fillRect(x + 72 * k, y + 22 * k, 3.5 * k, 40 * k, col);
    cv.quad([[x + 46 * k, y + 28 * k], [x + 75.5 * k, y + 22 * k], [x + 75.5 * k, y + 30 * k], [x + 46 * k, y + 36 * k]], col);
}
function cover(c, coverId, x, y, size, small) {
    const get = small ? c.ui.thumb : c.ui.cover;
    const img = coverId && typeof get === 'function' ? get(coverId) : null;
    if (img && typeof c.cv.image === 'function') { c.cv.image(img.id, x, y, size, size); return 'image'; }
    placeholder(c, x, y, size);
    return 'placeholder';
}

/** a note's sign, and the colour of its text: a tick for what is done (model.js noteDone), else the warning */
function noteSign(c, x, y, s) {
    const done = !!c.s.noteDone, col = done ? c.p.text : c.p.warn;
    ICON[done ? 'tick' : 'warn'](c.cv, x, y, s, col);
    return col;
}
/** the caption line: the list's name (or a message, noteSign) and, on the right, where one is; buttons: with
 *  the list's buttons at its right end (captionbar.js) */
function caption(c, left, right, buttons) {
    const x = LAY.x, y = LAY.capY, bw = buttons ? CB.draw(c, PIECES, LAY) : 0;
    if (messageOn(c)) {
        txt(c, I.t(c.s.message), x + 48, y, 24, noteSign(c, x + 22, y - 9, 26), { w: (right ? 1100 : 1400) - bw });
    } else if (left) txt(c, left, x + 8, y, 24, c.p.dim, { w: (right ? 1000 : 1400) - bw });
    if (right) txt(c, right, x + LAY.w - 8 - bw, y, 22, c.p.dim, { align: 'right' });
    c.cv.fillRect(x, LAY.y0 - 6, LAY.w, 1, c.p.line);
}
function scrollBar(c, first, vis, total, y0, h) {
    if (total <= vis) return;
    const x = LAY.x + LAY.w + 16, kh = Math.max(28, h * vis / total);
    c.cv.roundRect(x, y0, 5, h, 2.5, c.p.track);
    c.cv.roundRect(x, y0 + (h - kh) * first / Math.max(1, total - vis), 5, kh, 2.5, c.p.knob);
}

/** a row of My music: icon, words, the value on the right, the arrow of a row that opens something; literal: words of TIDAL's */
function menuRow(c, y, row, focused, literal) {
    const cv = c.cv, x = LAY.x, mid = y + LAY.rowH / 2;
    (ICON[row.icon] || ICON.none)(cv, x + 46, mid, 30, c.p.text);
    txt(c, literal ? row.label : I.t(row.label), x + 92, mid + 11, 30, c.p.text, { w: literal ? LAY.w - 440 : 700 });
    if (row.right) txt(c, row.right, x + LAY.w - 56, mid + 8, 23, c.p.dim, { align: 'right', w: 620 });
    ICON.chevron(cv, x + LAY.w - 28, mid, 24, focused ? c.p.text : c.p.dim);
}
/** the favourites' row over the playlists of "Save to...": the heart in a cover's place */
function favoriteRow(c, y, row) {
    ICON[row.icon](c.cv, LAY.x + 94, y + LAY.rowH / 2, 30, c.p.text);
    txt(c, row.label, LAY.x + 140, y + 44, 27, c.p.text, { w: LAY.w - 180 });
}
/** a row of two lines: the number (or the playing mark), a cover, the title over its second line, the right column */
function mediaRow(c, y, row) {
    const x = LAY.x, mid = y + LAY.rowH / 2, off = !!row.off;
    const c1 = off ? c.p.off : c.p.text, c2 = off ? c.p.offDim : c.p.dim;
    if (row.kind === 'tracks' || row.kind === 'search') {
        if (row.playing) ICON.playing(c.cv, x + 34, mid - 4, 22, c.p.text);
        else txt(c, String(row.index + 1), x + 50, mid + 8, 22, c2, { align: 'right' });
    }
    cover(c, row.coverId, x + 68, y + 9, 52, true);
    if (off) c.cv.fillRect(x + 68, y + 9, 52, 52, alpha(c.p.bg, 0.6));
    const timeW = row.right ? c.cv.textWidth(T.clean(row.right), 22, { literal: true }) : 0;
    const tx = x + 140, rightW = (row.right ? timeW + 40 : 20) + (row.video || row.saved ? 40 : 0);
    const w = x + LAY.w - 24 - rightW - tx;
    txt(c, row.label, tx, y + 31, 27, c1, { w: w });
    if (row.sub) txt(c, row.sub, tx, y + 57, 20, c2, { w: w });
    if (row.right) txt(c, row.right, x + LAY.w - 24, mid + 8, 22, c2, { align: 'right' });
    if (row.video) ICON.film(c.cv, x + LAY.w - 24 - timeW - (row.right ? 34 : 14), mid, 26, c2);
    else if (row.saved) ICON.saved(c.cv, x + LAY.w - 24 - timeW - (row.right ? 34 : 14), mid, 22, c2);
}
/** the list shown: 'LIBRARY' or its frame's key (a finger's shift, ui.listShift, is for one list: listtouch.js) */
function listKey(s) { if (s.screen === 'LIBRARY') return 'LIBRARY'; const f = M.top(s); return f ? f.key : null; }
/**
 * the rows on screen (only those: a list of 500 draws six), the highlight on the selected one, a scroll bar. While a
 * finger moves the list (ui.listShift: { key, px }) the rows are drawn px higher and the one under them shows too,
 * all clipped to the rows' place; info.list says where the list is (listtouch.js takes the finger there)
 */
function drawRows(c, rows, cur, y0, vis, focusOn) {
    const r = L.range(cur, rows.length, vis), rh = LAY.rowH, h = vis * rh, key = listKey(c.s), sh = c.ui.listShift;
    const px = sh && sh.key === key && r.last < rows.length && sh.px > 0 ? Math.min(rh - 1, sh.px) : 0;
    const clip = px > 0 && typeof c.cv.clip === 'function';
    if (clip) c.cv.clip(0, y0, W, h);
    for (let i = r.first; i < r.last + (px > 0 ? 1 : 0); i++) {
        const row = rows[i], y = y0 + (i - r.first) * rh - px, focused = focusOn && i === cur.sel;
        if (focused) focusPlate(c, 'row:' + i, LAY.x, y + 3, LAY.w, rh - 6, 10);
        else c.cv.fillRect(LAY.x + 8, y + rh - 1, LAY.w - 16, 1, c.p.hair);
        if (row.kind === 'menu') menuRow(c, y, row, focused);
        else if (row.kind === 'pages' || row.kind === 'folders') menuRow(c, y, row, focused, true);
        else if (row.kind === 'favorite') favoriteRow(c, y, row);
        else mediaRow(c, y, row);
        const ty = Math.max(y, y0), th = Math.min(y + rh, y0 + h) - ty;
        // (with a row's menu open a tap on a row only closes it: rowmenu.js)
        if (th > 0) target(c, { x: LAY.x, y: ty, w: LAY.w, h: th, key: 'row:' + i, row: i, act: c.s.rowMenu ? { type: 'row-menu-close' } : { type: 'row', index: i } }, 10);
    }
    if (clip) c.cv.noclip();
    scrollBar(c, r.first + px / rh, vis, rows.length, y0, h);
    c.info.list = { key: key, x: LAY.x, y: y0, w: LAY.w, h: h, rowH: rh, vis: vis, count: rows.length, top: r.first, shift: px };
}
function centredNote(c, text, y) { txt(c, text, W / 2, y, 26, c.p.dim, { align: 'center', w: LAY.w - 80 }); }

/* ---------- the screens ---------- */
function drawLibrary(c) {
    caption(c, I.t('My music'), c.s.offlineBrowse ? I.t('Offline: lists from before') : null);
    drawRows(c, L.rows(c.s), L.cursor(c.s), LAY.y0, L.VISIBLE, onPage(c));
}

function drawList(c) {
    drawListPage(c);
    // a row's menu over it (rowmenu.js)
    if (c.s.rowMenu) RM.draw(c, PIECES);
}
function drawListPage(c) {
    const s = c.s, f = M.top(s);
    if (f.kind === 'search') return drawSearch(c, f);
    const total = typeof f.total === 'number' && f.total > f.items.length ? f.total : f.items.length;
    const picker = f.kind === 'picker', where = f.items.length && !picker ? I.t('{0} of {1}', Math.min(f.sel, f.items.length - 1) + 1, total) : '';
    caption(c, L.titleOf(f), [f.stale ? I.t('Not up to date (offline)') : f.partial ? I.t('Incomplete') : '', where].filter(Boolean).join(DOT), true);
    if (!f.items.length) {
        if (f.loading) centredNote(c, I.t('Loading...'), 250);
        else if (f.error === 'bad-request') centredNote(c, I.t(M.OLD_SERVICE_TEXT), 250);   // a command an older service has not
        else if (f.error === 'rate-limited') centredNote(c, I.t(M.WAIT_TEXT), 250);
        else if (f.error) centredNote(c, I.t('Could not load this list ({0}).', f.error), 250);
        else if (f.source.cmd === 'saved') [M.SAVED_TEXT, M.SAVED_HOW].forEach((t, i) => centredNote(c, I.t(t), 230 + 40 * i));
        else centredNote(c, I.t(picker ? 'You have no playlists of your own yet.' : 'Nothing here yet.'), 250);
        if (!picker) return;
    }
    drawRows(c, L.rows(s), L.cursor(s), LAY.y0, L.VISIBLE, onPage(c));
}

/** search (task S3): what was typed and a keyboard, the kinds and the results: searchview.js, with this file's pieces */
function drawSearch(c, f) {
    SV.draw(c, f, { txt: txt, target: target, focusPlate: focusPlate, cover: cover, scrollBar: scrollBar, icons: ICON, alpha: alpha, messageOn: messageOn, onPage: onPage });
}

/** a message page: a headline (with the warning sign), a sentence or two, the choices as rows */
function drawMessage(c, m) {
    const x = 150, cv = c.cv;
    if (m.icon === 'warn') ICON.warn(cv, x + 32, 156, 68, c.p.warn);
    txt(c, I.t(m.title), x + 96, 176, 50, c.p.text, { font: 'light', w: 1300 });
    (m.lines || []).forEach((l, i) => txt(c, I.t(l), x + 96, 228 + i * 36, 26, c.p.dim, { w: 1300 }));
    choices(c, m.choices, x + 76, 282 + Math.max(0, (m.lines || []).length - 1) * 36, 760);
}
function choices(c, list, x, y0, w) {
    const sel = Math.max(0, Math.min((list || []).length - 1, c.s.focus.row));
    (list || []).forEach((ch, i) => {
        const y = y0 + i * LAY.rowH, focused = onPage(c) && i === sel;
        if (focused) focusPlate(c, 'choice:' + i, x, y + 3, w, LAY.rowH - 6, 10);
        else c.cv.fillRect(x + 8, y + LAY.rowH - 1, w - 16, 1, c.p.hair);
        txt(c, I.t(ch.label), x + 24, y + 46, 30, c.p.text, { w: w - 80 });
        ICON.chevron(c.cv, x + w - 28, y + LAY.rowH / 2, 24, focused ? c.p.text : c.p.dim);
        target(c, { x: x, y: y, w: w, h: LAY.rowH, key: 'choice:' + i, act: ch.act }, 10);
    });
}

function shortHost(url) { return str(url).replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''); }

/** the login: the QR code on the left, two numbered steps and the code on the right, "New code" */
function drawLogin(c) {
    const s = c.s, l = s.login, cv = c.cv, box = 404, x = 56 + box + 64;
    txt(c, I.t('Sign in to TIDAL'), x, 134, 50, c.p.text, { font: 'light' });
    if (s.message) txt(c, I.t(s.message), x, 170, 22, c.p.warn, { w: 980 });
    const m = P.message(s), offer = (y) => choices(c, m.choices, x + 36, y, 420);
    const two = (a, b) => { txt(c, I.t(a), x, 216, 27, c.p.text, { w: 980 }); txt(c, I.t(b), x, 258, 22, c.p.dim, { w: 980 }); offer(300); };
    if (l && l.failed) return two('Could not get a login code.', 'Try again in a moment.');
    if (!l || l.requesting || (!l.url && !l.expired)) { txt(c, I.t('Getting a code...'), x, 216, 27, c.p.dim); return undefined; }
    if (l.denied) return two('The login was refused on the phone.', 'Get a new code to try again.');
    if (l.expired) return two('The code expired.', 'Get a new one and scan it with your phone.');
    txt(c, '1', x, 196, 27, c.p.dim); txt(c, I.t('Scan the code with your phone\'s camera'), x + 40, 196, 27, c.p.text, { w: 940 });
    txt(c, '2', x, 240, 27, c.p.dim); txt(c, I.t('Or open  {0}  and enter this code', shortHost(l.url)), x + 40, 240, 27, c.p.text, { w: 940 });
    txt(c, l.userCode, x + 40, 330, 64, c.p.text, { font: 'bold', spacing: 10, w: 940 });
    if (c.ui.now && l.expiresAt) {
        const left = Math.max(0, Math.ceil((l.expiresAt - c.ui.now) / 60000));
        txt(c, I.n(left, 'The code is valid for {0} more minute.', 'The code is valid for {0} more minutes.'), x + 40, 376, 22, c.p.dim);
    }
    offer(405);
    const q = QR.matrix(l.url);
    if (!q) return undefined;
    const lay = QR.layout(q.n, box), qx = 56, qy = 76 + Math.floor((box - lay.size) / 2);
    QR.draw(cv, q, qx, qy, lay.cell);
    c.info.qr = { x: qx, y: qy, cell: lay.cell, size: lay.size, n: q.n };
    return undefined;
}

const NP_STATE = { buffering: 'Buffering...', loading: 'Loading...', paused: 'Paused' };

/** the track after the one on, when the list it plays from is known */
function nextOf(s) {
    const p = s.player, q = s.queue;
    if (!q || !p || !p.track || !(p.queueIndex >= 0)) return null;
    const here = q.tracks[p.queueIndex];
    if (!here || here.id !== p.track.id) return null;
    const n = q.tracks[p.queueIndex + 1];
    return n && typeof n.title === 'string' ? n : null;
}
/** the list it plays from, while it is the one playing */
function sourceOf(s) {
    const p = s.player, q = s.queue;
    return q && p && p.track && q.tracks.some((t) => t && t.id === p.track.id) ? L.titleOf(q) : '';
}

/** the progress line from x, w wide at by: position, length, the controller's highlight on it, the finger's hit area */
function progressLine(c, x, by, w) {
    const s = c.s, cv = c.cv, p = s.player, tr = p.track, r = x + w;
    const pos = typeof c.ui.position === 'number' ? c.ui.position : p.position;
    const dur = typeof c.ui.duration === 'number' ? c.ui.duration : (p.duration || tr.duration || null);
    const seekable = !!dur && p.state !== 'error';
    const seeking = seekable && c.ui.seeking === true, onLine = seekable && P.area(s) === 'progress';
    c.info.barFocus = onLine;
    if (onLine) focusPlate(c, 'progress', x - 18, by - 17, w + 36, 40, 12);
    cv.roundRect(x, by, w, 6, 3, c.p.track);
    const f = dur ? Math.max(0, Math.min(1, pos / dur)) : 0;
    if (dur) cv.roundRect(x, by, Math.max(6, w * f), 6, 3, p.state === 'playing' || seeking ? c.p.text : c.p.dim);
    if (dur) cv.circle(x + w * f, by + 3, seeking || onLine ? 12 : 9, c.p.text);
    txt(c, L.mmss(pos) || '0:00', x, by + 42, 23, seeking ? c.p.text : c.p.dim, seeking ? { font: 'bold' } : undefined);
    if (dur) txt(c, L.mmss(dur), r, by + 42, 23, c.p.dim, { align: 'right' });
    if (seekable) c.info.hits.push({ x: x - 24, y: by - 26, w: w + 48, h: 60, key: 'np-bar', bar: { x: x, w: w, dur: dur } });
}

/**
 * now playing a music video with its picture (V2). The picture's rect is its scale mode's (video.js rect: Best fit,
 * Fill, Zoom) in the view (v.view: the renderer's whole surface in the page's units where the kit runs the screen,
 * else the page), black around it; what of it lies outside the view the renderer cuts. The rect is the same with
 * and without the controls: the picture never jumps.
 * Controls hidden (tidal.js: 4 s of playing without a touch): nothing but the picture, and the whole view is one
 * target that asks for them. Controls shown (v.overlay, or a seek under way): the title, the artists, the scale
 * button and the progress line on a band over the picture's bottom; black and picture are then drawn inside v.clip
 * (the kit leaves the HMI's back column see-through). The header and the bar's BACK / PAUSE / HOME are the kit's.
 */
function drawVideo(c) {
    const s = c.s, cv = c.cv, p = s.player, tr = p.track, v = c.ui.video;
    const view = v.view || { x: 0, y: 0, w: W, h: H };
    const shown = v.overlay === true || c.ui.seeking === true;
    const edge = shown && v.clip ? v.clip : view;
    cv.clip(edge.x, edge.y, edge.w, edge.h);
    cv.fillRect(edge.x, edge.y, edge.w, edge.h, '#000000');
    const r = V.rect(v.w, v.h, view, v.mode);
    v.draw(cv, r.x, r.y, r.w, r.h);
    cv.noclip();
    c.info.video = r;
    // (the app takes the last hit under a finger, nav.js hitAt; the kit the first target, display.js _touch: so the
    // picture is the first hit here and the last target below)
    const tap = { x: edge.x, y: edge.y, w: edge.w, h: edge.h, key: 'np-video', act: { type: 'video-overlay' } };
    c.info.hits.push(tap);
    if (messageOn(c)) {
        cv.fillRect(edge.x, 0, edge.w, 60, alpha(c.p.bg, 0.8));
        txt(c, I.t(s.message), 94, 38, 23, noteSign(c, 70, 27, 24), { w: W - 160 });
    }
    if (shown) {
        const x = 96, w = W - 2 * x, top = H - 176;
        cv.fillRect(edge.x, top, edge.w, edge.y + edge.h - top, alpha(c.p.bg, 0.8));
        // the scale button, right on the title's line: its word is the mode the picture is in
        const bw = 176, bh = 50, bx = x + w - bw, by = top + 14;
        if (P.area(s) === 'scale') focusPlate(c, 'np-scale', bx, by, bw, bh, bh / 2);
        else { cv.roundRect(bx, by, bw, bh, bh / 2, c.p.tile); cv.strokeRoundRect(bx, by, bw, bh, bh / 2, 1.5, c.p.line); }
        txt(c, I.t(V.MODE_LABELS[V.mode(v.mode)]), bx + bw / 2, by + 33, 23, c.p.text, { align: 'center' });
        target(c, { x: bx, y: by, w: bw, h: bh, key: 'np-scale', act: { type: 'video-scale' } }, bh / 2);
        const state = I.t(NP_STATE[p.state] || ''), tw = w - bw - 40;
        const used = txt(c, tr.title, x, top + 50, 38, c.p.text, { font: 'light', w: state ? tw - 160 : tw });
        if (state) txt(c, state, x + used + 28, top + 48, 23, c.p.dim);
        txt(c, L.joinArtists(tr.artists), x, top + 84, 24, c.p.dim, { w: tw });
        progressLine(c, x, top + 108, w);
    }
    if (typeof cv.target === 'function' && c.ui.act) cv.target(tap.x, tap.y, tap.w, tap.h, () => c.ui.act(tap.act), tap.key, 0);
}

function drawNowPlaying(c) {
    const s = c.s, cv = c.cv, p = s.player;
    const m = P.message(s);
    if (m) return drawMessage(c, m);
    if (c.ui.video) return drawVideo(c);
    const tr = p.track, size = 400, cx = 56, cy = 76;
    c.info.cover = cover(c, tr.coverId, cx, cy, size, false);
    const x = cx + size + 64, r = LAY.x + LAY.w, w = r - x;
    // the caption: a message, the player's error, or its state, the list and where in it
    const quality = NP.qualityText(p.quality);
    if (messageOn(c)) {
        txt(c, I.t(s.message), x + 38, 116, 23, noteSign(c, x + 14, 107, 24), { w: w - 240 });
    } else if (p.state === 'error') txt(c, I.t(NP.errorText(p.error)), x, 116, 23, c.p.warn, { w: w - 200 });
    else if (!s.npView) {
        const where = p.queueLength > 0 && p.queueIndex >= 0 ? I.t('{0} of {1}', p.queueIndex + 1, p.queueLength) : '';
        const cap = [I.t(NP_STATE[p.state] || ''), sourceOf(s), where].filter(Boolean).join(DOT);
        if (cap) txt(c, cap, x, 116, 23, c.p.dim, { w: w - 200 });
    }
    if (quality) txt(c, quality, r, 116, 22, c.p.dim, { align: 'right' });
    // the button row (Q5) under it all, right above the bar
    buttonRow(c);
    // an open view (lyrics, the queue) in place of the track's lines and the progress line
    const v = s.npView && NP_VIEWS[s.npView];
    if (v) {
        const box = { x: x, y: cy, w: w, h: NPB.ROW.y - 8 - cy };
        c.info.npView = { view: s.npView, box: box };
        v.draw(c, box, { txt: txt, target: target, focusPlate: focusPlate, cover: cover, icons: ICON, alpha: alpha, messageOn: messageOn, DOT: DOT });
        return undefined;
    }
    txt(c, tr.title, x, 188, 54, c.p.text, { font: 'light', w: w });
    link(c, 'np-artist', L.joinArtists(tr.artists), x, 238, 32, c.p.text, w, L.artistOf(tr), 200, 46);
    if (tr.album && tr.album.title) link(c, 'np-album', tr.album.title, x, 274, 25, c.p.dim, w, L.albumOf(tr), 246, 44);
    // a video without its picture: why (the software path, the setting while driving), where an album would be
    else if (c.ui.videoNote) { ICON.film(cv, x + 14, 266, 26, c.p.dim); txt(c, I.t(c.ui.videoNote), x + 40, 274, 22, c.p.dim, { w: w - 40 }); }
    // the progress line (the finger, the controller pushed up onto it, the wheel held: seek.js)
    progressLine(c, x, NP_LINE_Y, w);
    // the next track, on the times' line between them
    const n = nextOf(s);
    if (n) {
        const ny = NP_LINE_Y + 42, nx = x + 120;
        const nw = Math.max(62, txt(c, I.t('Next'), nx, ny, 22, c.p.dim) + 14);
        const by2 = L.joinArtists(n.artists);
        txt(c, n.title + (by2 ? DOT + by2 : ''), nx + nw, ny, 22, alpha(c.p.text, 0.8), { w: w - 238 - nw });
    }
    return undefined;
}

/** a line of now playing that a tap opens (the artist, the album): an arrow after it, its target from ty, th high */
function link(c, key, s, x, y, size, color, w, act, ty, th) {
    const used = txt(c, s, x, y, size, color, { w: act ? w - 40 : w });
    if (!act) return;
    ICON.chevron(c.cv, x + used + 20, y - size * 0.32, size * 0.7, c.p.dim);
    target(c, { x: x - 12, y: ty, w: Math.max(200, used + 52), h: th, key: key, act: act }, 10);
}

const NP_LINE_Y = 318;
/**
 * now playing's button row (Q5, npbuttons.js): six slots side by side, each a target as large as its slot (no dead
 * strips between them); a quiet plate, the icon, the word under it; a button that is on: white, with a short line
 * under its word; one that is off: dimmer; one not enabled: faint. The controller's highlight on the one it is on
 */
function buttonRow(c) {
    const list = NPB.buttons(c.s), R = NPB.ROW, on = P.area(c.s) === 'buttons';
    const sel = Math.max(0, Math.min(list.length - 1, c.s.focus.btn || 0));
    list.forEach((b, i) => {
        const sx = R.x + i * R.slot, px = sx + 8, pw = R.slot - 16, mid = sx + R.slot / 2;
        if (on && i === sel) focusPlate(c, 'np-btn:' + b.id, px, R.y, pw, R.h, 14);
        else if (b.enabled) c.cv.roundRect(px, R.y, pw, R.h, 14, c.p.hair);
        const ic = !b.enabled ? c.p.off : b.on ? c.p.text : c.p.soft, lc = !b.enabled ? c.p.offDim : b.on ? c.p.text : c.p.dim;
        (ICON[b.icon] || ICON.none)(c.cv, mid, R.y + 32, 34, ic);
        txt(c, I.t(b.label), mid, R.y + 70, 20, lc, { align: 'center', w: pw - 8 });
        if (b.on) c.cv.roundRect(mid - 14, R.y + 78, 28, 3, 1.5, c.p.text);
        target(c, { x: sx, y: R.y, w: R.slot, h: R.h, key: 'np-btn:' + b.id, act: { type: 'np-button', id: b.id } }, 14);
    });
}

/** the car's volume (the HMI shows no popup of its own on source 287): a bar and the number, or Mute */
function drawVolume(c, v) {
    const cv = c.cv, pw = 520, ph = 80, x = W - pw - 40, y = 50, cy = y + ph / 2;
    cv.roundRect(x - 2, y - 2, pw + 4, ph + 4, 24, alpha(c.p.text, 0.19));
    cv.roundRect(x, y, pw, ph, 22, alpha(c.p.bg, 0.98));
    const level = typeof v.volume === 'number' && v.max ? Math.max(0, Math.min(1, v.volume / v.max)) : 0;
    const bx = x + 40, bw = pw - 200;
    cv.roundRect(bx, cy - 5, bw, 10, 5, c.p.track);
    if (!v.muted && level > 0) cv.roundRect(bx, cy - 5, Math.max(10, bw * level), 10, 5, c.p.text);
    const label = v.muted ? I.t('Mute') : typeof v.volume === 'number' ? String(Math.round(v.volume)) : '-';
    cv.text(label, x + pw - 40, cy + 12, 34, v.muted ? c.p.dim : c.p.text, { align: 'right', font: 'bold', literal: true });
}

const DRAW = {
    NO_SERVICE: (c) => drawMessage(c, P.message(c.s)), OFFLINE: (c) => drawMessage(c, P.message(c.s)), ERROR: (c) => drawMessage(c, P.message(c.s)),
    LOGIN: drawLogin, LIBRARY: drawLibrary, LIST: drawList, NOW_PLAYING: drawNowPlaying,
};

function draw(cv, t, s, ui) {
    const c = { cv: cv, t: t, p: palette(t), s: s, ui: ui || {}, info: { hits: [], qr: null, cover: null, barFocus: false, focus: null, video: null, list: null, npView: null, queueList: null, caption: null, rowMenu: null } };
    const fn = DRAW[s.screen];
    if (fn) fn(c);
    if (c.ui.volume) drawVolume(c, c.ui.volume);
    return c.info;
}

/** the controller's press on the page's focused choice (message pages, the login) */
function defaultAct(s) {
    const m = P.message(s), list = (m && m.choices) || [];
    const ch = list[Math.max(0, Math.min(list.length - 1, s.focus.row))];
    return ch ? ch.act : null;
}

module.exports = { draw: draw, defaultAct: defaultAct, palette: palette, alpha: alpha, W: W, H: H, LAY: LAY };

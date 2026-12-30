'use strict';
/**
 * captionbar.js - the buttons at the right end of a list's caption, between the kit's header and the first row: which
 * ones a list has is model.js captionButtons (the controller's place 'caption' goes along them, nav.js).
 *
 *   shuffle   a track list with something to play: all of it, shuffled
 *
 *   BUTTONS             { <id>: { label, icon } }
 *   press(state, id)    what pressing it does, as acts
 *   draw(c, h, lay)     right to left from the list's right edge (screens.js: c its context, h its pieces); returns the
 *                       width they take, their space to the caption's text included
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const T = require('./text');
const L = require('./listview');
const M = require('./model');

const BUTTONS = {
    shuffle: { label: 'Shuffle', icon: 'shuffle' },
};
const PRESS = { shuffle: L.shuffleActs };
const Y = 41, H = 42, TOP = 38, GAP = 12, REACH = 24;

function press(s, id) { return PRESS[id] ? PRESS[id](s) : []; }

function draw(c, h, lay) {
    const s = c.s, ids = M.captionButtons(s), on = h.area(s) === 'caption' ? M.captionOn(s) : null;
    let right = lay.x + lay.w;
    for (let i = ids.length - 1; i >= 0; i--) {
        const id = ids[i], label = I.t(BUTTONS[id].label);
        const w = Math.round(c.cv.textWidth(T.clean(label), 23, { literal: true })) + 76, x = right - w;
        if (on === id) h.focusPlate(c, 'cap:' + id, x, Y, w, H, H / 2);
        else { c.cv.roundRect(x, Y, w, H, H / 2, c.p.tile); c.cv.strokeRoundRect(x, Y, w, H, H / 2, 1.5, c.p.line); }
        h.icons[BUTTONS[id].icon](c.cv, x + 32, Y + H / 2, 24, c.p.text);
        h.txt(c, label, x + 54, Y + 29, 23, c.p.text);
        // (the target reaches a little further than the drawn button, up to its neighbour; with a menu open a tap only closes that)
        const reach = i > 0 ? GAP / 2 : REACH, over = i < ids.length - 1 ? GAP / 2 : 0;
        h.target(c, { x: x - reach, y: TOP, w: w + reach + over, h: lay.y0 - TOP, key: 'cap:' + id, act: s.rowMenu ? { type: 'row-menu-close' } : { type: 'caption-press', id: id } }, H / 2);
        right = x - GAP;
    }
    return ids.length ? lay.x + lay.w - right - GAP + 20 : 0;
}

module.exports = { BUTTONS: BUTTONS, press: press, draw: draw };

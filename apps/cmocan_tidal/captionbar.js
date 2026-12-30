'use strict';
/**
 * captionbar.js - the buttons at the right end of a list's caption, between the kit's header and the first row: which
 * ones a list has is model.js captionButtons (the controller's place 'caption' goes along them, nav.js).
 *
 *   more      an artist's tracks: a menu with what else TIDAL has of the artist (its radio)
 *   shuffle   a track list with something to play: all of it, shuffled
 *
 * A button's menu is rowmenu.js's, under the button; its items are here.
 *
 *   BUTTONS             { <id>: { label, icon } }
 *   press(state, id)    what pressing it does, as acts
 *   MENUS               { <button id>: { <item id>: { label, icon } } }; the ids as in model.js CAPTION_MENUS
 *   menuActs(state, btn, id)   what choosing that item of the button's menu does, as acts
 *   draw(c, h, lay)     right to left from the list's right edge (screens.js: c its context, h its pieces); returns the
 *                       width they take, their space to the caption's text included; info.caption: where each is, { <id>: { x, y, w, h } }
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const T = require('./text');
const L = require('./listview');
const M = require('./model');

const BUTTONS = {
    more: { label: 'More', icon: 'more' },
    shuffle: { label: 'Shuffle', icon: 'shuffle' },
};
const MENUS = {
    more: { radio: { label: 'Radio', icon: 'radio' } },
};
const PRESS = {
    more: (s) => [{ type: 'caption-menu', btn: 'more', items: M.CAPTION_MENUS.more.slice() }],
    shuffle: L.shuffleActs,
};
const MORE = { radio: L.artistRadio };
const Y = 41, H = 42, TOP = 38, GAP = 12, REACH = 24;

function press(s, id) { return PRESS[id] ? PRESS[id](s) : []; }
/** the artist whose tracks the list shown has: { id, name } */
function artistShown(s) { const f = M.top(s); return { id: f.source.params.artistId, name: f.title }; }
function menuActs(s, btn, id) { return btn === 'more' && MORE[id] ? [MORE[id](artistShown(s))] : []; }

function draw(c, h, lay) {
    const s = c.s, ids = M.captionButtons(s), on = h.area(s) === 'caption' ? M.captionOn(s) : null;
    let right = lay.x + lay.w;
    c.info.caption = {};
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
        c.info.caption[id] = { x: x, y: Y, w: w, h: H };
        right = x - GAP;
    }
    return ids.length ? lay.x + lay.w - right - GAP + 20 : 0;
}

module.exports = { BUTTONS: BUTTONS, MENUS: MENUS, press: press, menuActs: menuActs, draw: draw };

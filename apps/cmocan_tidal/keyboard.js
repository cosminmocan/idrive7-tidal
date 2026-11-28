'use strict';
/**
 * keyboard.js - the search page's keyboard (task S3): where each key is, which key a finger is on, and where the
 * controller goes from a key. Pure (no drawing, no I/O, no require): searchview.js draws from it, nav.js moves with it.
 *
 * The left part of the page (the app's 1600 x 520 units, scaled 1.164 onto the 1920 x 720 screen), five rows of
 * 78 from y 114, the columns 90 wide (on the screen a letter key is 105 x 91 px):
 *
 *     1 2 3 4 5 6 7 8 9 0
 *     Q W E R T Y U I O P
 *      A S D F G H J K L          (set in by half a key)
 *        Z X C V B N M            (set in by one and a half)
 *     [ Clear ][   space   ][ Delete ]
 *
 *   KEYS            [{ i, row, x, y, w, h, key, label }] in reading order; key: the character typed ('q', '7', ' '),
 *                   or 'DEL' (the last character away) or 'CLEAR' (all of it)
 *   X, Y, W, H      the keyboard's rect; KEY_W, KEY_H: a letter key's cell (the cells touch: no dead strip between keys)
 *   keyAt(x, y)     the index of the key under a finger, or -1
 *   indexOf(key)    the index of a key, or -1;  START: where the controller starts (Q)
 *   step(i, d)      the knob: d keys on in reading order, stopping at the first and the last
 *   vertical(i, dir) the controller pushed up (-1) or down (1): the key of the next row over or under this one (the
 *                   one its middle is over; between two: the right one going down, the left one going up, so down
 *                   and up again comes back), or null from the top and the bottom row
 * Node 8.9.4 syntax.
 */

const X = 40, Y = 114, KEY_W = 90, KEY_H = 78, W = 10 * KEY_W, ROWS = 5, H = ROWS * KEY_H;
const LETTERS = [['1234567890', 0], ['qwertyuiop', 0], ['asdfghjkl', KEY_W / 2], ['zxcvbnm', KEY_W * 1.5]];
const WIDE = [['CLEAR', 'Clear', 2.5 * KEY_W], [' ', 'space', 5 * KEY_W], ['DEL', 'Delete', 2.5 * KEY_W]];

const KEYS = [];
LETTERS.forEach((r, row) => {
    r[0].split('').forEach((ch, col) => {
        KEYS.push({ i: KEYS.length, row: row, x: X + r[1] + col * KEY_W, y: Y + row * KEY_H, w: KEY_W, h: KEY_H, key: ch, label: ch.toUpperCase() });
    });
});
(function () {
    let x = X;
    WIDE.forEach((k) => { KEYS.push({ i: KEYS.length, row: ROWS - 1, x: x, y: Y + (ROWS - 1) * KEY_H, w: k[2], h: KEY_H, key: k[0], label: k[1] }); x += k[2]; });
})();

const isNum = (v) => typeof v === 'number' && isFinite(v);
const clampIndex = (i) => (isNum(i) ? Math.max(0, Math.min(KEYS.length - 1, Math.round(i))) : 0);

function keyAt(x, y) {
    if (!isNum(x) || !isNum(y)) return -1;
    for (let i = 0; i < KEYS.length; i++) {
        const k = KEYS[i];
        if (x >= k.x && x < k.x + k.w && y >= k.y && y < k.y + k.h) return i;
    }
    return -1;
}
function indexOf(key) { for (let i = 0; i < KEYS.length; i++) if (KEYS[i].key === key) return i; return -1; }
function step(i, d) { return isNum(i) ? clampIndex(clampIndex(i) + (isNum(d) ? Math.round(d) : 0)) : 0; }

function vertical(i, dir) {
    const from = KEYS[clampIndex(i)], row = from.row + (dir > 0 ? 1 : -1);
    if (row < 0 || row >= ROWS) return null;
    const mid = from.x + from.w / 2;
    let best = null, bestD = Infinity;
    KEYS.forEach((k) => {
        if (k.row !== row) return;
        // a key this one's middle lies over (or under) is the one; else the nearest by its middle
        const d = mid > k.x && mid < k.x + k.w ? 0 : Math.abs(k.x + k.w / 2 - mid);
        const better = dir > 0 ? d <= bestD : d < bestD;      // (keys come left to right: the right one of two going down)
        if (better) { best = k.i; bestD = d; }
    });
    return best;
}

module.exports = { KEYS: KEYS, X: X, Y: Y, W: W, H: H, KEY_W: KEY_W, KEY_H: KEY_H, START: indexOf('q'), keyAt: keyAt, indexOf: indexOf, step: step, vertical: vertical };

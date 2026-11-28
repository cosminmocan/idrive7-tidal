'use strict';
/**
 * queueview.js - now playing's queue view (Q5 scaffolding; task F3 builds it: docs/ui-mock/np-queue.png). Opened by
 * the Queue button (npbuttons.js, model event np-view); drawn by screens.js in the box over the button row, in place
 * of the title and the progress line. F3: ask the service `queue {offset, limit}` (docs/PROTOCOL.md, contract 5),
 * show what comes next from the playing item on (rows as the lists' rows), `jump {index}` on a press or a tap;
 * "play next" from a list row sends `playNext`.
 *
 *   draw(c, box, h)   as lyricsview.js
 * Node 8.9.4 syntax.
 */
function draw(c, box, h) {
    const p = c.s.player;
    const where = p && p.queueLength > 0 && p.queueIndex >= 0 ? (p.queueIndex + 1) + ' of ' + p.queueLength : '';
    h.txt(c, 'Queue' + (where ? h.DOT + where : ''), box.x, box.y + 40, 23, c.p.dim, { w: box.w - 200 });
}

module.exports = { draw: draw };

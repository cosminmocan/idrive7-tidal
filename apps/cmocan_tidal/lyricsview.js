'use strict';
/**
 * lyricsview.js - now playing's lyrics view (Q5 scaffolding; task F5 builds it: docs/ui-mock/np-lyrics.png). Opened
 * by the Lyrics button (npbuttons.js, model event np-view); drawn by screens.js in the box over the button row, in
 * place of the title and the progress line. F5: ask the service `lyrics {trackId}` (docs/PROTOCOL.md, contract 5),
 * keep the answer in the model, scroll timed lines with the song with the current line lit (a tap on a line seeks
 * there), plain lyrics by hand, "No lyrics for this track" when both are null.
 *
 *   draw(c, box, h)   c: screens.js' drawing context ({ cv, p (palette), s (state), ui, info }); box: { x, y, w, h }
 *                     in the page's units; h: screens.js' pieces { txt, target, focusPlate, cover, icons, alpha,
 *                     messageOn, DOT }
 * Node 8.9.4 syntax.
 */
function draw(c, box, h) {
    const tr = c.s.player && c.s.player.track;
    h.txt(c, 'Lyrics' + (tr ? h.DOT + tr.title : ''), box.x, box.y + 40, 23, c.p.dim, { w: box.w - 200 });
}

module.exports = { draw: draw };

'use strict';
/**
 * npbuttons.js - the button row on now playing (Q5, phase 5; docs/ui-mock/np-phase5.png): what each of its six
 * buttons shows and what a press does, as data (no drawing, no I/O). screens.js draws the row (ROW), nav.js moves
 * along it, tidal.js runs a press's acts through the app's request path. Wave A fills in each button's behaviour in
 * its own entry of BUTTONS (and the view it opens: lyricsview.js, queueview.js):
 *
 *   favorite  F1   the heart: status.player.favorite; a press sends favorite {kind, itemId, on: not what it is}, the
 *                  heart changed at once (model favorite-set), its answer back as favorite-done (put back on an error)
 *   shuffle   F2   status.player.shuffle; a press sends mode {shuffle: not what it is}
 *   repeat    F2   status.player.repeat; a press steps off -> all -> one -> off with mode {repeat}
 *   radio     F6   a press sends radio {trackId} (tracks only): the act { type: 'radio', trackId, title, track }, which
 *                  tidal.js sends and, once ok, shows the radio as the queue ("Radio: <title>")
 *   lyrics    F5   a press opens (again: closes) the lyrics view on now playing (tracks only; an open one closes on a video too)
 *   queue     F3   a press opens (again: closes) the queue view on now playing
 *
 *   IDS                    the six ids in the row's order (left to right, the controller's order)
 *   ROW                    where the row is on the page (app units): { x, y, w, h, slot } (six slots of `slot` wide)
 *   buttons(state)         [{ id, label, icon, on, enabled, known (favorite), level (repeat) }]; [] with nothing on
 *   press(state, id)       the acts a press makes: { type: 'command', cmd, params } (a contract-5 request) and model
 *                          events ({ type: 'np-view', view }); [] for a button not enabled
 *   step(state, from, d)   the enabled button d steps from button index `from` (the knob), or `from` at an end
 * Status fields a service before contract 5 does not send read as off (rule R1: anything else too). Node 8.9.4 syntax.
 */
const M = require('./model');

const IDS = ['favorite', 'shuffle', 'repeat', 'radio', 'lyrics', 'queue'];
const ROW = { x: 520, y: 392, w: 1020, h: 88, slot: 170 };
const REPEATS = ['off', 'all', 'one'];

const isVideo = (t) => !!(t && t.kind === 'video');
const repeatOf = (p) => (REPEATS.indexOf(p.repeat) >= 0 ? p.repeat : 'off');
const command = (cmd, params) => [{ type: 'command', cmd: cmd, params: params }];
const view = (s, v) => [{ type: 'np-view', view: s.npView === v ? null : v }];

/** each button: what it shows from the state (p: status.player, with a track on) and what a press does */
const BUTTONS = {
    favorite: {
        show: (s, p) => ({ label: 'Favourite', icon: p.favorite === true ? 'heartFilled' : 'heart', on: p.favorite === true, known: typeof p.favorite === 'boolean' }),
        // F1: lit (or darkened) at once, the answer back to the model: put back with a note when it fails
        press: (s, p) => {
            const q = { kind: isVideo(p.track) ? 'video' : 'track', itemId: p.track.id, on: p.favorite !== true };
            return [{ type: 'favorite-set', kind: q.kind, itemId: q.itemId, on: q.on }, { type: 'command', cmd: 'favorite', params: q, then: 'favorite-done' }];
        },
    },
    shuffle: {
        show: (s, p) => ({ label: 'Shuffle', icon: 'shuffle', on: p.shuffle === true }),
        press: (s, p) => command('mode', { shuffle: p.shuffle !== true }),
    },
    repeat: {
        show: (s, p) => { const r = repeatOf(p); return { label: r === 'off' ? 'Repeat' : r === 'all' ? 'Repeat all' : 'Repeat one', icon: r === 'one' ? 'repeatOne' : 'repeat', on: r !== 'off', level: r }; },
        press: (s, p) => command('mode', { repeat: REPEATS[(REPEATS.indexOf(repeatOf(p)) + 1) % REPEATS.length] }),
    },
    radio: {
        show: (s, p) => ({ label: 'Radio', icon: 'radio', on: false, enabled: !isVideo(p.track) }),
        press: (s, p) => [{ type: 'radio', trackId: p.track.id, title: p.track.title, track: p.track }],
    },
    lyrics: {
        // F5: not for a video; with the view open (a video came on) it still closes it
        show: (s, p) => ({ label: 'Lyrics', icon: 'lyrics', on: s.npView === 'lyrics', enabled: !isVideo(p.track) || s.npView === 'lyrics' }),
        press: (s) => view(s, 'lyrics'),
    },
    queue: {
        show: (s) => ({ label: 'Queue', icon: 'queue', on: s.npView === 'queue' }),
        press: (s) => view(s, 'queue'),
    },
};

function buttons(s) {
    if (!s || !M.trackOn(s)) return [];
    const p = s.player;
    return IDS.map((id) => Object.assign({ id: id, enabled: true }, BUTTONS[id].show(s, p)));
}

function press(s, id) {
    const b = buttons(s).filter((x) => x.id === id)[0];
    return b && b.enabled ? BUTTONS[id].press(s, s.player) : [];
}

function step(s, from, d) {
    const list = buttons(s);
    let i = from;
    const dir = d > 0 ? 1 : -1;
    for (let n = Math.abs(d); n > 0; n--) {
        let j = i + dir;
        while (j >= 0 && j < list.length && !list[j].enabled) j += dir;
        if (j < 0 || j >= list.length) break;
        i = j;
    }
    return i;
}

module.exports = { IDS: IDS, ROW: ROW, REPEATS: REPEATS, buttons: buttons, press: press, step: step };

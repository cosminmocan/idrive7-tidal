'use strict';
/**
 * radio.js - `radio {trackId}` (contract 5, task F6, docs/PROTOCOL.md) and `radio {artistId}` (contract 7): TIDAL's
 * radio of a track or an artist becomes the queue.
 *
 * The radio (tidal.radio: tracks/<id>/radio, else the track's TRACK_MIX; lib/tidal/radio.js) is made a queue: the
 * track asked for first (TIDAL already puts it there; put there when it does not, never twice), each track once,
 * the tracks TIDAL says cannot be streamed left out. It is given to playback's play(), as a `play` command would:
 *
 * - the track asked for is the one playing (or paused, or loading): it plays on where it is, not started again (the
 *   now-playing button), and the radio's other tracks follow it (playback.js play(..., { keep: true }));
 * - else (a list row's radio, nothing playing) the queue's first item, the track itself, starts.
 *
 * An artist's radio (tidal.artistRadio) is the queue as TIDAL orders it; when its first track is the one on, it plays on.
 *
 * No radio (not-available) or no such track (not-found): the queue and what plays stay as they were.
 *
 *   startRadio({ tidal, pb, remember(track), log }, { trackId } | { artistId }) -> Promise<{ queueLength }>
 *
 * Node 8.9.4.
 */
const MAX = 100;

function codeError(code, message) { const e = new Error(message || code); e.code = code; return e; }
const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;

/** the queue's ids: trackId first (null: an artist's radio has none), each once, the ones that cannot be streamed left out */
function queueOf(items, trackId) {
    const ids = trackId ? [trackId] : [];
    const seen = {};
    if (trackId) seen[trackId] = true;
    items.forEach((t) => {
        if (!t || !isInt(t.id) || t.kind === 'video' || seen[t.id] || t.streamReady === false) return;
        seen[t.id] = true;
        ids.push(t.id);
    });
    return ids.slice(0, MAX);
}

function startRadio(o, q) {
    const log = o.log || (() => {}), trackId = q.trackId || null, what = trackId ? 'track ' + trackId : 'artist ' + q.artistId;
    return Promise.resolve().then(() => (trackId ? o.tidal.radio(trackId) : o.tidal.artistRadio(q.artistId))).then((r) => {
        const items = r && Array.isArray(r.items) ? r.items : [];
        const ids = queueOf(items, trackId);
        if (!items.length || !ids.length) throw codeError('not-available', 'no radio for ' + what);
        // status (and the queue's items) know the radio's tracks by their titles
        if (o.remember) items.forEach((t) => { try { o.remember(t); } catch (e) { /* not kept */ } });
        const kept = o.pb.play(ids, 0, undefined, { keep: true });
        log('radio: ' + what + ', ' + ids.length + ' tracks' + (kept ? ' (it plays on)' : ''));
        return { queueLength: ids.length };
    });
}

module.exports = { startRadio: startRadio, queueOf: queueOf };

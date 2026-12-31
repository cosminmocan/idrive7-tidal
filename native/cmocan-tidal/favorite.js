'use strict';
/**
 * favorite.js - F1 (phase 5): the service's side of the heart (docs/PROTOCOL.md, "Contract 5", `favorite` and
 * status.player.favorite). service.js dispatches the command here and passes its status.player through player().
 *
 *   validFavorite(r)        the request's fields: kind 'track' | 'video' | 'album' | 'artist', itemId a whole number >= 1; contract 7:
 *                           'playlist' (itemId its uuid) and 'mix' (its id, letters and digits);
 *                           on a boolean, or absent (contract 6: only read)
 *   const fav = createFavorite({ tidal, log, now, forget(kind) });
 *   fav.command(r)          -> Promise<{ favorite }>: tidal.setFavorite(kind, itemId, on); what it is now is kept for
 *                           status, and forget('tracks' | 'videos' | 'albums' | 'artists' | 'playlists' | 'mixes') makes the service ask that favourites list from
 *                           TIDAL again (not from its cache). Errors pass on (not-available: TIDAL refused the change,
 *                           the device login may not be allowed to write: logged for the QR log). Without `on`: tidal.isFavorite, nothing
 *                           changed
 *   fav.player(p)           status.player with `favorite`: true / false for the item playing (p.track), null while not
 *                           known (nothing playing, not looked up yet, the lookup failed, logged out). Never waits: the
 *                           item is looked up with tidal.isFavorite in the background, again after KEEP_MS (a change
 *                           made on the phone), after RETRY_MS when the lookup failed
 *
 * Node 8.9.4.
 */
const { UUID } = require('./lib/tidal/playlist');

const KEEP_MS = 5 * 60000;
const RETRY_MS = 60000;
const MAX_KEPT = 500;

const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;

// kind -> its list (service.js forget)
const KINDS = { track: 'tracks', video: 'videos', album: 'albums', artist: 'artists', playlist: 'playlists', mix: 'mixes' };
const TEXT_ID = { playlist: UUID, mix: /^[0-9A-Za-z_-]{1,64}$/ };
function validFavorite(r) {
    if (typeof r.kind !== 'string' || !Object.prototype.hasOwnProperty.call(KINDS, r.kind)) return false;
    const id = TEXT_ID[r.kind] ? typeof r.itemId === 'string' && TEXT_ID[r.kind].test(r.itemId) : isInt(r.itemId) && r.itemId >= 1;
    return id && (r.on === undefined || typeof r.on === 'boolean');
}

function createFavorite(o) {
    const tidal = o.tidal, log = o.log || function () {}, now = o.now || require('./mono');
    const known = new Map();   // '<kind>:<id>' -> { value: boolean | null, at, pending }
    const keyOf = (kind, id) => kind + ':' + id;

    function keep(key, e) {
        known.delete(key);
        known.set(key, e);
        while (known.size > MAX_KEPT) known.delete(known.keys().next().value);
    }

    function command(r) {
        if (!tidal.loggedIn()) { const e = new Error('not-logged-in'); e.code = 'not-logged-in'; return Promise.reject(e); }
        if (r.on === undefined) return Promise.resolve().then(() => tidal.isFavorite(r.kind, r.itemId)).then((v) => ({ favorite: v === true }));
        const what = r.kind + ' ' + r.itemId;
        return Promise.resolve().then(() => tidal.setFavorite(r.kind, r.itemId, r.on)).then((v) => {
            const on = v === true;
            keep(keyOf(r.kind, r.itemId), { value: on, at: now(), pending: false });
            if (o.forget) o.forget(KINDS[r.kind]);
            log('favourite: ' + what + (on ? ' added' : ' taken out'));
            return { favorite: on };
        }, (e) => {
            log('favourite: ' + what + ' not changed (' + ((e && e.code) || 'error') + (e && e.message && e.message !== e.code ? ': ' + e.message : '') + ')');
            throw e;
        });
    }

    function lookUp(key, kind, id) {
        const e = { value: (known.get(key) || {}).value, at: now(), pending: true };
        if (e.value === undefined) e.value = null;
        keep(key, e);
        Promise.resolve().then(() => tidal.isFavorite(kind, id, true)).then((v) => {
            if (known.get(key) !== e) return;   // changed by the command meanwhile: that one counts
            e.pending = false; e.at = now(); e.value = v === true;
        }, (err) => {
            if (known.get(key) !== e) return;
            e.pending = false; e.at = now() - KEEP_MS + RETRY_MS;   // asked again after RETRY_MS; what was known stays
            log('favourite: ' + kind + ' ' + id + ' not looked up (' + ((err && (err.code || err.message)) || 'error') + ')');
        });
    }

    function favoriteOf(t) {
        if (!t || !isInt(t.id) || typeof tidal.isFavorite !== 'function') return null;
        if (!tidal.loggedIn()) { known.clear(); return null; }
        const kind = t.kind === 'video' ? 'video' : 'track';
        const key = keyOf(kind, t.id);
        const e = known.get(key);
        if (!e || (!e.pending && now() - e.at >= KEEP_MS)) lookUp(key, kind, t.id);
        const cur = known.get(key);
        return cur && typeof cur.value === 'boolean' ? cur.value : null;
    }

    function player(p) {
        if (!p) return p;
        return Object.assign({}, p, { favorite: favoriteOf(p.track) });
    }

    return { command: command, player: player };
}

module.exports = { createFavorite: createFavorite, validFavorite: validFavorite, KEEP_MS: KEEP_MS, RETRY_MS: RETRY_MS };

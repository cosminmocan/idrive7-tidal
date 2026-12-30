'use strict';
/**
 * playlist.js - contract 7: whose a playlist is, and a track put into one of the account's own (tidalapi 0.9.0
 * playlist.py UserPlaylist.add).
 *
 *   ownOf(json, userId, listedAs) -> true | false | undefined   the account's own: its creator is the user, or TIDAL lists it as
 *                              USER_CREATED; false only when it is certainly somebody else's: of type USER with another
 *                              user as its creator, or EDITORIAL (TIDAL's own; its creator is 0, another or left out); any other
 *                              type is not known (an ARTIST one's creator is an artist's id: it can be the user's own).
 *                              listedAs: the wrapper's type in the account's listing (null: none given); what is there and is not
 *                              USER_FAVORITE is not known either. Without a listing (a search) leave it out
 *   fetchPlaylist(uuid) -> Promise<{ json, etag, own }>   GET playlists/<uuid>
 *   playlistAdd(uuid, trackId) -> Promise<boolean>        true: added at its end; false: it was in it already
 *       POST playlists/<uuid>/items with the ETag just read (If-None-Match). A 412 (the playlist changed meanwhile): read
 *       again and sent once more, no third time. When the answer is lost (no connection, a 5xx) TIDAL may have taken the
 *       track all the same: it is looked for from the old end on before the error is passed on.
 *       An answer that names nothing added: the track is looked for in the whole playlist; there: false, else not-available
 *       (TIDAL has it no longer, or not in this country).
 *       Not the account's own, or TIDAL refusing: not-available.
 *       toIndex counts the playlist's videos, as its places do (tidalapi counts the tracks alone: with videos in it that is
 *       not the end).
 *
 * Node 8.9.4.
 */
const E = require('./errors');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAGE = 100, MAX_PAGES = 100;   // a playlist holds 10000 items at most

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
const count = (v) => (isInt(v) && v > 0 ? v : 0);

function ownOf(p, userId, listedAs) {
    const by = isObj(p) && isObj(p.creator) ? p.creator.id : undefined;
    if (listedAs === 'USER_CREATED' || (by !== undefined && String(by) === String(userId))) return true;
    if (!isObj(p) || (listedAs !== undefined && listedAs !== 'USER_FAVORITE')) return undefined;
    if (p.type === 'USER') return isInt(by) && by > 0 ? false : undefined;
    if (p.type === 'EDITORIAL') return by === undefined || by === null || (isInt(by) && by >= 0) ? false : undefined;
    return undefined;
}

/** TIDAL refusing a write (401 after the refresh, a 403 that is not the abuse one): not-available */
function refused(e) {
    return (e.status === 401 || e.status === 403) && e.code !== 'rate-limited' ? E.tidalError('not-available', e.message, { status: e.status }) : e;
}

function createPlaylist(ctx, api) {
    const bad = (msg) => Promise.reject(E.tidalError('bad-request', msg));

    function fetchPlaylist(uuid) {
        return api.answer('playlists/' + uuid, {}).then((r) => {
            if (!isObj(r.json) || r.json.uuid !== uuid) throw E.tidalError('not-available', 'TIDAL answered with another playlist');
            return { json: r.json, etag: r.headers.etag, own: ctx.session ? ownOf(r.json, ctx.session.userId) : undefined };
        });
    }

    const isTrack = (w, id) => isObj(w) && w.type !== 'video' && isObj(w.item) && w.item.id === id;
    const itemsFrom = (uuid, offset) => api.get('playlists/' + uuid + '/items', { offset: offset, limit: PAGE }).then((json) => (isObj(json) && Array.isArray(json.items) ? json.items : []));
    /** the track is among the items from place `end` on (where it was sent to) */
    function landed(uuid, trackId, end) {
        return itemsFrom(uuid, end).then((items) => items.some((w) => isTrack(w, trackId)));
    }
    /** the last place of the track in the whole playlist, -1: it is not in it */
    function placeOf(uuid, trackId) {
        let at = -1;
        const step = (offset, pages) => itemsFrom(uuid, offset).then((items) => {
            items.forEach((w, i) => { if (isTrack(w, trackId)) at = offset + i; });
            return items.length && pages > 1 ? step(offset + items.length, pages - 1) : at;
        });
        return step(0, MAX_PAGES);
    }

    function playlistAdd(uuid, trackId) {
        if (typeof uuid !== 'string' || !UUID.test(uuid)) return bad('bad playlist uuid');
        if (!isInt(trackId) || trackId < 1) return bad('bad track id');
        if (!ctx.session) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        const attempt = (again) => fetchPlaylist(uuid).then((p) => {
            if (p.own === false) throw E.tidalError('not-available', 'not one of the account\'s own playlists');
            const end = count(p.json.numberOfTracks) + count(p.json.numberOfVideos);
            const form = { onArtifactNotFound: 'SKIP', trackIds: String(trackId), toIndex: String(end), onDupes: 'SKIP' };
            return api.write('POST', 'playlists/' + uuid + '/items', form, { params: { limit: 100 }, headers: p.etag ? { 'If-None-Match': p.etag } : {} }).then((json) => {
                const ids = isObj(json) && Array.isArray(json.addedItemIds) ? json.addedItemIds : [];
                if (ids.length) return true;
                return placeOf(uuid, trackId).then((at) => {
                    if (at < 0) throw E.tidalError('not-available', 'TIDAL did not add the track');
                    return at >= end;   // (after what was there: this very request, sent twice)
                });
            }, (e) => {
                const stale = e.status === 412, lost = e.code === 'offline' || e.status >= 500;
                if (!stale && !lost) throw refused(e);
                // (a 412 can be the first try's own doing: netx sends a request again when a kept connection broke)
                return landed(uuid, trackId, end).catch(() => false).then((there) => {
                    if (there) return true;
                    if (stale && !again) return attempt(true);
                    throw e;
                });
            });
        });
        return attempt(false);
    }

    return { fetchPlaylist: fetchPlaylist, playlistAdd: playlistAdd };
}

module.exports = { createPlaylist: createPlaylist, ownOf: ownOf, refused: refused, UUID: UUID };

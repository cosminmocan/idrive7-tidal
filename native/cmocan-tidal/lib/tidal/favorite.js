'use strict';
/**
 * favorite.js - F1 (phase 5, docs/INTERNAL-API.md "Contract 5" and "Contract 6"): a track, a video, an album or an
 * artist added to the account's favourites or taken out, and whether one is (tidalapi 0.9.0 user.py Favorites add_* and
 * remove_*).
 *
 *   setFavorite(kind, id, on) -> Promise<boolean>   kind 'track' | 'video' | 'album' | 'artist'; what it is now.
 *       on:  POST users/<uid>/favorites/tracks (form trackIds=<id>, onArtifactNotFound=FAIL; videos: videoIds; albums
 *            albumId and artists artistId alone, as tidalapi sends them)
 *       off: DELETE users/<uid>/favorites/tracks/<id> (<kind>s/<id>); a 404 there: it was not one (false, fine)
 *       TIDAL refusing the write (401 after the one refresh and retry, 403 that is not the abuse one): not-available
 *       (the device login may not be allowed to write; checked in the car). A POST 404: not-found (no such item).
 *   isFavorite(kind, id) -> Promise<boolean>
 *       from the favourites' ids, read once (GET users/<uid>/favorites/<kind>s, pages of 100, at most MAX_IDS)
 *       and kept for KEEP_MS; a change made by setFavorite is put into them at once. With more favourites than read
 *       and the id not among them: not-available (not known). A failed read rejects with its code; the next
 *       question reads again.
 *
 * Node 8.9.4.
 */
const E = require('./errors');

const KEEP_MS = 5 * 60000;
const PAGE = 100;
const MAX_IDS = 2000;
const KINDS = {
    track: { path: 'tracks', field: 'trackIds', extra: { onArtifactNotFound: 'FAIL' } },
    video: { path: 'videos', field: 'videoIds', extra: { onArtifactNotFound: 'FAIL' } },
    album: { path: 'albums', field: 'albumId' },
    artist: { path: 'artists', field: 'artistId' },
};
const BAD_KIND = 'kind must be track, video, album or artist';

const posInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (msg) => Promise.reject(E.tidalError('bad-request', msg));

function createFavorite(ctx, api) {
    const kept = {};   // kind -> { ids: { <id>: true }, complete, at } | pending: Promise
    const me = () => 'users/' + ctx.session.userId + '/favorites/';
    const needLogin = () => (ctx.session ? null : Promise.reject(E.tidalError('not-logged-in', 'not logged in')));

    function setFavorite(kind, id, on) {
        const k = KINDS[kind];
        if (!KINDS.hasOwnProperty(kind)) return bad(BAD_KIND);
        if (!posInt(id)) return bad('bad id');
        if (typeof on !== 'boolean') return bad('on must be true or false');
        const no = needLogin();
        if (no) return no;
        const path = me() + k.path;
        const form = Object.assign({}, k.extra);
        form[k.field] = String(id);
        const sent = on ? api.write('POST', path, form) : api.write('DELETE', path + '/' + id);
        return sent.then(() => on, (e) => {
            if (!on && e.status === 404) return false;
            // the message reaches the app and the QR log: the account's id is not in it
            if (e && typeof e.message === 'string') e.message = e.message.replace(/users\/\d+\//g, 'users/<id>/');
            if ((e.status === 401 || e.status === 403) && e.code !== 'rate-limited') {
                throw E.tidalError('not-available', e.message, { status: e.status });
            }
            throw e;
        }).then((v) => {
            const c = kept[kind];
            if (c && c.ids) { if (v) c.ids[id] = true; else delete c.ids[id]; }
            return v;
        });
    }

    /** every favourite's id of a kind, read page by page */
    function readIds(kind) {
        const path = me() + KINDS[kind].path;
        const ids = {};
        let n = 0;
        function step(offset) {
            return api.get(path, { offset: offset, limit: PAGE }).then((json) => {
                const items = isObj(json) && Array.isArray(json.items) ? json.items : [];
                items.forEach((w) => { const it = isObj(w) && isObj(w.item) ? w.item : null; if (it && posInt(it.id)) { ids[it.id] = true; } });
                n += items.length;
                const total = isObj(json) && typeof json.totalNumberOfItems === 'number' ? json.totalNumberOfItems : null;
                const end = !items.length || (total !== null ? offset + items.length >= total : false);
                if (end) return { ids: ids, complete: true, at: ctx.mono() };
                if (n >= MAX_IDS) return { ids: ids, complete: false, at: ctx.mono() };
                return step(offset + items.length);
            });
        }
        return step(0);
    }

    function isFavorite(kind, id) {
        if (!KINDS.hasOwnProperty(kind)) return bad(BAD_KIND);
        if (!posInt(id)) return bad('bad id');
        const no = needLogin();
        if (no) return no;
        const answer = (c) => {
            if (c.ids[id]) return true;
            if (c.complete) return false;
            throw E.tidalError('not-available', 'more favourites than read: not known');
        };
        const c = kept[kind];
        if (c && c.ids && ctx.mono() - c.at < KEEP_MS) return Promise.resolve(answer(c));
        if (!c || !c.pending) {
            const p = readIds(kind).then((v) => { kept[kind] = v; return v; }, (e) => { if (kept[kind] && kept[kind].pending === p) delete kept[kind]; throw e; });
            kept[kind] = { pending: p };
        }
        return kept[kind].pending.then(answer);
    }

    /** a logout or another login: nothing kept */
    function clear() { Object.keys(kept).forEach((k) => { delete kept[k]; }); }

    return { setFavorite: setFavorite, isFavorite: isFavorite, clear: clear };
}

module.exports = { createFavorite: createFavorite, KEEP_MS: KEEP_MS };

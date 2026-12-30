'use strict';
/**
 * favorite.js - F1 (phase 5, docs/INTERNAL-API.md "Contract 5" and "Contract 6"): a track, a video, an album or an
 * artist added to the account's favourites or taken out, and whether one is (tidalapi 0.9.0 user.py Favorites add_* and
 * remove_*); contract 7: a playlist (its uuid) and a mix (its id) saved or taken out.
 *
 *   setFavorite(kind, id, on) -> Promise<boolean>   kind 'track' | 'video' | 'album' | 'artist' | 'playlist' | 'mix'; what it is now.
 *       on:  POST users/<uid>/favorites/tracks (form trackIds=<id>, onArtifactNotFound=FAIL; videos: videoIds; albums
 *            albumId and artists artistId alone, as tidalapi sends them)
 *       off: DELETE users/<uid>/favorites/tracks/<id> (<kind>s/<id>); a 404 there: it was not one (false, fine)
 *       playlist: PUT v2 my-collection/playlists/folders/add-favorites?folderId=root&uuids=<uuid>, and out:
 *            .../folders/remove?trns=trn:playlist:<uuid>. THAT CALL ALSO DELETES THE USER'S OWN PLAYLISTS AND FOLDERS: the
 *            playlist and then the account's whole listing of playlists are read first, never from what is kept, and nothing is
 *            sent unless both say that it is somebody else's (playlist.js ownOf false; listed as USER_FAVORITE). Own, not known,
 *            not in the listing, a listing that ends early, no such playlist (a folder's id): not-available
 *            In: folderId=root could take a playlist that lies in one of the user's folders out of it (what TIDAL does is not
 *            known). So the folders are read first (folders.js everyPlaylist: one question, and one for each folder), and one that
 *            is in them, or folders that cannot be read to the end: not-available, nothing is sent
 *       mix: PUT v2 favorites/mixes/add | remove?mixIds=<id>&onArtifactNotFound=FAIL; a 404 on remove: it was not one
 *       TIDAL refusing the write (401 after the one refresh and retry, 403 that is not the abuse one): not-available
 *       (the device login may not be allowed to write; checked in the car). A POST 404: not-found (no such item).
 *   isFavorite(kind, id) -> Promise<boolean>
 *       from the favourites' ids, read once (GET users/<uid>/favorites/<kind>s, pages of 100, at most MAX_IDS;
 *       playlists: playlistsAndFavoritePlaylists without the user's own, and those in the folders; mixes: v2 favorites/mixes)
 *       and kept for KEEP_MS; a change made by setFavorite is put into them at once. With more favourites than read
 *       and the id not among them: not-available (not known). A failed read rejects with its code; the next
 *       question reads again.
 *
 * Node 8.9.4.
 */
const E = require('./errors');
const PL = require('./playlist');

const KEEP_MS = 5 * 60000;
const PAGE = 100;
const LIST_PAGE = 50; // TIDAL's most for the account's playlists
const MAX_IDS = 2000;
const MIX_ID = /^[0-9A-Za-z_-]{1,64}$/;
const KINDS = {
    track: { path: 'tracks', field: 'trackIds', extra: { onArtifactNotFound: 'FAIL' } },
    video: { path: 'videos', field: 'videoIds', extra: { onArtifactNotFound: 'FAIL' } },
    album: { path: 'albums', field: 'albumId' },
    artist: { path: 'artists', field: 'artistId' },
    playlist: { valid: (id) => typeof id === 'string' && PL.UUID.test(id) },
    mix: { valid: (id) => typeof id === 'string' && MIX_ID.test(id) },
};
const BAD_KIND = 'kind must be track, video, album, artist, playlist or mix';

const posInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (msg) => Promise.reject(E.tidalError('bad-request', msg));

function createFavorite(ctx, api, playlists, folders) {
    const kept = {};   // kind -> { ids: { <id>: true }, complete, at } | pending: Promise
    const me = () => 'users/' + ctx.session.userId + '/favorites/';
    const needLogin = () => (ctx.session ? null : Promise.reject(E.tidalError('not-logged-in', 'not logged in')));

    const FOLDERS = 'my-collection/playlists/folders/';
    const put = (path, params) => api.write('PUT', path, null, { v2: true, params: params });
    /** what the account's listing calls a playlist (the wrapper's type, null: none), read now to its end; all of them */
    function listedAs(uuid) {
        const found = [], uid = ctx.session.userId;
        const step = (offset) => api.get('users/' + uid + '/playlistsAndFavoritePlaylists', { offset: offset, limit: LIST_PAGE }).then((json) => {
            const items = isObj(json) && Array.isArray(json.items) ? json.items : [], total = isObj(json) ? json.totalNumberOfItems : null, next = offset + items.length;
            items.forEach((w) => { if (isObj(w) && isObj(w.playlist) && w.playlist.uuid === uuid) found.push(typeof w.type === 'string' ? w.type : null); });
            if (typeof total !== 'number' || (next < total && (!items.length || next >= MAX_IDS))) throw E.tidalError('not-available', 'not taken out: the account\'s playlists could not be read to the end');
            return next < total ? step(next) : found;
        });
        return step(0);
    }
    /** a saved playlist taken out, only when it is certainly somebody else's (see above) */
    function removePlaylist(uuid) {
        const no = (why) => E.tidalError('not-available', 'not taken out: ' + why), uid = ctx.session.userId;
        return playlists.fetchPlaylist(uuid).then((p) => {
            if (p.own !== false) throw no(p.own ? 'the account\'s own playlist' : 'TIDAL does not say whose playlist it is');
            if (!ctx.session || ctx.session.userId !== uid) throw no('another login');
            return listedAs(uuid).then((types) => {
                if (!ctx.session || ctx.session.userId !== uid) throw no('another login');
                if (!types.length) throw no('not among the account\'s playlists');
                types.forEach((type) => { if (PL.ownOf(p.json, uid, type) !== false) throw no('listed as ' + type); });
            });
        }).catch((e) => { throw e.status === 404 ? no('no such playlist or listing') : e; }).then(() => put(FOLDERS + 'remove', { trns: 'trn:playlist:' + uuid }));
    }
    /** a playlist saved, only when it certainly lies in none of the user's folders (see above) */
    function addPlaylist(uuid) {
        const uid = ctx.session.userId;
        return folders.everyPlaylist().then((there) => {
            if (!ctx.session || ctx.session.userId !== uid) throw E.tidalError('not-available', 'not added: another login');
            if (there[uuid]) throw E.tidalError('not-available', 'not added: it is in a folder already');
            return put(FOLDERS + 'add-favorites', { folderId: 'root', uuids: uuid });
        });
    }
    const WRITE = {
        playlist: (id, on) => (on ? addPlaylist(id) : removePlaylist(id)),
        mix: (id, on) => put('favorites/mixes/' + (on ? 'add' : 'remove'), { mixIds: id, onArtifactNotFound: 'FAIL' }),
    };
    const validId = (kind, id) => (KINDS[kind].valid || posInt)(id);

    function setFavorite(kind, id, on) {
        const k = KINDS[kind];
        if (!KINDS.hasOwnProperty(kind)) return bad(BAD_KIND);
        if (!validId(kind, id)) return bad('bad id');
        if (typeof on !== 'boolean') return bad('on must be true or false');
        const no = needLogin();
        if (no) return no;
        const path = me() + k.path;
        const form = Object.assign({}, k.extra);
        if (k.field) form[k.field] = String(id);
        const sent = WRITE[kind] ? WRITE[kind](id, on) : on ? api.write('POST', path, form) : api.write('DELETE', path + '/' + id);
        return sent.then(() => on, (e) => {
            if (!on && e.status === 404) return false;
            // the message reaches the app and the QR log: the account's id is not in it
            if (e && typeof e.message === 'string') e.message = e.message.replace(/users\/\d+\//g, 'users/<id>/');
            throw PL.refused(e);
        }).then((v) => {
            const c = kept[kind];
            if (c && c.ids) { if (v) c.ids[id] = true; else delete c.ids[id]; }
            return v;
        });
    }

    // (the user's own playlists are in that list too: not saved ones)
    const READ = {
        playlist: { path: () => 'users/' + ctx.session.userId + '/playlistsAndFavoritePlaylists', page: LIST_PAGE, idOf: (w) => (isObj(w.playlist) && w.type !== 'USER_CREATED' && PL.ownOf(w.playlist, ctx.session && ctx.session.userId, w.type) !== true ? w.playlist.uuid : null) },
        mix: { path: () => 'favorites/mixes', v2: true, page: 50, idOf: (w) => w.id },
    };
    /** every favourite's id of a kind, read page by page */
    function readIds(kind) {
        const r = READ[kind] || { path: () => me() + KINDS[kind].path, idOf: (w) => (isObj(w.item) && posInt(w.item.id) ? w.item.id : null) };
        const path = r.path(), page = r.page || PAGE;
        const ids = {};
        let n = 0;
        function step(offset) {
            return api.get(path, { offset: offset, limit: page }, { v2: r.v2 }).then((json) => {
                const items = isObj(json) && Array.isArray(json.items) ? json.items : [];
                items.forEach((w) => { const i = isObj(w) ? r.idOf(w) : null; if (i) ids[i] = true; });
                n += items.length;
                const total = isObj(json) && typeof json.totalNumberOfItems === 'number' ? json.totalNumberOfItems : null;
                const end = !items.length || (total !== null ? offset + items.length >= total : false);
                if (end) return { ids: ids, complete: true, at: ctx.mono() };
                if (n >= MAX_IDS) return { ids: ids, complete: false, at: ctx.mono() };
                return step(offset + items.length);
            });
        }
        if (kind !== 'playlist') return step(0);
        // (the folders not read: what is listed is known, the rest is not, and the next question reads again)
        const inFolders = folders.everyPlaylist().catch((e) => {
            if (e.code === 'login-expired' || e.code === 'not-logged-in') throw e;
            ctx.log('tidal: playlists in folders not read: ' + e.message);
            return null;
        });
        return Promise.all([step(0), inFolders]).then((r) => (r[1] ? Object.assign(r[0], { ids: Object.assign(ids, r[1]) }) : Object.assign(r[0], { complete: false, at: -Infinity })));
    }

    function isFavorite(kind, id) {
        if (!KINDS.hasOwnProperty(kind)) return bad(BAD_KIND);
        if (!validId(kind, id)) return bad('bad id');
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
            const p = readIds(kind).then((v) => { if (kept[kind] && kept[kind].pending === p) kept[kind] = v; return v; }, (e) => { if (kept[kind] && kept[kind].pending === p) delete kept[kind]; throw e; });
            kept[kind] = { pending: p };
        }
        return kept[kind].pending.then(answer);
    }

    /** the login gone, or another one: nothing kept */
    function clear() { Object.keys(kept).forEach((k) => { delete kept[k]; }); }

    return { setFavorite: setFavorite, isFavorite: isFavorite, clear: clear };
}

module.exports = { createFavorite: createFavorite, KEEP_MS: KEEP_MS };

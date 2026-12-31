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
 *            known). So the folders are read first (folders.js everyPlaylist: two questions, and two for each folder), and one that
 *            is in them, or folders that cannot be read to the end: not-available, nothing is sent
 *       mix: PUT v2 favorites/mixes/add | remove?mixIds=<id>&onArtifactNotFound=FAIL; a 404 on remove: it was not one
 *       TIDAL refusing the write (401 after the one refresh and retry, 403 that is not the abuse one): not-available
 *       (the device login may not be allowed to write; checked in the car). A POST 404: not-found (no such item).
 *   isFavorite(kind, id, background) -> Promise<boolean>
 *       from the favourites' ids, read once (GET users/<uid>/favorites/<kind>s, pages of 100, at most MAX_IDS;
 *       playlists: playlistsAndFavoritePlaylists without the user's own, and those in the folders; mixes: v2 favorites/mixes)
 *       and kept for KEEP_MS; a change made by setFavorite is put into them at once. Then the newest page alone is read, and
 *       the rest only when it or TIDAL's total says that something changed. An id found is answered at once. The pages
 *       are not asked for back to back (TIDAL answers a burst with 429): ASKED_GAP_MS between them for the driver's question,
 *       and GAP_MS, after whatever else is on its way, when nobody waits for it (background: the heart of what plays).
 *       With more favourites than read
 *       and the id not among them: not-available (not known). A failed read rejects with its code; the next
 *       question reads again.
 *
 * Node 8.9.4.
 */
const E = require('./errors');
const PL = require('./playlist');

const KEEP_MS = 5 * 60000;
const GAP_MS = 1000, ASKED_GAP_MS = 200;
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
    const kept = {};   // kind -> { ids: { <id>: true }, total, complete, at } | a reading: { pending: Promise, ids, changed, hurry, ... }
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
        if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) return bad(BAD_KIND);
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
            if (c && c.pending) c.changed[id] = v;
            else if (c) change(c, id, v);
            return v;
        });
    }

    function change(c, id, on) {
        if (typeof c.total === 'number' && !!c.ids[id] !== on) c.total += on ? 1 : -1;
        if (on) c.ids[id] = true; else delete c.ids[id];
    }

    // (the user's own playlists are in that list too: not saved ones)
    const READ = {
        playlist: { path: () => 'users/' + ctx.session.userId + '/playlistsAndFavoritePlaylists', page: LIST_PAGE, idOf: (w) => (isObj(w.playlist) && w.type !== 'USER_CREATED' && PL.ownOf(w.playlist, ctx.session && ctx.session.userId, w.type) !== true ? w.playlist.uuid : null) },
        mix: { path: () => 'favorites/mixes', v2: true, page: 50, idOf: (w) => w.id },
    };
    /** the pause before the next page; a question of the driver's (rd.hurry) ends the long one, and the wait for whatever else is on its way */
    function pause(rd) {
        const gap = rd.hurry ? ASKED_GAP_MS : GAP_MS;
        return new Promise((resolve) => {
            const t = setTimeout(() => { if (rd.hurry) resolve(); else api.quiet().then(resolve); }, gap);
            rd.wake = () => { clearTimeout(t); setTimeout(resolve, ASKED_GAP_MS); };
        }).then(() => { rd.wake = null; });
    }
    /** every favourite's id of a kind, read page by page into rd.ids; old: what was kept until now */
    function readIds(kind, rd, old) {
        const r = READ[kind] || { path: () => me() + KINDS[kind].path, newest: true, idOf: (w) => (isObj(w.item) && posInt(w.item.id) ? w.item.id : null) };
        const path = r.path(), page = r.page || PAGE;
        const ids = rd.ids, who = ctx.account;
        let n = 0, was = null, moved = false;
        const got = (all, total, complete) => {
            const v = { ids: all, total: total, complete: complete, at: ctx.mono() };
            Object.keys(rd.changed).forEach((i) => change(v, i, rd.changed[i]));
            // the list moved while it was read, one may be missing: read whole again at the next question
            return moved ? Object.assign(v, { total: null, at: -Infinity }) : v;
        };
        function step(offset) {
            if (ctx.account !== who) return Promise.reject(ctx.gone(who));
            const q = Object.assign({ offset: offset, limit: page }, r.newest ? { order: 'DATE', orderDirection: 'DESC' } : {});
            return api.get(path, q, { v2: r.v2, background: !rd.hurry }).then((json) => {
                const items = isObj(json) && Array.isArray(json.items) ? json.items : [];
                const here = items.map((w) => (isObj(w) ? r.idOf(w) : null)).filter(Boolean);
                here.forEach((i) => { ids[i] = true; });
                rd.look();
                n += items.length;
                const total = isObj(json) && typeof json.totalNumberOfItems === 'number' ? json.totalNumberOfItems : null;
                const end = !items.length || (total !== null ? offset + items.length >= total : false);
                if (was !== null && total !== was) moved = true;
                was = total;
                // (as many as before and no new one among the newest: nothing was put in, so nothing taken out)
                if (!offset && r.newest && old && total !== null && total === old.total && here.every((i) => old.ids[i])) return got(old.ids, total, old.complete);
                if (end) return got(ids, total, true);
                if (n >= MAX_IDS) return got(ids, total, false);
                return pause(rd).then(() => step(offset + items.length));
            });
        }
        if (kind !== 'playlist') return step(0);
        // (the folders not read: what is listed is known, the rest is not, and the next question reads again)
        const inFolders = folders.everyPlaylist().catch((e) => {
            if (e.code === 'login-expired' || e.code === 'not-logged-in') throw e;
            ctx.log('tidal: playlists in folders not read: ' + e.message);
            return null;
        });
        return Promise.all([step(0), inFolders]).then((r) => {
            if (!r[1]) return Object.assign(r[0], { complete: false, at: -Infinity });
            Object.keys(r[1]).forEach((i) => { if (rd.changed[i] !== false) ids[i] = true; });
            return r[0];
        });
    }

    function isFavorite(kind, id, background) {
        if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) return bad(BAD_KIND);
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
            const n = { ids: {}, changed: {}, hurry: !background, wake: null, asked: [] }, mine = () => kept[kind] === n;
            // those asked for that are there already
            n.look = () => { n.asked = n.asked.filter((q) => { const there = n.ids[q.id] && n.changed[q.id] !== false; if (there) q.found(true); return !there; }); };
            kept[kind] = n;
            n.pending = readIds(kind, n, c).then((v) => { if (mine()) kept[kind] = v; return v; }, (e) => { if (mine()) { if (c) kept[kind] = c; else delete kept[kind]; } throw e; });
        }
        const rd = kept[kind];
        if (!background && !rd.hurry) { rd.hurry = true; if (rd.wake) rd.wake(); }
        const found = new Promise((resolve) => rd.asked.push({ id: id, found: resolve }));
        rd.look();
        return Promise.race([rd.pending.then(answer), found]);
    }

    /** the login gone, or another one: nothing kept */
    function clear() { Object.keys(kept).forEach((k) => { delete kept[k]; }); }

    return { setFavorite: setFavorite, isFavorite: isFavorite, clear: clear };
}

module.exports = { createFavorite: createFavorite, KEEP_MS: KEEP_MS };

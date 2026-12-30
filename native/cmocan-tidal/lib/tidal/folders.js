'use strict';
/**
 * folders.js - contract 7: the folders the account keeps playlists in (tidalapi 0.9.0 user.py playlist_folders and
 * playlist.py Folder.items): GET v2 my-collection/playlists/folders. Read only: nothing here makes, renames, fills or
 * removes a folder.
 *
 *   folders(offset, limit) -> Promise<{ items: [{ id, title, numberOfPlaylists }], total }>   those at the top, by name
 *   folder(folderId, offset, limit) -> Promise<{ items: playlists, total }>   the playlists in one (a folder in it is not shown);
 *                              TIDAL has none of that id: not-found
 *       A playlist's `own` is from its creator alone: this list does not say, as the account's listing does, who made it.
 *
 *   everyPlaylist() -> Promise<{ <uuid>: true }>   the playlists in all folders, those in a folder's folders too, read now; a
 *                              question for the top and two for each folder (its playlists, the folders in it: its count does not
 *                              tell whether there are any), AT_ONCE at a time, whoever asks. Not certain to be all of them (TIDAL
 *                              counts more than came): not-available
 *
 * TIDAL pages these with a cursor, not an offset: each question starts at the top and ends once it has what was asked for.
 * total is TIDAL's count until the end was reached, then what there is. A cursor that comes again ends the list.
 * Node 8.9.4.
 */
const E = require('./errors');
const LIB = require('./library');

const PATH = 'my-collection/playlists/folders';
const PAGE = 50, MAX_PAGES = 20;    // tidalapi: 50 at most
const MAX_FOLDERS = 200;
const AT_ONCE = 3;      // netx has 6 connections: a track's address must not wait behind the folders, nor its connect timer run out
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const countOf = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? Math.floor(v) : 0);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function mapFolder(x) {
    const d = isObj(x) && isObj(x.data) ? x.data : null, id = d ? text(d.id) : '';
    if (!ID.test(id)) return null;
    return { id: id, title: text(x.name) || text(d.name) || 'Untitled', numberOfPlaylists: countOf(d.totalNumberOfItems) };
}

function createFolders(ctx, api) {
    /** what is in folderId of one sort (FOLDER, PLAYLIST) */
    function read(folderId, only, map, offset, limit) {
        const pg = LIB.paging(offset, limit);
        if (!pg) return LIB.bad('offset or limit out of range');
        if (!ctx.session) return LIB.needLogin();
        const out = [], seen = {}, enough = pg.offset + pg.limit;
        const step = (cursor, pages) => {
            const q = { folderId: folderId, offset: 0, limit: PAGE, order: 'NAME', includeOnly: only };
            if (cursor) q.cursor = cursor;
            return api.get(PATH, q, { v2: true }).then((json) => {
                const j = isObj(json) ? json : {}, raw = Array.isArray(j.items) ? j.items : [], next = text(j.cursor);
                raw.forEach((x) => { const m = map(x); if (m) out.push(m); });
                if (!next || seen[next] || !raw.length || pages >= MAX_PAGES) return LIB.slice(out, pg);
                if (out.length >= enough && countOf(j.totalNumberOfItems)) {
                    // (there is more, whatever the count says)
                    return { items: LIB.slice(out, pg).items, total: Math.max(countOf(j.totalNumberOfItems), enough + 1) };
                }
                seen[next] = true;
                return step(next, pages + 1);
            });
        };
        return step(null, 1);
    }

    let running = 0;
    const waiting = [];
    /** fn(), a promise, when fewer than AT_ONCE of these run */
    function inTurn(fn) {
        return new Promise((resolve) => { waiting.push(resolve); next(); }).then(fn).then((v) => { running -= 1; next(); return v; }, (e) => { running -= 1; next(); throw e; });
    }
    function next() { if (running < AT_ONCE && waiting.length) { running += 1; waiting.shift()(); } }

    /** all that is in folderId of one sort, or not-available: [data]; walk: { who, over }, over: nothing more is asked */
    function all(folderId, only, walk) {
        const out = [], seen = {}, no = () => E.tidalError('not-available', 'the folders could not be read to the end');
        const step = (cursor, pages) => {
            const q = { folderId: folderId, offset: 0, limit: PAGE, order: 'NAME', includeOnly: only };
            if (cursor) q.cursor = cursor;
            return inTurn(() => {
                if (walk.over || ctx.account !== walk.who) throw no();
                return api.get(PATH, q, { v2: true });
            }).then((json) => {
                const raw = isObj(json) && Array.isArray(json.items) ? json.items : null, next = raw ? text(json.cursor) : '';
                if (!raw || !raw.every((x) => isObj(x) && isObj(x.data))) throw no();
                raw.forEach((x) => out.push(x.data));
                if (!next || !raw.length) {
                    if (countOf(json.totalNumberOfItems) > out.length) throw no();
                    return out;
                }
                if (seen[next] || pages >= MAX_PAGES) throw no();
                seen[next] = true;
                return step(next, pages + 1);
            });
        };
        return step(null, 1);
    }
    function everyPlaylist() {
        if (!ctx.session) return LIB.needLogin();
        const uuids = {}, been = {}, walk = { who: ctx.account, over: false }, no = () => E.tidalError('not-available', 'the folders could not be read');
        const inside = (d) => {
            const id = text(d.id);
            if (!ID.test(id) || Object.keys(been).length >= MAX_FOLDERS) throw no();
            if (been[id]) return undefined;
            been[id] = true;
            return all(id, 'PLAYLIST', walk).then((lists) => {
                lists.forEach((p) => { if (!text(p.uuid)) throw no(); uuids[text(p.uuid)] = true; });
                return under(id);
            });
        };
        const under = (id) => all(id, 'FOLDER', walk).then((dirs) => Promise.all(dirs.map(inside)));
        return under('root').then(() => uuids, (e) => { walk.over = true; throw e; });
    }

    return {
        everyPlaylist: everyPlaylist,
        folders: (offset, limit) => read('root', 'FOLDER', mapFolder, offset, limit),
        folder: (id, offset, limit) => (typeof id === 'string' && ID.test(id)
            ? read(id, 'PLAYLIST', (x) => (isObj(x) ? LIB.mapOwned(x.data, ctx.session && ctx.session.userId) : null), offset, limit) : LIB.bad('bad folder id')),
    };
}

module.exports = { createFolders: createFolders };

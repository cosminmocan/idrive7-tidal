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
 *                              question for the top and one for each folder. Not certain to be all of them: not-available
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

    /** all that is in folderId of one sort, or not-available: [data] */
    function all(folderId, only) {
        const out = [], seen = {}, no = () => E.tidalError('not-available', 'the folders could not be read to the end');
        const step = (cursor, pages) => {
            const q = { folderId: folderId, offset: 0, limit: PAGE, order: 'NAME', includeOnly: only };
            if (cursor) q.cursor = cursor;
            return api.get(PATH, q, { v2: true }).then((json) => {
                const raw = isObj(json) && Array.isArray(json.items) ? json.items : null, next = raw ? text(json.cursor) : '';
                if (!raw || !raw.every((x) => isObj(x) && isObj(x.data))) throw no();
                raw.forEach((x) => out.push(x.data));
                // (a full page, more counted, and no word of where it goes on)
                if (!next && raw.length >= PAGE && countOf(json.totalNumberOfItems) > out.length) throw no();
                if (!next || !raw.length) return out;
                if (seen[next] || pages >= MAX_PAGES) throw no();
                seen[next] = true;
                return step(next, pages + 1);
            });
        };
        return step(null, 1);
    }
    function everyPlaylist() {
        if (!ctx.session) return LIB.needLogin();
        const uuids = {}, been = {}, no = () => E.tidalError('not-available', 'the folders could not be read');
        const inside = (d) => {
            const id = text(d.id);
            if (!ID.test(id) || Object.keys(been).length >= MAX_FOLDERS) throw no();
            if (been[id]) return undefined;
            been[id] = true;
            return all(id, 'PLAYLIST').then((lists) => {
                lists.forEach((p) => { if (!text(p.uuid)) throw no(); uuids[text(p.uuid)] = true; });
                return d.totalNumberOfItems === lists.length ? undefined : under(id);
            });
        };
        const under = (id) => all(id, 'FOLDER').then((dirs) => Promise.all(dirs.map(inside)));
        return under('root').then(() => uuids);
    }

    return {
        everyPlaylist: everyPlaylist,
        folders: (offset, limit) => read('root', 'FOLDER', mapFolder, offset, limit),
        folder: (id, offset, limit) => (typeof id === 'string' && ID.test(id)
            ? read(id, 'PLAYLIST', (x) => (isObj(x) ? LIB.mapOwned(x.data, ctx.session && ctx.session.userId) : null), offset, limit) : LIB.bad('bad folder id')),
    };
}

module.exports = { createFolders: createFolders };

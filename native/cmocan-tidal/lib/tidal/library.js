'use strict';
/**
 * library.js - favourites, playlists, albums, mixes, search and an artist's tracks (tidalapi 0.9.0 user.py Favorites,
 * playlist.py, album.py, mix.py, artist.py, session.py search and mixes), mapped to the objects of docs/PROTOCOL.md
 * ("Objects").
 *
 * Search (task S3) asks for one kind a request: tracks, albums, artists, playlists or videos (TIDAL's `types`: one of
 * TRACKS, ALBUMS, ARTISTS, PLAYLISTS, VIDEOS; its answer has a section of that name with items and
 * totalNumberOfItems). An artist's tracks are its top tracks (artists/<id>/toptracks).
 *
 * Videos (contract 4): favourite videos (users/<id>/favorites/videos), and the videos among a playlist's items
 * (playlists/<uuid>/items, tidalapi playlist.py items(): each { item, type: 'track' | 'video' }) and a mix page's
 * lists are `kind: 'video'` items: album null, coverId the video's picture (imageId). A track stays as it was (no
 * kind). An item of a type that is neither is dropped.
 *
 * A list is fetched in pages of at most pageSize until `limit` items, the end of the list, or MAX_PAGES requests.
 * The mixes and a mix's tracks come whole in one page (TIDAL's /pages): the module pages them itself, with total.
 * Contract 7: a playlist says whether it is the account's own (`own`, playlist.js; absent when TIDAL does not say), and the
 * saved mixes (v2 favorites/mixes) come after the daily ones; when TIDAL refuses those, the daily ones alone; when not
 * all of them are there within SAVED_MIXES_MS, or a page of them fails, the ones that came, with `partial: true`; the reading goes
 * on, and the next question gets what it found.
 * An item that cannot be read is dropped; a track that cannot be streamed is kept with streamReady false.
 */
const E = require('./errors');
const { ownOf } = require('./playlist');

const MAX_PAGES = 10;
const MAX_LIMIT = 100;
const MAX_SAVED_MIXES = 500;
const SAVED_MIXES_MS = 8000;  // the app waits 15 s for the whole answer: the daily ones must not be lost to these
const SAVED_KEEP_MS = 60000;  // a reading that ended after nobody waited for it any more is good for the next question
const PLAYLISTS_PAGE = 50; // tidalapi: playlistsAndFavoritePlaylists "is limited to 50 by TIDAL"
const UUID = /^[0-9A-Za-z-]{1,64}$/;
const MIX_ID = /^[0-9A-Za-z_-]{1,64}$/;
// tidalapi types.py ItemOrder, AlbumOrder, ArtistOrder, VideoOrder: how favourites can be sorted; dates newest first, the rest A to Z
// (short to long)
const ORDERS = { tracks: ['DATE', 'NAME', 'ARTIST', 'ALBUM', 'LENGTH'], albums: ['DATE', 'NAME', 'ARTIST', 'RELEASE_DATE'], artists: ['DATE', 'NAME'], videos: ['DATE', 'NAME', 'ARTIST'] };
const NEWEST_FIRST = ['DATE', 'RELEASE_DATE'];
const RESOURCE_IMAGE = /resources\.tidal\.com\/images\/([0-9a-f]{8})\/([0-9a-f]{4})\/([0-9a-f]{4})\/([0-9a-f]{4})\/([0-9a-f]{12})\//i;

/* ---------- mapping ---------- */

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const posInt = (v) => (typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1 ? v : null);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const titleOf = (o) => text(o.title) || 'Untitled';
const countOf = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : 0);

function artistsOf(o) {
    const names = (Array.isArray(o.artists) ? o.artists : []).filter((a) => isObj(a) && text(a.name)).map((a) => text(a.name));
    if (!names.length && isObj(o.artist) && text(o.artist.name)) names.push(text(o.artist.name));
    return names;
}
/** the first named artist's id (the one artistsOf names first), for "Go to artist"; null when TIDAL gives none */
function artistIdOf(o) {
    const first = (Array.isArray(o.artists) ? o.artists : []).filter((a) => isObj(a) && text(a.name))[0];
    const a = first || (isObj(o.artist) && text(o.artist.name) ? o.artist : null);
    return a ? posInt(a.id) : null;
}
/** out with artistId when there is one (optional in the contract) */
function withArtist(out, o) {
    const id = artistIdOf(o);
    return id ? Object.assign(out, { artistId: id }) : out;
}

function track(t) {
    if (!isObj(t)) return null;
    if (typeof t.type === 'string' && !/track/i.test(t.type)) return null; // a video in a mixed list
    const id = posInt(t.id);
    if (!id) return null;
    let title = titleOf(t);
    const version = text(t.version);
    if (version && title.indexOf(version) < 0) title += ' (' + version + ')';
    const album = isObj(t.album) && posInt(t.album.id) ? { id: t.album.id, title: text(t.album.title) } : null;
    return withArtist({
        id: id, title: title, artists: artistsOf(t), album: album,
        coverId: isObj(t.album) && text(t.album.cover) ? text(t.album.cover) : null,
        duration: Math.max(0, Math.round(Number(t.duration) || 0)),
        streamReady: t.streamReady === true && t.allowStreaming !== false,
        explicit: t.explicit === true,
    }, t);
}

/** a video (tidalapi media.py Video.parse_video): type "Music Video" in mixed lists */
function video(v) {
    if (!isObj(v)) return null;
    const id = posInt(v.id);
    if (!id) return null;
    return withArtist({
        kind: 'video', id: id, title: titleOf(v), artists: artistsOf(v), album: null,
        coverId: text(v.imageId) || null,
        duration: Math.max(0, Math.round(Number(v.duration) || 0)),
        streamReady: v.streamReady === true && v.allowStreaming !== false,
        explicit: v.explicit === true,
    }, v);
}

/**
 * an item of a list that holds both (tidalapi media.py parse_media): `hint` is the wrapper's type ('track', 'video'),
 * else the object's own type (none or Track: a track; one naming video: a video); anything else is dropped
 */
function media(x, hint) {
    if (!isObj(x)) return null;
    const h = String(hint || '').toLowerCase();
    if (h === 'video') return video(x);
    if (h === 'track') return track(x);
    if (h) return null;
    if (x.type === undefined || x.type === null || /track/i.test(String(x.type))) return track(x);
    if (/video/i.test(String(x.type))) return video(x);
    return null;
}
/** a wrapped item ({ item, type }), as playlists/<uuid>/items gives them */
function wrapped(w) { return isObj(w) ? media(w.item, w.type) : null; }

function album(a) {
    if (!isObj(a) || !posInt(a.id)) return null;
    return withArtist({ id: a.id, title: titleOf(a), artists: artistsOf(a), coverId: text(a.cover) || null, numberOfTracks: countOf(a.numberOfTracks) }, a);
}

/** an artist (tidalapi artist.py): its picture's id is a cover id (resources.tidal.com/images, 320 x 320 exists) */
function artist(a) {
    if (!isObj(a) || !posInt(a.id) || !text(a.name)) return null;
    return { id: a.id, name: text(a.name), coverId: text(a.picture) || null };
}

function playlist(p) {
    if (!isObj(p) || typeof p.uuid !== 'string' || !UUID.test(p.uuid)) return null;
    // only the square picture is 320 x 320; the wide one is not a cover
    return { uuid: p.uuid, title: titleOf(p), numberOfTracks: countOf(p.numberOfTracks), coverId: text(p.squareImage) || null };
}

/** a playlist with whose it is; listedAs: the type of TIDAL's wrapper around it in the account's listing (playlist.js ownOf) */
function owned(p, userId, listedAs) {
    const out = playlist(p), own = out && userId ? ownOf(p, userId, listedAs) : undefined;
    return out && own !== undefined ? Object.assign(out, { own: own }) : out;
}

/** a mix's pictures are addresses; when one is a resources.tidal.com image, its id is a cover id */
function mixCover(m) {
    const imgs = isObj(m.images) ? m.images : {};
    const urls = ['SMALL', 'MEDIUM', 'LARGE'].map((k) => imgs[k]).concat(Array.isArray(m.mixImages) ? m.mixImages : [])
        .map((i) => (isObj(i) ? i.url : null)).filter((u) => typeof u === 'string');
    for (let i = 0; i < urls.length; i++) {
        const r = RESOURCE_IMAGE.exec(urls[i]);
        if (r) return r.slice(1, 6).join('-').toLowerCase();
    }
    return null;
}

function mix(m) {
    if (!isObj(m)) return null;
    const id = typeof m.id === 'number' ? String(m.id) : text(m.id);
    if (!id) return null;
    // (a saved mix, v2, may have its words in titleTextInfo and subTitleTextInfo)
    const words = (k) => text(m[k]) || (isObj(m[k + 'TextInfo']) ? text(m[k + 'TextInfo'].text) : '');
    const out = { id: id, title: words('title') || 'Untitled' }, sub = words('subTitle') || (isObj(m.subtitleTextInfo) ? text(m.subtitleTextInfo.text) : '');
    if (sub) out.subTitle = sub;
    out.coverId = mixCover(m);
    return out;
}

/** the modules of a /pages answer */
function modules(json) {
    const rows = isObj(json) && Array.isArray(json.rows) ? json.rows : [];
    const out = [];
    rows.forEach((r) => { if (isObj(r) && Array.isArray(r.modules)) r.modules.forEach((m) => { if (isObj(m)) out.push(m); }); });
    return out;
}

/* ---------- arguments ---------- */

const bad = (msg) => Promise.reject(E.tidalError('bad-request', msg));
function paging(offset, limit) {
    const o = offset === undefined || offset === null ? 0 : offset;
    const l = limit === undefined || limit === null ? 50 : limit;
    if (!(typeof o === 'number' && Math.floor(o) === o && o >= 0 && o < 1e7)) return null;
    if (!(typeof l === 'number' && Math.floor(l) === l && l >= 1 && l <= MAX_LIMIT)) return null;
    return { offset: o, limit: l };
}

/** a list TIDAL sends whole (a page's module): it is paged here; total is what it can give */
function slice(items, pg) {
    return { items: items.slice(pg.offset, pg.offset + pg.limit), total: items.length };
}

const loggedOut = () => Promise.reject(E.tidalError('not-logged-in', 'not logged in'));

function createLibrary(ctx, api, o) {
    const pageSize = Math.max(1, (o && o.pageSize) || 50);

    /** one list from as many pages as needed; pick(json) -> { items: raw[], total } */
    function paged(path, params, pg, pick, map, maxPage, v2) {
        const size = Math.min(pageSize, maxPage || pageSize);
        const out = [];
        let total;
        let pages = 0;
        function step(off) {
            const want = Math.min(size, pg.limit - (off - pg.offset));
            pages++;
            return api.get(path, Object.assign({}, params, { offset: off, limit: want }), { v2: v2 }).then((json) => {
                const p = pick(isObj(json) ? json : {}) || {};
                const raw = Array.isArray(p.items) ? p.items.slice(0, want) : [];
                if (typeof p.total === 'number' && isFinite(p.total) && p.total >= 0) total = Math.floor(p.total);
                raw.forEach((x) => { const m = map(x); if (m) out.push(m); });
                const got = raw.length;
                const end = got === 0 || off + got - pg.offset >= pg.limit || (total !== undefined ? off + got >= total : got < want) || pages >= MAX_PAGES;
                return end ? undefined : step(off + got);
            });
        }
        return step(pg.offset).then(() => (total === undefined ? { items: out } : { items: out, total: total }));
    }
    const unwrap = (key) => (json) => ({ items: (Array.isArray(json.items) ? json.items : []).map((i) => (isObj(i) ? i[key] : null)), total: json.totalNumberOfItems });
    const plain = (json) => ({ items: json.items, total: json.totalNumberOfItems });
    const me = () => 'users/' + ctx.session.userId + '/';
    const needLogin = () => (ctx.session ? null : loggedOut());

    const FAVORITES = { tracks: track, albums: album, artists: artist, videos: video };
    function favorites(kind, offset, limit, order) {
        if (!FAVORITES.hasOwnProperty(kind)) return bad('kind must be tracks, albums, artists or videos');
        const by = order === undefined ? 'DATE' : order;
        if (ORDERS[kind].indexOf(by) < 0) return bad('order must be one of ' + ORDERS[kind].join(', '));
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged(me() + 'favorites/' + kind, { order: by, orderDirection: NEWEST_FIRST.indexOf(by) >= 0 ? 'DESC' : 'ASC' }, pg, unwrap('item'), FAVORITES[kind]);
    }

    const mine = (p, listedAs) => owned(p, ctx.session && ctx.session.userId, listedAs);
    /** the account's playlists, its own and the saved ones; own: only its own (what a track can be saved to) */
    function playlists(offset, limit, own) {
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        if (own) return needLogin() || paged(me() + 'playlists', {}, pg, plain, (p) => mine(p, 'USER_CREATED'), PLAYLISTS_PAGE);
        return needLogin() || paged(me() + 'playlistsAndFavoritePlaylists', {}, pg, plain, (w) => (isObj(w) ? mine(w.playlist, w.type || null) : null), PLAYLISTS_PAGE);
    }

    function playlistTracks(uuid, offset, limit) {
        if (typeof uuid !== 'string' || !UUID.test(uuid)) return bad('bad playlist uuid');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        // items, not tracks: the playlist's videos too (tidalapi playlist.py items())
        return needLogin() || paged('playlists/' + uuid + '/items', {}, pg, plain, wrapped);
    }

    function albumTracks(albumId, offset, limit) {
        if (!posInt(albumId)) return bad('bad album id');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged('albums/' + albumId + '/tracks', {}, pg, plain, track);
    }

    let reading = null;     // the saved mixes on their way: { items, whole, over, at, ended: Promise }
    /** the saved mixes read anew, a page after the other; what came so far is in items */
    function readSaved() {
        const r = { items: [], whole: false, over: false, at: 0, ended: null };
        const end = (whole) => { r.whole = whole; r.over = true; r.at = ctx.mono(); };
        r.ended = paged('favorites/mixes', {}, { offset: 0, limit: MAX_SAVED_MIXES }, plain, (x) => { const m = mix(x); if (m) r.items.push(m); return m; }, undefined, true).then(() => end(true), (e) => {
            ctx.log('tidal: saved mixes not read: ' + e.message);
            // a refusal is TIDAL's answer; anything else may be different the next time
            end([401, 403, 404].indexOf(e.status) >= 0 && e.code !== 'rate-limited');
        });
        return r;
    }
    /** { items, partial }: waits SAVED_MIXES_MS at most */
    function savedMixes() {
        if (!reading || (reading.over && (!reading.whole || ctx.mono() - reading.at > SAVED_KEEP_MS))) reading = readSaved();
        const r = reading;
        let timer = null;
        const late = new Promise((resolve) => { timer = setTimeout(resolve, SAVED_MIXES_MS); });
        return Promise.race([r.ended, late]).then(() => {
            clearTimeout(timer);
            if (r.over && reading === r) reading = null;
            return { items: r.items.slice(), partial: !r.whole };
        });
    }
    /** a mix saved or taken out, a logout: what is on its way is from before */
    function forgetSaved() { reading = null; }

    function mixes(offset, limit) {
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        if (!ctx.session) return needLogin();
        const saved = savedMixes();
        return Promise.all([api.get('pages/my_collection_my_mixes', { deviceType: 'BROWSER' }), saved]).then((r) => {
            const json = r[0], items = [];
            modules(json).filter((m) => m.type === 'MIX_LIST' && isObj(m.pagedList)).forEach((m) => {
                (Array.isArray(m.pagedList.items) ? m.pagedList.items : []).forEach((x) => { const v = mix(x); if (v) items.push(v); });
            });
            const daily = {};
            items.forEach((m) => { daily[m.id] = true; });
            const out = slice(items.concat(r[1].items.filter((m) => !daily[m.id])), pg);
            return r[1].partial ? Object.assign(out, { partial: true }) : out;
        });
    }

    function mixTracks(mixId, offset, limit) {
        if (typeof mixId !== 'string' || !MIX_ID.test(mixId)) return bad('bad mix id');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || api.get('pages/mix', { mixId: mixId, deviceType: 'BROWSER' }).then((json) => {
            // a mix's list: TRACK_LIST (tracks, and videos by their type), VIDEO_LIST (a video mix), MIXED_TYPES_LIST
            const LISTS = { TRACK_LIST: null, VIDEO_LIST: 'video', MIXED_TYPES_LIST: null };
            const list = modules(json).filter((m) => LISTS.hasOwnProperty(m.type) && isObj(m.pagedList))[0];
            // tidalapi: a page without its track list means the mix is not there
            if (!list) throw E.tidalError('not-found', 'no such mix: ' + mixId);
            const hint = LISTS[list.type];
            const items = Array.isArray(list.pagedList.items) ? list.pagedList.items : [];
            // a mixed list wraps its items as { item, type: 'TRACK' | 'VIDEO' }
            return slice(items.map((x) => (isObj(x) && isObj(x.item) && typeof x.type === 'string' ? wrapped(x) : media(x, hint))).filter(Boolean), pg);
        });
    }

    /** one track by id (tidalapi media.py Track._get: GET tracks/<id>), for "now playing" after a restart */
    function oneTrack(trackId) {
        if (!posInt(trackId)) return bad('bad track id');
        return needLogin() || api.get('tracks/' + trackId, {}).then((json) => {
            const t = track(json);
            if (!t || t.id !== trackId) throw E.tidalError('not-found', 'no such track: ' + trackId);
            return t;
        });
    }

    /** one video by id (tidalapi media.py Video._get: GET videos/<id>), for "now playing" after a restart */
    function oneVideo(videoId) {
        if (!posInt(videoId)) return bad('bad video id');
        return needLogin() || api.get('videos/' + videoId, {}).then((json) => {
            const v = isObj(json) && (json.type === undefined || /video/i.test(String(json.type))) ? video(json) : null;
            if (!v || v.id !== videoId) throw E.tidalError('not-found', 'no such video: ' + videoId);
            return v;
        });
    }

    /** the artist's top tracks (tidalapi artist.py get_top_tracks: GET artists/<id>/toptracks); 404: not-found */
    function artistTracks(artistId, offset, limit) {
        if (!posInt(artistId)) return bad('bad artist id');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged('artists/' + artistId + '/toptracks', {}, pg, plain, track);
    }

    /** an artist's albums, or its singles and EPs (artist.py get_albums, get_ep_singles) */
    function artistAlbums(artistId, offset, limit, filter) {
        if (!posInt(artistId)) return bad('bad artist id');
        if (filter !== undefined && filter !== 'EPSANDSINGLES') return bad('filter must be EPSANDSINGLES or absent');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged('artists/' + artistId + '/albums', filter ? { filter: filter } : {}, pg, plain, album);
    }

    /** an artist's music videos (artist.py get_videos) */
    function artistVideos(artistId, offset, limit) {
        if (!posInt(artistId)) return bad('bad artist id');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged('artists/' + artistId + '/videos', {}, pg, plain, video);
    }

    /** albums like an album, artists like an artist (album.py similar, artist.py get_similar); TIDAL's 404: it has none, an empty list */
    const SIMILAR = { album: album, artist: artist };
    function similar(kind, id, offset, limit) {
        if (!SIMILAR.hasOwnProperty(kind)) return bad('kind must be album or artist');
        if (!posInt(id)) return bad('bad id');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged(kind + 's/' + id + '/similar', {}, pg, plain, SIMILAR[kind]).catch((e) => {
            if (e && e.code === 'not-found') return { items: [], total: 0 };
            throw e;
        });
    }

    // kind -> TIDAL's type (also the answer's section, in lower case) and the item's mapping
    const SEARCH = { tracks: track, albums: album, artists: artist, playlists: (p) => mine(p), videos: video };
    function search(query, offset, limit, kind) {
        if (typeof query !== 'string' || !query.trim() || query.length > 200) return bad('query must be 1 to 200 characters');
        const k = kind === undefined ? 'tracks' : kind;
        if (typeof k !== 'string' || !SEARCH.hasOwnProperty(k)) return bad('kind must be tracks, albums, artists, playlists or videos');
        const pg = paging(offset, limit);
        if (!pg) return bad('offset or limit out of range');
        return needLogin() || paged('search', { query: query, types: k.toUpperCase() }, pg,
            (json) => (isObj(json[k]) ? plain(json[k]) : { items: [] }), SEARCH[k]);
    }

    return { favorites: favorites, playlists: playlists, playlist: playlistTracks, album: albumTracks, mixes: mixes, forgetSaved: forgetSaved, mix: mixTracks, track: oneTrack,
        video: oneVideo, search: search, artist: artistTracks,
        artistAlbums: artistAlbums, artistVideos: artistVideos, similar: similar };
}

module.exports = { createLibrary: createLibrary, ORDERS: ORDERS, mapTrack: track, mapVideo: video, mapMedia: media, mapAlbum: album, mapPlaylist: playlist, mapMix: mix, mapArtist: artist, mapOwned: owned,
    modules: modules, paging: paging, slice: slice, bad: bad, needLogin: loggedOut };

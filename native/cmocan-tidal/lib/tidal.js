'use strict';
/**
 * tidal.js - the TIDAL client (docs/INTERNAL-API.md, tasks A2 to A6): a port of the parts of python tidalapi
 * 0.9.0 the car needs. Runs in the root service (service.js); its netx goes through client.js, the tool's internet
 * uid (docs/INTERNAL-API.md, "Where each part runs"). Node 8.9.4.
 *
 *   const tidal = createTidal({ netx, sessionFile, coverDir });   // log; tests: baseUrls, now, mono, pageSize, coverCacheBytes
 *   tidal.loggedIn() / loginStart() / loginPoll() / loginCancel() / logout()
 *   tidal.favorites(kind, offset, limit, order) / playlists / playlist / album / mixes / mix / search -> { items, total }
 *   tidal.artistAlbums(artistId, offset, limit, filter) / artistVideos(artistId, offset, limit) / similar(kind, id, offset, limit)
 *       -> { items, total }   (contract 7; filter 'EPSANDSINGLES': its singles and EPs; kind 'album' | 'artist')
 *   tidal.track(trackId) -> track (GET tracks/<id>; not-found when TIDAL has none)
 *   tidal.video(videoId) -> video (GET videos/<id>; a `kind: 'video'` item)
 *   tidal.radio(trackId) -> { items, total } (the track's radio, up to 100 tracks, itself first; lib/tidal/radio.js)
 *   tidal.artistRadio(artistId) -> the same for an artist (contract 7)
 *   tidal.streamUrl(trackId, quality) -> { url, codec, quality }
 *   tidal.videoUrl(videoId, height) -> { url (the HLS master playlist), quality }
 *   tidal.cover(coverId) -> Buffer (JPEG 320x320, cached)
 *   tidal.setFavorite(kind, id, on) -> boolean / tidal.isFavorite(kind, id) -> boolean   (F1: lib/tidal/favorite.js)
 *       (contract 7: kinds 'playlist', a uuid, and 'mix', a mix id, too; the user's own playlists and folders are never removed)
 *   tidal.playlists(offset, limit, true) -> only the account's own / tidal.playlistAdd(uuid, trackId) -> true (added) | false (it was in it)
 *   tidal.lyrics(trackId) -> { lines, plain, provider } (GET tracks/<id>/lyrics, task F5; TIDAL's 404: both null)
 *   tidal._get(path, params)   // the raw API GET (diagnostics, tests)
 *   tidal._answer(path, params, { v2 }) -> { json, headers }
 *
 * Every rejection is an Error with a control-socket code (lib/tidal/errors.js).
 */
const C = require('./tidal/config');
const createSessionStore = require('./tidal/session').createSessionStore;
const createLogin = require('./tidal/login').createLogin;
const createApi = require('./tidal/api').createApi;
const createLibrary = require('./tidal/library').createLibrary;
const createStream = require('./tidal/stream').createStream;
const createCovers = require('./tidal/covers').createCovers;
const createRadio = require('./tidal/radio').createRadio;
const createFavorite = require('./tidal/favorite').createFavorite;
const createPlaylist = require('./tidal/playlist').createPlaylist;
const createBrowse = require('./tidal/browse').createBrowse;
const createFolders = require('./tidal/folders').createFolders;
const createLyrics = require('./tidal/lyrics').createLyrics;

function createTidal(o) {
    const opts = o || {};
    if (!opts.netx) throw new Error('createTidal: netx is required');
    const store = createSessionStore(opts.sessionFile || '/var/opt/cmocan-tidal/state/session.json');
    const coverDir = opts.coverDir || '/var/opt/cmocan-tidal/state/covers';
    const ctx = {
        netx: opts.netx,
        baseUrls: Object.assign({}, C.BASE_URLS, opts.baseUrls || {}),
        now: opts.now || Date.now,                                  // the time of day: the session's expiry
        mono: opts.mono || opts.now || require('../mono'),          // how long to wait, how old (mono.js)
        log: opts.log || function () {},
        session: store.load(),
    };
    ctx.loggedIn = () => !!ctx.session;
    ctx.setSession = (s) => {
        try { ctx.session = store.save(s); } catch (e) {
            // a disk that refuses the file must not lose the login: keep it in memory for this run
            ctx.log('tidal: could not save the session: ' + e.message);
            ctx.session = Object.assign({ version: 1, tokenType: 'Bearer' }, s);
        }
    };
    ctx.dropSession = () => { ctx.session = null; store.remove(); };

    const login = createLogin(ctx);
    const api = createApi(ctx);
    const library = createLibrary(ctx, api, { pageSize: opts.pageSize });
    const stream = createStream(ctx, api);
    const covers = createCovers(ctx, { dir: coverDir, cacheBytes: opts.coverCacheBytes });
    const radio = createRadio(ctx, api, library, { pageSize: opts.pageSize });
    const playlist = createPlaylist(ctx, api);
    const favorite = createFavorite(ctx, api, playlist);
    const browse = createBrowse(ctx, api);
    const folders = createFolders(ctx, api);
    const lyrics = createLyrics(ctx, api);

    function logout() {
        login.cancel();
        ctx.dropSession();
        covers.clear();
        favorite.clear();
        browse.clear();
        library.forgetSaved();
        return Promise.resolve();
    }

    return {
        loggedIn: ctx.loggedIn,
        loginStart: () => login.start(),
        loginPoll: () => login.poll(),
        // a pending login stopped: the next loginPoll() answers 'expired'
        loginCancel: () => { login.cancel(); },
        logout: logout,
        favorites: library.favorites,
        playlists: library.playlists,
        playlist: library.playlist,
        album: library.album,
        mixes: library.mixes,
        mix: library.mix,
        track: library.track,
        video: library.video,
        search: library.search,
        artist: library.artist,
        artistAlbums: library.artistAlbums,
        artistVideos: library.artistVideos,
        similar: library.similar,
        browse: browse.browse,
        folders: folders.folders,
        folder: folders.folder,
        radio: radio.track,
        artistRadio: radio.artist,
        streamUrl: stream.streamUrl,
        videoUrl: stream.videoUrl,
        cover: covers.cover,
        playlistAdd: playlist.playlistAdd,
        setFavorite: (kind, id, on) => {
            const forget = () => { if (kind === 'mix') library.forgetSaved(); };     // (failed: it may have been done all the same)
            return favorite.setFavorite(kind, id, on).then((v) => { forget(); return v; }, (e) => { forget(); throw e; });
        },
        isFavorite: favorite.isFavorite,
        lyrics: lyrics.lyrics,
        // the raw GET the library is built on (tools/live-check.js records fixtures with it)
        _get: (p, params) => api.get(p, params),
        // the same with the answer's headers, or at TIDAL's v2 API ({ v2: true })
        _answer: (p, params, o) => api.answer(p, params, o),
    };
}

module.exports = { createTidal: createTidal };

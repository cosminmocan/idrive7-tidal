'use strict';
/**
 * listview.js - the rows of the library home and of a list, where they go on the screen, and moving through them.
 * Pure (no drawing, no I/O): screens.js draws from it, nav.js moves with it.
 *
 *   rows(state)            the rows of the screen shown: [{ label, sub, right, kind, item, index, icon, off, playing,
 *                          coverId, video }] (off: a track that cannot be played, greyed and skipped by the knob;
 *                          playing: the track that is on; video: a music video, contract 4, drawn with a film mark)
 *   cursor(state)          { sel, top } of the screen shown
 *   visible(state)         how many rows the screen shows (6; search's results beside its keyboard: 5)
 *   kindOf(frame)          what a list's items are: its kind, or for search's results the kind searched for ('tracks',
 *                          'videos' (rows as tracks), 'albums', 'playlists', 'artists')
 *   move(cur, d, count, visible, skip)   one row per knob step, over the rows skip(i) says no to, stopping at both
 *                          ends; the selected row kept in view
 *   nextActs(state, i)     "Play next" for row i (F3): [{ type: 'play-next', itemId, kind, title }] for a track or video
 *                          that can be played, else []
 *   lastActs(state, i)     "Add to queue": the same with type 'play-last'
 *   albumActs, artistActs(state, i)   "Go to album" / "Go to artist" of a track, video or album row: [{ type: 'open-list',
 *                          ... }], [] when TIDAL gave no id or the list shown is that album or artist
 *   albumsActs, similarActs(state, i)   contract 7: the albums of an artist row, the albums like an album row, else []
 *   Moods and genres (contract 7, `browse`): a list of kind 'pages', its rows { page, title, of }: a press opens that page; of: what is in
 *                          a section, its word at the right
 *   FOLDERS                the 'open-list' act of the account's playlist folders (contract 7): a list of kind 'folders', its rows
 *                          { id, title, numberOfPlaylists }; a press lists the playlists in it. Folders are only looked into
 *   openAlbumsOf, openSinglesOf, openVideosOf(id, name), openSimilar(kind, id, title)   the 'open-list' acts of an artist's
 *                          albums, singles and EPs, videos; of the albums like an album, the artists like an artist
 *   saveActs(state, i)     "Save to..." of a track row (contract 7): [{ type: 'open-list', kind: 'picker', ... }], else []. That list's
 *                          rows: the track's favourites item, then the account's own playlists; a press on one closes the list
 *                          ('picker-done') and saves ('playlist-add' { uuid, trackId, title }, or the `favorite` command)
 *   favoriteActs(state, i) add row i (a track, video, album or artist; contract 7: somebody else's playlist, a mix) to the favourites or take it out: [{ type: 'command',
 *                          cmd: 'favorite', params: { kind, itemId, on }, then: 'favorite-done', say: true }], else []
 *   collectionActs(state, i, shuffle)   play all of row i (an album, playlist, mix or artist): [{ type: 'play-list', key,
 *                          title, source, shuffle }], else []
 *   shuffleActs(state)     the same, shuffled, for the track list shown (its caption's button); [] elsewhere
 *   playAll(state, list, items, shuffle, random)   the `play` act for a list's items, without those that cannot be played
 *                          (1000 at most; shuffled: from a random one), or null when none can
 *   albumOf, artistOf(track)   the 'open-list' act of its album / first artist, or null (now playing's taps)
 *   radioActs(state, i)    the radio of row i (F6): [{ type: 'radio', trackId, title, track }] for a track that can be
 *                          played, [{ type: 'radio', artistId, title }] for an artist (contract 7), else []
 *   artistRadio({ id, name })   that artist's radio act
 *   needMore(frame)        the next page to ask for ({ key, cmd, params }) when the selection, or the last row shown,
 *                          nears the end of what is loaded (every list command is paged: favorites, playlists, playlist,
 *                          album, mixes, mix, search, artist, artistAlbums, artistVideos, similar, browse, folders, folder), else null
 * Rows are 70 high from y 92 (docs/ui-redesign.md, section 3: six on a screen); search's results: 78 high from y 114
 * (its keyboard's rows, keyboard.js).
 * Node 8.9.4 syntax.
 */
const I = require('./i18n');
const M = require('./model');
const SO = require('./sort');

const Y0 = 92, ROW_H = 70, VISIBLE = 6;
const SEARCH_Y0 = 114, SEARCH_ROW_H = 78, SEARCH_VISIBLE = 5;
const PAGED = { favorites: true, playlists: true, playlist: true, album: true, mixes: true, mix: true, search: true, artist: true,
    artistAlbums: true, artistVideos: true, similar: true, browse: true, folders: true, folder: true, saved: true };
const PAGE = 50, MAX_PLAY = 1000;
const ON = ['playing', 'paused', 'buffering', 'loading'];

function mmss(sec) {
    if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) return '';
    const s = Math.floor(sec);
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
}
const joinArtists = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string').join(', ') : '');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const LIBRARY = [
    { label: 'Favourite tracks', icon: 'heart', act: { type: 'open-list', key: 'fav-tracks', title: 'Favourite tracks', kind: 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } } },
    { label: 'Favourite albums', icon: 'disc', act: { type: 'open-list', key: 'fav-albums', title: 'Favourite albums', kind: 'albums', source: { cmd: 'favorites', params: { kind: 'albums' } } } },
    { label: 'Favourite artists', icon: 'person', act: { type: 'open-list', key: 'fav-artists', title: 'Favourite artists', kind: 'artists', source: { cmd: 'favorites', params: { kind: 'artists' } } } },
    { label: 'Playlists', icon: 'list', act: { type: 'open-list', key: 'playlists', title: 'Playlists', kind: 'playlists', source: { cmd: 'playlists', params: {} } } },
    { label: 'Mixes', icon: 'mix', act: { type: 'open-list', key: 'mixes', title: 'Mixes', kind: 'mixes', source: { cmd: 'mixes', params: {} } } },
    { label: 'Search', icon: 'search', act: { type: 'open-search' } },
    // the favourite videos (contract 4): a list that plays as a track list does; under the six rows shown at once
    { label: 'Videos', icon: 'film', act: { type: 'open-list', key: 'fav-videos', title: 'Videos', kind: 'tracks', source: { cmd: 'favorites', params: { kind: 'videos' } } } },
    // contract 7: TIDAL's own lists, page by page
    { label: 'Moods & genres', icon: 'grid', act: { type: 'open-list', key: 'browse', title: 'Moods & genres', kind: 'pages', source: { cmd: 'browse', params: {} } } },
    // contract 8: the songs kept in the car, which play with no internet
    { label: 'Available offline', icon: 'saved', act: { type: 'open-list', key: 'saved', title: 'Available offline', kind: 'tracks', source: { cmd: 'saved', params: {} } } },
];

/** a list's or a queue's title: My music's own lists in the language in use, any other is TIDAL's */
function titleOf(f) { const r = LIBRARY.filter((x) => x.act.key && x.act.key === f.key)[0]; return r ? I.t(r.label) : f.kind === 'folders' ? I.t('Folders') : f.title; }
function frameOf(s) { return s.stack.length ? s.stack[s.stack.length - 1] : null; }
/** what the list's items are: search's results are of the kind searched for (videos are rows as tracks are) */
function kindOf(f) {
    if (f.kind !== 'search') return f.kind;
    return f.of === 'albums' || f.of === 'playlists' || f.of === 'artists' ? f.of : 'tracks';
}
const isTracks = (f) => kindOf(f) === 'tracks';
const isVideo = (it) => isObj(it) && it.kind === 'video';
/** a track of frame f the service cannot play */
function offItem(s, f, it) { return isTracks(f) && isObj(it) && (it.streamReady === false || !!(s.unavailable && s.unavailable[it.id])); }
/** the track that is on (its id), or null */
function playingId(s) { const p = s.player; return p && p.track && ON.indexOf(p.state) >= 0 ? p.track.id : null; }

const hasId = (t) => isObj(t) && typeof t.id === 'number';
/**
 * the play act: these items of list f from the one at index on. queue: the list it comes from (now playing's caption and
 * next track, push right back to it); not sent. kinds (contract 4): which ids are videos, whenever there are any; watch:
 * a video goes to now playing
 */
function playAct(f, keep, index) {
    const a = { type: 'play', tracks: keep.map((t) => t.id), index: index, queue: { key: f.key, title: f.title, tracks: keep } };
    // (a favourites list: how it is sorted, so that sorting it anew later does not pass for what plays)
    if (SO.orderOf(f)) a.queue.order = SO.orderOf(f);
    if (keep.some(isVideo)) a.kinds = keep.map((t) => (isVideo(t) ? 'video' : 'track'));
    if (isVideo(keep[index])) a.watch = true;
    return a;
}
function playAll(s, f, items, shuffle, random) {
    const keep = items.filter((t) => hasId(t) && t.streamReady !== false && !(s.unavailable && s.unavailable[t.id])).slice(0, MAX_PLAY);
    if (!keep.length) return null;
    return playAct(f, keep, shuffle ? Math.min(keep.length - 1, Math.floor((random || Math.random)() * keep.length)) : 0);
}

/** the list acts: an album's, an artist's tracks */
const openAlbum = (id, title) => ({ type: 'open-list', key: 'album:' + id, title: String(title || ''), kind: 'tracks', source: { cmd: 'album', params: { albumId: id } } });
const openArtist = (id, name) => ({ type: 'open-list', key: 'artist:' + id, title: String(name || ''), kind: 'tracks', source: { cmd: 'artist', params: { artistId: id } } });
const byArtist = (cmd, key, title, kind, id, filter) => ({ type: 'open-list', key: key + ':' + id, title: title, kind: kind, source: { cmd: cmd, params: filter ? { artistId: id, filter: filter } : { artistId: id } } });
const openAlbumsOf = (id, name) => byArtist('artistAlbums', 'albums', I.t('Albums: {0}', name || ''), 'albums', id);
const openSinglesOf = (id, name) => byArtist('artistAlbums', 'singles', I.t('Singles and EPs: {0}', name || ''), 'albums', id, 'EPSANDSINGLES');
const openVideosOf = (id, name) => byArtist('artistVideos', 'videos', I.t('Videos: {0}', name || ''), 'tracks', id);
const openSimilar = (kind, id, title) => ({ type: 'open-list', key: 'similar:' + kind + ':' + id, title: I.t('Similar to {0}', title || ''), kind: kind + 's', source: { cmd: 'similar', params: { kind: kind, itemId: id } } });
// a section of a page: what it lists, in words, its icon and the kind its list has (videos are rows as tracks are)
const SECTIONS = {
    tracks: { label: 'Tracks', icon: 'queue' }, videos: { label: 'Videos', icon: 'film', kind: 'tracks' }, albums: { label: 'Albums', icon: 'disc' },
    artists: { label: 'Artists', icon: 'person' }, playlists: { label: 'Playlists', icon: 'list' }, mixes: { label: 'Mixes', icon: 'mix' },
};
const sectionOf = (it) => (Object.prototype.hasOwnProperty.call(SECTIONS, it.of) ? SECTIONS[it.of] : null);
function openPage(it) {
    const sec = sectionOf(it);
    return { type: 'open-list', key: 'browse:' + it.page, title: String(it.title || ''), kind: sec ? sec.kind || it.of : 'pages', source: { cmd: 'browse', params: { page: it.page } } };
}
function albumOf(t) { return isObj(t) && hasId(t.album) ? openAlbum(t.album.id, t.album.title) : null; }
function artistOf(t) { return isObj(t) && typeof t.artistId === 'number' && Array.isArray(t.artists) && t.artists.length ? openArtist(t.artistId, t.artists[0]) : null; }

/** what a press on row i of frame f does */
function itemActs(s, f, i) {
    const it = f.items[i];
    if (!it || typeof it !== 'object') return [];
    if (isTracks(f)) {
        if (offItem(s, f, it)) return [{ type: 'error', code: 'not-available', trackId: it.id }];
        let start = 0;
        if (f.items.length > MAX_PLAY) start = Math.max(0, Math.min(f.items.length - MAX_PLAY, i - Math.floor(MAX_PLAY / 2)));
        // ids the service could not take (not numbers) are left out; the index follows
        const win = f.items.slice(start, start + MAX_PLAY);
        return [playAct(f, win.filter(hasId), win.slice(0, i - start).filter(hasId).length)];
    }
    const k = kindOf(f);
    if (k === 'pages') return [openPage(it)];
    if (k === 'folders') return [{ type: 'open-list', key: 'folder:' + it.id, title: String(it.title || ''), kind: 'playlists', source: { cmd: 'folder', params: { folderId: it.id } } }];
    if (k === 'albums') return [openAlbum(it.id, it.title)];
    if (k === 'playlists') return [{ type: 'open-list', key: 'playlist:' + it.uuid, title: String(it.title || ''), kind: 'tracks', source: { cmd: 'playlist', params: { uuid: it.uuid } } }];
    // an artist found by search: the artist's tracks (the contract's `artist`), a track list as any other
    if (k === 'artists') return [openArtist(it.id, it.name)];
    if (f.kind === 'mixes') return [{ type: 'open-list', key: 'mix:' + it.id, title: String(it.title || ''), kind: 'tracks', source: { cmd: 'mix', params: { mixId: it.id } } }];
    return [];
}

const FOLDERS = { type: 'open-list', key: 'folders', title: 'Folders', kind: 'folders', source: { cmd: 'folders', params: {} } };

/** row i of the list shown: { f, it, kind }, or null; kind: 'tracks' (one that can be played), 'albums', 'playlists', ... */
function rowOf(s, i) {
    const f = frameOf(s), it = s.screen === 'LIST' && f ? f.items[i] : null;
    if (!isObj(it) || f.kind === 'picker' || (isTracks(f) && (!hasId(it) || offItem(s, f, it)))) return null;
    return { f: f, it: it, kind: kindOf(f) };
}
/** "Play next" for row i of the screen shown (F3): a track or a video of a list, one that can be played */
function nextActs(s, i) { return queueActs(s, i, 'play-next'); }
function lastActs(s, i) { return queueActs(s, i, 'play-last'); }
function queueActs(s, i, type) {
    const r = rowOf(s, i), it = r && r.it;
    if (!r || r.kind !== 'tracks') return [];
    return [{ type: type, itemId: it.id, kind: isVideo(it) ? 'video' : 'track', title: String(it.title || '') }];
}

/** an open-list act, unless the list shown is that one (the same command with the same id) */
function elsewhere(f, a) {
    if (!a) return [];
    const p = a.source.params, k = Object.keys(p)[0];
    return f.source.cmd === a.source.cmd && f.source.params[k] === p[k] ? [] : [a];
}
function albumActs(s, i) { const r = rowOf(s, i); return r && r.kind === 'tracks' ? elsewhere(r.f, albumOf(r.it)) : []; }
function artistActs(s, i) { const r = rowOf(s, i); return r && (r.kind === 'tracks' || r.kind === 'albums') ? elsewhere(r.f, artistOf(r.it)) : []; }

function albumsActs(s, i) { const r = rowOf(s, i); return r && r.kind === 'artists' && hasId(r.it) ? [openAlbumsOf(r.it.id, r.it.name)] : []; }
function similarActs(s, i) { const r = rowOf(s, i); return r && r.kind === 'albums' && hasId(r.it) ? [openSimilar('album', r.it.id, r.it.title)] : []; }

function saveActs(s, i) {
    const r = rowOf(s, i), it = r && r.it;
    if (!r || r.kind !== 'tracks' || isVideo(it)) return [];
    return [{ type: 'open-list', key: 'save:' + it.id, title: I.t('Save "{0}" to', it.title || ''), kind: 'picker', source: { cmd: 'playlists', params: { own: true } }, track: { id: it.id, title: it.title, favorite: isFavorite(s, i) } }];
}
function pickActs(s, f, i) {
    const p = f.items[i - 1], done = { type: 'picker-done', key: f.key };
    if (i === 0) return [done].concat(favoriteActs(s, 0));
    return isObj(p) ? [done, { type: 'playlist-add', uuid: p.uuid, trackId: f.track.id, title: String(p.title || '') }] : [];
}

/** row i as the `favorite` command names it, { kind, itemId }, or null (an own playlist, or one that may be, has none: taking
 *  it out would delete it) */
function favItem(s, i) {
    const f = frameOf(s), r = rowOf(s, i);
    if (s.screen === 'LIST' && f && f.kind === 'picker') return i === 0 ? { kind: 'track', itemId: f.track.id } : null;
    // (in a folder nothing is changed: the list of playlists has every one of them)
    if (r && r.kind === 'playlists' && r.f.source.cmd === 'folder') return null;
    if (r && r.kind === 'playlists') return r.it.own === false && typeof r.it.uuid === 'string' ? { kind: 'playlist', itemId: r.it.uuid } : null;
    if (r && r.kind === 'mixes') return typeof r.it.id === 'string' && r.it.id ? { kind: 'mix', itemId: r.it.id } : null;
    if (!r || !hasId(r.it)) return null;
    const kind = r.kind === 'tracks' ? (isVideo(r.it) ? 'video' : 'track') : r.kind === 'albums' ? 'album' : r.kind === 'artists' ? 'artist' : null;
    return kind ? { kind: kind, itemId: r.it.id } : null;
}
/** row i is a favourite: true, false, or null while not known (the service is asked then: tidal.js) */
function isFavorite(s, i) {
    const q = favItem(s, i);
    if (!q) return null;
    const known = s.favKnown[q.kind + ':' + q.itemId], f = frameOf(s), src = f.source;
    if (M.playingIs(s, q.kind, q.itemId) && typeof s.player.favorite === 'boolean') return s.player.favorite;
    if (typeof known === 'boolean') return known;
    // (somebody else's playlist among the account's own list: a saved one)
    if ((f.kind === 'picker' && f.track.favorite) || (q.kind === 'playlist' && src.cmd === 'playlists')) return true;
    return src.cmd === 'favorites' && src.params.kind === q.kind + 's' ? true : null;
}
function favoriteActs(s, i) {
    const q = favItem(s, i);
    if (!q) return [];
    const a = { type: 'command', cmd: 'favorite', params: Object.assign(q, { on: isFavorite(s, i) !== true }), then: 'favorite-done', say: true };
    if (q.kind === 'playlist') a.title = String(rowOf(s, i).it.title || '');   // (it can take long: tidal.js says which one)
    return [a];
}

function collectionActs(s, i, shuffle) {
    const r = rowOf(s, i);
    if (!r || r.kind === 'tracks' || r.kind === 'pages' || r.kind === 'folders' || r.it.numberOfTracks === 0) return [];
    return itemActs(s, r.f, i).map((a) => ({ type: 'play-list', key: a.key, title: a.title, source: a.source, shuffle: shuffle === true }));
}
function shuffleActs(s) {
    const f = frameOf(s);
    return M.canShuffle(s) ? [{ type: 'play-list', key: f.key, title: f.title, source: f.source, shuffle: true }] : [];
}

/** My music: nine rows, and "Now playing" as the last while a track is loaded (the others never move) */
function libraryRows(s) {
    const r = LIBRARY.slice();
    const p = s.player;
    if (playingId(s) != null) {
        const by = joinArtists(p.track.artists);
        r.push({ label: 'Now playing', icon: 'playing', value: p.track.title + (by ? '  ·  ' + by : ''), act: { type: 'open-now-playing' } });
    }
    return r;
}

const isNum = (n) => typeof n === 'number' && isFinite(n) && n >= 0;
function count(n) { return isNum(n) ? I.n(n, '{0} track', '{0} tracks') : ''; }

function rows(s) {
    if (s.screen === 'LIBRARY') return libraryRows(s).map((r, i) => ({ label: r.label, sub: '', right: r.value || '', icon: r.icon, kind: 'menu', index: i, acts: [r.act] }));
    const f = frameOf(s);
    if (s.screen !== 'LIST' || !f) return [];
    if (f.kind === 'picker') {
        const has = isFavorite(s, 0) === true;
        return [{ label: I.t(has ? 'Remove from favourites' : 'Add to favourites'), icon: has ? 'heartFilled' : 'heart', kind: 'favorite', index: 0 }].concat(f.items.map((it, i) =>
            ({ label: String(it.title || ''), sub: '', right: count(it.numberOfTracks), kind: 'picker', item: it, index: i + 1, coverId: typeof it.coverId === 'string' ? it.coverId : null })));
    }
    const on = playingId(s), k = kindOf(f);
    return f.items.map((it, i) => {
        const o = isObj(it) ? it : {};
        const base = { label: String((k === 'artists' ? o.name : o.title) || ''), sub: '', right: '', kind: f.kind, item: o, index: i, coverId: typeof o.coverId === 'string' ? o.coverId : null };
        if (isTracks(f)) {
            const album = isObj(o.album) && typeof o.album.title === 'string' ? o.album.title : '';
            base.sub = [joinArtists(o.artists), album].filter(Boolean).join('  ·  ');
            base.off = offItem(s, f, o);
            base.right = base.off ? I.t('Not available') : mmss(o.duration);
            base.video = isVideo(o);
            base.saved = o.saved === true && !base.off;
            // (videos and tracks have separate ids at TIDAL: the kind must match too)
            base.playing = on != null && o.id === on && base.video === (s.player.track.kind === 'video');
        } else if (k === 'pages') {
            const sec = sectionOf(o);
            base.icon = sec ? sec.icon : 'grid';
            base.right = sec ? I.t(sec.label) : '';
        } else if (k === 'folders') {
            base.icon = 'folder';
            base.right = isNum(o.numberOfPlaylists) ? I.n(o.numberOfPlaylists, '{0} playlist', '{0} playlists') : '';
        } else if (k === 'albums') {
            base.sub = joinArtists(o.artists);
            base.right = count(o.numberOfTracks);
        } else if (k === 'playlists') base.right = count(o.numberOfTracks);
        else if (k === 'artists') base.sub = I.t('Artist');
        else if (f.kind === 'mixes') base.sub = typeof o.subTitle === 'string' ? o.subTitle : '';
        return base;
    });
}

/** what a press on row i of the screen shown does (model events and acts for main.js) */
function rowActs(s, i) {
    if (s.screen === 'LIBRARY') { const r = libraryRows(s)[i]; return r ? [r.act] : []; }
    const f = frameOf(s);
    if (s.screen !== 'LIST' || !f) return [];
    return f.kind === 'picker' ? pickActs(s, f, i) : itemActs(s, f, i);
}

const artistRadio = (a) => ({ type: 'radio', artistId: a.id, title: String(a.name || '') });
/** the radio of row i of the list shown: a track's (not a video's, not one that cannot be played) or an artist's */
function radioActs(s, i) {
    const r = rowOf(s, i), it = r && r.it;
    if (r && r.kind === 'artists' && hasId(it)) return [artistRadio(it)];
    if (!r || r.kind !== 'tracks' || isVideo(it)) return [];
    return [{ type: 'radio', trackId: it.id, title: String(it.title || ''), track: it }];
}

/** row i of the screen shown is passed over by the knob (a track that cannot be played) */
function skips(s) {
    const f = frameOf(s);
    if (s.screen !== 'LIST' || !f) return () => false;
    return (i) => offItem(s, f, f.items[i]);
}

function cursor(s) {
    if (s.screen === 'LIBRARY') return s.library;
    const f = frameOf(s);
    return f ? { sel: f.sel, top: f.top } : { sel: 0, top: 0 };
}
function visible(s) { const f = frameOf(s); return s.screen === 'LIST' && f && f.kind === 'search' ? SEARCH_VISIBLE : VISIBLE; }

function keepVisible(sel, top, count, vis) {
    const v = vis || VISIBLE;
    let t = top;
    if (sel < t) t = sel;
    if (sel >= t + v) t = sel - v + 1;
    return Math.max(0, Math.min(t, Math.max(0, count - v)));
}
function move(cur, d, count, vis, skip) {
    if (!count) return { sel: 0, top: 0 };
    let sel = Math.max(0, Math.min(count - 1, cur.sel || 0));
    const dir = d > 0 ? 1 : -1, n = Math.abs(Math.round(d || 0));
    for (let k = 0; k < n; k++) {
        let j = sel + dir;
        while (j >= 0 && j < count && skip && skip(j)) j += dir;
        if (j < 0 || j >= count) break;
        sel = j;
    }
    return { sel: sel, top: keepVisible(sel, cur.top || 0, count, vis) };
}
/** the rows to draw: [first, last) */
function range(cur, count, vis) {
    const v = vis || VISIBLE;
    const top = keepVisible(Math.min(cur.sel || 0, Math.max(0, count - 1)), cur.top || 0, count, v);
    return { first: top, last: Math.min(count, top + v) };
}

function needMore(f) {
    if (!f || !PAGED[f.source.cmd] || f.loading || f.error || typeof f.total !== 'number' || f.items.length >= f.total) return null;
    // the selection (the knob) or the last row shown (a finger moved the list: listtouch.js) near the end
    if (f.sel + VISIBLE < f.items.length && (f.top || 0) + 2 * VISIBLE < f.items.length) return null;
    const params = {};
    Object.keys(f.source.params || {}).forEach((k) => { params[k] = f.source.params[k]; });
    params.offset = f.items.length;
    params.limit = PAGE;
    return { key: f.key, cmd: f.source.cmd, params: params };
}

const SAVED = LIBRARY[LIBRARY.length - 1].act;
module.exports = {
    SAVED: SAVED, titleOf: titleOf, rows: rows, rowActs: rowActs, nextActs: nextActs, lastActs: lastActs, albumActs: albumActs, artistActs: artistActs, albumsActs: albumsActs, similarActs: similarActs, saveActs: saveActs, openAlbumsOf: openAlbumsOf, openSinglesOf: openSinglesOf, openVideosOf: openVideosOf, openSimilar: openSimilar, favItem: favItem, isFavorite: isFavorite,
    favoriteActs: favoriteActs, collectionActs: collectionActs, shuffleActs: shuffleActs, playAll: playAll, albumOf: albumOf, artistOf: artistOf, radioActs: radioActs, artistRadio: artistRadio, skips: skips, cursor: cursor, visible: visible, move: move, range: range, needMore: needMore, mmss: mmss,
    playingId: playingId, joinArtists: joinArtists, kindOf: kindOf, Y0: Y0, ROW_H: ROW_H, VISIBLE: VISIBLE, SEARCH_Y0: SEARCH_Y0, SEARCH_ROW_H: SEARCH_ROW_H,
    SEARCH_VISIBLE: SEARCH_VISIBLE, PAGE: PAGE, MAX_PLAY: MAX_PLAY, PAGED: PAGED, FOLDERS: FOLDERS };

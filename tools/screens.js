'use strict';
/**
 * screens.js - every screen of the car app (apps/cmocan_tidal) in every state, drawn from fixed data the way the
 * car's software path draws it (the kit's recorder, played into the kit's canvas), as PNGs of the whole centre
 * display (1920 x 720): the app's page placed and scaled as the kit's full-screen layout places it, in the frame
 * tools/ui-mock.js draws the approved pictures in (BMW's strip sketched; the kit's header with the app's tabs, the
 * kit's bar with the app's words; the controller's place lit there when it is on a tab or a bar button), so each
 * can be held against docs/ui-mock/a-*.png.
 *
 *   node tools/screens.js [outDir]     every picture as <outDir>/screen-<name>.png (default preview/screens)
 *   node tools/screens.js <outDir> <de|es|ro|zh-CN>   the same in that language
 *   node tools/screens.js --golden     the same into tests/golden/ (after the owner approved them), and the
 *                                      .new.png files left by tests/app_screens.test.js removed
 *   require('./tools/screens').cases() -> [{ name, state, ui }];  render(case) -> kit Canvas (1600 x 520)
 * Node 8.9.4 syntax (the tests run it on the car's Node too).
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { Recorder, play, setImage } = require(path.join(ROOT, 'kit', 'runtime', 'record'));
const { Canvas } = require(path.join(ROOT, 'kit', 'runtime', 'canvas'));
const themes = require(path.join(ROOT, 'kit', 'runtime', 'themes'));
const APP = path.join(ROOT, 'apps', 'cmocan_tidal');
const I = require(path.join(APP, 'i18n'));
const fonts = require(path.join(ROOT, 'kit', 'runtime', 'fonts'));
const M = require(path.join(APP, 'model'));
const S = require(path.join(APP, 'screens'));
const P = require(path.join(APP, 'pages'));
const L = require(path.join(APP, 'listview'));
const MOCK = require(path.join(ROOT, 'tools', 'ui-mock'));

require(path.join(APP, 'text')).useGlyphs((cp) => fonts.covers('cjk', cp));   // as main.js

const W = 1600, H = 520, NOW = 100000;
const COVER_ID = '24f52ab0-e7d6-414d-a650-20a4c686aa57', COVER_IMAGE = 900, COVER_SIZE = 400;

/** a cover for the pictures: a fixed pattern (no JPEG needed) */
function coverPixels() {
    const n = COVER_SIZE, px = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const i = (y * n + x) * 4, d = Math.abs(x - n / 2) + Math.abs(y - n / 2);
            px[i] = 30 + Math.round(180 * x / n); px[i + 1] = 40 + Math.round(60 * y / n); px[i + 2] = d < n / 4 ? 230 : 120; px[i + 3] = 255;
        }
    }
    return px;
}

/* ---------- fixed data ---------- */
const track = (i, o) => Object.assign({ id: 5000 + i, title: 'Track number ' + (i + 1), artists: ['Artist ' + (i % 7 + 1)], album: { id: 77, title: 'Album' }, coverId: null, duration: 150 + (i * 37) % 200, streamReady: true, explicit: false }, o || {});
const TRACKS = [
    track(0, { title: 'One More Time', artists: ['Daft Punk'], artistId: 8847, album: { id: 17927863, title: 'Discovery' }, coverId: COVER_ID, duration: 320 }),
    track(1, { title: 'Știrile de azi (ediția de seară)', artists: ['Ana Blandiană', 'Grigore Vieru'], duration: 241 }),
    track(2, { title: 'Ein sehr, sehr langer Titel, der niemals in eine Zeile passt, weil er immer weiter und weiter geht und nicht aufhört', artists: ['Die Ärzte'], duration: 199 }),
    track(3, { title: 'Not streamable here', artists: ['Somebody'], streamReady: false, duration: 180 }),
    track(4, { title: '東京 Nights', artists: ['Unknown 🎵'], duration: 222 }),
    track(5, { title: 'Harder, Better, Faster, Stronger', artists: ['Daft Punk'], duration: 224 }),
    track(6, { title: 'Digital Love', artists: ['Daft Punk'], duration: 301 }),
    track(7, { title: 'Aerodynamic', artists: ['Daft Punk'], duration: 212 }),
];
const ALBUMS = [
    { id: 1, title: 'Discovery', artists: ['Daft Punk'], coverId: COVER_ID, numberOfTracks: 14 },
    { id: 2, title: 'Random Access Memories', artists: ['Daft Punk'], coverId: null, numberOfTracks: 13 },
    { id: 3, title: 'Cântece de drum', artists: ['Phoenix'], coverId: null, numberOfTracks: 11 },
];
const PLAYLISTS = [
    { uuid: 'p1', title: 'Road trip', numberOfTracks: 42, coverId: null },
    { uuid: 'p2', title: 'Morning drive', numberOfTracks: 18, coverId: null },
    { uuid: 'p3', title: 'Liniște', numberOfTracks: 7, coverId: null },
];
// videos (contract 4): rows like tracks, with a film mark; one that cannot be streamed
const VIDEOS = [
    { kind: 'video', id: 143792065, title: 'Around the World', artists: ['Daft Punk'], album: null, coverId: COVER_ID, duration: 175, streamReady: true, explicit: false },
    { kind: 'video', id: 143792066, title: 'Get Lucky (Official Video)', artists: ['Daft Punk', 'Pharrell Williams', 'Nile Rodgers'], album: null, coverId: null, duration: 369, streamReady: true, explicit: false },
    { kind: 'video', id: 143792067, title: 'Not streamable here', artists: ['Somebody'], album: null, coverId: null, duration: 241, streamReady: false, explicit: false },
    { kind: 'video', id: 143792068, title: 'Instant Crush', artists: ['Daft Punk', 'Julian Casablancas'], album: null, coverId: null, duration: 337, streamReady: true, explicit: false },
];
const PICTURE = { file: '/dev/shm/mgu-video-cmocan-tidal', width: 1280, height: 720 };
const ARTISTS = [
    { id: 8847, name: 'Daft Punk', coverId: COVER_ID },
    { id: 8848, name: 'Daft Punk Tribute Band', coverId: null },
    { id: 8849, name: 'Dafttown', coverId: null },
];
const MIXES = [
    { id: 'm1', title: 'My Mix 1', subTitle: 'Daft Punk, Justice, Air', coverId: null },
    { id: 'm2', title: 'My Mix 2', subTitle: 'Massive Attack, Portishead', coverId: null },
    { id: 'm3', title: 'Discovery Mix', subTitle: 'New to you', coverId: null },
];

function status(o) {
    return {
        type: 'status',
        state: Object.assign({ login: 'logged-in', loginPending: null, loginError: null, online: true, version: '0.1.0', prefs: { quality: 'HIGH' },
            player: { state: 'idle', track: null, position: 0, duration: null, queueIndex: -1, queueLength: 0, quality: null, error: null, skipped: [] } }, o || {}),
    };
}
const player = (state, o) => Object.assign({ state: state, track: TRACKS[0], position: 98, duration: 320, queueIndex: 2, queueLength: 14, quality: 'HIGH', error: null, skipped: [] }, o || {});
// F5: lyrics for the lyrics view (made-up words, as docs/ui-mock/np-lyrics.png), timed around 1:38 and plain
const LYRIC_LINES = [{ ms: 0, text: '' }, { ms: 80300, text: 'Turn the key and leave the town' }, { ms: 88000, text: 'We drive along the open road' },
    { ms: 92500, text: 'the city lights behind us now' }, { ms: 96800, text: 'One more time, the night is ours' }, { ms: 101200, text: 'hold the wheel and sing it loud' },
    { ms: 105000, text: 'every mile a little song' }, { ms: 109500, text: '' }, { ms: 118000, text: 'and the radio plays on' }, { ms: 316000, text: '' }];
const LYRICS_TIMED = { trackId: TRACKS[0].id, status: 'ready', lines: LYRIC_LINES, plain: null, provider: 'MUSIXMATCH', top: 0 };
const LYRICS_PLAIN = { trackId: TRACKS[0].id, status: 'ready', lines: null, provider: 'MUSIXMATCH', top: 2,
    plain: 'Turn the key and leave the town\nWe drive along the open road\nthe city lights behind us now\n\nOne more time, the night is ours\n' +
        'hold the wheel and sing it loud, every mile a little song, and the radio plays on and on until the morning comes\n\nTurn the key and leave the town\nWe drive along the open road' };
function from(events) { return events.reduce((s, e) => M.reduce(s, e), M.initial()); }
/** My music's lists have their own keys (listview.js LIBRARY); an album's title is TIDAL's */
const KEYS = { 'Favourite tracks': 'fav-tracks', 'Favourite albums': 'fav-albums', 'Favourite artists': 'fav-artists', Playlists: 'playlists', Mixes: 'mixes', Videos: 'fav-videos' };
const listKey = (title) => KEYS[title || 'Favourite tracks'] || 'k';
function list(kind, items, extra) {
    return [status(), { type: 'open-list', key: listKey(extra && extra.title), title: extra && extra.title || 'Favourite tracks', kind: kind, source: { cmd: extra && extra.cmd || 'favorites', params: { kind: extra && extra.of || 'tracks' } } },
        { type: 'list-loaded', key: listKey(extra && extra.title), offset: 0, total: extra && extra.total != null ? extra.total : items.length, items: items, order: extra && extra.order, stale: !!(extra && extra.stale), partial: !!(extra && extra.partial) }];
}
/** a page of moods and genres */
const MOODS = ['Pop', 'Hip-Hop', 'Rock / Indie', 'Dance & Electronic', 'R&B / Soul', 'Classical', 'Jazz', 'Metal'];
const MOOD = [['Party Playlists', 'playlists'], ['Party Songs', 'tracks'], ['New Albums', 'albums'], ['Party Artists', 'artists'], ['Videos for a Party', 'videos'], ['Party Mixes', 'mixes']].map((x, i) => ({ page: 'bbbbbbbb-0000000' + i, title: x[0], of: x[1] }));
const browsed = (title, items) => [status(), { type: 'open-list', key: 'browse:x', title: title, kind: 'pages', source: { cmd: 'browse', params: { page: 'aaaaaaaa' } } }, { type: 'list-loaded', key: 'browse:x', offset: 0, total: items.length, items: items, kind: 'pages' }];
const OWN = PLAYLISTS.map((p) => Object.assign({}, p, { own: true }));
/** "Save to..." opened on the third track of a list */
function save() {
    const l = list('tracks', TRACKS, { total: 120 }).concat([{ type: 'cursor', sel: 2, top: 0 }]);
    return l.concat(L.saveActs(from(l), 2), [{ type: 'favorite-known', kind: 'track', itemId: TRACKS[2].id, favorite: false }]);
}
/** search: the text typed key by key (the controller left on key `at`), and its results of a kind loaded */
const keys = (text, at) => text.split('').map((ch) => ({ type: 'key', key: ch })).concat([{ type: 'focus', key: at }]);
function found(text, at, kind, items, total) {
    return [status(), { type: 'open-search' }].concat(keys(text, at), [kind === 'tracks' ? { type: 'search-submit' } : { type: 'search-kind', kind: kind },
        { type: 'list-loaded', key: 'search:' + kind + ':' + text, offset: 0, total: total == null ? items.length : total, items: items }]);
}
const knob = (n) => { const out = []; for (let i = 0; i < n; i++) out.push({ type: 'cursor', sel: i + 1, top: Math.max(0, i + 1 - 5) }); return out; };
const played = (items, title) => ({ type: 'played', queue: { key: listKey(title), title: title || 'Favourite tracks', tracks: items } });
/** an artist's tracks, as Go to artist opens them */
const artistTracks = [status(), { type: 'open-list', key: 'artist:8847', title: 'Daft Punk', kind: 'tracks', source: { cmd: 'artist', params: { artistId: 8847 } } },
    { type: 'list-loaded', key: 'artist:8847', offset: 0, total: 40, items: [0, 5, 6, 7].map((i) => TRACKS[i]) }];
const login = [status({ login: 'logged-out' }), { type: 'login-requested' }, { type: 'login-started', url: 'https://link.tidal.com/ABCDE', userCode: 'ABCDE', expiresIn: 300, now: NOW - 60000 },
    status({ login: 'login-pending', loginPending: { url: 'https://link.tidal.com/ABCDE', userCode: 'ABCDE', expiresAt: NOW + 240000 } })];

function cases() {
    const big = [];
    for (let i = 0; i < 500; i++) big.push(track(i));
    const c = [
        ['no-service-starting', [], {}],
        ['no-service', [{ type: 'no-service' }], {}],
        ['offline', [status({ online: false })], {}],
        ['offline-logged-out', [status({ online: false, login: 'logged-out' })], {}],
        ['login-waiting', [status({ login: 'logged-out' }), { type: 'login-requested' }], {}],
        ['login-code', login, {}],
        ['login-again', login.concat([{ type: 'error', code: 'login-expired' }, { type: 'login-requested' },
            { type: 'login-started', url: 'https://link.tidal.com/FGHIJ', userCode: 'FGHIJ', expiresIn: 300, now: NOW }]), {}],
        ['login-expired', login.concat([{ type: 'tick', now: NOW + 600000 }]), {}],
        ['login-denied', [status({ login: 'logged-out', loginError: 'login-denied' })], {}],
        ['login-pending-restart', [status({ login: 'login-pending', loginPending: { url: 'https://link.tidal.com/KLMNO', userCode: 'KLMNO', expiresAt: NOW + 150000 } })], {}],
        ['login-failed', [status({ login: 'logged-out' }), { type: 'login-requested' }, { type: 'login-failed', code: 'tidal-error' }], {}],
        ['library', [status()], {}],
        ['library-playing', [status({ player: player('playing') }), { type: 'cursor', sel: 9, top: 4 }], {}],
        ['library-offline', [status({ online: false }), { type: 'open-library' }], {}],
        ['list-loading', [status(), { type: 'open-list', key: 'playlists', title: 'Playlists', kind: 'playlists', source: { cmd: 'playlists', params: {} } }], {}],
        ['list-empty', list('tracks', [], { title: 'Favourite tracks' }), {}],
        ['list-failed', [status(), { type: 'open-list', key: 'mixes', title: 'Mixes', kind: 'mixes', source: { cmd: 'mixes', params: {} } }, { type: 'list-failed', key: 'mixes', code: 'timeout' }], {}],
        ['list-tracks', list('tracks', TRACKS, { total: 120 }).concat(knob(2)), { thumb: true }],
        ['list-tracks-playing', list('tracks', TRACKS, { total: 120 }).concat([status({ player: player('playing') }), played(TRACKS)], knob(2)), { thumb: true }],
        ['list-tracks-unavailable', list('tracks', TRACKS).concat([status({ player: player('playing') })], knob(4), [{ type: 'error', code: 'not-available', trackId: TRACKS[3].id }]), { now: NOW, thumb: true }],
        ['list-tracks-bar-focus', list('tracks', TRACKS).concat(knob(2), [{ type: 'focus', area: 'bar' }]), {}],
        ['list-tracks-tabs-focus', list('tracks', TRACKS).concat(knob(2), [{ type: 'focus', area: 'tabs', tab: 1 }]), {}],
        ['list-tracks-stale', list('tracks', TRACKS, { stale: true }), {}],
        // the Shuffle button in the caption, the controller on it
        ['list-tracks-shuffle-focus', list('tracks', TRACKS, { total: 120 }).concat(knob(2), [{ type: 'focus', area: 'caption' }]), { thumb: true }],
        // a row's menu (a finger held on the row, or the knob's long press): a track's six items, an album's
        ['list-tracks-row-menu', list('tracks', TRACKS, { total: 120 }).concat([status({ player: player('playing') }), played(TRACKS)], knob(2),
            [{ type: 'row-menu', row: 2, items: ['next', 'last', 'radio', 'album', 'artist', 'save'] }]), { thumb: true }],
        ['list-albums-row-menu', list('albums', ALBUMS, { title: 'Favourite albums', of: 'albums' }).concat([{ type: 'row-menu', row: 0, items: ['play', 'shuffle', 'artist', 'similar', 'favorite'] }, { type: 'row-menu-cursor', sel: 1 }]), { thumb: true }],
        // contract 7: an artist's tracks, More beside Shuffle and its menu; an artist's row menu
        ['list-artist-more', artistTracks.concat([{ type: 'caption-menu', btn: 'more', items: M.CAPTION_MENUS.more }]), { thumb: true }],
        // "Save to..." of a track: the favourites, the account's own playlists; none yet; back in the list, saved; a playlist kept
        ['list-save-to', save().concat([{ type: 'list-loaded', key: 'save:' + TRACKS[2].id, offset: 0, total: OWN.length, items: OWN }], knob(1)), { thumb: true }],
        ['list-save-none', save().concat([{ type: 'list-loaded', key: 'save:' + TRACKS[2].id, offset: 0, total: 0, items: [] }]), { thumb: true }],
        ['list-save-done', save().concat([{ type: 'back' }, { type: 'playlist-added', uuid: OWN[1].uuid, title: OWN[1].title, answer: { ok: true, added: true } }]), { thumb: true }],
        ['list-playlists-row-menu', list('playlists', PLAYLISTS.map((p) => Object.assign({}, p, { own: false })), { title: 'Playlists', cmd: 'playlists' }).concat(knob(1), [{ type: 'row-menu', row: 1, items: ['play', 'shuffle', 'favorite'] }]), {}],
        // moods and genres: links to pages; a page of several sections, each with what is in it
        ['library-moods', [status(), { type: 'cursor', sel: 7, top: 2 }], {}],
        ['list-moods', browsed('Genres', MOODS.map((t, i) => ({ page: 'aaaaaaaa-0000000' + i, title: t }))).concat(knob(1)), {}],
        ['list-mood', browsed('Party', MOOD), {}],
        // lists they open: albums of an artist, nothing like it, a service from before contract 7
        ['list-artist-singles', [status(), L.openSinglesOf(8847, 'Daft Punk'), { type: 'list-loaded', key: 'singles:8847', offset: 0, total: 3, items: ALBUMS }], { thumb: true }],
        ['list-old-service', [status(), L.openSimilar('artist', 8847, 'Daft Punk'), { type: 'list-failed', key: 'similar:artist:8847', code: 'bad-request' }], {}],
        // the favourites' Sort: its menu, the order in use marked; albums by release date (the longest words), the controller on it
        ['list-tracks-sort-menu', list('tracks', TRACKS, { total: 120 }).concat([{ type: 'caption-menu', btn: 'sort', items: ['DATE', 'NAME', 'ARTIST', 'ALBUM', 'LENGTH'], sel: 0 }, { type: 'row-menu-cursor', sel: 1 }]), { thumb: true }],
        ['list-albums-sorted', [status(), { type: 'sort-known', orders: { albums: 'RELEASE_DATE' } }].concat(list('albums', ALBUMS, { title: 'Favourite albums', of: 'albums', order: 'RELEASE_DATE' }).slice(1), [{ type: 'focus', area: 'caption', cap: 'sort' }]), { thumb: true }],
        ['list-artists-row-menu', list('artists', ARTISTS, { title: 'Favourite artists', of: 'artists' }).concat([{ type: 'row-menu', row: 0, items: ['play', 'shuffle', 'radio', 'albums', 'favorite'] }]), { thumb: true }],
        ['list-artists', list('artists', ARTISTS, { title: 'Favourite artists', of: 'artists' }).concat(knob(1)), { thumb: true }],
        ['list-albums', list('albums', ALBUMS, { title: 'Favourite albums' }).concat(knob(1)), { thumb: true }],
        ['list-playlists', list('playlists', PLAYLISTS, { title: 'Playlists', cmd: 'playlists' }).concat(knob(1)), {}],
        // contract 7: an account with folders: the button to them, the folders
        ['list-playlists-folders', list('playlists', PLAYLISTS, { title: 'Playlists', cmd: 'playlists' }).concat([{ type: 'folders-known', count: 3 }, { type: 'focus', area: 'caption', cap: 'folders' }]), {}],
        ['list-folders', [status(), L.FOLDERS, { type: 'list-loaded', key: 'folders', offset: 0, total: 3, items: [['Car', 12], ['Summer 2024, Costa Brava', 1], ['Work', 0]].map((x, i) => ({ id: 'f' + i, title: x[0], numberOfPlaylists: x[1] })) }].concat(knob(1)), {}],
        ['list-mixes', list('mixes', MIXES, { title: 'Mixes', cmd: 'mixes' }), {}],
        // some of the saved ones did not come in time
        ['list-mixes-incomplete', list('mixes', MIXES, { title: 'Mixes', cmd: 'mixes', partial: true }), {}],
        // V1c: My music > Videos, the first one playing
        ['list-videos', list('tracks', VIDEOS, { title: 'Videos' }).concat([status({ player: player('playing', { track: VIDEOS[0], duration: 175, queueIndex: 0, queueLength: 4 }) }), played(VIDEOS, 'Videos')], knob(1)), { thumb: true }],
        ['list-500-scrolled', list('tracks', big).concat([{ type: 'cursor', sel: 300, top: 297 }]), {}],
        // S3: the search page: the keyboard, the kinds, the results (the controller on a key, a result, a kind)
        ['search-keyboard', [status(), { type: 'open-search' }], {}],
        ['search-keyboard-typing', [status(), { type: 'open-search' }].concat(keys('daft', 14), [{ type: 'search-submit' }]), {}],
        ['search-keyboard-results', found('daft', 14, 'tracks', [TRACKS[0], TRACKS[5], TRACKS[6], TRACKS[7], TRACKS[1], TRACKS[2]], 37), { thumb: true }],
        ['search-results', found('da', 11, 'tracks', TRACKS, 8).concat([status({ player: player('playing', { track: TRACKS[5] }) }), { type: 'cursor', sel: 4, top: 2 }]), { thumb: true }],
        ['search-albums', found('daft', 14, 'albums', ALBUMS).concat([{ type: 'search-zone', zone: 'kinds' }]), { thumb: true }],
        ['search-artists', found('daft', 14, 'artists', ARTISTS).concat([{ type: 'cursor', sel: 0, top: 0 }]), { thumb: true }],
        ['search-playlists', found('road', 23, 'playlists', PLAYLISTS).concat([{ type: 'cursor', sel: 1, top: 0 }]), {}],
        ['search-videos', found('daft', 14, 'videos', VIDEOS).concat([{ type: 'cursor', sel: 1, top: 0 }]), { thumb: true }],
        ['search-nothing', found('qqq', 10, 'tracks', []), {}],
        ['search-failed', [status(), { type: 'open-search' }].concat(keys('daft', 14), [{ type: 'search-submit' }, { type: 'list-failed', key: 'search:tracks:daft', code: 'rate-limited' }]), {}],
        ['now-playing', [status({ player: player('playing') }), { type: 'open-now-playing' }], { cover: true, position: 98.4 }],
        ['now-playing-from-list', list('tracks', TRACKS, { total: 8 }).concat([status({ player: player('playing', { queueIndex: 0, queueLength: 8 }) }), played(TRACKS), { type: 'open-now-playing' }]), { cover: true, position: 98.4 }],
        ['now-playing-no-cover', [status({ player: player('playing', { track: TRACKS[1], duration: 241, position: 12 }) }), { type: 'open-now-playing' }], { position: 12 }],
        // a note that something is done: the tick; now playing, and by the text typed
        ['now-playing-note-done', [status({ player: player('playing') }), { type: 'open-now-playing' }, { type: 'notice', text: I.t('Plays next: {0}', TRACKS[1].title), done: true }], { cover: true }],
        ['search-note-done', found('daft', 14, 'albums', ALBUMS).concat([{ type: 'favorite-done', say: true, params: { kind: 'album', itemId: 1, on: false }, answer: { ok: true, favorite: false } }]), {}],
        ['now-playing-paused', [status({ player: player('paused') }), { type: 'open-now-playing' }, { type: 'focus', area: 'bar', bar: 2 }], { cover: true }],
        ['now-playing-buffering', [status({ player: player('buffering', { position: 3 }) }), { type: 'open-now-playing' }], { cover: true }],
        ['now-playing-loading', [status({ player: player('loading', { position: 0, duration: null }) }), { type: 'open-now-playing' }], {}],
        ['now-playing-error', [status({ player: player('error', { error: 'decode' }) }), { type: 'open-now-playing' }], { cover: true }],
        ['now-playing-skipped', list('tracks', TRACKS).concat([status({ player: player('playing', { queueIndex: 0, queueLength: 8 }) }), played(TRACKS), { type: 'open-now-playing' },
            status({ player: player('playing', { queueIndex: 0, queueLength: 8, skipped: [{ id: TRACKS[5].id, error: 'not-available' }] }) })]), { cover: true, position: 98.4 }],
        // phase 2 (S2), seek: the bar under a finger (or wound with the wheel), and with the controller on it
        ['now-playing-seeking', [status({ player: player('playing') }), { type: 'open-now-playing' }], { cover: true, position: 200, seeking: true }],
        ['now-playing-seeking-paused', [status({ player: player('paused') }), { type: 'open-now-playing' }], { cover: true, position: 12, seeking: true }],
        ['now-playing-bar-focus', [status({ player: player('playing') }), { type: 'open-now-playing' }, { type: 'focus', area: 'progress' }], { cover: true, position: 98.4 }],
        ['now-playing-bar-focus-seeking', [status({ player: player('playing') }), { type: 'open-now-playing' }, { type: 'focus', area: 'progress' }], { cover: true, position: 128.4, seeking: true }],
        ['now-playing-idle', [status(), { type: 'open-now-playing' }], {}],
        // Q5 (phase 5): the button row with its states (a favourite, shuffle on, repeat one), the controller on it; the
        // views lyrics and queue open (their content is F5's and F3's: docs/ui-mock/np-lyrics.png, np-queue.png)
        ['now-playing-buttons', list('tracks', TRACKS, { total: 8 }).concat([status({ player: player('playing', { queueIndex: 0, queueLength: 8, favorite: true, shuffle: true, repeat: 'one' }) }),
            played(TRACKS), { type: 'open-now-playing' }, { type: 'focus', area: 'buttons', btn: 2 }]), { cover: true, position: 98.4 }],
        ['now-playing-lyrics', [status({ player: player('playing', { favorite: false, shuffle: false, repeat: 'off' }) }), { type: 'open-now-playing' }, { type: 'np-view', view: 'lyrics' }], { cover: true, position: 98.4, lyrics: LYRICS_TIMED }],
        // F5: the lyrics view's other states: plain words with the controller on them, none, loading
        ['now-playing-lyrics-plain', [status({ player: player('playing') }), { type: 'open-now-playing' }, { type: 'np-view', view: 'lyrics' }, { type: 'focus', area: 'progress' }], { cover: true, position: 98.4, lyrics: LYRICS_PLAIN }],
        ['now-playing-lyrics-none', [status({ player: player('playing') }), { type: 'open-now-playing' }, { type: 'np-view', view: 'lyrics' }], { cover: true, position: 98.4, lyrics: { trackId: TRACKS[0].id, status: 'ready', lines: null, plain: null, provider: null } }],
        ['now-playing-lyrics-loading', [status({ player: player('playing') }), { type: 'open-now-playing' }, { type: 'np-view', view: 'lyrics' }], { cover: true, position: 98.4, lyrics: { trackId: TRACKS[0].id, status: 'loading' } }],
        // F3: the queue view (docs/ui-mock/np-queue.png): from the item playing (3 of 14) on, the controller on the next one
        ['now-playing-queue', [status({ player: player('playing', { favorite: true, shuffle: false, repeat: 'all' }) }), { type: 'open-now-playing' }, { type: 'np-view', view: 'queue' },
            { type: 'queue-loaded', offset: 2, total: 14, index: 2, items: [TRACKS[0], TRACKS[7], TRACKS[6], TRACKS[5]].concat(TRACKS.slice(1, 3)).map((t) => Object.assign({}, t, { coverId: COVER_ID })) }],
            { cover: true, thumb: true, position: 98.4, noKitFocus: true }],
        // V1c: a video with its picture (here a placeholder: the GPU renderer draws the frames) and the controls over
        // it after a tap; without the GPU renderer the cover view and a line
        ['now-playing-video', [status({ player: player('playing', { track: VIDEOS[0], duration: 175, position: 62, queueIndex: 0, queueLength: 1, video: PICTURE }) }), { type: 'open-now-playing' }], { video: true, overlay: true, position: 62.4 }],
        ['now-playing-video-no-gpu', [status({ player: player('playing', { track: VIDEOS[0], duration: 175, position: 62, queueIndex: 0, queueLength: 1, video: PICTURE }) }), { type: 'open-now-playing' }],
            { cover: true, position: 62.4, videoNote: 'Video picture needs the GPU renderer' }],
        ['now-playing-volume', [status({ player: player('playing') }), { type: 'open-now-playing' }], { cover: true, volume: { volume: 23, muted: false, max: 62 } }],
        ['now-playing-muted', [status({ player: player('playing') }), { type: 'open-now-playing' }], { cover: true, volume: { volume: 23, muted: true, max: 62 } }],
        ['error-not-found', [status(), { type: 'error', code: 'not-found', cmd: 'mix' }], {}],
        ['error-rate-limited', [status(), { type: 'error', code: 'rate-limited', cmd: 'search' }], {}],
        ['error-tidal', [status(), { type: 'error', code: 'tidal-error', cmd: 'favorites' }], {}],
    ];
    return c.map((x) => ({ name: x[0], state: from(x[1]), ui: x[2] }));
}

/** where the GPU renderer draws the video's frames (op 19), a stand-in: the software path has no picture */
function videoPlaceholder(cv, x, y, w, h) {
    cv.fillRect(x, y, w, h, '#1d2733');
    const cx = x + w / 2, cy = y + h / 2 - 40;
    cv.quad([[cx - 34, cy - 44], [cx + 50, cy], [cx + 50, cy], [cx - 34, cy + 44]], '#ffffff55');
    cv.text('the video (drawn by the GPU renderer)', cx, cy + 96, 24, '#ffffff77', { align: 'center', literal: true });
}

let coverReady = false;
/** the app's page (1600 x 520) as the car's software path draws it */
function page(c) {
    if (!coverReady) { setImage(COVER_IMAGE, COVER_SIZE, COVER_SIZE, coverPixels()); coverReady = true; }
    const t = themes.theme('m_tricolour');
    const r = new Recorder(W, H, { textScale: 1 });
    r.clear(t.bg);
    const u = c.ui || {};
    const pic = u.video && c.state.player && c.state.player.video;
    S.draw(r, t, c.state, {
        now: u.now || NOW, position: u.position, volume: u.volume, seeking: u.seeking, videoNote: u.videoNote || null, lyrics: u.lyrics || null,
        video: pic ? { w: pic.width, h: pic.height, overlay: !!u.overlay, draw: videoPlaceholder } : null,
        cover: (id) => (u.cover && id === COVER_ID ? { id: COVER_IMAGE, w: COVER_SIZE, h: COVER_SIZE } : null),
        thumb: (id) => (u.thumb && id === COVER_ID ? { id: COVER_IMAGE, w: COVER_SIZE, h: COVER_SIZE } : null),
    });
    const cv = new Canvas(W, H);
    play(r.words(), cv);
    return cv;
}
/** the whole centre display: the page where the kit's full-screen layout puts it, the header's tabs and the bar */
function render(c) {
    const s = c.state, pg = page(c), cv = MOCK.newScreen();
    cv.drawImage(pg.d, W, H, MOCK.OX, MOCK.OY, W * MOCK.K, H * MOCK.K);
    // ui.noKitFocus: a mock that sketches the controller's place itself (docs/ui-mock/np-queue.png)
    const tb = P.tabs(s), area = c.ui && c.ui.noKitFocus ? null : P.area(s);
    MOCK.chrome(cv, {
        tabs: tb.tabs.concat(['Settings']), tab: tb.sel, bar: P.bar(s),
        tabFocus: area === 'tabs' ? Math.min(s.focus.tab, tb.tabs.length) : null,
        barFocus: area === 'bar' ? s.focus.bar : null,
    });
    return cv;
}

module.exports = { cases: cases, render: render };

if (require.main === module) {
    const golden = process.argv.indexOf('--golden') >= 0;
    if (!golden && process.argv[3]) {
        if (I.locales()[process.argv[3]] === undefined) throw new Error('no such language: ' + process.argv[3]);
        I.setLanguage(process.argv[3]);
        require(path.join(ROOT, 'kit', 'runtime', 'i18n')).use(I.language(), I.words());
    }
    const out = golden ? path.join(ROOT, 'tests', 'golden') : path.resolve(process.argv[2] || path.join(ROOT, 'preview', 'screens'));
    try { fs.mkdirSync(path.dirname(out)); } catch (e) { /* there */ }
    try { fs.mkdirSync(out); } catch (e) { /* there */ }
    cases().forEach((c) => {
        const f = path.join(out, 'screen-' + c.name + '.png');
        fs.writeFileSync(f, render(c).png(9));
        if (golden) { try { fs.unlinkSync(path.join(out, 'screen-' + c.name + '.new.png')); } catch (e) { /* none */ } }
        console.log(path.relative(process.cwd(), f));
    });
}

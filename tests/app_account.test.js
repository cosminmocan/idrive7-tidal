'use strict';
/**
 * The login ends (logged out, TIDAL took it back, a new code asked for) and maybe another account comes: nothing of the
 * first one is left in the app (apps/cmocan_tidal/model.js forgetAccount), and no answer to what was asked for it is
 * taken any more (tidal.js ask). Losing one's place is only for that: no internet, a service that is gone or does not
 * answer keep it. The sort order is the driver's, not the account's. Node 8.9.4 syntax.
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const { defaultState, createFakeService, TRACK, VIDEO, PLAYLIST } = require('./fakes/fake_service');
const M = require('../apps/cmocan_tidal/model');
const { kitApp } = require('./lib/kit_display');

const evs = (s, list) => list.reduce((x, e) => M.reduce(x, e), s);
const status = (o) => ({ type: 'status', state: Object.assign(defaultState(), { login: 'logged-in' }, o) });
const PLAYING = { state: 'playing', track: TRACK, position: 1, duration: 200, queueIndex: 0, queueLength: 1, quality: 'HIGH', error: null, favorite: true, shuffle: false, repeat: 'off' };
const LIST = { type: 'open-list', key: 'k', title: 'Favourite tracks', kind: 'tracks', source: { cmd: 'favorites', params: { kind: 'tracks' } } };
const LOADED = { type: 'list-loaded', key: 'k', offset: 0, total: 120, items: [TRACK, VIDEO] };
/** what an account leaves in the app: a search, lists, a menu, what is known of its items, what plays and from where */
const used = () => evs(M.initial(), [status({ player: PLAYING }), { type: 'sort-known', orders: { tracks: 'NAME' } }, { type: 'open-search' }, { type: 'key', key: 'x' }, { type: 'open-library' }, { type: 'cursor', sel: 3, top: 1 },
    LIST, LOADED, { type: 'favorite-known', kind: 'track', itemId: TRACK.id, favorite: true }, { type: 'played', queue: { key: 'k', title: 'Mine', tracks: [TRACK] } }, { type: 'error', code: 'not-available', trackId: 5 },
    { type: 'dismiss' }, { type: 'row-menu', row: 0, items: ['next', 'last'] }]);
const kept = (s) => [s.stack, s.favKnown, s.rowMenu, s.queue, s.unavailable, s.favPending, s.npQueue, s.library, s.search];

test('the login gone, however the app learns of it: only what a fresh app has, and the sort order', () => {
    const s = used(), none = kept(M.initial());
    kept(s).forEach((v, i) => { if (i < 5 || i > 6) assert.notDeepStrictEqual(v, none[i], 'set up: ' + i); });
    [status({ login: 'logged-out', loginError: null }), status({ login: 'logged-out', loginError: 'login-expired' }), status({ login: 'login-pending' }), { type: 'error', code: 'login-expired' }, { type: 'error', code: 'not-logged-in' },
        { type: 'list-failed', key: 'k', code: 'login-expired' }].forEach((e) => {
        const n = M.reduce(s, e), what = JSON.stringify(e).slice(0, 80);
        assert.deepStrictEqual([kept(n), n.screen, n.sort], [none, 'LOGIN', { tracks: 'NAME' }], what);
        const b = M.reduce(M.reduce(n, status({ login: 'logged-out' })), status({}));
        assert.deepStrictEqual([b.screen, kept(b)], ['LIBRARY', none], what + ', then another account');
        assert.notStrictEqual(b.account, s.account);
    });
    // now playing with the queue open, an error's page over a list: no way back to a list that is gone
    const np = evs(s, [{ type: 'open-now-playing' }, { type: 'np-view', view: 'queue' }, status({ login: 'logged-out' })]);
    assert.deepStrictEqual([np.screen, kept(np)], ['LOGIN', none]);
    const err = evs(s, [{ type: 'error', code: 'tidal-error' }, status({ login: 'logged-out' }), { type: 'back' }]);
    assert.deepStrictEqual([err.screen, kept(err)], ['LOGIN', none]);
});

test('what passes keeps the place: no internet, the service gone or silent, a status as before (a token refresh)', () => {
    const s = evs(used(), [{ type: 'row-menu-close' }]), was = kept(s);
    [[status({ online: false }), status({})], [{ type: 'no-service' }, status({})], [{ type: 'error', code: 'timeout' }], [{ type: 'error', code: 'disconnected' }], [{ type: 'error', code: 'offline' }, status({})], [{ type: 'error', code: 'rate-limited' }, { type: 'back' }],
        [status({})], [{ type: 'no-service' }, status({ online: false }), { type: 'no-service' }, status({})]].forEach((list) => {
        const n = evs(s, list);
        assert.deepStrictEqual([kept(n), n.screen, n.account], [was, 'LIST', s.account], JSON.stringify(list).slice(0, 90));
    });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what) { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await sleep(20); } throw new Error('waited in vain for ' + what); }

test('app: another account logs in while answers for the first are on their way: it gets its own lists, and none of the others arrives', async () => {
    const sock = path.join(os.tmpdir(), 'cmocan-acc-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    let who = 'A';
    svc.answer = (r) => (r.cmd === 'playlists' || r.cmd === 'mixes' ? { id: r.id, ok: true, total: 1, items: [r.cmd === 'mixes' ? { id: 'm' + who, title: 'Mix ' + who, coverId: null } : Object.assign({}, PLAYLIST, { title: 'Of ' + who })] }
        : r.cmd === 'playlist' ? { id: r.id, ok: true, total: 1, items: [TRACK] } : undefined);
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } }), s = () => h.app.state();
    const list = (cmd) => h.app.act({ type: 'open-list', key: cmd, title: cmd, kind: cmd, source: { cmd: cmd, params: {} } }), titles = () => M.top(s()).items.map((x) => x.title);
    try {
        await waitFor(() => s().screen === 'LIBRARY', 'the library');
        list('playlists');
        await waitFor(() => titles()[0] === 'Of A', 'A\'s playlists');
        // the service goes and comes back: the place is kept
        const old = svc.conns[0], asked = svc.requests.length;
        old.destroy();
        await waitFor(() => svc.conns.length && svc.conns[0] !== old && svc.requests.length > asked && s().screen === 'LIST' && titles()[0] === 'Of A' && s().service.login === 'logged-in', 'the service again');
        const held = [];
        const hold = () => svc.conns.forEach((c) => {
            if (c.holds) return;
            const write = c.write.bind(c);
            c.holds = true;
            c.write = (d) => { if (who === 'A' && /"items"|"favorite":/.test(d) && !/"state"/.test(d)) { held.push(() => write(d)); return true; } return write(d); };
        });
        hold();
        // A: a list, a playlist to be played whole, a favourite
        list('mixes');
        h.app.act({ type: 'play-list', key: 'p', title: 'P', source: { cmd: 'playlist', params: { uuid: PLAYLIST.uuid } }, shuffle: false });
        h.app.act({ type: 'command', cmd: 'favorite', params: { kind: 'track', itemId: 5, on: true }, then: 'favorite-done', say: true });
        await waitFor(() => held.length === 3, 'three answers on their way');
        svc.state.login = 'logged-out';
        await waitFor(() => s().screen === 'LOGIN', 'the login');
        assert.deepStrictEqual([s().stack, s().favKnown], [[], {}]);
        // (the code the app asks for by itself makes the fake's login a pending one: before B is in, not after)
        await waitFor(() => svc.requests.some((r) => r.cmd === 'login-start'), 'the code asked for');
        who = 'B';
        svc.state.login = 'logged-in';
        svc.state.loginPending = null;
        await waitFor(() => s().screen === 'LIBRARY', 'My music');
        list('mixes');      // (the same question: B's own answer, not the wait for A's)
        await waitFor(() => titles()[0] === 'Mix B', 'B\'s mixes');
        const n = svc.requests.length;
        held.forEach((go) => go());
        await sleep(400);
        assert.deepStrictEqual([titles(), s().favKnown, s().message, s().stack.length], [['Mix B'], {}, null, 1]);
        assert.deepStrictEqual(svc.requests.slice(n).filter((r) => ['play', 'mode', 'mixes'].indexOf(r.cmd) >= 0), [], 'nothing of A\'s is played for B');
    } finally { h.close(); await svc.close(); }
});

test('app: the login ends while a seek is unanswered: the next account can still seek', async () => {
    const sock = path.join(os.tmpdir(), 'cmocan-acc2-' + process.pid + '.sock');
    const svc = await createFakeService({ socketPath: sock, state: { login: 'logged-in' } });
    const h = await kitApp({ socketPath: sock, kit: { pollMs: 100 } }), s = () => h.app.state();
    const seeks = () => svc.requests.filter((r) => r.cmd === 'seek');
    const play = async () => {
        await waitFor(() => s().screen === 'LIBRARY', 'My music');
        h.app.act({ type: 'play', tracks: [TRACK.id], index: 0, queue: { key: 'k', title: 'K', tracks: [TRACK] } });
        await waitFor(() => M.trackOn(s()), 'the track');
        h.app.act({ type: 'open-now-playing' });
        await h.frame();
    };
    try {
        await play();
        const c = svc.conns[0], write = c.write.bind(c);
        let late = null;
        c.write = (d) => { if (!late && seeks().some((r) => r.id === JSON.parse(d).id)) { late = () => write(d); return true; } return write(d); };
        h.app.act({ type: 'seek-step', steps: 1 });
        await waitFor(() => late, 'the seek');
        svc.state.login = 'logged-out';
        await waitFor(() => s().screen === 'LOGIN', 'the login');
        late();
        // (the app asks for a login code by itself: before the other login, not after it)
        await waitFor(() => svc.state.login === 'login-pending', 'the login code');
        svc.state.login = 'logged-in';
        svc.state.loginPending = null;
        await play();
        const n = seeks().length;
        h.app.act({ type: 'seek-step', steps: 1 });
        await waitFor(() => seeks().length > n, 'a seek after the other login');
    } finally { h.close(); await svc.close(); }
});

run();

'use strict';
/**
 * Contract 7, release C, over the control socket: `browse` (moods and genres). The real service with the real TIDAL client
 * against the fake TIDAL's pages (fake_tidal.js browsePages).
 *
 * Success: every page is one list of one kind; a page of several sections lists them; its ids are the service's (TIDAL's
 * paths never leave it, a made-up id is never asked for) and still good after the service started again; what is empty,
 * unknown or broken in TIDAL's answers is left out.
 * Node 8.9.4 syntax.
 */
const assert = require('assert');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');
const H = require('./fakes/service_harness');
const P = require('./fakes/protocol');

async function withService(fn) {
    const env = await F.startTidal({ loggedIn: true }), d = env.fake.data;
    F.browsePages(d);
    let h = await H.startService({ service: { createTidal: () => env.tidal } });
    const ask = async (r) => {
        const q = Object.assign({ id: 7 }, r), a = await h.req(q);
        if (a.error !== 'bad-request') assert.deepStrictEqual(P.validateRequest(q), [], JSON.stringify(q));
        assert.deepStrictEqual(P.validateAnswer(r.cmd, a), [], JSON.stringify(a));
        return a;
    };
    const browse = (page, more) => ask(Object.assign({ cmd: 'browse' }, page ? { page: page } : {}, more));
    try { await fn(browse, env, d, h, ask); } finally { await h.close(); await env.close(); }
}
const titles = (a) => a.items.map((x) => x.title || x.name);
/** the page behind a title of an answer */
const at = (a, title) => { const x = a.items.filter((i) => i.title === title)[0]; assert.ok(x, title + ' in ' + titles(a)); return x.page; };
const pagesAsked = (env) => env.fake.log.filter((e) => /\/pages\//.test(e.path));

test('from the top: sections, links, a page of several sections, a section of each kind; paged', () => withService(async (browse, env) => {
    const top = await browse();
    assert.deepStrictEqual([top.kind, titles(top), top.total], ['pages', ['Moods & Activities', 'Genres', 'Decades'], 3]);
    const moods = await browse(at(top, 'Moods & Activities'));
    assert.deepStrictEqual([moods.kind, titles(moods)], ['pages', ['Party', 'Relax']]);
    const party = await browse(at(moods, 'Party'));
    // (a list of mixed things is one section for each kind in it)
    assert.deepStrictEqual([party.kind, party.items.map((x) => [x.title, x.of])], ['pages', [['Party Playlists', 'playlists'], ['Party Tracks', 'tracks'], ['New This Week', 'albums'], ['New This Week', 'playlists']]]);
    // "show more" is the whole list
    const id = at(party, 'Party Playlists'), all = await browse(id, { limit: 50 }), rest = await browse(id, { offset: 50, limit: 50 });
    assert.deepStrictEqual([all.kind, all.total, all.items.length, rest.items.length, rest.items[9].title, all.items[0].own], ['playlists', 60, 50, 10, 'Party 60', false]);
    const songs = await browse(at(party, 'Party Tracks'));
    assert.ok(songs.kind === 'tracks' && songs.items.length > 1 && songs.items[0].streamReady);
    assert.strictEqual((await browse(party.items[2].page)).kind, 'albums');
    assert.deepStrictEqual(titles(await browse(party.items[3].page)), ['Party 10']);
    // a page with one list is that list
    const relax = await browse(at(moods, 'Relax'));
    assert.deepStrictEqual([relax.kind, titles(relax)], ['playlists', ['Quiet Evening', 'Rain']]);
    const pop = await browse(at(await browse(at(top, 'Genres')), 'Pop'));
    assert.deepStrictEqual(pop.items.map((x) => x.of), ['artists', 'albums', 'videos', 'mixes']);
    for (const x of pop.items) assert.strictEqual((await browse(x.page)).kind, x.of === 'videos' ? 'tracks' : x.of);
    assert.strictEqual((await browse(pop.items[2].page)).items[0].kind, 'video');
    assert.strictEqual(pagesAsked(env).filter((e) => e.path === '/api/v1/pages/mood_party').length, 1, 'read once, not for each section');
}));

test('what TIDAL does not give: nothing known on a page is an empty list; one of the two top pages missing: the other, and asked again; both: the error', () => withService(async (browse, env, d) => {
    const top = await browse(), classical = await browse(at(await browse(at(top, 'Genres')), 'Classical'));
    assert.deepStrictEqual([classical.kind, classical.items, classical.total], ['pages', [], 0]);
    await env.tidal.logout();
    assert.strictEqual((await browse()).error, 'not-logged-in');
}).then(() => withService(async (browse, env) => {
    env.fake.fault({ path: '/api/v1/pages/moods', status: 500 });
    assert.deepStrictEqual(titles(await browse()), ['Genres', 'Decades']);
    assert.strictEqual((await browse()).total, 3);
})).then(() => withService(async (browse, env) => {
    env.fake.fault({ path: /pages\/(moods|genre_page)$/, status: 500, times: 2 });
    assert.strictEqual((await browse()).error, 'tidal-error');
    assert.strictEqual((await browse()).total, 3);
})).then(() => withService(async (browse, env, d) => {
    // shapes nobody promised
    const mod = (m) => ({ modules: [m] });
    d.pages.moods = { title: 'M', rows: [null, mod(null), mod({ type: 'PAGE_LINKS', title: 'Odd', pagedList: { items: [null, { title: 'no path' }, { title: 'Bad', apiPath: 'https://elsewhere.example/pages/x' }, { title: 'Up', apiPath: 'pages/../users/1' },
        { apiPath: 'pages/mood_relax' }, { title: 'Good', apiPath: '/pages/mood_relax?x=1' }] } }), mod({ type: 'ALBUM_LIST', title: 'None', pagedList: { items: [{}] } }), mod({ type: 'TRACK_LIST', title: 'No list' })] };
    d.pages.genre_page = { rows: 'x' };
    const top = await browse();
    assert.deepStrictEqual([top.kind, titles(top)], ['pages', ['Good']]);
    assert.strictEqual((await browse(top.items[0].page)).kind, 'playlists');
    assert.strictEqual(pagesAsked(env).pop().query.x, '1');
    // "show more" fails: what the page itself had
    d.pages['mood_relax'].rows[0].modules[0].showMore = { title: 'All', apiPath: 'pages/gone' };
})));

test('"show more" fails: what the page itself has', () => withService(async (browse, env, d) => {
    delete d.pages['show/more/party'];
    const party = await browse(at(await browse(at(await browse(), 'Moods & Activities')), 'Party'));
    assert.deepStrictEqual(titles(await browse(at(party, 'Party Playlists'))), ['Party 1', 'Party 2', 'Party 3', 'Party 4']);
}));

test('a question that hangs does not hide what came: the page\'s own items, the other top page; said to be a part, and whole the next time', () => withService(async (browse, env) => {
    const timed = async (id) => { const t = Date.now(), a = await env.tidal.browse(id, 0, 100); assert.ok(Date.now() - t < 9500, (Date.now() - t) + ' ms'); return a; };
    const party = await browse(at(await browse(at(await browse(), 'Moods & Activities')), 'Party')), id = at(party, 'Party Playlists');
    env.fake.fault({ path: /show\/more\/party$/, stall: true });
    const some = await timed(id);
    assert.deepStrictEqual([titles(some), some.partial], [['Party 1', 'Party 2', 'Party 3', 'Party 4'], true]);
}).then(() => withService(async (browse, env) => {
    env.fake.fault({ path: /pages\/moods$/, delayMs: 9000, status: 500 });
    const t = Date.now(), some = await env.tidal.browse(undefined, 0, 50);
    assert.deepStrictEqual([titles(some), some.partial, Date.now() - t < 9500], [['Genres', 'Decades'], true, true]);
    // the slow one failed meanwhile: asked again
    await new Promise((r) => setTimeout(r, 1500));
    const whole = await browse();
    assert.deepStrictEqual([whole.total, whole.partial], [3, undefined]);
})), { timeout: 40000 });

test('a list TIDAL gives only a part of says so, but is not asked for again each time it is opened; the limit is tidalapi\'s', () => withService(async (browse, env, d) => {
    const more = d.pages['show/more/party'].rows[0].modules[0].pagedList, relax = d.pages.mood_relax.rows[0].modules[0].pagedList;
    more.totalNumberOfItems = 120;
    relax.totalNumberOfItems = 3;
    const moods = await browse(at(await browse(), 'Moods & Activities')), party = await browse(at(moods, 'Party')), id = at(party, 'Party Playlists');
    assert.strictEqual(party.partial, undefined, 'all its sections are there');
    const a = await browse(id, { limit: 100 });
    assert.deepStrictEqual([a.items.length, a.total, a.partial], [60, 60, true]);
    assert.deepStrictEqual([(await browse(at(moods, 'Relax'))).partial, (await browse(at(party, 'Party Tracks'))).partial], [true, undefined]);
    assert.ok(pagesAsked(env).every((e) => e.query.limit === '1000'), JSON.stringify(pagesAsked(env).map((e) => e.query)));
    const n = pagesAsked(env).length;
    // (past the pages the module keeps for five minutes: the service's own list)
    env.tidal.browse = () => { throw new Error('asked again'); };
    assert.strictEqual((await browse(id, { limit: 100 })).partial, true);
    assert.strictEqual(pagesAsked(env).length, n);
}));

test('sections as tidalapi reads them: tracks wrapped with their type, types in small letters', () => withService(async (browse, env, d) => {
    const m = d.pages.mood_party.rows.map((r) => r.modules[0]), tracks = m[2].pagedList.items, mixed = m[3].pagedList.items;
    m[2].pagedList.items = tracks.map((t) => ({ type: 'track', item: t })).concat({ type: 'video', item: d.videos[0] }, { type: 'track', item: null });
    mixed.forEach((x) => { x.type = x.type.toLowerCase(); });
    const party = await browse(at(await browse(at(await browse(), 'Moods & Activities')), 'Party'));
    assert.deepStrictEqual(party.items.map((x) => x.of), ['playlists', 'tracks', 'albums', 'playlists']);
    const songs = (await browse(at(party, 'Party Tracks'))).items;
    assert.deepStrictEqual([songs.length, songs[songs.length - 1].kind], [tracks.length + 1, 'video']);
}));

test('ids: never a path of TIDAL\'s; one from before is found again by a new service; a made-up one is not found, and nothing but the way to it is asked', () => withService(async (browse, env) => {
    const party = await browse(at(await browse(at(await browse(), 'Moods & Activities')), 'Party')), id = at(party, 'Party Tracks');
    assert.ok(!/mood|pages\//.test(JSON.stringify(party.items)));
    for (const bad of ['pages/moods', '../x', '', 5, 'AAAAAAAA']) assert.strictEqual((await browse(null, { page: bad })).error, 'bad-request', String(bad));
    await withService(async (again, env2) => {
        assert.strictEqual((await again(id)).kind, 'tracks');
        assert.strictEqual((await again('00000000')).error, 'not-found');
        assert.strictEqual((await again(id.slice(0, 17) + '-00000000')).error, 'not-found');
        assert.ok(pagesAsked(env2).every((e) => /pages\/(moods|genre_page|mood_party)$/.test(e.path)));
    });
}));

run();

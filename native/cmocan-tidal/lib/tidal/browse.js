'use strict';
/**
 * browse.js - contract 7: TIDAL's moods and genres (tidalapi 0.9.0 page.py, session.py moods and genres): GET pages/moods and
 * pages/genre_page, and the pages their links lead to.
 *
 *   browse(page, offset, limit) -> Promise<{ kind, items, total, partial }>
 *       page undefined: the top, the sections of both pages. kind 'pages': items { page, title, of }: pages to open next,
 *       links to other pages of TIDAL or the sections of this one (of: what is in it, when known: a kind of list, or 'videos'). Else a list of that one kind
 *       ('tracks', which can hold videos, 'albums', 'artists', 'playlists', 'mixes') of the contract's objects.
 *       A page with one section is that section's list. A list of mixed things is a section for each kind in it. A section with
 *       "show more" is read from there; when that fails it is what the page itself has. Sections of a type not known here, links
 *       that lead anywhere but to a page, and what cannot be read are left out: a page of nothing else is an empty 'pages'.
 *       partial: something did not come (one of the two top pages, a "show more") or not within LATE_MS: worth asking again.
 *       short: TIDAL counts more than it gives (totalNumberOfItems): not the whole list, but asking again gives no more.
 *
 * Ids: an app never sees or sends TIDAL's paths. A page's id is its parent's id and eight hex digits made from its path and
 * section, so it stays the same over a restart. What each id stands for is kept (KEEP_IDS); one not kept (any more) is found
 * by reading its parents again, from the top on; still not there: not-found. Nothing is asked for that TIDAL did not link to.
 *
 * TIDAL's pages are kept for KEEP_MS (a page's sections are opened one after another).
 * Node 8.9.4.
 */
const crypto = require('crypto');
const querystring = require('querystring');
const E = require('./errors');
const LIB = require('./library');

const LATE_MS = LIB.SAVED_MIXES_MS;     // what came until then is shown
const LIMIT = 1000;    // tidalapi config.py item_limit, sent with every question (request.py basic_request)
const KEEP_IDS = 2000, KEEP_PAGES = 12, KEEP_MS = 5 * 60000;
const MAX_DEPTH = 6;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{8}){0,5}$/;
const TOP = ['pages/moods', 'pages/genre_page'];
const PATH = /^\/?(pages\/[A-Za-z0-9_/-]{1,200})(?:\?([A-Za-z0-9_=&%.-]{1,300}))?$/;
// tidalapi page.py PageCategory: the types of a section, and of an item in a mixed one
const LINKS = ['PAGE_LINKS', 'PAGE_LINKS_CLOUD'];
const LISTS = { TRACK_LIST: 'TRACK', VIDEO_LIST: 'VIDEO', ALBUM_LIST: 'ALBUM', ARTIST_LIST: 'ARTIST', PLAYLIST_LIST: 'PLAYLIST', MIX_LIST: 'MIX' };
const KINDS = { TRACK: 'tracks', VIDEO: 'tracks', ALBUM: 'albums', ARTIST: 'artists', PLAYLIST: 'playlists', MIX: 'mixes' };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const itemsOf = (m) => (isObj(m.pagedList) && Array.isArray(m.pagedList.items) ? m.pagedList.items : []);
const totalOf = (m) => (isObj(m.pagedList) && typeof m.pagedList.totalNumberOfItems === 'number' ? m.pagedList.totalNumberOfItems : 0);
const typeOf = (w) => (isObj(w) ? text(w.type).toUpperCase() : '');
const gone = (e) => e.status === 404;

/** where a link of TIDAL's leads: { path, params, device }, or null when it is not one of its pages (tidalapi asks for a link
 *  as DESKTOP, for the rest as BROWSER) */
function target(apiPath, device) {
    const m = PATH.exec(text(apiPath));
    if (!m) return null;
    const q = querystring.parse(m[2] || ''), params = {};
    Object.keys(q).forEach((k) => { if (typeof q[k] === 'string' && ['deviceType', 'countryCode', 'limit', 'offset'].indexOf(k) < 0) params[k] = q[k]; });
    return { path: m[1], params: params, device: device };
}

function createBrowse(ctx, api) {
    const known = new Map();    // id -> { path, params, device, section }
    const pages = new Map();    // path and params -> { at, sections: Promise }

    const MAP = {
        TRACK: (x) => LIB.mapMedia(x, 'track'), VIDEO: (x) => LIB.mapMedia(x, 'video'), ALBUM: LIB.mapAlbum, ARTIST: LIB.mapArtist, MIX: LIB.mapMix,
        PLAYLIST: (x) => LIB.mapOwned(x, ctx.session && ctx.session.userId),
    };
    /** an item of a list of one type: as it is, or wrapped, { item, type } (a video among tracks) */
    const one = (type) => (x) => {
        if (!isObj(x) || !isObj(x.item)) return MAP[type](x);
        const t = typeOf(x) || type;
        return Object.prototype.hasOwnProperty.call(KINDS, t) && KINDS[t] === KINDS[type] ? MAP[t](x.item) : null;
    };
    /** a page's sections that can be shown: [{ key, title, kind, items, more, came, total }] (came: how many TIDAL sent, total:
     *  how many it says there are, 0: does not say; both of a mixed one's all kinds); the items of a 'pages' one: { title, to } */
    function sectionsOf(json) {
        const out = [], seen = {};
        const add = (m, kind, items, of) => {
            if (!items.length) return;
            const title = text(m.title) || text(json.title) || 'TIDAL', name = title + '|' + kind;
            seen[name] = (seen[name] || 0) + 1;
            out.push({ key: name + '|' + seen[name], title: title, kind: kind, of: of || kind, items: items, mixed: m.type === 'MIXED_TYPES_LIST', came: itemsOf(m).length, total: totalOf(m), more: isObj(m.showMore) ? target(m.showMore.apiPath, 'BROWSER') : null });
        };
        LIB.modules(json).forEach((m) => {
            const raw = itemsOf(m);
            if (LINKS.indexOf(m.type) >= 0) {
                add(m, 'pages', raw.map((l) => (isObj(l) ? { title: text(l.title), to: target(l.apiPath, 'DESKTOP') } : null)).filter((l) => l && l.title && l.to));
            } else if (Object.prototype.hasOwnProperty.call(LISTS, m.type)) {
                add(m, KINDS[LISTS[m.type]], raw.map(one(LISTS[m.type])).filter(Boolean), m.type === 'VIDEO_LIST' ? 'videos' : undefined);
            } else if (m.type === 'MIXED_TYPES_LIST') {
                const by = {};
                raw.forEach((w) => {
                    const t = typeOf(w);
                    if (!Object.prototype.hasOwnProperty.call(KINDS, t)) return;
                    const x = MAP[t](w.item), k = KINDS[t];
                    if (x) (by[k] = by[k] || []).push(x);
                });
                Object.keys(by).forEach((k) => add(m, k, by[k]));
            }
        });
        return out;
    }
    /** the sections of a page of TIDAL's */
    function read(t) {
        const key = JSON.stringify([t.path, t.params]), had = pages.get(key);
        if (had && ctx.mono() - had.at < KEEP_MS) return had.sections;
        const entry = { at: ctx.mono(), sections: api.get(t.path, Object.assign({}, t.params, { deviceType: t.device, limit: LIMIT })).then((json) => sectionsOf(isObj(json) ? json : {})) };
        pages.delete(key);
        pages.set(key, entry);
        while (pages.size > KEEP_PAGES) pages.delete(pages.keys().next().value);
        entry.sections.catch(() => { if (pages.get(key) === entry) pages.delete(key); });
        return entry.sections;
    }

    /** the id of what a page (parent: its id, '' the top) leads to; null: too deep */
    function idFor(parent, t) {
        const id = (parent ? parent + '-' : '') + crypto.createHash('sha1').update(JSON.stringify([t.path, t.params, t.section || ''])).digest('hex').slice(0, 8);
        if (id.split('-').length > MAX_DEPTH) return null;
        known.delete(id);
        known.set(id, t);
        while (known.size > KEEP_IDS) known.delete(known.keys().next().value);
        return id;
    }
    const whole = (kind, items, flag) => Object.assign({ kind: kind, items: items }, flag ? { [flag]: true } : {});
    /** one section's list; late: when to go without what has not come */
    function listOf(parent, sec, late) {
        const show = (items, flag) => whole(sec.kind, sec.kind !== 'pages' ? items : items.map((l) => ({ page: idFor(parent, l.to), title: l.title })).filter((p) => p.page), flag);
        const own = () => show(sec.items, sec.total > sec.came && 'short');
        if (!sec.more) return Promise.resolve(own());
        return Promise.race([read(sec.more), late]).then((all) => {
            if (!all) return show(sec.items, 'partial');
            const same = all.filter((s) => s.kind === sec.kind)[0];
            if (!same || same.items.length <= sec.items.length) return own();
            // (a mixed section's total is not this kind's)
            return show(same.items, Math.max(same.total, sec.mixed ? 0 : sec.total) > same.came && 'short');
        }, (e) => { ctx.log('tidal: the rest of a section not read: ' + e.message); return gone(e) ? own() : show(sec.items, 'partial'); });
    }
    /** a page as a list: its one section, or its sections; each comes with where it is ({ sec, from }) */
    function pageOf(parent, all, late) {
        if (all.length === 1) return listOf(parent, all[0].sec, late);
        return Promise.resolve(whole('pages', all.map((x) => {
            const p = { page: idFor(parent, Object.assign({}, x.from, { section: x.sec.key })), title: x.sec.title };
            return x.sec.kind === 'pages' ? p : Object.assign(p, { of: x.sec.of });
        }).filter((p) => p.page)));
    }
    const from = (t) => (sections) => sections.map((sec) => ({ sec: sec, from: t }));

    /** both top pages; late: the one that came, or the first that comes */
    function top(late) {
        const got = [], failed = [];
        const each = TOP.map((path, i) => { const t = target(path, 'BROWSER'); return read(t).then((s) => { got[i] = from(t)(s); }, (e) => { failed[i] = e; }); });
        const all = Promise.all(each), any = new Promise((resolve) => each.forEach((p, i) => p.then(() => { if (got[i]) resolve(); })));
        return Promise.race([all, late.then(() => Promise.race([all, any]))]).then(() => {
            if (!got[0] && !got[1]) throw failed[0];
            const missing = TOP.some((path, i) => !got[i] && !(failed[i] && gone(failed[i])));
            return pageOf('', (got[0] || []).concat(got[1] || []), late).then((v) => (missing ? Object.assign(v, { partial: true }) : v));
        });
    }
    function open(id, late) {
        const t = known.get(id);
        if (!t) {
            const up = id.lastIndexOf('-');
            return (up < 0 ? top(late) : open(id.slice(0, up), late)).then(() => {
                if (!known.has(id)) throw E.tidalError('not-found', 'no such page');
                return open(id, late);
            });
        }
        return read(t).then((sections) => {
            if (!t.section) return pageOf(id, from({ path: t.path, params: t.params, device: t.device })(sections), late);
            const sec = sections.filter((s) => s.key === t.section)[0];
            if (!sec) throw E.tidalError('not-found', 'the section is not there any more');
            return listOf(id, sec, late);
        });
    }

    function browse(page, offset, limit) {
        if (page !== undefined && (typeof page !== 'string' || !ID.test(page))) return LIB.bad('bad page id');
        const pg = LIB.paging(offset, limit);
        if (!pg) return LIB.bad('offset or limit out of range');
        if (!ctx.session) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        let timer = null;
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), LATE_MS); });
        return (page === undefined ? top(late) : open(page, late)).then((v) => { clearTimeout(timer); return Object.assign(v, LIB.slice(v.items, pg)); }, (e) => { clearTimeout(timer); throw e; });
    }
    /** a logout: another account's pages are its own */
    function clear() { known.clear(); pages.clear(); }

    return { browse: browse, clear: clear };
}

module.exports = { createBrowse: createBrowse, ID: ID };

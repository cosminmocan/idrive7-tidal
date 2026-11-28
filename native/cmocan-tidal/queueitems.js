'use strict';
/**
 * queueitems.js - the queue's items as contract 5 gives them (docs/PROTOCOL.md, `queue`, `playNext`), for service.js:
 * the track and video objects the service already holds, and for an item it does not hold a stand-in that keeps its
 * place. Never asks TIDAL for the queue; playNext asks once for an item the service has not seen, to say not-found.
 *
 *   placeholder(id, kind)              { id, title: 'Track <id>' | 'Video <id>', artists: [], album: null, coverId: null,
 *                                        duration: 0, streamReady: true, explicit: false } (kind 'video' with a video)
 *   answer(page, known)                pb.page()'s { total, index, offset, items: [{ id, kind }] } with each item
 *                                        described: known(id, kind) -> object | null (no lookup)
 *   confirm(id, kind, o) -> Promise    o: { known(id, kind), lookUp(id, kind) -> Promise<object> (TIDAL), remember(obj) };
 *                                        resolves when the item may go into the queue: known, found, or not asked
 *                                        (offline, any error but not-found: it keeps its place as a stand-in);
 *                                        rejects with not-found
 * Node 8.9.4 syntax.
 */
function placeholder(id, kind) {
    const o = { id: id, title: (kind === 'video' ? 'Video ' : 'Track ') + id, artists: [], album: null, coverId: null, duration: 0, streamReady: true, explicit: false };
    return kind === 'video' ? Object.assign({ kind: 'video' }, o) : o;
}

function describe(it, known) {
    let t = null;
    try { t = known(it.id, it.kind); } catch (e) { t = null; }
    if (!t) return placeholder(it.id, it.kind);
    // a video is always marked one
    return it.kind === 'video' && t.kind !== 'video' ? Object.assign({ kind: 'video' }, t) : t;
}

function answer(page, known) {
    return { total: page.total, index: page.index, offset: page.offset, items: page.items.map((it) => describe(it, known)) };
}

function confirm(id, kind, o) {
    const k = kind === 'video' ? 'video' : 'track';
    if (o.known(id, k)) return Promise.resolve();
    return Promise.resolve().then(() => o.lookUp(id, k)).then((t) => {
        if (t && t.id === id) o.remember(k === 'video' ? Object.assign({}, t, { kind: 'video' }) : t);
    }, (e) => {
        if (e && e.code === 'not-found') throw e;
        // (offline, TIDAL busy: the item goes in all the same, a stand-in until it is known)
    });
}

module.exports = { placeholder: placeholder, answer: answer, confirm: confirm };

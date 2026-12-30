'use strict';
/**
 * sort.js - how the favourites lists are sorted (contract 7, `favorites` order): the orders of each kind and
 * their words. TIDAL sorts (dates newest first, the others up). The owner's choice for each list is kept in the app's data
 * folder (tidal.js). Pure, requires nothing (model.js uses it).
 *
 *   ORDERS              { tracks: ['DATE', ...], albums, artists, videos }: the first is how a list is until it is changed
 *   LABELS              { <order>: its words }
 *   orderOf(frame)      the order a favourites list on the screen has, or null for any other list
 *   clean(v)            { <kind>: order } of what a file held (anything else in it left out)
 * Node 8.9.4 syntax.
 */
const ORDERS = { tracks: ['DATE', 'NAME', 'ARTIST', 'ALBUM', 'LENGTH'], albums: ['DATE', 'NAME', 'ARTIST', 'RELEASE_DATE'], artists: ['DATE', 'NAME'], videos: ['DATE', 'NAME', 'ARTIST'] };
const LABELS = {
    DATE: { label: 'Date added' }, NAME: { label: 'Name' }, ARTIST: { label: 'Artist' }, ALBUM: { label: 'Album name' }, LENGTH: { label: 'Length' }, RELEASE_DATE: { label: 'Release date' },
};
const has = (kind, order) => Object.prototype.hasOwnProperty.call(ORDERS, kind) && ORDERS[kind].indexOf(order) >= 0;

function orderOf(f) {
    if (!f || !f.source || f.source.cmd !== 'favorites' || !Object.prototype.hasOwnProperty.call(ORDERS, f.source.params.kind)) return null;
    return f.source.params.order || ORDERS[f.source.params.kind][0];
}
function clean(v) {
    const o = {};
    if (v && typeof v === 'object') Object.keys(ORDERS).forEach((k) => { if (has(k, v[k])) o[k] = v[k]; });
    return o;
}

module.exports = { ORDERS: ORDERS, LABELS: LABELS, has: has, orderOf: orderOf, clean: clean };

'use strict';
/**
 * radio.js - a track's radio (contract 5, task F6; tidalapi 0.9.0 media.py Track.get_track_radio), up to MAX tracks.
 *
 * TIDAL's tracks/<id>/radio answers the device (QR) login with pages of ordinary track objects, the track itself
 * first (docs/live-check-results.md, L5). When it fails (404, another TIDAL error) or is empty, the track's own mix
 * gives the same radio: tracks/<id> carries mixes.TRACK_MIX, read as any mix (library.mix, pages/mix). No such
 * track: not-found; no radio and no mix: not-available. offline, rate-limited and the login's errors are passed on
 * as they are (a fallback would only fail the same way).
 *
 *   const radio = createRadio(ctx, api, library);
 *   radio(trackId) -> Promise<{ items: [track], total }>   (tracks only: a video in the mix is left out)
 *
 * Node 8.9.4.
 */
const E = require('./errors');
const L = require('./library');

const MAX = 100;           // the contract: up to 100 tracks (TIDAL's radio has ~98)
const PAGE = 50;
const MAX_PAGES = 4;
const FALLBACK = ['not-found', 'not-available', 'tidal-error'];   // the radio's errors the track's mix stands in for

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const posInt = (v) => typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1;

function createRadio(ctx, api, library, o) {
    const pageSize = Math.max(1, Math.min(PAGE, (o && o.pageSize) || PAGE));

    /** tracks/<id>/radio, page by page, until MAX, the end, or MAX_PAGES */
    function fromRadio(trackId) {
        const out = [];
        const seen = {};
        let pages = 0;
        function step(off) {
            const want = Math.min(pageSize, MAX - out.length);
            pages++;
            return api.get('tracks/' + trackId + '/radio', { offset: off, limit: want }).then((json) => {
                const raw = isObj(json) && Array.isArray(json.items) ? json.items.slice(0, want) : [];
                const total = isObj(json) && typeof json.totalNumberOfItems === 'number' ? json.totalNumberOfItems : null;
                raw.forEach((x) => { const t = L.mapTrack(x); if (t && !seen[t.id]) { seen[t.id] = true; out.push(t); } });
                const end = raw.length === 0 || out.length >= MAX || (total !== null ? off + raw.length >= total : raw.length < want) || pages >= MAX_PAGES;
                return end ? out : step(off + raw.length);
            });
        }
        return step(0);
    }

    /** the track's TRACK_MIX, read as a mix: its tracks */
    function fromMix(trackId, why) {
        return api.get('tracks/' + trackId, {}).then((json) => {
            const mixId = isObj(json) && isObj(json.mixes) && typeof json.mixes.TRACK_MIX === 'string' ? json.mixes.TRACK_MIX : '';
            if (!mixId) throw E.tidalError('not-available', why);
            return library.mix(mixId, 0, MAX).then((r) => {
                const items = (r && Array.isArray(r.items) ? r.items : []).filter((t) => isObj(t) && t.kind !== 'video');
                if (!items.length) throw E.tidalError('not-available', why + '; its mix is empty');
                return items;
            }, (e) => {
                if (e && e.code === 'not-found') throw E.tidalError('not-available', why + '; its mix ' + mixId + ' is not there');
                throw e;
            });
        });
    }

    return function radio(trackId) {
        if (!posInt(trackId)) return Promise.reject(E.tidalError('bad-request', 'bad track id'));
        if (!ctx.session) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        return fromRadio(trackId).then((items) => {
            if (items.length) return items;
            return fromMix(trackId, 'an empty radio from tracks/' + trackId + '/radio');
        }, (e) => {
            if (!e || FALLBACK.indexOf(e.code) < 0) throw e;
            ctx.log('tidal: track radio ' + trackId + ': ' + e.message + '; trying its mix');
            return fromMix(trackId, e.message);
        }).then((items) => ({ items: items, total: items.length }));
    };
}

module.exports = { createRadio: createRadio, MAX: MAX };

'use strict';
/**
 * radio.js - a track's radio (contract 5, task F6; tidalapi 0.9.0 media.py Track.get_track_radio) and an artist's
 * (contract 7; artist.py get_radio, get_radio_mix), up to MAX tracks.
 *
 * TIDAL's tracks/<id>/radio answers the device (QR) login with pages of ordinary track objects, the track itself
 * first (docs/live-check-results.md, L5). When it fails (404, another TIDAL error) or is empty, the track's own mix
 * gives the same radio: tracks/<id> carries mixes.TRACK_MIX, read as any mix (library.mix, pages/mix). No such
 * track: not-found; no radio and no mix: not-available. offline, rate-limited and the login's errors are passed on
 * as they are (a fallback would only fail the same way).
 *
 * An artist's is artists/<id>/radio, else its mix: artists/<id>/mix names it ({ id }). Neither: not-available.
 *
 *   const r = createRadio(ctx, api, library);
 *   r.track(trackId), r.artist(artistId) -> Promise<{ items: [track], total }>   (tracks only: a video in the mix is left out)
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

    /** a radio's path, page by page, until MAX, the end, or MAX_PAGES */
    function fromRadio(path) {
        const out = [];
        const seen = {};
        let pages = 0;
        function step(off) {
            const want = Math.min(pageSize, MAX - out.length);
            pages++;
            return api.get(path, { offset: off, limit: want }).then((json) => {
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
            return mixTracks(mixId, why);
        });
    }
    /** a mix's tracks as a radio; an empty one, or one that is not there: not-available */
    function mixTracks(mixId, why) {
        if (!mixId) return Promise.reject(E.tidalError('not-available', why));
        return library.mix(mixId, 0, MAX).then((r) => {
            const items = (r && Array.isArray(r.items) ? r.items : []).filter((t) => isObj(t) && t.kind !== 'video');
            if (!items.length) throw E.tidalError('not-available', why + '; its mix is empty');
            return items;
        }, (e) => {
            // (bad-request: an id that is no mix's)
            if (e && (e.code === 'not-found' || e.code === 'bad-request')) throw E.tidalError('not-available', why + '; its mix ' + mixId + ' is not there');
            throw e;
        });
    }
    /** the artist's mix (artists/<id>/mix: { id }); none (404): not-available */
    function fromArtistMix(artistId, why) {
        return api.get('artists/' + artistId + '/mix', {}).then((json) => mixTracks(isObj(json) && (typeof json.id === 'string' || typeof json.id === 'number') ? String(json.id) : '', why), (e) => {
            if (e && e.code === 'not-found') throw E.tidalError('not-available', why + '; it has no mix either');
            throw e;
        });
    }

    /** kind: 'track' or 'artist'; its radio, else its mix (fallback(id, why)) */
    function radio(kind, id, fallback) {
        if (!posInt(id)) return Promise.reject(E.tidalError('bad-request', 'bad ' + kind + ' id'));
        if (!ctx.session) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        const path = kind + 's/' + id + '/radio';
        return fromRadio(path).then((items) => (items.length ? items : fallback(id, 'an empty radio from ' + path)), (e) => {
            if (!e || FALLBACK.indexOf(e.code) < 0) throw e;
            ctx.log('tidal: ' + kind + ' radio ' + id + ': ' + e.message + '; trying its mix');
            return fallback(id, e.message);
        }).then((items) => ({ items: items, total: items.length }));
    }
    return { track: (id) => radio('track', id, fromMix), artist: (id) => radio('artist', id, fromArtistMix) };
}

module.exports = { createRadio: createRadio, MAX: MAX };

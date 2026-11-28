'use strict';
/**
 * stream.js - a track's stream address.
 *
 *   streamUrl(trackId, 'HIGH') -> { url, codec: 'aac', quality: 'HIGH', gain: { trackReplayGain, trackPeakAmplitude } | null }
 *
 * First tracks/<id>/playbackinfopostpaywall (playbackmode=STREAM, audioquality, assetpresentation=FULL; F4, even
 * volume): a BTS manifest (application/vnd.tidal.bts: base64 JSON { mimeType, codecs, encryptionType, urls }) with
 * one address, the same AAC file, and beside it the track's replay gain (dB) and peak (linear, 1.0 full scale), which
 * only this answer has (docs/live-check-results.md L5). Its gain is given as `gain` (both numbers, the peak above 0;
 * else null). When playbackinfo is refused (401 about the asset, 403, 404), fails on TIDAL's side (5xx) or answers
 * something that cannot be played (not BTS, no address, encrypted, not HIGH AAC), tidalapi 0.9.0's media.py
 * Track.get_url is asked instead (tracks/<id>/urlpostpaywall with urlusagemode=STREAM, audioquality,
 * assetpresentation=FULL; the answer's urls[0]; no gain: gain null). A rate limit, no uplink or a refused login is
 * passed on at once (asking again would not help).
 *
 * HIGH (AAC 320) only: FLAC was dropped (WORKPLAN.md F0), and TIDAL's QR login gets nothing better
 * (docs/live-check-results.md). Any other quality is bad-request and asks TIDAL nothing. A refusal (401 about the
 * asset, 403, 404, or an answer that is not HIGH AAC, unencrypted, with an address) is not-available; a rate limit,
 * a network or server failure is passed on.
 *
 *   videoUrl(videoId, height) -> { url, quality }   // a video (tidalapi media.py Video.get_url: videos/<id>/urlpostpaywall,
 *                                                   // videoquality HIGH): url is the HLS master playlist, which holds
 *                                                   // every picture size up to 1080p (docs/live-check-results.md
 *                                                   // "Video"); `height` (480, 720, 1080) is chosen from it by the
 *                                                   // service (lib/tidal/hls.js chooseVariant). A refusal: not-available
 */
const E = require('./errors');

const QUALITY = 'HIGH';
const VIDEO_HEIGHTS = [480, 720, 1080];

/** TIDAL's audioQuality -> ours: HIGH only (LOW, 96 kbit/s, and the lossless ones are not played) */
function grantedQuality(q) {
    return String(q || '').toUpperCase() === 'HIGH' ? 'HIGH' : null;
}

/** TIDAL's codec -> what the player is given: AAC in MP4 only (none named: AAC, what HIGH is) */
function codecOf(codec) {
    const c = String(codec || '').toLowerCase();
    if (!c || c === 'aac' || c.indexOf('mp4a') === 0 || c === 'heaac') return 'aac';
    return null;
}

/** a refusal of the asset (not of the login): 401 / 403 / 404, TIDAL's not-available */
function refusal(e) { return e.code === 'not-available' || e.code === 'not-found' || (e.code === 'tidal-error' && (e.status === 401 || e.status === 403)); }

/** the track's replay gain from a playbackinfo answer: both numbers, the peak above 0; else null */
function gainOf(j) {
    const g = j.trackReplayGain, p = j.trackPeakAmplitude;
    if (typeof g !== 'number' || !isFinite(g) || typeof p !== 'number' || !isFinite(p) || p <= 0) return null;
    return { trackReplayGain: g, trackPeakAmplitude: p };
}

/** a BTS manifest's JSON, or null (another kind, not base64 JSON) */
function btsOf(j) {
    if (String(j.manifestMimeType || '').toLowerCase() !== 'application/vnd.tidal.bts' || typeof j.manifest !== 'string') return null;
    try {
        const m = JSON.parse(Buffer.from(j.manifest, 'base64').toString('utf8'));
        return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
    } catch (e) { return null; }
}

function createStream(ctx, api) {
    /** playbackinfopostpaywall: { url, codec, quality, gain } or { refused } (then urlpostpaywall is asked) */
    function askInfo(trackId, q) {
        return api.get('tracks/' + trackId + '/playbackinfopostpaywall', { playbackmode: 'STREAM', audioquality: q, assetpresentation: 'FULL' }).then((j) => {
            if (!j || typeof j !== 'object' || Array.isArray(j)) return { refused: 'no answer' };
            const m = btsOf(j);
            if (!m) return { refused: 'manifest ' + String(j.manifestMimeType || 'none').slice(0, 60) };
            const url = Array.isArray(m.urls) ? m.urls[0] : null;
            const quality = grantedQuality(j.audioQuality || q);
            if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return { refused: 'no address' };
            if (m.encryptionType && String(m.encryptionType).toUpperCase() !== 'NONE') return { refused: 'encrypted' };
            if (!quality) return { refused: 'quality ' + j.audioQuality };
            const codec = codecOf(m.codecs);
            if (!codec) return { refused: 'codec ' + m.codecs };
            return { url: url, codec: codec, quality: quality, gain: gainOf(j) };
        }, (e) => {
            if (refusal(e) || (e.code === 'tidal-error' && e.status >= 500)) return { refused: e.message };
            throw e;
        });
    }
    /** urlpostpaywall (no gain) */
    function ask(trackId, q) {
        return api.get('tracks/' + trackId + '/urlpostpaywall', { urlusagemode: 'STREAM', audioquality: q, assetpresentation: 'FULL' }).then((j) => {
            const url = j && Array.isArray(j.urls) ? j.urls[0] : null;
            const quality = grantedQuality(j && j.audioQuality ? j.audioQuality : q);
            const codec = quality ? codecOf(j && j.codec) : null;
            if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return { refused: 'no address' };
            if (j.securityToken || (j.securityType && String(j.securityType).toUpperCase() !== 'NONE')) return { refused: 'encrypted' };
            if (!quality) return { refused: 'quality ' + j.audioQuality };
            if (!codec) return { refused: 'codec ' + j.codec };
            return { url: url, codec: codec, quality: quality, gain: null };
        }, (e) => {
            if (refusal(e)) return { refused: e.message };
            throw e;
        });
    }

    function streamUrl(trackId, quality) {
        if (!(typeof trackId === 'number' && Math.floor(trackId) === trackId && trackId >= 1)) return Promise.reject(E.tidalError('bad-request', 'bad track id'));
        if (quality !== QUALITY) return Promise.reject(E.tidalError('bad-request', 'quality must be HIGH'));
        if (!ctx.session) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        return askInfo(trackId, QUALITY).then((first) => {
            if (first.url) return first;
            return ask(trackId, QUALITY).then((r) => {
                if (r.url) return r;
                throw E.tidalError('not-available', 'track ' + trackId + ' cannot be streamed: ' + QUALITY + ': ' + first.refused + '; ' + r.refused);
            });
        });
    }

    function videoUrl(videoId, height) {
        if (!(typeof videoId === 'number' && Math.floor(videoId) === videoId && videoId >= 1)) return Promise.reject(E.tidalError('bad-request', 'bad video id'));
        if (VIDEO_HEIGHTS.indexOf(height) < 0) return Promise.reject(E.tidalError('bad-request', 'height must be 480, 720 or 1080'));
        if (!ctx.session) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        return api.get('videos/' + videoId + '/urlpostpaywall', { urlusagemode: 'STREAM', videoquality: 'HIGH', assetpresentation: 'FULL' }).then((j) => {
            const url = j && Array.isArray(j.urls) ? j.urls[0] : null;
            if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw E.tidalError('not-available', 'video ' + videoId + ': no address');
            if (j.securityToken || (j.securityType && String(j.securityType).toUpperCase() !== 'NONE')) throw E.tidalError('not-available', 'video ' + videoId + ': encrypted');
            return { url: url, quality: String(j.videoQuality || 'HIGH').toUpperCase() === 'HIGH' ? 'HIGH' : null };
        }, (e) => {
            if (e.code === 'not-found' || (e.code === 'tidal-error' && (e.status === 401 || e.status === 403))) throw E.tidalError('not-available', 'video ' + videoId + ' cannot be streamed: ' + e.message, { status: e.status });
            throw e;
        });
    }

    return { streamUrl: streamUrl, videoUrl: videoUrl };
}

module.exports = { createStream: createStream };

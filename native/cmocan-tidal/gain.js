'use strict';
/**
 * gain.js - even volume (F4): the gain the player is given (MGU_GAIN_DB, docs/PROTOCOL.md section 2) from what TIDAL
 * says of a track (tidal.streamUrl's `gain`, from playbackinfopostpaywall: docs/live-check-results.md L5).
 *
 *   gainDb({ trackReplayGain, trackPeakAmplitude }) -> dB | null
 *       TIDAL's gain to its reference level, lowered so that the peak times the gain is at most 1.0 (never above full
 *       scale), in whole 0.01 dB rounded down, within the player's -30..+12 dB. null: no gain known (none, not
 *       numbers, a peak of 0 or less), so the player is given none.
 *   envValue(dB) -> '-6.23' | null     MGU_GAIN_DB's text; null for 0 dB or none (the variable is left out)
 *
 * Node 8.9.4.
 */
const MIN_DB = -30;
const MAX_DB = 12;

const num = (v) => typeof v === 'number' && isFinite(v);
const fits = (k, peak) => peak * Math.pow(10, k / 100 / 20) <= 1;

function gainDb(gain) {
    if (!gain || typeof gain !== 'object') return null;
    const g = gain.trackReplayGain, peak = gain.trackPeakAmplitude;
    if (!num(g) || !num(peak) || peak <= 0) return null;
    // the most the peak allows: peak * 10^(dB / 20) = 1
    const room = -20 * Math.log(peak) / Math.LN10;
    // in hundredths of a dB, rounded down (a hair of float error is not a hundredth less)
    let k = Math.floor(Math.min(g, room) * 100 + 1e-6);
    while (k > MIN_DB * 100 && !fits(k, peak)) k--;
    k = Math.max(MIN_DB * 100, Math.min(MAX_DB * 100, k));
    return k === 0 ? 0 : k / 100;
}

function envValue(db) {
    if (!num(db) || db === 0) return null;
    return db.toFixed(2);
}

module.exports = { gainDb: gainDb, envValue: envValue, MIN_DB: MIN_DB, MAX_DB: MAX_DB };

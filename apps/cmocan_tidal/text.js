'use strict';
/**
 * text.js - text for the kit's fonts, which have ASCII (and a few signs) only.
 *
 *   ascii(s)                       accented Latin letters to their plain letters (Știrile -> Stirile, ă â î ș ț ->
 *                                  a a i s t, ß -> ss, Æ -> AE), typographic quotes, dashes and the ellipsis to
 *                                  ASCII, control characters to spaces, anything else to '?' (one per character).
 *                                  Combining marks are dropped (wave A): text written decomposed (s + U+0326 for ș,
 *                                  u + U+0308 for ü, as lyrics often are) reads as the precomposed letters do
 *   fit(cv, s, size, maxW, font)   ascii(s), cut with '...' so it is at most maxW px wide in that font and size
 *
 * A table, not String.prototype.normalize: the car's Node may be built without the Unicode data. Node 8.9.4 syntax.
 */

const GROUPS = {
    A: 'ÀÁÂÃÄÅĀĂĄǍȀȂ', a: 'àáâãäåāăąǎȁȃª', C: 'ÇĆĈĊČ', c: 'çćĉċč', D: 'ĎĐÐ', d: 'ďđð',
    E: 'ÈÉÊËĒĔĖĘĚȄȆ', e: 'èéêëēĕėęěȅȇ', G: 'ĜĞĠĢǦ', g: 'ĝğġģǧ', H: 'ĤĦ', h: 'ĥħ',
    I: 'ÌÍÎÏĨĪĬĮİǏ', i: 'ìíîïĩīĭįıǐ', J: 'Ĵ', j: 'ĵ', K: 'ĶǨ', k: 'ķĸǩ', L: 'ĹĻĽĿŁ', l: 'ĺļľŀł',
    N: 'ÑŃŅŇŊ', n: 'ñńņňŉŋ', O: 'ÒÓÔÕÖØŌŎŐǑ', o: 'òóôõöøōŏőǒº', R: 'ŔŖŘ', r: 'ŕŗř',
    S: 'ŚŜŞŠȘ', s: 'śŝşšșſ', T: 'ŢŤŦȚ', t: 'ţťŧț', U: 'ÙÚÛÜŨŪŬŮŰŲǓ', u: 'ùúûüũūŭůűųǔ',
    W: 'Ŵ', w: 'ŵ', Y: 'ÝŶŸ', y: 'ýÿŷ', Z: 'ŹŻŽ', z: 'źżž',
    AE: 'ÆǼ', ae: 'æǽ', OE: 'Œ', oe: 'œ', IJ: 'Ĳ', ij: 'ĳ', Th: 'Þ', th: 'þ', ss: 'ß',
    '\'': '‘’‚‛′´', '"': '“”„‟″«»', '-': '‐‑‒–—―−', '...': '…', '.': '•', '·': '·', x: '×', ' ': '              　',
    '': '­​‌‍⁠﻿',
};
const MAP = Object.create(null);
Object.keys(GROUPS).forEach((to) => { for (const ch of GROUPS[to]) MAP[ch] = to; });

/** a combining mark (the accent of a decomposed letter): diacriticals, their extensions and supplement, for symbols, half marks */
const combining = (c) => (c >= 0x300 && c <= 0x36f) || (c >= 0x1ab0 && c <= 0x1aff) || (c >= 0x1dc0 && c <= 0x1dff) || (c >= 0x20d0 && c <= 0x20ff) || (c >= 0xfe20 && c <= 0xfe2f);

function ascii(v) {
    if (v == null) return '';
    const s = String(v);
    if (/^[\x20-\x7e]*$/.test(s)) return s;
    let out = '';
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (c >= 0x20 && c <= 0x7e) out += ch;
        else if (c < 0x20 || c === 0x7f || (c >= 0x80 && c < 0xa0)) out += ' ';
        else if (MAP[ch] !== undefined) out += MAP[ch];
        else if (combining(c)) continue;
        else out += '?';
    }
    return out;
}

function fit(cv, v, size, maxW, font, localized) {
    const s = localized ? String(v) : ascii(v);
    const o = { font: font || 'label', literal: true };
    const w = (x) => cv.textWidth(x, size, o);
    if (w(s) <= maxW) return s;
    // the longest start that fits with '...' after it
    let lo = 0, hi = s.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (w(s.slice(0, mid).replace(/\s+$/, '') + '...') <= maxW) lo = mid; else hi = mid - 1;
    }
    return s.slice(0, lo).replace(/\s+$/, '') + '...';
}

module.exports = { ascii: ascii, fit: fit };

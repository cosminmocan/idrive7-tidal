'use strict';
/**
 * text.js - text for the kit's fonts, which have ASCII, a few signs and the letters KEEP lists, and for Chinese and
 * Japanese the characters of the kit's cjk atlas (tools/bake_locale_fonts.py).
 *
 *   clean(s)                       the letters the fonts have stay (Știrile, Beyoncé, Straße); other accented Latin
 *                                  letters to their plain letters (Dvořák -> Dvorák, Œ -> OE), typographic quotes,
 *                                  dashes and the ellipsis to ASCII, control characters to spaces, anything else to
 *                                  '?' (one per character). Text written decomposed (s + U+0326 for ș, u + U+0308
 *                                  for ü, as lyrics often are) reads as the precomposed letters do
 *   fit(cv, s, size, maxW, font)   clean(s), cut with '...' so it is at most maxW px wide in that font and size
 *   wrap(s, w, width)              clean(s) in lines of at most w (width(text) -> px): between words, and between
 *                                  any two Chinese or Japanese characters
 *   useGlyphs(has)                 has(code point) -> the cjk atlas draws it (main.js; without it: '?')
 *
 * A table, not String.prototype.normalize: the car's Node may be built without the Unicode data. Node 8.9.4 syntax.
 */

/** the accented letters the kit's fonts have (tools/bake_locale_fonts.py LATIN) */
const KEEP = 'ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿĂăȘșȚț¿¡';
/** a combining mark after these letters makes the letter under them */
const COMPOSE = {
    '\u0300': ['AEIOUaeiou', 'ÀÈÌÒÙàèìòù'], '\u0301': ['AEIOUYaeiouy', 'ÁÉÍÓÚÝáéíóúý'], '\u0302': ['AEIOUaeiou', 'ÂÊÎÔÛâêîôû'],
    '\u0303': ['ANOano', 'ÃÑÕãñõ'], '\u0306': ['Aa', 'Ăă'], '\u0308': ['AEIOUaeiouy', 'ÄËÏÖÜäëïöüÿ'], '\u030a': ['Aa', 'Åå'],
    '\u0326': ['STst', 'ȘȚșț'], '\u0327': ['CSTcst', 'ÇȘȚçșț'],
};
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
for (const ch of KEEP) MAP[ch] = ch;
// the cedilla forms, as Romanian text often has them
MAP['Ş'] = 'Ș'; MAP['ş'] = 'ș'; MAP['Ţ'] = 'Ț'; MAP['ţ'] = 'ț';

/** Chinese and Japanese characters and their marks: the texts kit/fonts.js draws with the cjk atlas */
const CJK = '\\u3000-\\u9fff\\uff00-\\uffef', CLOSING = '、。，．！？：；）」』》】';
const PART = new RegExp('[' + CJK + '][' + CLOSING + ']*|[^\\s' + CJK + ']+', 'g');
let hasGlyph = () => false;
function useGlyphs(f) { hasGlyph = f; }

/** a combining mark (the accent of a decomposed letter): diacriticals, their extensions and supplement, for symbols, half marks */
const combining = (c) => (c >= 0x300 && c <= 0x36f) || (c >= 0x1ab0 && c <= 0x1aff) || (c >= 0x1dc0 && c <= 0x1dff) || (c >= 0x20d0 && c <= 0x20ff) || (c >= 0xfe20 && c <= 0xfe2f);

function clean(v) {
    if (v == null) return '';
    const s = String(v);
    if (/^[\x20-\x7e]*$/.test(s)) return s;
    let out = '';
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (c >= 0x20 && c <= 0x7e) out += ch;
        else if (c < 0x20 || c === 0x7f || (c >= 0x80 && c < 0xa0)) out += ' ';
        else if (MAP[ch] !== undefined) out += MAP[ch];
        else if (combining(c)) {
            const m = COMPOSE[ch], i = m && out ? m[0].indexOf(out[out.length - 1]) : -1;
            if (i >= 0) out = out.slice(0, -1) + m[1][i];
        } else out += c > 0x2e80 && c < 0x10000 && hasGlyph(c) ? ch : '?';
    }
    return out;
}

function fit(cv, v, size, maxW, font) {
    const s = clean(v);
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

function wrap(v, w, width) {
    const s = clean(v), rows = [];
    let line = '', end = 0, m;
    PART.lastIndex = 0;
    while ((m = PART.exec(s))) {
        const next = line ? line + (m.index > end ? ' ' : '') + m[0] : m[0];
        if (!line || width(next) <= w) line = next; else { rows.push(line); line = m[0]; }
        end = m.index + m[0].length;
    }
    if (line) rows.push(line);
    return rows;
}

module.exports = { clean: clean, fit: fit, wrap: wrap, useGlyphs: useGlyphs, KEEP: KEEP };

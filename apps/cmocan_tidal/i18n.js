'use strict';
/**
 * i18n.js - the app's words in the car's display language (the idea is mgu-store's, apps/robertn_store).
 *
 *   t('Plays next: {0}', title)          the text in the language in use, {0} {1} ... replaced by the arguments; the
 *                                        English where there is no translation. Arguments are data, never translated
 *   n(3, '{0} track', '{0} tracks')      the form for that number, {0} replaced by it
 *   setHmiLanguage(value) -> changed     the HMI's currentDisplayLanguage ('DEUTSCH', ...); any other is English
 *   language()                           'en', 'de', 'es', 'ro', 'zh-CN'
 *   words()                              the words in use (the kit's own pages take them: kit/i18n use())
 *
 * The English text is the key. A language is one file, locales/<code>.json:
 *   { "hmiLanguages": the car's names for it, "rhmiTexts": its text files in the package (kit/tools/build.py),
 *     "words": { English: text } }        a counted text: { "{0} track|{0} tracks": "{0} Titel|{0} Titel" }
 * It holds the app's words, the settings' (app.json) and those of the kit's pages the app shows.
 * tests/app_i18n.test.js holds every language complete. Node 8.9.4 syntax (no Intl.PluralRules).
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'locales');
/** which of a counted text's forms n takes; one | other, unless named here */
const FORMS = {
    'zh-CN': () => 0,
    ro: (v) => (v === 1 ? 0 : v === 0 || (v % 100 > 0 && v % 100 < 20) ? 1 : 2),   // 1 minut, 2 minute, 20 de minute
};
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

let all = null;                 // { code: locale }
let code = 'en', dict = {};

function locales() {
    if (all) return all;
    all = {};
    let files = [];
    try { files = fs.readdirSync(DIR); } catch (e) { /* none: English */ }
    files.filter((f) => /\.json$/.test(f)).sort().forEach((f) => {
        try { all[f.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { /* that one is English */ }
    });
    return all;
}

function setLanguage(next) {
    const l = locales()[next];
    const to = l ? next : 'en';
    if (to === code) return false;
    code = to;
    dict = l ? l.words : {};
    return true;
}
function setHmiLanguage(value) {
    const name = value && typeof value === 'object' ? value.value : value;
    const l = locales();
    return setLanguage(Object.keys(l).filter((c) => l[c].hmiLanguages.indexOf(name) >= 0)[0] || 'en');
}

function fill(s, args) { return s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[i]) : m)); }
function t(key) {
    const s = own(dict, key) ? dict[key] : String(key == null ? '' : key);
    return arguments.length > 1 ? fill(s, Array.prototype.slice.call(arguments, 1)) : s;
}
function n(value, one, other) {
    const key = one + '|' + other;
    if (!own(dict, key)) return fill(value === 1 ? one : other, [value]);
    const forms = dict[key].split('|');
    return fill(forms[Math.min(forms.length - 1, (FORMS[code] || ((v) => (v === 1 ? 0 : 1)))(value))], [value]);
}

module.exports = { t: t, n: n, setHmiLanguage: setHmiLanguage, setLanguage: setLanguage, locales: locales, FORMS: FORMS,
    language: () => code, words: () => dict };

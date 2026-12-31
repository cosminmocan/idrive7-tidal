'use strict';
/**
 * The app in the car's display language (apps/cmocan_tidal/i18n.js, locales/<code>.json): every language has every
 * text, the same placeholders, only characters the fonts have; every text the app or the kit's pages draw is one of
 * them; on the screens nothing is cut that fits in English; the kit's settings follow; the HMI's own text files.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const ROOT = path.join(__dirname, '..'), APP = path.join(ROOT, 'apps', 'cmocan_tidal');
const I = require(path.join(APP, 'i18n'));
const T = require(path.join(APP, 'text'));
const fonts = require(path.join(ROOT, 'kit', 'runtime', 'fonts'));
const kitI18n = require(path.join(ROOT, 'kit', 'runtime', 'i18n'));
const { listSheet } = require(path.join(ROOT, 'kit', 'runtime', 'sheet'));
const kitpages = require(path.join(ROOT, 'kit', 'runtime', 'kitpages'));
const themes = require(path.join(ROOT, 'kit', 'runtime', 'themes'));
const P = require(path.join(APP, 'pages'));
const { Recorder } = require(path.join(ROOT, 'kit', 'runtime', 'record'));
const screens = require('../tools/screens');

const LANGS = ['de', 'es', 'ro', 'zh-CN'];
const L = I.locales();
const KEYS = Object.keys(L.de.words);
const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
/** f() with the app and the kit in a language, English again after */
function inLanguage(code, f) {
    I.setLanguage(code); kitI18n.use(I.language(), I.words());
    try { return f(); } finally { I.setLanguage('en'); kitI18n.use('en', {}); }
}
const known = (s) => KEYS.indexOf(s) >= 0;

test('German, Spanish, Romanian and Simplified Chinese, each with the same texts, none empty', () => {
    assert.deepStrictEqual(Object.keys(L).sort(), LANGS);
    LANGS.forEach((c) => {
        assert.deepStrictEqual(Object.keys(L[c].words), KEYS, c);
        KEYS.forEach((k) => assert.ok(typeof L[c].words[k] === 'string' && L[c].words[k].trim(), c + ': ' + k));
        assert.ok(L[c].hmiLanguages.length && L[c].rhmiTexts.length, c);
    });
});

test('the placeholders are the English ones; a counted text has a form for each of the language\'s cases', () => {
    const holes = (s) => (s.match(/\{\d+\}/g) || []).sort().join(' ');
    const forms = { de: 2, es: 2, ro: 3, 'zh-CN': 1 };
    LANGS.forEach((c) => KEYS.forEach((k) => {
        const one = k.split('|')[0], out = L[c].words[k].split('|');
        assert.strictEqual(out.length, k.indexOf('|') > 0 ? forms[c] : 1, c + ': ' + k);
        out.forEach((o) => assert.strictEqual(holes(o), holes(one), c + ': ' + o));
    }));
});

test('the fonts have every character: the Latin letters in each family and size, the Chinese in the large one', () => {
    const lacks = (f, s) => Array.from(s).filter((ch) => ch !== '|' && !f.glyphs[ch.codePointAt(0)]);
    [['label', 18], ['label', 44], ['bold', 24], ['bold', 64], ['light', 32], ['light', 64], ['num', 40]].forEach((x) => {
        ['de', 'es', 'ro'].forEach((c) => assert.deepStrictEqual(lacks(fonts.get(x[0], x[1], 'a'), KEYS.map((k) => L[c].words[k]).join('')), [], x + ' ' + c));
        assert.deepStrictEqual(lacks(fonts.get(x[0], x[1], 'a'), T.KEEP), [], 'text.js KEEP: ' + x);
    });
    KEYS.forEach((k) => { const w = L['zh-CN'].words[k]; if (/[\u3000-\u9fff]/.test(w)) assert.strictEqual(fonts.get('label', 40, w.replace(/\|/g, '')).size, 40, w); });
});

test('every text of the app\'s code, its tables and its settings has a translation; none is left over', () => {
    const src = fs.readdirSync(APP).filter((f) => /\.js$/.test(f) && f !== 'i18n.js').map((f) => fs.readFileSync(path.join(APP, f), 'utf8')).join('\n');
    const used = [];
    const str = '\'((?:[^\'\\\\]|\\\\.)*)\'', un = (s) => s.replace(/\\(.)/g, '$1');
    let m, re = new RegExp('I\\.t\\(' + str, 'g');
    while ((m = re.exec(src))) used.push(un(m[1]));
    re = new RegExp('I\\.n\\([^,\']+, ' + str + ', ' + str, 'g');
    while ((m = re.exec(src))) used.push(un(m[1]) + '|' + un(m[2]));
    const table = (f, name) => {
        const s = fs.readFileSync(path.join(APP, f), 'utf8'), at = s.indexOf('const ' + name + ' = {');
        assert.ok(at >= 0, f + ' ' + name);
        const x = new RegExp('(?:message: |: )' + str, 'g'), body = s.slice(at, s.indexOf('};', at));
        let k; while ((k = x.exec(body))) if (/[a-z]{2} |^[A-Z][a-z]|^[a-z]+ [a-z]/.test(k[1])) used.push(un(k[1]));
    };
    table('model.js', 'ERRORS'); table('model.js', 'SKIP_REASON'); table('nowplaying.js', 'ERROR_TEXT'); table('pages.js', 'ERROR_TEXT');
    table('video.js', 'NOTES'); table('video.js', 'MODE_LABELS'); table('lyricsview.js', 'TEXT'); table('screens.js', 'NP_STATE');
    spec.settings.forEach((s) => { used.push(s.label); (s.options || []).forEach((o) => { if (/[a-z]{2}/.test(o[1])) used.push(o[1]); }); });
    spec.screens.forEach((s) => s.buttons.forEach((b) => used.push(b[1])));
    re = new RegExp('(?:label|title): ' + str, 'g');
    while ((m = re.exec(src))) if (/[a-z]{2}/.test(m[1])) used.push(un(m[1]));
    re = new RegExp('return two\\(' + str + ', ' + str, 'g');
    while ((m = re.exec(src))) used.push(un(m[1]), un(m[2]));
    P.bar({ player: { state: 'playing', track: {} } }).concat(P.tabs({ service: { login: 'logged-in' }, screen: 'LIBRARY' }).tabs).forEach((k) => used.push(k));
    assert.ok(used.length > 120, String(used.length));
    assert.deepStrictEqual(used.filter((k) => !known(k)), [], 'without a translation');
    const everywhere = src + JSON.stringify(spec) + ['kitpages', 'sheet', 'qrlog', 'mgu', 'display', 'gauges'].map((f) => fs.readFileSync(path.join(ROOT, 'kit', 'runtime', f + '.js'), 'utf8')).join('\n');
    const plain = everywhere.replace(/\\'/g, '\'');
    assert.deepStrictEqual(KEYS.filter((k) => used.indexOf(k) < 0 && plain.indexOf(k.split('|')[0].replace(/\.$/, '')) < 0), [], 'in the files, used nowhere');
});

/** every text a screen draws, in order (its state made by make() in the language in use) */
function drawnTexts() {
    const rec = Recorder.prototype, real = rec.text, out = {};
    let cur = null;
    rec.text = function (s) { cur.push(String(s)); return real.apply(this, arguments); };
    try { screens.cases().forEach((c) => { cur = out[c.name] = []; screens.render(c); }); } finally { rec.text = real; }
    return out;
}

test('on every screen: the same texts in every language, translated, and none cut that fits in English', () => {
    const en = drawnTexts();
    const cut = [], data = {};    // drawn alike in every language: TIDAL's titles and names, times, codes
    LANGS.forEach((c) => {
        const tr = inLanguage(c, drawnTexts);
        Object.keys(en).forEach((name) => {
            assert.strictEqual(tr[name].length, en[name].length, c + ' ' + name);
            tr[name].forEach((s, i) => {
                const e = en[name][i];
                if (/\.\.\.$/.test(s) && !/\.\.\.$/.test(e)) cut.push(c + ' ' + name + ': ' + s);
                if (s === e && known(e) && L[c].words[e] !== e) assert.fail(c + ' ' + name + ' is English: ' + s);
                if (s === e && /[a-z]{3}/.test(s)) data[s] = (data[s] || 0) + 1;
            });
        });
    });
    assert.deepStrictEqual(cut, [], 'cut');
    const always = Object.keys(data).filter((s) => /\b(the|could|not|your|and|no|is|code|again|lists?|loading|playing|track|tracks)\b/i.test(s) && !known(s));
    // tools/screens.js's own titles and lyrics
    const TITLES = /Track number|Not streamable here|Around the World|We drive|city lights|One more time|hold the wheel|until the morning|drawn by the GPU/i;
    assert.deepStrictEqual(always.filter((s) => !TITLES.test(s)), [], 'English in every language');
});

test('the car\'s language is taken, a change back too; any other is English', () => {
    assert.strictEqual(I.setHmiLanguage('ENGLISCH__UK'), false);
    [['DEUTSCH', 'de'], ['RUMAENISCH', 'ro'], ['SPANISCH', 'es'], ['CHINESISCH_SIMPLE', 'zh-CN'], ['KANTONESISCH_SIMPLE', 'zh-CN'], ['FRANZOESISCH', 'en'], [{ value: 'DEUTSCH' }, 'de'], [null, 'en']]
        .forEach((x) => { I.setHmiLanguage(x[0]); assert.strictEqual(I.language(), x[1]); });
});

test('t and n: arguments are data; Romanian\'s three forms', () => {
    assert.strictEqual(I.t('Plays next: {0}', 'Play {0}'), 'Plays next: Play {0}');
    assert.strictEqual(I.n(1, '{0} track', '{0} tracks'), '1 track');
    I.setLanguage('ro');
    try {
        const n = (v) => I.n(v, '{0} track', '{0} tracks');
        assert.deepStrictEqual([0, 1, 2, 19, 20, 101, 119, 120].map(n), ['0 piese', '1 piesă', '2 piese', '19 piese', '20 de piese', '101 piese', '119 piese', '120 de piese']);
        assert.strictEqual(I.t('Plays next: {0}', 'Next'), 'Urmează: Next');
        assert.strictEqual(I.t('not a key'), 'not a key');
    } finally { I.setLanguage('en'); }
});

test('the kit\'s own pages in the app\'s language: settings, their history, Stop all, safe mode; nothing English stays', () => {
    const settings = {
        schema: spec.settings, get: (k) => spec.settings.filter((s) => s.key === k)[0].default, item: (k) => spec.settings.filter((s) => s.key === k)[0],
        display: (k) => { const s = settings.item(k); return s.type === 'choice' ? s.options.filter((o) => o[0] === s.default)[0][1] : String(s.default); },
        history: () => [{ at: 0, by: 'user', changes: [{ key: 'normalize', from: false, to: true }, { key: 'wheel', from: false, to: true }] }],
    };
    const pages = () => {
        const kr = kitpages.kitRows({ panic: { on: false }, saved: () => settings });
        const list = listSheet(settings, null, { version: '1.0', first: kr.first, extra: kr.rows });
        const choice = listSheet(settings, null, {}); choice.open = settings.item('videoScale');
        return [list, choice, kitpages.historySheet(settings), kitpages.safeSheet({ title: 'TIDAL', fails: 2, last: { step: 'start' } })];
    };
    LANGS.forEach((c) => inLanguage(c, () => pages().forEach((p, i) => {
        const cv = new Recorder(1600, 520), seen = [], real = cv.text;
        cv.text = function (s, x, y, size, col, o) { const v = o && o.literal ? String(s) : kitI18n.t(s); seen.push(v); return real.call(cv, s, x, y, size, col, o); };
        p.draw(cv, themes.theme('m_tricolour'));
        const all = seen.join('\n');
        assert.ok(!/\b(the|kept|press|again|your|settings|changes|failed|before|track)\b/i.test(all), c + ' page ' + i + ':\n' + all);
        assert.ok(!/\.\.\.$/m.test(seen.filter((s) => !/ \.\.\.$/.test(s)).join('\n')), c + ' page ' + i + ' is cut:\n' + all);
        if (c === 'zh-CN') assert.ok(/[\u4e00-\u9fff]/.test(all));
    })));
});

test('text: letters the fonts have stay, the rest as before; Chinese where the atlas has it; lines break between its characters', () => {
    assert.strictEqual(T.clean('Știrile Beyoncé Straße Dvořák Œuvre'), 'Știrile Beyoncé Straße Dvorák OEuvre');
    assert.strictEqual(T.clean('S\u0326tiu ma\u0302ine, U\u0308ber, Dvor\u030ca\u0301k'), 'Știu mâine, Über, Dvorák');
    T.useGlyphs((cp) => fonts.covers('cjk', cp));
    try {
        assert.strictEqual(T.clean('東京 周杰伦 🎵'), '?京 周杰伦 ?');
        const w = (s) => s.length * 10;
        assert.deepStrictEqual(T.wrap('我的音乐，很好听 one two', 50, w), ['我的音乐，', '很好听', 'one', 'two']);
        assert.deepStrictEqual(T.wrap('aa  bb cc', 50, w), ['aa bb', 'cc']);
        assert.deepStrictEqual(T.wrap('   ', 50, w), []);
    } finally { T.useGlyphs(() => false); }
    assert.strictEqual(T.clean('周杰伦'), '???');
});

test('the kit\'s own texts in lower case: translated in lower case on the car\'s Node too (de, es, ro)', () => {
    const kit = require('../kit/runtime/i18n');
    const words = { Search: 'Căutare', 'HUD on': 'HUD pornit', Off: 'Éteint', Go: '5 km' };
    try {
        ['ro', 'es', 'de'].forEach((l) => {
            kit.use(l, words);
            assert.strictEqual(kit.t('search'), l === 'de' ? 'Căutare' : 'căutare', l);
            assert.strictEqual(kit.t('now search it'), l === 'de' ? 'now Căutare it' : 'now căutare it', l + ', inside a sentence');
            assert.strictEqual(kit.t('hud on'), 'HUD pornit', l + ': an acronym keeps its capitals');
            assert.strictEqual(kit.t('off'), l === 'de' ? 'Éteint' : 'éteint', l + ': an accented capital');
            assert.strictEqual(kit.t('go'), '5 km', l + ': no letter there');
            assert.strictEqual(kit.t('SEARCH'), 'CĂUTARE', l);
        });
    } finally { kit.use('en', {}); }
});

run();

'use strict';
/**
 * player_eq.test.js - the equalizer (contract 10; native/common/equalizer.inc): MGU_EQ, ten numbers of dB, and the command
 * "eq ..." while it plays. Each band moves its own pitch and leaves the others; a boost never distorts; a change makes no click;
 * all at 0 the sound is byte for byte what it was, also again after a change. `make test-player`.
 */
const assert = require('assert');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fixtures/player/lib');

P.skipUnlessReady(__filename);

const T = { timeout: 120000 };
const dir = P.tmpdir();
let n = 0;
/** the fixture played with env; during(h): while it plays -> its WAV and its log */
function playWith(name, env, during) {
    const out = path.join(dir, 'e' + (n++) + '.wav');
    const h = P.start({ env: Object.assign({ MGU_AUDIO: 'wav:' + out, MGU_PREBUFFER_MS: '200' }, env || {}) });
    h.feed(P.fixture(name));
    if (during) during(h);
    return h.done.then((r) => {
        P.assertClean(r, h);
        assert.deepStrictEqual([r.code, P.lastEvent(r).ev], [0, 'end'], r.stderr);
        return { wav: P.readWav(out), stderr: r.stderr };
    });
}
const refs = {};
const reference = (name) => refs[name] || (refs[name] = playWith(name).then((x) => x.wav));
/** the level of a pitch in s (whole periods of it), 1 is full scale */
function level(s, hz) {
    let a = 0, b = 0;
    for (let i = 0; i < s.length; i++) { const w = 2 * Math.PI * hz * i / P.RATE; a += s[i] * Math.cos(w); b += s[i] * Math.sin(w); }
    return 2 * Math.hypot(a, b) / s.length;
}
const part = (wav, from, s) => P.channel(wav, 0, Math.round(from * P.RATE), Math.round(s * P.RATE));
const HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000], OFF = HZ.map(() => 0);
/** MGU_EQ with these bands set, { band: dB }, the others 0 */
const eq = (o) => OFF.map((z, i) => o[i] || z).join(' '), all = (v) => OFF.map(() => v).join(' ');
/** how many dB each pitch is from the reference's, in the second from `from` on */
const moved = (wav, ref, from) => HZ.map((f) => 20 * Math.log10(level(part(wav, from, 1), f) / level(part(ref, from, 1), f)));
function same(a, b, from, to, what) {
    for (let i = Math.round(from * P.RATE) * 2; i < Math.round(to * P.RATE) * 2; i++) if (a.data[i] !== b.data[i]) assert.fail(what + ': differs at ' + (i / 2 / P.RATE).toFixed(4) + ' s');
}
const near = (got, want, by, what) => got.forEach((x, i) => assert.ok(Math.abs(x - want[i]) < by, what + ': ' + got.map((v) => v.toFixed(2)) + ' dB, not ' + want));

test('no MGU_EQ, all at 0, or one not understood (logged): the sound byte for byte as without', () => reference('bands_6s.flac').then((ref) =>
    Promise.all([all(0), '-0 +0 0 0 0 0 0 0 0 0', '6 0 0', eq({ 1: 13 }), all(0) + ' 0', all(1).replace(/ /g, ','), 'nan' + all(0).slice(1), '6 x' + all(0).slice(3), ''].map((v, i) => playWith('bands_6s.flac', { MGU_EQ: v }).then((x) => {
        assert.strictEqual(x.wav.frames, ref.frames);
        same(x.wav, ref, 0, 6, JSON.stringify(v));
        assert.strictEqual(/not understood/.test(x.stderr), i > 1, JSON.stringify(v) + ': ' + x.stderr);
    })))), T);

test('each band moves its own pitch by its dB, the next ones a little and the rest not; what a boost adds is taken off all of it', () => reference('bands_6s.flac').then((ref) =>
    Promise.all(HZ.map((f, b) => b).reduce((l, b) => l.concat([[b, b % 2 ? 12 : 7], [b, b % 2 ? -7 : -12]]), []).map((c) =>
        playWith('bands_6s.flac', { MGU_EQ: eq({ [c[0]]: c[1] }) }).then((x) => {
            assert.strictEqual(x.wav.frames, ref.frames, 'as long');
            assert.ok(/equalizer: [-0-9 ]+ dB/.test(x.stderr), x.stderr);
            const m = moved(x.wav, ref, 2).map((v) => v + Math.max(0, c[1])), say = HZ[c[0]] + ' Hz by ' + c[1] + ': ' + m.map((v) => v.toFixed(2));
            m.forEach((v, i) => {
                const away = Math.abs(i - c[0]), share = v / c[1];
                if (away === 0) assert.ok(Math.abs(v - c[1]) < 0.2, say);
                else if (away === 1) assert.ok(share > 0.03 && share < 0.3, say);
                else assert.ok(Math.abs(v) < 0.8, say);
            });
        })))), T);

test('bands together add up; a full-scale bass tone with everything raised by 12 dB is never held at full scale: no overtones', () => Promise.all([reference('bands_6s.flac'), playWith('bands_6s.flac', { MGU_EQ: eq({ 0: 12, 1: 12, 5: -6, 9: 3 }) }), playWith('loud60_3s.flac', { MGU_EQ: all(12) })]).then((l) => {
    const m = moved(l[1].wav, l[0], 2);
    assert.ok(m[0] > -1 && m[0] <= 0.1 && m[1] > -1 && m[1] <= 0.1, 'the two raised most stay where they were: ' + m);
    assert.ok(m[5] < m[3] - 5 && m[9] > m[7] + 2, 'the others by their own: ' + m);
    const s = part(l[2].wav, 1, 1);
    assert.ok(P.peak(s) < 0.99 && P.peak(s) > 0.4, 'its peak: ' + P.peak(s));
    [120, 180, 300].forEach((f) => assert.ok(level(s, f) < 0.001, f + ' Hz: ' + level(s, f)));
}), T);

test('a full-scale square wave, whose edges the filters take past full scale, is held there and never turns over', () => Promise.all([eq({ 0: -12, 1: -12, 2: -12 }), eq({ 8: 12, 9: 12 }), eq({ 0: -12, 1: -12, 5: 12, 9: -12 })]
    .map((v) => playWith('square_2s.flac', { MGU_EQ: v }).then((x) => {
        const s = P.channel(x.wav, 0, 0, x.wav.frames);
        // one turned over would jump from one end to the other; the wave itself does so at its edges only
        for (let i = 4800; i < s.length; i++) if (i % 240 > 1) assert.ok(Math.abs(s[i] - s[i - 1]) < 0.9, v + ': turned over at ' + i + ': ' + s[i - 1] + ', ' + s[i]);
        return P.peak(s);
    }))).then((peaks) => assert.ok(peaks.some((p) => p > 0.9999), 'one of them reaches full scale: ' + peaks)), T);

test('"eq" while it plays: heard within 0.5 s, without a click; back at 0 the sound is byte for byte the track\'s again; a bad one changes nothing', () => {
    const at = [];
    return Promise.all([reference('bands_6s.flac'), playWith('bands_6s.flac', {}, (h) => {
        const when = (pos, line) => h.waitEvent((e) => e.ev === 'tick' && e.pos >= pos, 20000).then((e) => { at.push(e.pos); h.send(line); });
        when(1, 'eq ' + eq({ 1: 10 })); when(2.4, 'eq ' + eq({ 1: 10, 2: 99 })); when(3.4, 'eq ' + all(0));
    })]).then((l) => {
        const ref = l[0], wav = l[1].wav;
        assert.deepStrictEqual([at.length, wav.frames], [3, ref.frames], 'as long');
        same(wav, ref, 0, at[0] - 0.05, 'before');
        // (62 Hz is where it was, and what is two octaves away or more is 10 dB down)
        const now = (from) => moved(wav, ref, from).filter((v, i) => i === 1 || i > 2), want = [0, -10, -10, -10, -10, -10, -10, -10];
        near(now(at[0] + 0.5), want, 1.2, 'after');
        near(now(at[1] + 0.05 > at[2] - 1 ? at[2] - 1.05 : at[1] + 0.05), want, 1.2, 'a bad one');
        assert.ok(/eq 0 10 99 0 0 0 0 0 0 0: not an equalizer/.test(l[1].stderr), l[1].stderr);
        same(wav, ref, at[2] + 0.6, 6, 'off again');
        // no step between two samples that the track itself has not
        const a = P.channel(wav, 0, 0, wav.frames), b = P.channel(ref, 0, 0, ref.frames), step = (s) => s.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - s[i - 1])) : 0), 0);
        assert.ok(step(a) <= step(b) * 1.02, 'a click: ' + step(a) + ', the track has ' + step(b));
    });
}, T);

test('a change is no click: a deep tone alone, which would not hide one, has no step its own shape has not', () => {
    let at = null;
    return Promise.all([playWith('loud60_3s.flac'), playWith('loud60_3s.flac', {}, (h) => {
        h.waitEvent((e) => e.ev === 'tick' && e.pos >= 0.5, 20000).then((e) => { at = e.pos; h.send('eq ' + eq({ 1: -6, 9: 12 })); });
    })]).then((l) => {
        // (not the tone's own start and end)
        const s = l.map((x) => P.channel(x.wav, 0, 4800, x.wav.frames - 9600)), step = (a) => a.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - a[i - 1])) : 0), 0);
        assert.ok(at !== null && level(s[1].slice(-P.RATE), 60) < 0.2, 'it is quieter at the end');
        assert.ok(step(s[1]) < step(s[0]) * 1.1, 'a click: ' + step(s[1]) + ', the tone has ' + step(s[0]));
    });
}, T);

test('a boost taken back on a loud deep tone: it rings on for a moment, and is not held at full scale meanwhile', () => playWith('loud60_3s.flac', { MGU_EQ: eq({ 1: 12 }) }, (h) => {
    h.waitEvent((e) => e.ev === 'tick' && e.pos >= 1, 20000).then(() => h.send('eq ' + all(0)));
}).then((x) => {
    const s = P.channel(x.wav, 0, 0, x.wav.frames);
    assert.ok(P.peak(s) < 0.99, 'its peak: ' + P.peak(s));
    return reference('loud60_3s.flac').then((ref) => same(x.wav, ref, 2.5, 3, 'the track again'));
}), T);

run();

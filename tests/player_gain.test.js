'use strict';
/**
 * player_gain.test.js - F4 (phase 5): MGU_GAIN_DB, even volume (docs/PROTOCOL.md section 2). A gain in dB, -30..+12,
 * applied to every decoded sample before the resampler and the volume; a sample it would take past full scale is
 * held at full scale (never wraps around). Absent or 0: the sound is byte for byte what it was before F4. Not a
 * number, or outside the range: logged, 0 dB (the sound unchanged). `make test-player`.
 */
const assert = require('assert');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fixtures/player/lib');

P.skipUnlessReady(__filename);

const T = { timeout: 120000 };
const dir = P.tmpdir();
let n = 0;
const wavPath = () => path.join(dir, 'g' + (n++) + '.wav');
const dbToGain = (db) => Math.pow(10, db / 20);

/** the fixture played with env added (MGU_GAIN_DB or none): its WAV and its log */
function playWith(name, env) {
    const out = wavPath();
    return P.play(P.fixture(name), { env: Object.assign({ MGU_AUDIO: 'wav:' + out, MGU_PREBUFFER_MS: '200' }, env || {}) }).then((r) => {
        P.assertClean(r);
        assert.strictEqual(r.code, 0, r.stderr);
        assert.strictEqual(P.lastEvent(r).ev, 'end');
        return { wav: P.readWav(out), stderr: r.stderr };
    });
}
/** the track as played before F4 (no MGU_GAIN_DB), once per fixture */
const refs = {};
function reference(name) { if (!refs[name]) refs[name] = playWith(name, {}); return refs[name]; }

function assertSame(got, ref, what) {
    assert.strictEqual(got.frames, ref.frames, what + ': ' + got.frames + ' frames, the reference has ' + ref.frames);
    for (let i = 0; i < got.data.length; i++) {
        if (got.data[i] !== ref.data[i]) assert.fail(what + ': differs from the sound without a gain at ' + (Math.floor(i / 2) / P.RATE).toFixed(4) + ' s');
    }
}
/** every sample is the reference's times g, within a step of 16-bit rounding (both rounded from the same float) */
function assertScaled(got, ref, g, what) {
    assert.strictEqual(got.frames, ref.frames, what + ': as long as the reference');
    let worst = 0;
    for (let i = 0; i < got.data.length; i++) worst = Math.max(worst, Math.abs(got.data[i] - ref.data[i] * g));
    assert.ok(worst <= 1.5 + 0.5 * g, what + ': a sample is ' + worst.toFixed(2) + ' off the reference times ' + g.toFixed(4));
}

test('MGU_GAIN_DB absent and "0": the sound byte for byte as without it (the 48 kHz FLAC tone and the AAC tone)', () =>
    Promise.all(['tone1k_5s_48k.flac', 'tone1k_10s.m4a'].map((name) => reference(name).then((ref) =>
        Promise.all([playWith(name, { MGU_GAIN_DB: '0' }), playWith(name, { MGU_GAIN_DB: '-0.00' })]).then((rs) => {
            rs.forEach((x, i) => assertSame(x.wav, ref.wav, name + ' with ' + ['0', '-0.00'][i]));
        })))), T);

test('MGU_GAIN_DB=+6 doubles the tone (x1.995): every sample the reference\'s times 10^(6/20); its peak from -9 dBFS to -3 dBFS', () =>
    reference('tone1k_5s_48k.flac').then((ref) => playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: '6' }).then((x) => {
        const g = dbToGain(6);
        assertScaled(x.wav, ref.wav, g, '+6 dB');
        const p0 = P.peak(P.channel(ref.wav, 0, 48000, 48000)), p1 = P.peak(P.channel(x.wav, 0, 48000, 48000));
        assert.ok(p0 > 0.33 && p0 < 0.38, 'the 48 kHz fixture peaks at -9 dBFS (as player_decode.test.js says): ' + p0);
        assert.ok(Math.abs(p1 / p0 - g) < 0.005, 'the peak x' + g.toFixed(3) + ': ' + p0 + ' -> ' + p1);
        assert.ok(/gain/i.test(x.stderr) && /6\.00 dB/.test(x.stderr), 'logged: ' + x.stderr);
    })), T);

test('MGU_GAIN_DB=-6 halves the tone (x0.501); a decimal (-6.23, the live check\'s track) too', () =>
    reference('tone1k_5s_48k.flac').then((ref) => Promise.all([playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: '-6' }), playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: '-6.23' })]).then((xs) => {
        assertScaled(xs[0].wav, ref.wav, dbToGain(-6), '-6 dB');
        assertScaled(xs[1].wav, ref.wav, dbToGain(-6.23), '-6.23 dB');
        const p0 = P.peak(P.channel(ref.wav, 0, 48000, 48000)), p1 = P.peak(P.channel(xs[0].wav, 0, 48000, 48000));
        assert.ok(Math.abs(p1 / p0 - dbToGain(-6)) < 0.005, 'the peak halved: ' + p0 + ' -> ' + p1);
    })), T);

test('MGU_GAIN_DB on AAC at 44.1 kHz (resampled): -6 dB is the reference times 0.501', () =>
    reference('tone1k_10s.m4a').then((ref) => playWith('tone1k_10s.m4a', { MGU_GAIN_DB: '-6' }).then((x) => {
        assertScaled(x.wav, ref.wav, dbToGain(-6), 'AAC -6 dB');
    })), T);

test('MGU_GAIN_DB=+12 (the most) on a -9 dBFS tone: held at full scale, never wrapped round: every sample has the reference\'s sign, the peaks at 32767 / -32768', () =>
    reference('tone1k_5s_48k.flac').then((ref) => playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: '+12' }).then((x) => {
        const a = x.wav.data, b = ref.wav.data, g = dbToGain(12);
        assert.strictEqual(x.wav.frames, ref.wav.frames);
        let max = 0, min = 0, held = 0;
        for (let i = 0; i < a.length; i++) {
            if (b[i] > 2) assert.ok(a[i] > 0, 'wrapped round at sample ' + i + ': ' + b[i] + ' -> ' + a[i]);
            if (b[i] < -2) assert.ok(a[i] < 0, 'wrapped round at sample ' + i + ': ' + b[i] + ' -> ' + a[i]);
            // below full scale it is the plain gain
            if (Math.abs(b[i] * g) < 32000) assert.ok(Math.abs(a[i] - b[i] * g) <= 4, 'sample ' + i + ': ' + b[i] + ' x' + g.toFixed(3) + ' -> ' + a[i]);
            else held++;
            max = Math.max(max, a[i]); min = Math.min(min, a[i]);
        }
        assert.strictEqual(max, 32767, 'held at full scale');
        assert.ok(min <= -32767, 'held at full scale (negative): ' + min);
        assert.ok(held > a.length / 4, 'most of the louder half of each wave is held: ' + held + ' of ' + a.length);
    })), T);

test('a bad MGU_GAIN_DB is 0 dB, logged: not a number, empty, outside -30..+12, hex, inf, nan, trailing text', () =>
    reference('tone1k_5s_48k.flac').then((ref) => {
        const bad = ['abc', '', '12.01', '-30.5', '13', '0x6', 'inf', 'nan', '6dB', '1e1', ' 6', '--6'];
        return bad.reduce((p, v) => p.then(() => playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: v }).then((x) => {
            assertSame(x.wav, ref.wav, JSON.stringify(v));
            assert.ok(/MGU_GAIN_DB/.test(x.stderr) && /0 dB/.test(x.stderr), JSON.stringify(v) + ' is logged: ' + x.stderr);
        })), Promise.resolve());
    }), { timeout: 300000 });

test('the range\'s ends are taken: -30 and +12 (and +12.00) are gains, not bad values', () =>
    reference('tone1k_5s_48k.flac').then((ref) => Promise.all([playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: '-30' }), playWith('tone1k_5s_48k.flac', { MGU_GAIN_DB: '12.00' })]).then((xs) => {
        assertScaled(xs[0].wav, ref.wav, dbToGain(-30), '-30 dB');
        assert.ok(!/not understood/.test(xs[0].stderr) && !/not understood/.test(xs[1].stderr), xs[0].stderr + xs[1].stderr);
        assert.strictEqual(Math.max.apply(null, Array.from(xs[1].wav.data.slice(0, 96000))), 32767, '+12: held at full scale');
    })), T);

test('MGU_GAIN_DB with MGU_START_MS (a seek): the gain applies from the position on, sample for sample the gained track from there', () =>
    playWith('tone1k_24s.m4a', { MGU_GAIN_DB: '-6' }).then((whole) => playWith('tone1k_24s.m4a', { MGU_GAIN_DB: '-6', MGU_START_MS: '10000' }).then((x) => {
        const from = 10 * P.RATE;
        assert.strictEqual(x.wav.frames, whole.wav.frames - from);
        for (let i = 0; i < x.wav.data.length; i++) {
            if (x.wav.data[i] !== whole.wav.data[from * 2 + i]) assert.fail('differs at ' + ((from + Math.floor(i / 2)) / P.RATE).toFixed(4) + ' s');
        }
    })), T);

run();

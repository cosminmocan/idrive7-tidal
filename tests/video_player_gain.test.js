'use strict';
/**
 * video_player_gain.test.js - F4 (phase 5): MGU_GAIN_DB in the video player (docs/PROTOCOL.md section 2): its sound
 * gets the gain exactly as tidal-player's does, so with the same MGU_GAIN_DB the two are still equal sample for sample
 * (the music player on the clip's own AAC is the reference, as in video_player.test.js). Absent or 0: unchanged; a
 * bad value: 0 dB, logged. `make test-video-player`.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const P = require('./fixtures/player/lib');

const VIDEO = process.env.TIDAL_VIDEO || '';
const CLIPS = process.env.TIDAL_VIDEO_FIXTURES || '';
(function skipUnlessReady() {
    let why = null;
    if (!VIDEO) why = 'TIDAL_VIDEO is not set';
    else if (!fs.existsSync(VIDEO)) why = VIDEO + ' does not exist';
    else if (!CLIPS || !fs.existsSync(path.join(CLIPS, 'clip720.ts'))) why = 'no test clips (TIDAL_VIDEO_FIXTURES)';
    else if (!P.BIN || !fs.existsSync(P.BIN)) why = 'no reference player (TIDAL_PLAYER)';
    if (!why) return;
    console.log('  skip ' + path.basename(__filename) + ': ' + why + ' (the video player tests run in `make test-video-player`)');
    process.exit(0);
})();

const T = { timeout: 120000 };
const dir = P.tmpdir();
let n = 0;
const wavPath = () => path.join(dir, 'vg' + (n++) + '.wav');
const clip = (name) => fs.readFileSync(path.join(CLIPS, name));

/** the video player on clip720.ts (no picture shown), env added: its WAV and log */
function video(env) {
    const out = wavPath();
    const e = Object.assign({ MGU_AUDIO: 'wav:' + out, MGU_VIDEO: 'null', MGU_VIDEO_DECODER: 'sw', MGU_PREBUFFER_MS: '500' }, env || {});
    return P.play(clip('clip720.ts'), { bin: VIDEO, env: e }).then((r) => {
        P.assertClean(r);
        assert.strictEqual(r.code, 0, r.stderr);
        assert.strictEqual(P.lastEvent(r).ev, 'end');
        return { wav: P.readWav(out), stderr: r.stderr };
    });
}
/** the music player on the clip's own AAC, env added */
function music(env) {
    const out = wavPath();
    return P.play(clip('clip720.adts'), { env: Object.assign({ MGU_AUDIO: 'wav:' + out, MGU_PREBUFFER_MS: '200' }, env || {}) }).then((r) => {
        assert.strictEqual(r.code, 0, 'the reference player: ' + r.stderr);
        return P.readWav(out);
    });
}
function assertSame(got, ref, what) {
    assert.strictEqual(got.frames, ref.frames, what + ': ' + got.frames + ' frames, the reference has ' + ref.frames);
    for (let i = 0; i < got.data.length; i++) {
        if (got.data[i] !== ref.data[i]) assert.fail(what + ': differs at ' + (Math.floor(i / 2) / P.RATE).toFixed(4) + ' s');
    }
}

let plain = null;
const reference = () => plain || (plain = music({}));

test('absent and "0": the video\'s sound is the reference sample for sample, as before F4', () =>
    reference().then((ref) => Promise.all([video({}), video({ MGU_GAIN_DB: '0' })]).then((xs) => {
        assertSame(xs[0].wav, ref, 'no MGU_GAIN_DB');
        assertSame(xs[1].wav, ref, 'MGU_GAIN_DB=0');
    })), T);

test('+6 and -6 dB: the video\'s sound equals the music player\'s with the same gain, sample for sample, and is the reference times 10^(dB/20)', () =>
    reference().then((ref) => ['6', '-6'].reduce((p, db) => p.then(() => Promise.all([video({ MGU_GAIN_DB: db }), music({ MGU_GAIN_DB: db })]).then((r) => {
        assertSame(r[0].wav, r[1], db + ' dB: the video player and the music player');
        const g = Math.pow(10, Number(db) / 20);
        let worst = 0;
        // (the AAC tone may peak a hair above -6 dBFS: +6 dB holds those few samples at full scale)
        for (let i = 0; i < ref.data.length; i++) if (Math.abs(ref.data[i] * g) < 32000) worst = Math.max(worst, Math.abs(r[0].wav.data[i] - ref.data[i] * g));
        assert.ok(worst <= 1.5 + 0.5 * g, db + ' dB: a sample is ' + worst.toFixed(2) + ' off the reference times ' + g.toFixed(4));
        const p0 = P.peak(P.channel(ref, 0, 48000, 48000)), p1 = P.peak(P.channel(r[0].wav, 0, 48000, 48000));
        assert.ok(Math.abs(p1 - Math.min(1, p0 * g)) < 0.01, db + ' dB: the peak ' + p0 + ' -> ' + p1);
    })), Promise.resolve())), T);

test('+12 dB on a -6 dBFS tone: held at full scale, never wrapped round', () =>
    reference().then((ref) => video({ MGU_GAIN_DB: '12' }).then((x) => {
        const a = x.wav.data;
        let max = 0;
        for (let i = 0; i < a.length; i++) {
            if (ref.data[i] > 2) assert.ok(a[i] > 0, 'wrapped round at sample ' + i);
            if (ref.data[i] < -2) assert.ok(a[i] < 0, 'wrapped round at sample ' + i);
            max = Math.max(max, a[i]);
        }
        assert.strictEqual(max, 32767);
    })), T);

test('a bad MGU_GAIN_DB (not a number, outside -30..+12) is 0 dB, logged', () =>
    reference().then((ref) => ['loud', '20', '-31', 'nan'].reduce((p, v) => p.then(() => video({ MGU_GAIN_DB: v }).then((x) => {
        assertSame(x.wav, ref, JSON.stringify(v));
        assert.ok(/MGU_GAIN_DB/.test(x.stderr) && /0 dB/.test(x.stderr), JSON.stringify(v) + ' is logged: ' + x.stderr);
    })), Promise.resolve())), { timeout: 240000 });

test('MGU_EQ (equalizer.inc; what it does: player_eq.test.js): the video\'s sound equals the music player\'s with the same, and is another than without; the command "eq" is taken', () =>
    Promise.all([reference(), video({ MGU_EQ: '6 0 0 0 -3 0 0 0 0 4' }), music({ MGU_EQ: '6 0 0 0 -3 0 0 0 0 4' })]).then((r) => {
        assertSame(r[1].wav, r[2], 'the video player and the music player');
        assert.ok(r[2].data.some((v, i) => Math.abs(v - r[0].data[i]) > 1000), 'it is heard');
        const h = P.start({ bin: VIDEO, env: { MGU_AUDIO: 'null', MGU_VIDEO: 'null', MGU_VIDEO_DECODER: 'sw' } });
        h.feed(clip('clip720.ts'));
        return h.waitEvent((e) => e.ev === 'tick' && e.pos > 0.5, 20000).then(() => { h.send('eq 6 0 0 0 0 0 0 0 0 0'); h.send('eq 60 0 0 0 0 0 0 0 0 0'); return h.done; }).then((x) => {
            P.assertClean(x, h);
            assert.ok(x.code === 0 && /control: eq 6 0 0 0 0 0 0 0 0 0\n/.test(x.stderr) && /eq 60 0 0 0 0 0 0 0 0 0: not an equalizer/.test(x.stderr), x.stderr);
        });
    }), T);

run();

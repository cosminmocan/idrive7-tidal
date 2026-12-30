'use strict';
/**
 * emu_video.test.js - the emulator's music video picture (kit/tools/emu_video.js): the player's frame file (mgu-render's
 * MGVF, docs in kit/tools/emu_video.js) read as mgu-render reads it, turned into RGBA, and the app's frame with its
 * video op as a picture the page's draw engine knows. Node 8 syntax.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const t = require('./lib/t');
const V = require('../kit/tools/emu_video');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emu-video-'));
process.on('exit', () => { fs.readdirSync(dir).forEach((f) => fs.unlinkSync(path.join(dir, f))); fs.rmdirSync(dir); });

/** a frame file: 3 slots, `slot` filled with one colour (y, u, v), the others black */
function file(o) {
    const w = o.w || 16, h = o.h || 16, n = 3, size = w * h * 3 / 2;
    const b = Buffer.alloc(64 + n * size);
    [0x4656474d, 1, w, h, o.seq, o.slot, n, o.matrix === undefined ? 1 : o.matrix, o.full || 0, o.format || 0].forEach((v, i) => b.writeUInt32LE(v, i * 4));
    for (let i = 0; i < n; i++) {
        const at = 64 + i * size, c = i === o.slot ? o.yuv : [16, 128, 128];
        b.fill(c[0], at, at + w * h);
        if (o.format) for (let k = 0; k < w * h / 2; k += 2) { b[at + w * h + k] = c[1]; b[at + w * h + k + 1] = c[2]; }
        else { b.fill(c[1], at + w * h, at + w * h * 5 / 4); b.fill(c[2], at + w * h * 5 / 4, at + size); }
    }
    const p = path.join(dir, 'f' + Math.random());
    fs.writeFileSync(p, b);
    return p;
}
const near = (px, want) => want.forEach((v, i) => assert(Math.abs(px[i] - v) <= 2, 'pixel ' + Array.from(px.slice(0, 4)) + ', wanted ' + want));

t.test('only a player\'s frame file is read: /dev/shm/mgu-video-<name>', () => {
    const p = (s) => { const b = Buffer.alloc(4 + s.length + 1); b.writeUInt32LE(7, 0); b.write(s, 4); return V.named(b); };
    assert.deepStrictEqual(p('/dev/shm/mgu-video-cmocan-tidal'), { id: 7, file: '/dev/shm/mgu-video-cmocan-tidal' });
    ['/etc/passwd', '/dev/shm/mgu-video-../../etc/passwd', '/dev/shm/mgu-video-', '/dev/shm/mgu-video-.x', '/dev/shm/other'].forEach((s) => assert.strictEqual(p(s).file, null, s));
});

t.test('the newest slot is read once per seq, in the stream\'s colours', () => {
    // BT.709 limited red: y 63, u 102, v 240; white 235 128 128
    const red = V.read(file({ seq: 4, slot: 2, yuv: [63, 102, 240] }), null);
    assert.strictEqual(red.w, 16); assert.strictEqual(red.h, 16);
    near(V.rgba(red), [255, 0, 0, 255]);
    const f = file({ seq: 5, slot: 1, yuv: [235, 128, 128] });
    const white = V.read(f, null);
    near(V.rgba(white), [255, 255, 255, 255]);
    assert.strictEqual(V.read(f, white.key), null, 'the same picture is not read again');
    near(V.rgba(V.read(file({ seq: 1, slot: 0, yuv: [82, 90, 240], matrix: 0 }), null)), [255, 0, 0, 255]);
    near(V.rgba(V.read(file({ seq: 1, slot: 0, yuv: [128, 128, 128], full: 1 }), null)), [128, 128, 128, 255]);
    near(V.rgba(V.read(file({ seq: 1, slot: 0, yuv: [63, 102, 240], format: 1 }), null)), [255, 0, 0, 255]);
});

t.test('nothing yet, a file cut short or a header that is not one: no picture', () => {
    assert.strictEqual(V.read(path.join(dir, 'none'), null), null);
    assert.strictEqual(V.read(file({ seq: 0, slot: 0, yuv: [1, 1, 1] }), null), null, 'seq 0: nothing written');
    const f = file({ seq: 3, slot: 1, yuv: [1, 1, 1] });
    fs.truncateSync(f, 200);
    assert.strictEqual(V.read(f, null), null);
    fs.writeFileSync(f, Buffer.alloc(64));
    assert.strictEqual(V.read(f, null), null);
    fs.writeFileSync(f, '');
    assert.strictEqual(V.read(f, null), null);
});

/** words: clear, video 7 in 100,50 800x400, a gradient with 2 stops, a picture */
function frame() {
    const u = new Uint32Array(1 + 1 + 7 + 6 + 4 + 7), f = new Float32Array(u.buffer);
    u[0] = 1; u[1] = 0xff000000;
    u[2] = 19; f[3] = 100; f[4] = 50; f[5] = 800; f[6] = 400; f[7] = 0; u[8] = 7;
    u[9] = 3; u[14] = 2;
    u[19] = 18; u[25] = 3;
    return Buffer.from(u.buffer);
}
t.test('the video op becomes the picture, fitted and centred; every other op stays', () => {
    const src = frame();
    assert.deepStrictEqual(V.videosIn(src), [7]);
    const out = V.withPicture(src, (id) => (id === 7 ? { id: 0x7e000007, w: 640, h: 480 } : null));
    const u = new Uint32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length)), f = new Float32Array(u.buffer);
    assert.strictEqual(u.length, src.length / 4);
    assert.strictEqual(u[2], 18);
    // 4:3 in 800 x 400: 533.3 x 400, centred
    assert(Math.abs(f[5] - 533.333) < 0.01 && f[6] === 400 && Math.abs(f[3] - (100 + 133.333)) < 0.01 && f[4] === 50);
    assert.strictEqual(u[8], 0x7e000007);
    assert(out.slice(0, 8).equals(src.slice(0, 8)) && out.slice(36).equals(src.slice(36)));
});
t.test('no picture yet: the op goes, nothing is drawn there', () => {
    const src = frame(), out = V.withPicture(src, () => null);
    assert.strictEqual(out.length, src.length - 28);
    assert(out.equals(Buffer.concat([src.slice(0, 8), src.slice(36)])));
});
t.test('a frame without a video is passed on as it is', () => {
    const src = Buffer.from(new Uint32Array([1, 0]).buffer);
    assert.deepStrictEqual(V.videosIn(src), []);
    assert.strictEqual(V.withPicture(src, () => null), src);
});
t.run();

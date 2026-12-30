'use strict';
/**
 * emu_video.js - (cmocan-tidal's addition to the kit, not from idrive7-apps) an app's video in the emulator.
 *
 * On the car mgu-render reads a player's frame file itself (its PROTOCOL.md, "Video": message VIDEO names
 * /dev/shm/mgu-video-<name>, op 19 `x y w h r id` draws its newest frame fitted into the rect). The page's draw
 * engine (kit/emu/web/gfx) cannot open files, so emu.js does that part: it reads the file (read), turns the picture
 * into RGBA (rgba), sends it as a pixmap (X_PIXMAP, X_PIXELS) and op 19 as op 18, a picture's (withPicture).
 *
 * The file: a 64-byte header of u32 words (magic "MGVF", version 1, w, h, seq, slot, nslot, matrix 0 BT.601 | 1 BT.709,
 * range 0 limited | 1 full, format 0 I420 | 1 NV12), then nslot frames of w x h x 3/2. The writer fills the slot after
 * `slot`, then stores slot, then seq + 1. Node 8.9.4 syntax (tests/emu_video.test.js runs in `make test`).
 */
const fs = require('fs');

const MAGIC = 0x4656474d, HEAD = 64;
const FILE = /^\/dev\/shm\/mgu-video-[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;
// words after each draw op; must match OP_WORDS and eachOp in kit/runtime/renderd.js
const OP_WORDS = [0, 1, 5, 5, 6, 7, 6, 8, 11, 6, 1, 3, 3, 4, 0, 9, 1, 3, 6, 6];
const OP_IMAGE = 18, OP_VIDEO = 19, VIDEO_WORDS = 7;

/** VIDEO's payload: { id, file }, file null for a path mgu-render refuses */
function named(p) {
    const s = p.toString('utf8', 4).split('\0')[0];
    return { id: p.readUInt32LE(0), file: FILE.test(s) ? s : null };
}

/** fn(word index) for each video op of a FRAME's payload */
function eachVideo(p, fn) {
    const n = p.length >> 2, w = (i) => p.readUInt32LE(i * 4);
    for (let i = 0; i < n;) {
        const op = w(i);
        let len = OP_WORDS[op];
        if (!op || len === undefined) return;
        const count = { 3: [5, 2], 6: [6, 2], 10: [1, 9], 11: [3, 8] }[op];
        if (count) { if (i + count[0] >= n) return; len += count[1] * w(i + count[0]); }
        if (op === OP_VIDEO && i + VIDEO_WORDS <= n) fn(i);
        i += 1 + len;
    }
}
/** the ids of the videos a FRAME's payload draws */
function videosIn(p) {
    const ids = [];
    eachVideo(p, (i) => ids.push(p.readUInt32LE((i + 6) * 4)));
    return ids;
}
/** a FRAME's payload with each video op as the picture of(id) gives ({ id, w, h }: a pixmap), or without it (null) */
function withPicture(p, of) {
    const parts = [];
    let from = 0;
    eachVideo(p, (i) => {
        const o = i * 4, pic = of(p.readUInt32LE(o + 24));
        parts.push(p.slice(from, o));
        from = o + VIDEO_WORDS * 4;
        if (!pic) return;
        const x = p.readFloatLE(o + 4), y = p.readFloatLE(o + 8), w = p.readFloatLE(o + 12), h = p.readFloatLE(o + 16);
        const s = Math.min(w / pic.w, h / pic.h), op = Buffer.from(p.slice(o, from));
        op.writeUInt32LE(OP_IMAGE, 0);
        op.writeFloatLE(x + (w - pic.w * s) / 2, 4); op.writeFloatLE(y + (h - pic.h * s) / 2, 8);
        op.writeFloatLE(pic.w * s, 12); op.writeFloatLE(pic.h * s, 16);
        op.writeUInt32LE(pic.id >>> 0, 24);
        parts.push(op);
    });
    if (!parts.length) return p;
    parts.push(p.slice(from));
    return Buffer.concat(parts);
}

/** the newest picture of a frame file when it is not the one with `key` (null: any): { key, w, h, matrix, full, nv12, data }, else null */
function read(file, key) {
    let fd = -1;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        const st = fs.fstatSync(fd), h = Buffer.alloc(HEAD);
        if (!st.isFile() || fs.readSync(fd, h, 0, HEAD, 0) !== HEAD) return null;
        const u = (i) => h.readUInt32LE(i * 4);
        const w = u(2), hh = u(3), seq = u(4), slot = u(5), nslot = u(6), size = w * hh * 3 / 2;
        if (u(0) !== MAGIC || u(1) !== 1 || w % 2 || hh % 2 || w < 16 || hh < 16 || w > 2048 || hh > 2048) return null;
        if (!seq || nslot < 1 || nslot > 4 || slot >= nslot || st.size < HEAD + nslot * size) return null;
        const k = st.ino + ':' + w + 'x' + hh + ':' + seq;
        if (k === key) return null;
        const data = Buffer.allocUnsafe(size);
        if (fs.readSync(fd, data, 0, size, HEAD + slot * size) !== size) return null;
        return { key: k, w: w, h: hh, matrix: u(7), full: u(8), nv12: u(9) === 1, data: data };
    } catch (e) { return null; } finally { if (fd >= 0) fs.closeSync(fd); }
}

const tables = {};
/** per matrix and range: the colour terms of each byte, 16.16 fixed */
function table(matrix, full) {
    const k = matrix + ':' + full;
    if (tables[k]) return tables[k];
    const kr = matrix ? 0.2126 : 0.299, kb = matrix ? 0.0722 : 0.114, kg = 1 - kr - kb;
    const ys = full ? 1 : 255 / 219, cs = full ? 1 : 255 / 224, one = 65536;
    const T = tables[k] = { y: new Int32Array(256), rv: new Int32Array(256), gu: new Int32Array(256), gv: new Int32Array(256), bu: new Int32Array(256) };
    for (let i = 0; i < 256; i++) {
        const c = (i - 128) * cs * one;
        T.y[i] = Math.round((i - (full ? 0 : 16)) * ys * one) + (one >> 1);
        T.rv[i] = Math.round(2 * (1 - kr) * c); T.bu[i] = Math.round(2 * (1 - kb) * c);
        T.gu[i] = Math.round(-2 * (1 - kb) * kb / kg * c); T.gv[i] = Math.round(-2 * (1 - kr) * kr / kg * c);
    }
    return T;
}
// a colour value -512..1023, held to 0..255
const HELD = new Uint8Array(1536);
for (let i = 0; i < 1536; i++) HELD[i] = Math.max(0, Math.min(255, i - 512));
/** a picture of read() as RGBA (opaque), rows top-down */
function rgba(pic) {
    const w = pic.w, h = pic.h, d = pic.data, T = table(pic.matrix, pic.full), Y = T.y, RV = T.rv, GU = T.gu, GV = T.gv, BU = T.bu;
    // (32-bit pixels, little-endian as every computer this runs on)
    const px = new Uint32Array(w * h), at = 512 << 16;
    const uAt = w * h, vAt = pic.nv12 ? uAt + 1 : uAt + (w * h >> 2), step = pic.nv12 ? 2 : 1, crow = pic.nv12 ? w : w >> 1;
    for (let y = 0, i = 0; y < h; y++) {
        const end = i + w;
        for (let u = uAt + (y >> 1) * crow, v = vAt + (y >> 1) * crow; i < end; u += step, v += step) {
            const U = d[u] | 0, V = d[v] | 0, r = RV[V] + at, g = GU[U] + GV[V] + at, b = BU[U] + at;
            const l = Y[d[i]];
            px[i++] = 0xff000000 | HELD[(l + b) >> 16] << 16 | HELD[(l + g) >> 16] << 8 | HELD[(l + r) >> 16];
            const m = Y[d[i]];
            px[i++] = 0xff000000 | HELD[(m + b) >> 16] << 16 | HELD[(m + g) >> 16] << 8 | HELD[(m + r) >> 16];
        }
    }
    return Buffer.from(px.buffer);
}

module.exports = { named: named, videosIn: videosIn, withPicture: withPicture, read: read, rgba: rgba };

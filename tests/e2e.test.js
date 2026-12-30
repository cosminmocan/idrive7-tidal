'use strict';
/**
 * e2e.test.js - the whole thing, end to end (WORKPLAN.md task I1; `make e2e`): the fake TIDAL (tests/fakes/
 * fake_tidal.js) in this process; the REAL service (native/cmocan-tidal/service.js, tools/e2e/service-main.js) in
 * its own process, with the real TIDAL module (lib/tidal.js), the real client.js forked as its child (every byte
 * from the fake goes through it, lib/netx.js) and the REAL player binary, one per track, each writing its sound to
 * a WAV (MGU_AUDIO=wav:...); and the app's real service client and state machine (apps/cmocan_tidal/client.js,
 * model.js; tools/e2e/app.js) driven by this script over the control socket.
 *
 * The tracks are generated tones in AAC-LC, MP4 with the index first, as TIDAL serves HIGH (tools/e2e/
 * make-fixtures.sh). Each track is also played once by the player straight from the file, uninterrupted: that WAV
 * is the reference every WAV of the service must equal (whole) or begin with (a track left early), sample for
 * sample, so no sound is lost or repeated by pauses, cuts and retries. A player started by a seek must equal the
 * reference from its position on.
 *
 * Videos (contract 4, scenarios 11 to 13): a clip made from FFmpeg's testsrc and a tone (H.264 + AAC-LC in 2 s
 * MPEG-TS segments, two picture sizes: 640x360 and 1280x720, make-fixtures.sh), served by the fake TIDAL as TIDAL
 * serves a video (an HLS master on a manifest host, each variant and its segments on a CDN host: made-up names the
 * fake's own DNS server resolves, as the lease's DNS servers do in the car). The REAL video player tidal-video
 * (E2E_VIDEO, the software decoder) writes its pictures into a frame file in /dev/shm and its sound into a WAV. The
 * pictures are checked against the ffmpeg command line's decode of the clip, the sound against the music player's
 * decode of the clip's own AAC (copied out), sample for sample.
 * Scenario 14 (V2, the video view): the app itself on the kit's display as in the car (tests/lib/kit_display.js), a
 * second client of the service, while the real video plays: what it sends the renderer (the picture's rect, the
 * header and bar or their absence, the touch claims) with the controls shown, hidden after 4 s, and in Fill.
 * Scenario 15 (S3, search): a text typed on the search page's keyboard, one search through the service when the
 * typing rests, a result played, another kind, an artist's tracks.
 * Scenario 16 (F6, track radio): radio {trackId} through the real TIDAL module, its fallback to the track's mix.
 * Scenario 17 (F1, the heart): status.player.favorite for the track playing, a favourite taken out and added again
 * through the real service and TIDAL module (DELETE and POST at the fake TIDAL, through client.js), the favourites
 * list asked from TIDAL again; TIDAL refusing the write (403) is not-available.
 * Scenario 18 (F5, lyrics): the service's lyrics command, through client.js to the fake TIDAL's tracks/<id>/lyrics
 * (tests/fixtures/tidal/lyrics.json), its cache, and a 404 as no lyrics.
 *
 * The scenarios run in order, one session: each starts from where the one before left the service.
 * Needs E2E_PLAYER (the player binary) and E2E_FIXTURES (make-fixtures.sh's folder); without them (as in `make
 * test`, whose node:8.9.4 image cannot run the binary) it prints one skip line and passes. E2E_VIDEO (the video
 * player) is needed by the video scenarios.
 * E2E_VERBOSE=1 shows the service's log. Node 8 syntax.
 */
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const t = require('./lib/t');
const run = t.run;
// E2E_ONLY=<regexp>: only the scenarios whose names match (and the start and the end)
const ONLY = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;
const test = (name, fn, o) => { if (!ONLY || /^(start|the end)/.test(name) || ONLY.test(name)) t.test(name, fn, o); };
const T0 = Date.now();
const stamp = () => ('      ' + (Date.now() - T0)).slice(-7) + ' ';

const PLAYER = process.env.E2E_PLAYER || '';
const VIDEO = process.env.E2E_VIDEO || '';
const FIXTURES = process.env.E2E_FIXTURES || '';
if (!PLAYER || !fs.existsSync(PLAYER) || !FIXTURES || !fs.existsSync(path.join(FIXTURES, 'tone440_8s.m4a'))) {
    console.log('  skip e2e.test.js: no player binary or fixtures (E2E_PLAYER, E2E_FIXTURES); it runs in `make e2e`');
    process.exit(0);
}

const { createFakeTidal } = require('./fakes/fake_tidal');
const { writeLease } = require('./fakes/service_harness');
const { createAppDriver } = require('../tools/e2e/app');

const VERBOSE = !!process.env.E2E_VERBOSE;
const RATE = 48000;
const FRAME = 4;   // 16-bit stereo

// the catalogue's tracks (tests/fixtures/tidal/library.json) and the tone each one plays here
const A = 17927864, B = 17927865, C = 17927866, D = 77777702, E = 77777703;
const F = 77777701;   // not a favourite: played by its id, for the long seek
const TONES = {};
TONES[A] = { file: 'tone440_8s.m4a', hz: 440, secs: 8 };
TONES[B] = { file: 'tone660_6s.m4a', hz: 660, secs: 6 };
TONES[C] = { file: 'tone880_6s.m4a', hz: 880, secs: 6 };
TONES[D] = { file: 'tone1000_24s.m4a', hz: 1000, secs: 24 };
TONES[E] = { file: 'tone550_10s.m4a', hz: 550, secs: 10 };
TONES[F] = { file: 'tone770_190s.m4a', hz: 770, secs: 190 };
const IDS = [A, B, C, D, E];
const ALL = IDS.concat([F]);

// the favourite video (tests/fixtures/tidal/library.json): make-fixtures.sh's clip, 12 s in 2 s segments
const V = 143792065;
const CLIP_SECS = 12;
const FPS = 25;
const MANIFEST_HOST = 'im-fa.manifest.e2e-tidal.test';    // TIDAL's master is on im-fa.manifest.tidal.com
const VARIANTS = {
    360: { width: 640, height: 360, bandwidth: 720000, host: 'vod-360.cdn.e2e-tidal.test' },
    720: { width: 1280, height: 720, bandwidth: 3100000, host: 'vod-720.cdn.e2e-tidal.test' },
};
const VIDEO_HZ = 523;   // the clip's tone
const SEEK_TO = 9.3;   // scenario 12: inside the fifth segment (8 s to 10 s)
const FRAME_NAME = 'cmocan-e2e-' + process.pid;
const FRAME_FILE = '/dev/shm/mgu-video-' + FRAME_NAME;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 10000);
    return new Promise((resolve, reject) => {
        (function again() {
            Promise.resolve().then(fn).then((v) => {
                if (v) return resolve(v);
                if (Date.now() > end) return reject(new Error('timed out waiting for ' + (what || fn.toString())));
                setTimeout(again, 50);
            }, reject);
        })();
    });
}
/** a process is there and not a zombie */
function alive(pid) {
    try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync('/proc/' + pid + '/stat', 'utf8')); } catch (e) { return false; }
}

/* ---------- WAVs ---------- */
/** a 16-bit PCM WAV: { rate, channels, bits, data (Buffer, whole frames) } */
function readPcm(file) {
    const b = fs.readFileSync(file);
    assert.strictEqual(b.toString('latin1', 0, 4), 'RIFF', file + ' is not a WAV');
    assert.strictEqual(b.toString('latin1', 8, 12), 'WAVE', file + ' is not a WAV');
    let off = 12, fmt = null;
    while (off + 8 <= b.length) {
        const id = b.toString('latin1', off, off + 4);
        let size = b.readUInt32LE(off + 4);
        if (id === 'fmt ') fmt = { format: b.readUInt16LE(off + 8), channels: b.readUInt16LE(off + 10), rate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
        if (id === 'data') {
            assert(fmt, file + ': no fmt chunk');
            if (off + 8 + size > b.length) size = b.length - off - 8;
            size -= size % FRAME;
            return { rate: fmt.rate, channels: fmt.channels, bits: fmt.bits, format: fmt.format, data: b.slice(off + 8, off + 8 + size) };
        }
        off += 8 + size + (size & 1);
    }
    throw new Error(file + ': no data chunk');
}
const seconds = (pcm) => pcm.data.length / FRAME / RATE;
/** the loudest frequency (Hz) of the left channel, 0.2 s from frame `from`, searched from lo to hi */
function freqOf(pcm, from, lo, hi) {
    const n = Math.min(9600, pcm.data.length / FRAME - from);
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = pcm.data.readInt16LE((from + i) * FRAME) / 32768;
    let best = 0, bestP = -1;
    for (let f = lo; f <= hi; f += 0.5) {
        const w = 2 * Math.PI * f / RATE;
        let re = 0, im = 0;
        for (let i = 0; i < n; i++) { re += x[i] * Math.cos(w * i); im -= x[i] * Math.sin(w * i); }
        const p = re * re + im * im;
        if (p > bestP) { bestP = p; best = f; }
    }
    return best;
}
function assertFormat(pcm, what) {
    assert.strictEqual(pcm.format, 1, what + ': PCM');
    assert.strictEqual(pcm.rate, RATE, what + ': 48 kHz');
    assert.strictEqual(pcm.channels, 2, what + ': stereo');
    assert.strictEqual(pcm.bits, 16, what + ': 16-bit');
}
/** the tone of `id` is what plays, within 1 %, near the start and near the end of what is there */
function assertTone(pcm, id, what) {
    const hz = TONES[id].hz;
    const frames = pcm.data.length / FRAME;
    assert(frames >= RATE / 2, what + ': only ' + seconds(pcm).toFixed(2) + ' s of sound');
    [Math.floor(frames * 0.1), Math.max(0, frames - 9600 - RATE / 10)].forEach((at) => {
        const f = freqOf(pcm, at, hz * 0.9, hz * 1.1);
        assert(Math.abs(f - hz) / hz < 0.01, what + ': ' + f + ' Hz at ' + (at / RATE).toFixed(2) + ' s, the track is ' + hz + ' Hz');
    });
}

/* ---------- MP4 ---------- */
/** the top-level boxes of an MP4 file, in order */
function boxes(b) {
    const out = [];
    let off = 0;
    while (off + 8 <= b.length) {
        let size = b.readUInt32BE(off);
        const type = b.toString('latin1', off + 4, off + 8);
        if (size === 1) size = b.readUInt32BE(off + 12);   // 64-bit size (never this big here)
        if (size === 0) size = b.length - off;
        out.push(type);
        if (size < 8) break;
        off += size;
    }
    return out;
}
/** the audio object type in the MP4's esds (2: AAC-LC), and the object type indication (0x40: MPEG-4 audio) */
function aacObjectType(b) {
    const at = b.indexOf('esds', 0, 'latin1');
    assert(at > 0, 'no esds box');
    let off = at + 4 + 4;   // the type, version and flags
    function desc() {
        const tag = b[off++];
        let len = 0;
        for (let k = 0; k < 4; k++) { const c = b[off++]; len = (len << 7) | (c & 0x7f); if (!(c & 0x80)) break; }
        return { tag: tag, len: len };
    }
    const es = desc();
    assert.strictEqual(es.tag, 3, 'ES_Descriptor');
    off += 2;
    const flags = b[off++];
    if (flags & 0x80) off += 2;
    if (flags & 0x40) off += 1 + b[off];
    if (flags & 0x20) off += 2;
    const dc = desc();
    assert.strictEqual(dc.tag, 4, 'DecoderConfigDescriptor');
    const oti = b[off];
    off += 13;
    const ds = desc();
    assert.strictEqual(ds.tag, 5, 'DecoderSpecificInfo');
    return { oti: oti, aot: b[off] >> 3 };
}

/* ---------- video: the clip's files, the frame file, the reference pictures ---------- */
const videoDir = (h) => path.join(FIXTURES, 'video', String(h));
/** a variant of the clip as make-fixtures.sh made it: its segments [{ name, file, duration, start, data }] (from its playlist) */
function clipVariant(h) {
    const dir = videoDir(h);
    const segs = [];
    let at = 0, dur = 0;
    fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8').split('\n').forEach((line) => {
        const m = /^#EXTINF:([0-9.]+)/.exec(line);
        if (m) { dur = Number(m[1]); return; }
        const name = line.trim();
        if (/\.ts$/.test(name)) { segs.push({ name: name, file: path.join(dir, name), duration: dur, start: at, data: fs.readFileSync(path.join(dir, name)) }); at += dur; }
    });
    assert(segs.length >= 5, 'the clip at ' + h + 'p has ' + segs.length + ' segments');
    assert(Math.abs(at - CLIP_SECS) < 0.1, 'the clip at ' + h + 'p is ' + at + ' s');
    return { height: h, dir: dir, segments: segs, whole: path.join(dir, 'whole.ts'), duration: at };
}
/** the index of the segment holding position p (s) */
function segmentAt(segs, p) { let k = 0; while (k + 1 < segs.length && segs[k + 1].start <= p) k++; return k; }

/** the frame file's MGVF header and its newest picture (I420) */
function readFrameFile(file) {
    const b = fs.readFileSync(file);
    assert(b.length >= 64, file + ' has no MGVF header (' + b.length + ' bytes)');
    const u = (i) => b.readUInt32LE(4 * i);
    const hd = { magic: u(0), version: u(1), w: u(2), h: u(3), seq: u(4), slot: u(5), nslot: u(6), matrix: u(7), range: u(8), format: u(9), size: b.length };
    const fsz = hd.w * hd.h * 3 / 2;
    hd.picture = b.slice(64 + hd.slot * fsz, 64 + (hd.slot + 1) * fsz);
    return hd;
}
function assertHeader(hd, w, h, what) {
    assert.strictEqual(hd.magic, 0x4656474d, what + ': magic MGVF');
    assert.strictEqual(hd.version, 1, what + ': version 1');
    assert.deepStrictEqual([hd.w, hd.h], [w, h], what + ': the picture size');
    assert.strictEqual(hd.nslot, 3, what + ': 3 slots');
    assert(hd.slot < 3, what + ': slot ' + hd.slot);
    assert.strictEqual(hd.format, 0, what + ': I420');
    // the clip says no colour matrix: BT.709 from 720 lines, BT.601 below (tidal-video, as players do)
    assert.strictEqual(hd.matrix, h >= 720 ? 1 : 0, what + ': ' + (h >= 720 ? 'BT.709' : 'BT.601'));
    assert.strictEqual(hd.range, 0, what + ': limited range');
    assert.strictEqual(hd.size, 64 + 3 * w * h * 3 / 2, what + ': the header and 3 slots');
}
const probes = {};
/** the clip's first timestamp and its picture's (s), as ffprobe sees the whole clip */
function probe(file) {
    if (!probes[file]) {
        const j = JSON.parse(cp.execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time:stream=codec_type,start_time', '-of', 'json', file]).toString());
        const v = j.streams.filter((x) => x.codec_type === 'video')[0];
        probes[file] = { t0: Number(j.format.start_time), vstart: Number(v.start_time) };
    }
    return probes[file];
}
/** the source picture shown at position p */
function frameAt(file, p) { const pr = probe(file); return Math.floor((p - (pr.vstart - pr.t0) + 0.004) * FPS + 1e-9); }
/** the ffmpeg command line's decode of pictures a..b of the clip (I420, display order) */
function refFrames(file, a, b, w, h) {
    const raw = cp.execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-vf', 'select=between(n\\,' + a + '\\,' + b + ')',
        '-vsync', '0', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-'], { maxBuffer: 256 << 20 });
    const size = w * h * 3 / 2, out = [];
    for (let i = 0; i * size < raw.length; i++) out.push({ n: a + i, data: raw.slice(i * size, (i + 1) * size) });
    return out;
}
function mad(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; }
function whichFrame(pic, frames) {
    let best = null;
    frames.forEach((f) => { const d = mad(pic, f.data); if (!best || d < best.diff) best = { n: f.n, diff: d }; });
    return best;
}
/** the AAC of these MPEG-TS bytes, copied out (not decoded) as ADTS: the reference player's input */
function adtsOf(ts) {
    const r = cp.spawnSync('ffmpeg', ['-v', 'error', '-f', 'mpegts', '-i', 'pipe:0', '-map', '0:a', '-c', 'copy', '-f', 'adts', 'pipe:1'], { input: ts, maxBuffer: 64 << 20 });
    assert.strictEqual(r.status, 0, 'ffmpeg (the AAC copied out): ' + r.stderr);
    return r.stdout;
}

/* ---------- the parts ---------- */
const X = {
    dir: null, fake: null, svc: null, app: null, logs: [], players: [], playerExits: [], children: [], refs: {}, refPlayers: [], exited: null, video: null,
    calls: {}, callId: 0,
};
function call(op, extra) {
    return new Promise((resolve, reject) => {
        const id = ++X.callId;
        const t = setTimeout(() => { delete X.calls[id]; reject(new Error('the service did not answer ' + op)); }, 10000);
        X.calls[id] = (v) => { clearTimeout(t); resolve(v); };
        X.svc.send(Object.assign({ op: op, id: id }, extra || {}));
    });
}
const svcStatus = () => call('status');
const skew = (ms) => call('skew', { ms: ms });
const playersSince = (k) => X.players.slice(k);
const logsSince = (k) => X.logs.slice(k);
function fileRequests(k, id) { return X.fake.log.slice(k).filter((e) => e.path === '/files/' + id + '.m4a'); }

/** the track played straight from its file by the player, uninterrupted: the reference WAV */
function reference(id) { return referenceOf('ref-' + id, fs.readFileSync(path.join(FIXTURES, TONES[id].file))); }
/** these bytes (MP4 or ADTS) played by the music player, uninterrupted, into ref-<name>.wav */
function referenceOf(name, bytes) {
    const wav = path.join(X.dir, name + '.wav');
    return new Promise((resolve, reject) => {
        const p = cp.spawn(PLAYER, [], { env: { PATH: process.env.PATH, MGU_AUDIO: 'wav:' + wav, MGU_PREBUFFER_MS: '200' }, stdio: ['pipe', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d) => { err += d; });
        p.stdin.on('error', () => {});
        p.stdin.end(bytes);
        X.refPlayers.push(p);
        p.on('exit', (code) => {
            if (code !== 0) return reject(new Error('the reference player for ' + name + ' ended with ' + code + ': ' + err));
            try { resolve(readPcm(wav)); } catch (e) { reject(e); }
        });
    });
}

/**
 * the WAV of a player of the service: 48 kHz stereo 16-bit; the same samples as the reference, all of them
 * (whole) or the first ones (a track left early); and the track's tone. A player started by a seek (opts.from,
 * seconds): the reference's samples from that position on, to its end (whole) or the first of them.
 */
function checkWav(p, opts) {
    const o = opts || {};
    const from = o.from || 0;
    const what = 'player ' + p.n + ' (track ' + p.id + (from ? ' from ' + from + ' s' : '') + ')';
    assert.strictEqual(p.startMs, Math.round(from * 1000), what + ': the player was started at ' + p.startMs + ' ms');
    return X.refs[p.id].then((whole) => {
        const got = readPcm(p.wav);
        assertFormat(got, what);
        const ref = { data: whole.data.slice(Math.min(whole.data.length, Math.round(from * RATE) * FRAME)) };
        if (o.whole) {
            assert(Math.abs(seconds(got) + from - TONES[p.id].secs) / TONES[p.id].secs < 0.01,
                what + ': ' + seconds(got).toFixed(3) + ' s of sound, the track is ' + TONES[p.id].secs + ' s');
        }
        const n = got.data.length;
        assert(n <= ref.data.length, what + ': ' + seconds(got).toFixed(3) + ' s, more than the reference ' + seconds(ref).toFixed(3) + ' s');
        if (!ref.data.slice(0, n).equals(got.data)) {
            let i = 0;
            while (i < n && ref.data[i] === got.data[i]) i++;
            assert.fail(what + ': the sound differs from the reference from ' + (from + Math.floor(i / FRAME) / RATE).toFixed(3) + ' s on (lost or repeated sound)');
        }
        if (o.whole) assert.strictEqual(n, ref.data.length, what + ': ' + seconds(got).toFixed(3) + ' s, the reference has ' + seconds(ref).toFixed(3) + ' s');
        if (o.tone !== false) assertTone(got, p.id, what);
        return got;
    });
}

/**
 * The WAV of a video player of the service: 48 kHz stereo 16-bit, the same samples as `ref` (the music player's decode
 * of the AAC that player was given): all of them (whole) or the first ones (stopped early). A player started by a
 * seek to `from` (s) inside the segment that starts at `base`: `ref` is the sound of the segments from that one on,
 * and the WAV is its tail from the position (found within 50 ms of from - base), to the end.
 */
function checkVideoWav(p, ref, opts) {
    const o = opts || {};
    const seek = o.from !== undefined;
    const what = 'player ' + p.n + ' (video ' + p.id + (seek ? ' from ' + o.from + ' s' : '') + ')';
    assert.strictEqual(p.kind, 'video', what + ': a video player');
    return ref.then((r) => {
        const got = readPcm(p.wav);
        assertFormat(got, what);
        const n = got.data.length;
        assert(n >= (RATE / 2) * FRAME, what + ': only ' + seconds(got).toFixed(2) + ' s of sound');
        assert(n <= r.data.length, what + ': ' + seconds(got).toFixed(3) + ' s, more than the reference ' + seconds(r).toFixed(3) + ' s');
        let off = 0;
        if (seek) {
            off = r.data.length - n;
            const at = off / FRAME / RATE;
            assert(Math.abs(at - (o.from - o.base)) <= 0.05, what + ': the sound starts ' + at.toFixed(3) + ' s into the segment, the seek is ' + (o.from - o.base).toFixed(3) + ' s into it');
        }
        if (o.whole) assert.strictEqual(n, r.data.length, what + ': ' + seconds(got).toFixed(3) + ' s, the reference has ' + seconds(r).toFixed(3) + ' s');
        const want = r.data.slice(off, off + n);
        if (!want.equals(got.data)) {
            let i = 0;
            while (i < n && want[i] === got.data[i]) i++;
            assert.fail(what + ': the sound differs from the reference ' + (Math.floor(i / FRAME) / RATE).toFixed(3) + ' s into the WAV (lost or repeated sound)');
        }
        const f = freqOf(got, Math.floor(n / FRAME / 2), VIDEO_HZ * 0.9, VIDEO_HZ * 1.1);
        assert(Math.abs(f - VIDEO_HZ) / VIDEO_HZ < 0.01, what + ': ' + f + ' Hz, the clip\'s tone is ' + VIDEO_HZ + ' Hz');
        return got;
    });
}

/**
 * The video, once (scenarios 11 to 13): the clip's two variants given to the fake TIDAL as an HLS video at made-up
 * hosts (the master on the manifest host, each variant and its segments on its CDN host); the lease's DNS server the
 * fake's, which knows those names; the catalogue's favourite video is the clip (one favourite, 12 s); the reference
 * sounds start playing (in real time): each variant's whole sound, and the 720p one from the segment of SEEK_TO on.
 */
function videoSetup() {
    if (X.video) return X.video;
    assert(VIDEO && fs.existsSync(VIDEO), 'the video player (E2E_VIDEO): ' + (VIDEO || 'not set'));
    const vv = {};
    [360, 720].forEach((h) => { vv[h] = clipVariant(h); });
    X.masterUrl = X.fake.addVideoHls(V, { host: MANIFEST_HOST, variants: [360, 720].map((h) => ({
        width: VARIANTS[h].width, height: h, bandwidth: VARIANTS[h].bandwidth, host: VARIANTS[h].host,
        segments: vv[h].segments.map((sg) => ({ duration: sg.duration, data: sg.data })) })) });
    fs.writeFileSync(X.leasePath, JSON.stringify({ interface: 'vethuplink', ip: '10.0.0.2', dns: [X.fake.dnsServer] }));
    const v = X.fake.data.videos.filter((x) => x.id === V)[0];
    v.duration = CLIP_SECS;
    v.streamReady = true;
    X.fake.data.favoriteVideos = [V];
    [360, 720].forEach((h) => {
        vv[h].ref = referenceOf('video-' + h, adtsOf(fs.readFileSync(vv[h].whole)));
        vv[h].ref.catch(() => {});
    });
    const segs = vv[720].segments, k = segmentAt(segs, SEEK_TO);
    vv.seek = { index: k, base: segs[k].start, ref: referenceOf('video-720-from-' + k, adtsOf(Buffer.concat(segs.slice(k).map((sg) => sg.data)))) };
    vv.seek.ref.catch(() => {});
    X.video = vv;
    return vv;
}
/** the fake's requests for the video's HLS files since log entry k: { host, name } */
function hlsRequests(k) {
    return X.fake.log.slice(k).filter((e) => e.path.indexOf('/files/hls/' + V + '/') === 0)
        .map((e) => ({ host: String(e.headers.host || '').replace(/:\d+$/, ''), name: e.path.slice(('/files/hls/' + V + '/').length), range: e.headers.range || null }));
}
const isVideoPlaying = (minPos) => (s) => s.player && s.player.state === 'playing' && s.player.track && s.player.track.kind === 'video' &&
    s.player.track.id === V && s.player.position >= minPos;

const playing = (id, idx, minPos) => (s) => s.player && s.player.state === 'playing' && s.player.track && s.player.track.id === id &&
    s.player.queueIndex === idx && s.player.position >= minPos;

/* ================================ the scenarios ================================ */

test('start: the fake TIDAL, the real service with client.js and the player, the app', async () => {
    X.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-e2e-'));
    X.wavDir = path.join(X.dir, 'wav');
    fs.mkdirSync(X.wavDir);
    X.stateDir = path.join(X.dir, 'state');
    X.leasePath = path.join(X.dir, 'lease.json');
    X.sock = path.join(X.dir, 'cmocan-tidal.sock');
    X.sessionFile = path.join(X.stateDir, 'session.json');
    // the references play meanwhile (in real time, as the service's players do)
    ALL.forEach((id) => { X.refs[id] = reference(id); X.refs[id].catch(() => {}); });

    const fake = X.fake = await createFakeTidal({ loginInterval: 1, dns: true });
    if (VERBOSE) {
        const push = fake.log.push.bind(fake.log);
        fake.log.push = (e) => { if (/^\/files\//.test(e.path)) console.log(stamp() + 'fake: GET ' + e.path + ' ' + (e.headers.range || '')); return push(e); };
    }
    ALL.forEach((id) => {
        const t = fake.data.tracks.filter((x) => x && x.id === id)[0];
        assert(t, 'track ' + id + ' in the fake catalogue');
        t.duration = TONES[id].secs;
        t.streamReady = true;
        if (!t.title) t.title = 'Track ' + id;
        fake.files[id + '.m4a'] = fs.readFileSync(path.join(FIXTURES, TONES[id].file));
    });
    fake.data.favoriteTracks = IDS.slice();
    X.playlist = fake.data.playlists[0].uuid;
    fake.data.playlistTracks[X.playlist] = [A, B, C];
    writeLease(X.leasePath);

    X.svc = cp.fork(path.join(__dirname, '..', 'tools', 'e2e', 'service-main.js'), [JSON.stringify({
        dir: X.dir, sock: X.sock, stateDir: X.stateDir, leasePath: X.leasePath, baseUrls: fake.baseUrls, playerBin: PLAYER,
        wavDir: X.wavDir, tickMs: 500, videoBin: VIDEO, videoName: FRAME_NAME, videoDecoder: 'sw',
    })], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    X.exited = new Promise((r) => X.svc.on('exit', (code, signal) => r({ code: code, signal: signal })));
    const ready = new Promise((resolve) => {
        X.svc.on('message', (m) => {
            if (!m || typeof m !== 'object') return;
            if (m.re && X.calls[m.re]) { const f = X.calls[m.re]; delete X.calls[m.re]; f(m.value); }
            else if (m.ev === 'ready') resolve();
            else if (m.ev === 'log') { X.logs.push(m.line); if (VERBOSE) console.log(stamp() + 'svc: ' + m.line); }
            else if (m.ev === 'player') X.players.push(m);
            else if (m.ev === 'player-exit') X.playerExits.push(m);
            else if (m.ev === 'child') X.children.push(m);
        });
    });
    await ready;
    X.app = createAppDriver({ socketPath: X.sock, log: (l) => { if (VERBOSE) console.log(stamp() + l); } });
    await waitFor(() => X.children.some((c) => c.kind === 'client'), 10000, 'client.js forked');
    await waitFor(() => X.logs.some((l) => /^client running as uid/.test(l)), 15000, 'client.js running');
}, { timeout: 60000 });

test('1. log in: the device login through the fake TIDAL; the app goes LOGIN -> LIBRARY', async () => {
    const app = X.app;
    await app.until((s) => s.screen === 'LOGIN' && s.login && s.login.userCode, 15000, 'a login code on the login screen');
    const lg = app.state().login;
    assert(/^https:\/\//.test(lg.url), 'the QR link is https: ' + lg.url);
    assert.strictEqual(lg.userCode, X.fake.login.userCode);
    assert(!fs.existsSync(X.sessionFile), 'no session before the login');
    X.fake.approve();
    await app.until((s) => s.screen === 'LIBRARY', 15000, 'the library');
    assert.strictEqual(app.state().service.login, 'logged-in');
    const i = app.screens.indexOf('LOGIN');
    assert(i >= 0 && app.screens.indexOf('LIBRARY') > i, 'LOGIN then LIBRARY: ' + app.screens.join(' '));
    assert.strictEqual(fs.statSync(X.sessionFile).mode & 0o777, 0o600, 'session.json is 0600');
    const sess = JSON.parse(fs.readFileSync(X.sessionFile, 'utf8'));
    assert.strictEqual(sess.version, 1);
    assert.strictEqual(sess.userId, X.fake.data.userId);
}, { timeout: 60000 });

test('2. play a favourite: AAC in MP4 (moov first) from TIDAL; the WAV is its tone, 48 kHz stereo, its length', async () => {
    const app = X.app;
    // the file as TIDAL serves HIGH: AAC-LC in MP4, the index before the audio, not fragmented
    const file = X.fake.files[A + '.m4a'];
    const bx = boxes(file);
    assert.strictEqual(bx[0], 'ftyp', 'boxes: ' + bx.join(' '));
    assert(bx.indexOf('moov') > 0 && bx.indexOf('moov') < bx.indexOf('mdat'), 'moov before mdat: ' + bx.join(' '));
    assert(bx.indexOf('moof') < 0, 'not fragmented');
    assert.deepStrictEqual(aacObjectType(file), { oti: 0x40, aot: 2 }, 'AAC-LC');

    const f = await app.openList('fav', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    assert.deepStrictEqual(f.items.map((t) => t.id), IDS, 'the favourites');
    const k = X.players.length, kl = X.logs.length, kf = X.fake.log.length;
    const a = await app.play(0);
    assert.strictEqual(a.ok, true, JSON.stringify(a));
    // the owner's choice (docs/ui-redesign.md): after choosing a track the app stays in the list
    assert.strictEqual(app.state().screen, 'LIST', 'stays in the list after play');
    await app.until(playing(A, 0, 1), 20000, 'A playing');
    assert.strictEqual(app.state().player.quality, 'HIGH');
    // A plays to its end, then the queue goes on to B: stopped there
    await app.until((s) => s.player && s.player.queueIndex === 1, 30000, 'A played, B next');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    const ps = playersSince(k);
    assert.strictEqual(ps[0].id, A);
    const reqs = fileRequests(kf, A);
    assert.strictEqual(reqs.length, 1, 'A fetched once');
    assert(!reqs[0].headers.range, 'from the first byte');
    const open = logsSince(kl).filter((l) => l.indexOf('player ' + ps[0].pid + ': {"ev":"open"') === 0)[0];
    assert(open, 'the player said open');
    const ev = JSON.parse(open.slice(open.indexOf('{')));
    assert.strictEqual(ev.codec, 'aac');
    assert.strictEqual(ev.rate, 44100);
    assert.strictEqual(ev.channels, 2);
    await checkWav(ps[0], { whole: true });
}, { timeout: 90000 });

test('3. next and previous: the players, their WAVs and the queue positions follow the queue', async () => {
    const app = X.app;
    const f = await app.openList('pl', 'Road trip', 'tracks', 'playlist', { uuid: X.playlist });
    assert.deepStrictEqual(f.items.map((t) => t.id), [A, B, C]);
    const k = X.players.length, ks = app.statuses.length;
    await app.play(0);
    await app.until(playing(A, 0, 1), 20000, 'A playing');
    await app.request('next');
    await app.until(playing(B, 1, 1), 20000, 'B playing');
    await app.request('prev');                       // under 3 s into B: the previous track
    await app.until(playing(A, 0, 1), 20000, 'A again');
    await app.until(playing(A, 0, 3.5), 20000, 'A past 3 s');
    const before = X.players.length;
    await app.request('prev');                       // past 3 s: A again from its start
    await waitFor(() => X.players.length > before, 10000, 'a new player for A');
    await app.until((s) => s.player && s.player.queueIndex === 0 && s.player.position < 2, 10000, 'A from the start');
    await app.until(playing(A, 0, 1), 20000, 'A playing again');
    await app.request('next');
    await app.until(playing(B, 1, 1), 20000, 'B playing');
    await app.request('next');
    await app.until(playing(C, 2, 1), 20000, 'C playing');
    await app.until((s) => s.player && s.player.state === 'idle', 20000, 'C played, the queue at its end');
    assert.strictEqual(app.state().player.queueIndex, 2);
    const a = await app.request('next');             // at the end: harmless
    assert.strictEqual(a.ok, true);
    await app.poll();
    assert.strictEqual(app.state().player.state, 'idle');
    const ps = playersSince(k);
    assert.deepStrictEqual(ps.map((p) => p.id), [A, B, A, A, B, C], 'one player per step');
    const idx = [];
    app.statuses.slice(ks).forEach((st) => { if (st.queueIndex !== idx[idx.length - 1]) idx.push(st.queueIndex); });
    assert.deepStrictEqual(idx.filter((x) => x >= 0), [0, 1, 0, 1, 2], 'the queue positions in status');
    for (let i = 0; i < ps.length; i++) await checkWav(ps[i], { whole: i === ps.length - 1 });
}, { timeout: 120000 });

test('4. pause and resume: the position stands, nothing is written while paused, no sound lost or repeated', async () => {
    const app = X.app;
    await app.openList('fav-4', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    const k = X.players.length;
    await app.play(4);
    await app.until(playing(E, 4, 3), 20000, 'E past 3 s');
    await app.request('pause');
    await app.until((s) => s.player && s.player.state === 'paused', 5000, 'paused');
    await sleep(800);   // the last tick before the pause, and stdio's buffer, are out
    const p = playersSince(k)[0];
    await app.poll();
    const pos = app.state().player.position, size = fs.statSync(p.wav).size;
    await sleep(4000);
    await app.poll();
    assert.strictEqual(app.state().player.state, 'paused');
    assert(app.state().player.position <= pos + 0.01, 'the position stands: ' + pos + ' -> ' + app.state().player.position);
    assert.strictEqual(fs.statSync(p.wav).size, size, 'nothing written while paused');
    await app.request('resume');
    await app.until((s) => s.player && s.player.state === 'playing', 5000, 'playing again');
    await app.until((s) => s.player && s.player.state === 'idle', 30000, 'E played to its end');
    assert.strictEqual(playersSince(k).length, 1, 'the same player all along');
    await checkWav(p, { whole: true });
}, { timeout: 90000 });

test('5. the network cut for 20 s mid-track: the download goes on with Range, the WAV loses and repeats nothing', async () => {
    const app = X.app;
    await app.openList('fav-5', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    const name = D + '.m4a', file = X.fake.files[name];
    const cutAt = Math.floor(file.length / 3);
    const k = X.players.length, kf = X.fake.log.length, ks = app.statuses.length;
    X.fake.fileFault = { name: name, cutAfter: cutAt };   // a third of the track, then the connection is cut
    await app.play(3);
    await waitFor(() => fileRequests(kf, D).length >= 1, 15000, 'the download');
    X.fake.fileFault = null;
    const outage = { path: '/files/' + name, drop: true, times: 1e9 };   // and nothing gets through for 20 s
    X.fake.faults.push(outage);
    const t0 = Date.now();
    await waitFor(() => Date.now() - t0 >= 20000, 25000);
    outage.times = 0;
    const tried = fileRequests(kf, D);
    assert(tried.filter((e) => e.fault).length >= 2, 'tried again during the cut: ' + tried.length);
    await app.until((s) => s.player && s.player.queueIndex === 4, 60000, 'D played to its end, E next');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    const ok = fileRequests(kf, D).filter((e) => !e.fault);
    const seen = fileRequests(kf, D).map((e) => (e.fault ? 'dropped' : (e.headers.range || 'whole')) + '@' + (e.at - t0) + 'ms').join(', ');
    assert.strictEqual(ok.length, 2, 'the first request and one continuation: ' + seen + '; the cut at byte ' + cutAt);
    assert.strictEqual(ok[1].headers.range, 'bytes=' + cutAt + '-', 'continued with Range from the byte it stopped at');
    const states = app.statuses.slice(ks).filter((s) => s.trackId === D).map((s) => s.state);
    assert(states.indexOf('buffering') >= 0, 'the player ran dry: buffering (' + states.join(' ') + ')');
    assert(states.indexOf('error') < 0, 'no error');
    const ps = playersSince(k);
    assert.deepStrictEqual(ps.slice(0, 1).map((p) => p.id), [D]);
    assert.strictEqual(ps[1].id, E, 'one player for D');
    await checkWav(ps[0], { whole: true });
}, { timeout: 150000 });

test('6. the uplink gone for 3 minutes: error offline; when it is back, play works again', async () => {
    const app = X.app;
    await app.openList('fav-6', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    const name = D + '.m4a', file = X.fake.files[name];
    const k = X.players.length, kf = X.fake.log.length, kl = X.logs.length;
    X.fake.fileFault = { name: name, cutAfter: Math.floor(file.length / 4) };
    await app.play(3);
    await waitFor(() => fileRequests(kf, D).length >= 1, 15000, 'the download');
    // the uplink goes: no lease, and the fake unreachable
    X.fake.fileFault = null;
    fs.unlinkSync(X.leasePath);
    const gone = { drop: true, times: 1e9 };
    X.fake.faults.push(gone);
    await waitFor(() => logsSince(kl).some((l) => l.indexOf('track ' + D + ': download broke') === 0), 30000, 'the download broke');
    // 3 minutes and a half pass, the app asking for status all along (its watch sees it)
    for (let i = 0; i < 7; i++) { await skew(30000); await app.poll(); }
    await app.until((s) => s.player && s.player.state === 'error' && s.player.error === 'offline', 20000, 'error offline');
    assert.strictEqual(app.state().service.online, false, 'status.online false');
    const p = playersSince(k)[0];
    await waitFor(() => !alive(p.pid), 10000, 'the player ended');
    // with no uplink: the list fetched before comes back stale, and play is offline at once
    const f = await app.openList('fav-6b', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    assert.strictEqual(f.stale, true, 'the cached list, stale');
    await app.play(4);
    await app.until((s) => s.player && s.player.state === 'error' && s.player.error === 'offline' && s.player.queueIndex === 4, 10000, 'play: error offline');
    // the uplink is back
    writeLease(X.leasePath);
    gone.times = 0;
    await app.until((s) => s.service.online === true, 5000, 'online again');
    const k2 = X.players.length;
    await app.play(4);
    await app.until(playing(E, 4, 1), 20000, 'E playing');
    await app.until((s) => s.player && s.player.state === 'idle', 30000, 'E played to its end');
    const ps = playersSince(k2);
    assert.deepStrictEqual(ps.map((x) => x.id), [E]);
    await checkWav(ps[0], { whole: true });
    await checkWav(p, { tone: false });   // what D played before the uplink went was right too
}, { timeout: 150000 });

test('7. the access token expires mid-session: one refresh, playback goes on', async () => {
    const app = X.app;
    await app.openList('pl-7', 'Road trip', 'tracks', 'playlist', { uuid: X.playlist });
    const k = X.players.length, kf = X.fake.log.length;
    const refreshes = X.fake.counts.refresh;
    await app.play(1);
    await app.until(playing(B, 1, 1), 20000, 'B playing');
    // C is loaded ahead while B plays (C1): it needs no token any more
    await waitFor(() => fileRequests(kf, C).length === 1, 10000, 'C loaded ahead');
    X.fake.expireAccessTokens();
    await app.until(playing(C, 2, 1), 30000, 'C playing after B');
    await app.until((s) => s.player && s.player.state === 'idle', 20000, 'C played to its end');
    assert.strictEqual(X.fake.counts.refresh, refreshes, 'C from memory: nothing asked');
    // A is not here: its address is refused with the old token
    await app.play(0);
    await app.until(playing(A, 0, 1), 20000, 'A playing');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    assert.strictEqual(X.fake.counts.refresh, refreshes + 1, 'one refresh');
    // F4: the address comes from playbackinfopostpaywall (urlpostpaywall only when that fails)
    const asked = X.fake.log.slice(kf).filter((e) => e.path === '/api/v1/tracks/' + A + '/playbackinfopostpaywall');
    assert.strictEqual(asked.length, 2, 'refused once (401), then asked again with the new token');
    const lists = await app.openList('pls-7', 'Playlists', 'playlists', 'playlists', {});
    assert(lists.items.length >= 1 && !lists.error, 'the API works with the new token');
    assert.strictEqual(X.fake.counts.refresh, refreshes + 1, 'still one refresh');
    const ps = playersSince(k);
    assert.deepStrictEqual(ps.map((x) => x.id), [B, C, A]);
    await checkWav(ps[0], { whole: true });
    await checkWav(ps[1], { whole: true });
    await checkWav(ps[2]);
}, { timeout: 90000 });

test('8. the app goes silent: playback stops after the 90 s watch (and not at 85 s)', async () => {
    const app = X.app;
    await app.openList('fav-8', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    const k = X.players.length;
    await app.play(3);
    await app.until(playing(D, 3, 1), 20000, 'D playing');
    app.silent(true);
    await sleep(500);
    await skew(85000);
    await sleep(1500);   // three of the watch's ticks
    let st = await svcStatus();
    const p = playersSince(k)[0];
    assert.strictEqual(st.player.state, 'playing', 'still playing at 85 s');
    assert(alive(p.pid), 'the player still runs');
    await skew(6000);
    await waitFor(() => svcStatus().then((x) => x.player.state === 'idle'), 5000, 'stopped by the watch');
    await waitFor(() => !alive(p.pid), 10000, 'the player ended');
    assert(X.logs.some((l) => /has not asked for \d+ s: stopping playback/.test(l)), 'the watch said why');
    app.silent(false);
    await app.until((s) => s.player && s.player.state === 'idle', 5000, 'the app sees idle');
    st = await svcStatus();
    assert.strictEqual(st.player.queueIndex, 3, 'the queue kept');
    const got = await checkWav(p);
    assert(seconds(got) < TONES[D].secs - 5, 'stopped early: ' + seconds(got).toFixed(2) + ' s');
}, { timeout: 90000 });

// scenario 10 (phase 2, task S1) runs before 9: it needs the login that 9 ends
test('10. seek: forward, back, to the last seconds and to 3 minutes; each player\'s WAV is the reference from its position', async () => {
    const app = X.app;
    await app.openList('fav-10', 'Favourite tracks', 'tracks', 'favorites', { kind: 'tracks' });
    const k = X.players.length, kf = X.fake.log.length;
    const between = (lo, hi) => (s) => s.player && s.player.state === 'playing' && s.player.queueIndex === 3 && s.player.position >= lo && s.player.position < hi;
    /** seek, and the position is there at once; resolves with where app.statuses was then */
    async function seek(position) {
        const a = await app.request('seek', { position: position });
        assert.deepStrictEqual({ ok: a.ok, error: a.error }, { ok: true, error: undefined }, 'seek ' + position);
        await app.poll();
        const p = app.state().player;
        assert(p.position >= position && p.position < position + 2, 'right after seek ' + position + ': position ' + p.position + ', ' + p.state);
        assert.strictEqual(p.queueIndex, 3);
        return app.statuses.length;
    }
    await app.play(3);
    await app.until(playing(D, 3, 2), 20000, 'D playing');
    // forward
    let ks = await seek(15);
    await app.until(between(16.5, 24), 20000, 'D playing past 16.5 s');
    app.statuses.slice(ks).forEach((s) => assert(s.position >= 15 && s.state !== 'error', 'after the seek to 15 s: ' + JSON.stringify(s)));
    // back
    ks = await seek(4);
    await app.until(between(5.5, 14), 20000, 'D playing past 5.5 s');
    app.statuses.slice(ks).forEach((s) => assert(s.position >= 4 && s.position < 14 && s.state !== 'error', 'after the seek to 4 s: ' + JSON.stringify(s)));
    // while paused: it stays paused at the position, and plays from there
    await app.request('pause');
    await app.until((s) => s.player && s.player.state === 'paused', 5000, 'paused');
    ks = await seek(20.25);
    await sleep(3000);
    await app.poll();
    app.statuses.slice(ks).forEach((s) => assert(s.state !== 'playing' && s.position === 20.25, 'paused after the seek to 20.25 s: ' + JSON.stringify(s)));
    assert.strictEqual(app.state().player.state, 'paused');
    const paused = playersSince(k)[3];
    assert(paused && paused.startMs === 20250, 'the paused player: ' + JSON.stringify(paused));
    let size = 0;
    try { size = fs.statSync(paused.wav).size; } catch (e) { /* not made yet */ }
    assert(size <= 44, 'nothing played while paused: a WAV of ' + size + ' bytes');
    await app.request('resume');
    // D plays its last seconds, then the queue goes on to E: stopped there
    await app.until((s) => s.player && s.player.queueIndex === 4, 30000, 'D played to its end, E next');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    const ps = playersSince(k);
    assert.deepStrictEqual(ps.slice(0, 4).map((p) => p.id), [D, D, D, D], 'a player for each seek');
    assert.deepStrictEqual(ps.slice(0, 4).map((p) => p.startMs), [0, 15000, 4000, 20250]);
    assert.strictEqual(ps[4].id, E);
    const reqs = fileRequests(kf, D);
    assert.strictEqual(reqs.length, 1, 'D fetched once for all its players: a seek plays it from memory (C1)');
    assert(!reqs[0].headers.range, 'from the first byte: ' + reqs[0].headers.range);
    await checkWav(ps[0]);
    await checkWav(ps[1], { from: 15 });
    await checkWav(ps[2], { from: 4 });
    await checkWav(ps[3], { from: 20.25, whole: true });

    // a seek to 3 minutes into an AAC 320 track of 190 s (7.6 MB): how long until it plays
    const k2 = X.players.length;
    const a = await app.request('play', { tracks: [F], index: 0 });
    assert.strictEqual(a.ok, true);
    const playingF = (lo) => (s) => s.player && s.player.state === 'playing' && s.player.queueLength === 1 && s.player.position >= lo;
    await app.until(playingF(1), 30000, 'F playing');
    const t0 = Date.now();
    assert.strictEqual((await app.request('seek', { position: 180 })).ok, true);
    await waitFor(() => app.poll().then(playingF(180)), 60000, 'F playing from 180 s');
    const ms = Date.now() - t0;
    console.log('       seek to 180 s (' + Math.round(X.fake.files[F + '.m4a'].length / 1024) + ' KiB AAC, 190 s): playing after ' + ms + ' ms');
    assert(ms < 30000, 'the seek to 180 s took ' + ms + ' ms');
    await app.until((s) => s.player && s.player.state === 'idle', 30000, 'F played to its end');
    const pf = playersSince(k2);
    assert.deepStrictEqual(pf.map((p) => [p.id, p.startMs]), [[F, 0], [F, 180000]]);
    await checkWav(pf[0]);
    await checkWav(pf[1], { from: 180, whole: true });
}, { timeout: 400000 });

// the videos (contract 4) run before 9 too
test('11. a favourite video: listed as a video, played with kinds by tidal-video; the frame file at the variant\'s size fills, a picture paused at a known time is the source\'s; the WAV is the clip\'s sound; the variant follows prefs.videoHeight', async () => {
    const app = X.app;
    const vv = videoSetup();
    const f = await app.openList('fav-videos', 'Videos', 'tracks', 'favorites', { kind: 'videos' });
    assert.deepStrictEqual(f.items.map((x) => [x.kind, x.id]), [['video', V]], 'the favourite videos');
    assert.strictEqual(f.items[0].duration, CLIP_SECS);
    const k = X.players.length, kf = X.fake.log.length, ks = app.sent.length;
    const a = await app.play(0);
    assert.strictEqual(a.ok, true, JSON.stringify(a));
    const sent = app.sent.slice(ks).filter((x) => x.cmd === 'play')[0];
    assert.deepStrictEqual(sent.params, { tracks: [V], index: 0, kinds: ['video'] }, 'play with the kinds');
    // a video is watched: the app goes to now playing
    assert.strictEqual(app.state().screen, 'NOW_PLAYING');
    await app.until(isVideoPlaying(1), 30000, 'the video playing');
    const st = app.state().player;
    assert.deepStrictEqual(st.video, { file: FRAME_FILE, width: 1280, height: 720 }, 'status.player.video');
    assert(Math.abs(st.duration - CLIP_SECS) < 0.1, 'the length from the playlist: ' + st.duration);
    const p = playersSince(k)[0];
    assert.deepStrictEqual([p.kind, p.bin, p.startMs, p.baseMs], ['video', VIDEO, 0, 0], 'the video player: ' + JSON.stringify(p));
    // the frame file: MGVF at the variant's size, its seq growing while it plays
    const h1 = readFrameFile(FRAME_FILE);
    assertHeader(h1, 1280, 720, 'the frame file');
    await sleep(1000);
    const h2 = readFrameFile(FRAME_FILE);
    assert(h2.seq >= h1.seq + 15, 'pictures while playing: seq ' + h1.seq + ' then ' + h2.seq + ' a second later');
    // paused at about 4 s: the picture there is the source's picture of that time
    await app.until(isVideoPlaying(4), 20000, 'the video past 4 s');
    await app.request('pause');
    await app.until((s) => s.player && s.player.state === 'paused', 5000, 'paused');
    await sleep(1000);
    await app.poll();
    const pos = app.state().player.position;
    const hp = readFrameFile(FRAME_FILE);
    await sleep(600);
    assert.strictEqual(readFrameFile(FRAME_FILE).seq, hp.seq, 'no picture while paused');
    const n = frameAt(vv[720].whole, pos);
    const m = whichFrame(hp.picture, refFrames(vv[720].whole, Math.max(0, n - 3), n + 3, 1280, 720));
    assert(Math.abs(m.n - n) <= 1 && m.diff < 1, 'paused at ' + pos + ' s the picture is source picture ' + n + ' (+-1): ' + JSON.stringify(m));
    await app.request('resume');
    await app.until((s) => s.player && s.player.state === 'idle', 30000, 'the video played to its end');
    assert.strictEqual(app.state().player.video, null, 'no picture once it ended');
    const shown = readFrameFile(FRAME_FILE).seq;
    assert(shown + 10 >= CLIP_SECS * FPS && shown <= CLIP_SECS * FPS, 'pictures shown: ' + shown + ' of ' + CLIP_SECS * FPS);
    assert.deepStrictEqual(playersSince(k).map((x) => x.kind), ['video'], 'one player');
    // what was fetched: the master from the manifest host, the 720p variant and each of its segments once from its host
    const segs720 = vv[720].segments.map((sg, i) => ({ host: VARIANTS[720].host, name: '720/seg-' + i + '.ts', range: null }));
    assert.deepStrictEqual(hlsRequests(kf), [{ host: MANIFEST_HOST, name: 'master.m3u8', range: null },
        { host: VARIANTS[720].host, name: '720/index.m3u8', range: null }].concat(segs720), 'the HLS files fetched');
    await checkVideoWav(p, vv[720].ref, { whole: true });

    // prefs.videoHeight 480: the 360p variant (the closest one not above it)
    const pr = await app.request('prefs', { videoHeight: 480 });
    assert.strictEqual(pr.prefs.videoHeight, 480);
    await app.openList('fav-videos-360', 'Videos', 'tracks', 'favorites', { kind: 'videos' });
    const k2 = X.players.length, kf2 = X.fake.log.length;
    await app.play(0);
    await app.until((s) => isVideoPlaying(1.5)(s) && s.player.video, 30000, 'the video playing at 360p');
    assert.deepStrictEqual(app.state().player.video, { file: FRAME_FILE, width: 640, height: 360 }, 'status.player.video at 360p');
    assertHeader(readFrameFile(FRAME_FILE), 640, 360, 'the frame file at 360p');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    const req2 = hlsRequests(kf2);
    assert.deepStrictEqual(req2.slice(0, 2).map((r) => r.host + ' ' + r.name), [MANIFEST_HOST + ' master.m3u8', VARIANTS[360].host + ' 360/index.m3u8']);
    assert(req2.length > 2, 'segments fetched');
    req2.slice(2).forEach((r) => assert(r.host === VARIANTS[360].host && /^360\/seg-\d+\.ts$/.test(r.name), 'a 360p segment: ' + JSON.stringify(r)));
    const p2 = playersSince(k2);
    assert.strictEqual(p2.length, 1);
    await checkVideoWav(p2[0], vv[360].ref);
    assert.strictEqual((await app.request('prefs', { videoHeight: 720 })).prefs.videoHeight, 720);
}, { timeout: 150000 });

test('12. seek in a video to a later segment: a new player from that segment (MGU_BASE_MS its start, MGU_START_MS the position); its WAV is the reference from there; the picture comes back', async () => {
    const app = X.app;
    const vv = videoSetup();
    await app.openList('fav-videos-12', 'Videos', 'tracks', 'favorites', { kind: 'videos' });
    const k = X.players.length;
    await app.play(0);
    await app.until((s) => isVideoPlaying(1.5)(s) && s.player.video, 30000, 'the video playing');
    const kf = X.fake.log.length;
    const a = await app.request('seek', { position: SEEK_TO });
    assert.strictEqual(a.ok, true, JSON.stringify(a));
    await app.poll();
    const after = app.state().player;
    assert(after.position >= SEEK_TO && after.position < SEEK_TO + 1, 'right after the seek: ' + after.position);
    await waitFor(() => X.players.length >= k + 2, 15000, 'a new player for the seek');
    await app.until((s) => isVideoPlaying(SEEK_TO)(s) && s.player.video, 20000, 'playing from the position with its picture');
    assert.deepStrictEqual(app.state().player.video, { file: FRAME_FILE, width: 1280, height: 720 }, 'status.player.video is back');
    await app.until((s) => s.player && s.player.state === 'idle', 30000, 'played to its end');
    const ps = playersSince(k);
    assert.deepStrictEqual(ps.map((x) => [x.kind, x.startMs, x.baseMs]), [['video', 0, 0], ['video', Math.round(SEEK_TO * 1000), Math.round(vv.seek.base * 1000)]],
        'the players: ' + JSON.stringify(ps));
    assert(X.playerExits.some((e) => e.pid === ps[0].pid && e.at <= ps[1].at), 'the first player ended before the second started');
    // from the seek on: the segments from the one holding the position, each once; the playlists not again
    const segs = vv[720].segments;
    const want = [];
    for (let i = vv.seek.index; i < segs.length; i++) want.push({ host: VARIANTS[720].host, name: '720/seg-' + i + '.ts', range: null });
    assert.deepStrictEqual(hlsRequests(kf), want, 'the segments fetched after the seek');
    await checkVideoWav(ps[0], vv[720].ref);
    await checkVideoWav(ps[1], vv.seek.ref, { from: SEEK_TO, base: vv.seek.base });
    const shown = readFrameFile(FRAME_FILE).seq;
    assert(shown >= (CLIP_SECS - SEEK_TO) * FPS - 10, 'the pictures after the seek: ' + shown);
}, { timeout: 120000 });

test('13. a mixed queue, track -> video -> track: tidal-player, then tidal-video, then tidal-player, one at a time', async () => {
    const app = X.app;
    const vv = videoSetup();
    const uuid = X.fake.data.playlists[1].uuid;
    X.fake.data.playlistItems = X.fake.data.playlistItems || {};
    X.fake.data.playlistItems[uuid] = [{ type: 'track', id: B }, { type: 'video', id: V }, { type: 'track', id: C }];
    const f = await app.openList('pl-13', 'Mixed', 'tracks', 'playlist', { uuid: uuid });
    assert.deepStrictEqual(f.items.map((x) => [x.kind || 'track', x.id]), [['track', B], ['video', V], ['track', C]]);
    const k = X.players.length, ks = app.sent.length, kst = app.statuses.length;
    await app.play(0);
    assert.deepStrictEqual(app.sent.slice(ks).filter((x) => x.cmd === 'play')[0].params, { tracks: [B, V, C], index: 0, kinds: ['track', 'video', 'track'] });
    await app.until(playing(B, 0, 1), 20000, 'B playing');
    await app.until((s) => isVideoPlaying(1)(s) && s.player.queueIndex === 1 && s.player.video, 30000, 'the video after B');
    await app.until(playing(C, 2, 1), 40000, 'C after the video');
    assert.strictEqual(app.state().player.video, null, 'no picture for a track');
    await app.until((s) => s.player && s.player.state === 'idle', 20000, 'C played, the queue at its end');
    const ps = playersSince(k);
    assert.deepStrictEqual(ps.map((x) => [x.kind, x.id, x.bin]), [['track', B, PLAYER], ['video', V, VIDEO], ['track', C, PLAYER]], 'the right player each time');
    for (let i = 1; i < ps.length; i++) {
        const ex = X.playerExits.filter((e) => e.pid === ps[i - 1].pid)[0];
        assert(ex && ex.at <= ps[i].at, 'player ' + ps[i - 1].pid + ' ended before ' + ps[i].pid + ' started: ' + JSON.stringify(ex));
    }
    const seen = [];
    app.statuses.slice(kst).forEach((x) => { const kd = x.trackKind + ' ' + x.queueIndex; if (x.trackId && seen[seen.length - 1] !== kd) seen.push(kd); });
    assert.deepStrictEqual(seen, ['track 0', 'video 1', 'track 2'], 'what status said');
    await checkWav(ps[0], { whole: true });
    await checkVideoWav(ps[1], vv[720].ref, { whole: true });
    await checkWav(ps[2], { whole: true });
}, { timeout: 150000 });

/**
 * The car's screen for scenario 14: the app itself (tidal.js) on the kit's own display as in the car (mgu-render/1,
 * the full-screen layout; tests/lib/kit_display.js), a second client of the real service. What it sends the renderer
 * is read back from the stream: the VIDEO naming, the last frame's op 19 in screen pixels, whether the kit's header
 * and bar are in it (they follow an XF op), and the last touch claims.
 */
function screenSent(h) {
    const G = require('./lib/staged_gpu');
    const msgs = G.messages(fs.readFileSync(h.stream));
    const pl = msgs.filter((m) => m.type === 2).pop().p, sc = pl.readFloatLE(16), ox = pl.readFloatLE(20), oy = pl.readFloatLE(24);
    const dev = (r) => ({ x: Math.round(r.x * sc + ox) + 0, y: Math.round(r.y * sc + oy) + 0, w: Math.round(r.w * sc), h: Math.round(r.h * sc) });
    const frame = msgs.filter((m) => m.type === 7).pop().p;
    const cl = msgs.filter((m) => m.type === 9).pop().p, claims = [];
    for (let i = 0; i < cl.readUInt32LE(0); i++) claims.push(dev({ x: cl.readFloatLE(4 + i * 16), y: cl.readFloatLE(8 + i * 16), w: cl.readFloatLE(12 + i * 16), h: cl.readFloatLE(16 + i * 16) }));
    return { named: msgs.filter((m) => m.type === 13).map((m) => m.p.slice(4).toString('utf8').replace(/\0+$/, '')),
        video: G.videoOps(frame).map(dev), chrome: G.ops(frame).some((o) => o.op === 17), claims: claims };
}

test('14. the video view (V2) on the car\'s screen, the real service and video player: the picture at its real size on the whole 1920 x 720; after 4 s header, tabs, bar and title are gone; the first touch only brings them back; Fill draws 1920 x 1080 at 0, -180; paused they stay', async () => {
    const app = X.app;
    videoSetup();
    await app.openList('fav-videos-14', 'Videos', 'tracks', 'favorites', { kind: 'videos' });
    await app.play(0);
    await app.until((s) => isVideoPlaying(0.5)(s) && s.player.video, 30000, 'the video playing');
    let now = 5000000;
    const h = await require('./lib/kit_display').kitApp({ socketPath: X.sock, video: true, kit: { now: () => now } });
    const touch = (sx, sy) => { const pl = h.disp.place, x = (sx - pl.ox) / pl.scale, y = (sy - pl.oy) / pl.scale; h.disp.gpu.emit('touch', 1, x, y); h.disp.gpu.emit('touch', 3, x, y); };
    const stateOf = () => app.poll().then((s) => s.player.state);
    try {
        await waitFor(() => h.app.state().player && h.app.state().player.video, 5000, 'the screen knows the video');
        h.app.act({ type: 'open-now-playing' });
        await h.frame();
        // with the controls: the picture already where it stays, sized from what the player found (status.player.video)
        const hd = readFrameFile(FRAME_FILE);
        assert.deepStrictEqual([hd.w, hd.h], [1280, 720], 'the frame file');
        let s = screenSent(h);
        assert.deepStrictEqual(s.named, [FRAME_FILE], 'the frame file named to the renderer');
        assert.strictEqual(s.chrome, true, 'header and bar at first');
        assert.deepStrictEqual(s.video, [{ x: 320, y: 0, w: 1280, h: 720 }], 'Best fit: the 16:9 picture as high as the screen');
        // 4 s of playing, nothing touched: the picture alone, every touch the app's
        now += 4100;
        await h.frame();
        s = screenSent(h);
        assert.strictEqual(s.chrome, false, 'no header, no tabs, no bar');
        assert.deepStrictEqual(s.video, [{ x: 320, y: 0, w: 1280, h: 720 }]);
        assert.deepStrictEqual(s.claims, [{ x: 0, y: 0, w: 1920, h: 720 }]);
        assert.deepStrictEqual(h.app.info().hits.map((x) => x.key), ['np-video'], 'no title, no seek bar');
        // a finger where PAUSE is: the controls come back, the video plays on
        const b = h.disp.buttons().filter((x) => x.id === 'BTN_PLAY')[0];
        touch(b.x + b.w / 2, 700);
        await sleep(700);
        assert.strictEqual(await stateOf(), 'playing', 'the first touch pressed nothing');
        await h.frame();
        assert.strictEqual(screenSent(h).chrome, true, 'the controls are back');
        // the scale button: Fill
        const sb = h.app.info().hits.filter((x) => x.key === 'np-scale')[0];
        assert(sb, 'the scale button on the overlay');
        h.disp.gpu.emit('touch', 1, sb.x + sb.w / 2, sb.y + sb.h / 2);
        h.disp.gpu.emit('touch', 3, sb.x + sb.w / 2, sb.y + sb.h / 2);
        await sleep(100);
        assert.strictEqual(h.ctx.settings.get('videoScale'), 'fill', 'the choice is the setting');
        await h.frame();
        assert.deepStrictEqual(screenSent(h).video, [{ x: 0, y: -180, w: 1920, h: 1080 }], 'Fill: a third of the height is outside the screen');
        // the second touch on PAUSE pauses the real player; paused, the controls stay
        touch(b.x + b.w / 2, 700);
        await app.until((st) => st.player && st.player.state === 'paused', 5000, 'paused by the touch');
        await waitFor(() => h.app.state().player.state === 'paused', 5000, 'the screen knows');
        now += 60000;
        await h.frame();
        s = screenSent(h);
        assert.strictEqual(s.chrome, true, 'paused: the controls stay');
        assert.deepStrictEqual(s.video, [{ x: 0, y: -180, w: 1920, h: 1080 }]);
        assert.deepStrictEqual(h.logs.filter((l) => /^error|^warn (draw|display)/.test(l)), [], 'the screen logged no error');
    } finally { h.close(); }
    await app.request('stop');
    await app.until((st) => st.player && st.player.state === 'idle', 10000, 'stopped');
}, { timeout: 90000 });

test('15. search (S3): a text typed on the keyboard, key by key; one search through the service to TIDAL when the typing rests; the results on the page; one of them played, its WAV whole; another kind, and an artist\'s tracks', async () => {
    const app = X.app, LV = require('../apps/cmocan_tidal/listview');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'nothing playing');
    X.fake.data.searchTracks = [C, B, A];
    const kf = X.fake.log.length, ks = app.sent.length, k = X.players.length;
    const tidalSearches = () => X.fake.log.slice(kf).filter((e) => e.path === '/api/v1/search');
    const sentSearches = () => app.sent.slice(ks).filter((x) => x.cmd === 'search');
    app.openSearch();
    assert.strictEqual(app.state().screen, 'LIST');
    assert.strictEqual(app.top().kind, 'search');
    // four taps, each on its key of the keyboard as it lies on the page (keyboard.js), one after the other
    app.type('tone');
    assert.strictEqual(app.state().search.query, 'tone', 'the text typed');
    assert.strictEqual(sentSearches().length, 0, 'nothing asked while the keys are being typed');
    await app.until((s) => { const f = s.stack[s.stack.length - 1]; return f.key === 'search:tracks:tone' && !f.loading && f.items.length === 3; }, 15000, 'the results of "tone"');
    assert.deepStrictEqual(sentSearches().map((x) => x.params), [{ query: 'tone', kind: 'tracks', offset: 0, limit: 50 }], 'one request to the service, for the whole text');
    assert.deepStrictEqual(tidalSearches().map((e) => [e.query.query, e.query.types]), [['tone', 'TRACKS']], 'one request to TIDAL (through client.js)');
    // the results as the page lists them
    assert.deepStrictEqual(app.top().items.map((t) => t.id), [C, B, A]);
    const rows = LV.rows(app.state());
    assert.deepStrictEqual(rows.map((r) => r.label), app.top().items.map((t) => t.title));
    assert(rows.every((r) => r.label && !r.off), 'every result can be played: ' + JSON.stringify(rows.map((r) => [r.label, r.off])));
    // the second result pressed: it plays, with the results as the queue; the search page stays
    const a = await app.play(1);
    assert.strictEqual(a.ok, true, JSON.stringify(a));
    assert.strictEqual(app.state().screen, 'LIST');
    assert.strictEqual(app.top().kind, 'search', 'the search page stays after play');
    await app.until(playing(B, 1, 1), 20000, 'B playing, the second of the results');
    assert.strictEqual(app.state().queue.key, 'search:tracks:tone');
    assert.strictEqual(app.state().player.queueLength, 3);
    await app.until((s) => s.player && s.player.queueIndex === 2, 30000, 'B played to its end, the third result next');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    const ps = playersSince(k);
    assert.strictEqual(ps[0].id, B);
    await checkWav(ps[0], { whole: true });
    // another kind: the artists, at once (no typing to wait for); an artist opens its tracks
    app.dispatch({ type: 'search-kind', kind: 'artists' });
    await app.until((s) => { const f = s.stack[s.stack.length - 1]; return f.key === 'search:artists:tone' && !f.loading && f.items.length > 0; }, 15000, 'the artists');
    assert.deepStrictEqual(tidalSearches().map((e) => e.query.types), ['TRACKS', 'ARTISTS']);
    assert.deepStrictEqual(app.top().items[0], { id: 8847, name: 'Daft Punk', coverId: '3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10' });
    const open = LV.rowActs(app.state(), 0)[0];
    assert.deepStrictEqual([open.type, open.source.cmd, open.source.params], ['open-list', 'artist', { artistId: 8847 }]);
    const f = await app.openList(open.key, open.title, open.kind, open.source.cmd, open.source.params);
    assert.deepStrictEqual([f.title, f.items.slice(0, 3).map((t) => t.id)], ['Daft Punk', [A, B, C]], 'the artist\'s tracks, from TIDAL\'s artists/<id>/toptracks');
    assert(X.fake.log.slice(kf).some((e) => e.path === '/api/v1/artists/8847/toptracks'));
    // back: the results again, the text kept
    app.dispatch({ type: 'back' });
    assert.deepStrictEqual([app.top().kind, app.state().search.query], ['search', 'tone']);
}, { timeout: 120000 });

test('16. track radio (F6): radio {trackId} through the real TIDAL module (the fake\'s tracks/<id>/radio): the queue is the radio, the track itself plays; asked again while it plays, it plays on (no new player); no radio: not-available, the queue kept; the track\'s TRACK_MIX when the radio fails', async () => {
    const app = X.app;
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'nothing playing');
    X.fake.radio[A] = [A, C, B];
    const kf = X.fake.log.length, k = X.players.length;
    const a = await app.request('radio', { trackId: A });
    assert.deepStrictEqual([a.ok, a.queueLength], [true, 3], JSON.stringify(a));
    await app.until(playing(A, 0, 1), 20000, 'A playing, the radio\'s first');
    assert.strictEqual(app.state().player.queueLength, 3);
    assert.deepStrictEqual(X.fake.log.slice(kf).filter((e) => e.path === '/api/v1/tracks/' + A + '/radio').length, 1, 'one request to TIDAL (through client.js)');
    // the now-playing button's case: the track asked for is the one playing
    const n = X.players.length;
    const b = await app.request('radio', { trackId: A });
    assert.deepStrictEqual([b.ok, b.queueLength], [true, 3]);
    await sleep(1000);
    await app.poll();
    assert.strictEqual(X.players.length, n, 'no new player: A plays on');
    await app.until(playing(A, 0, 2), 10000, 'A still playing, further on');
    await app.request('next');
    await app.until(playing(C, 1, 1), 20000, 'C, the radio\'s second');
    // B has no radio and no mix in the catalogue
    const c = await app.request('radio', { trackId: B });
    assert.deepStrictEqual([c.ok, c.error], [false, 'not-available'], JSON.stringify(c));
    await app.poll();
    assert.deepStrictEqual([app.state().player.track.id, app.state().player.queueIndex, app.state().player.queueLength], [C, 1, 3], 'the queue kept');
    // the radio gone at TIDAL: A's TRACK_MIX (tracks/<id> -> mixes.TRACK_MIX, pages/mix) stands in
    delete X.fake.radio[A];
    const mixId = X.fake.data.tracks.filter((t) => t.id === A)[0].mixes.TRACK_MIX;
    X.fake.data.mixes.push({ id: mixId, title: 'Track mix', mixType: 'TRACK_MIX', images: {} });
    X.fake.data.mixTracks[mixId] = [A, B];
    const d = await app.request('radio', { trackId: A });
    assert.deepStrictEqual([d.ok, d.queueLength], [true, 2], JSON.stringify(d));
    await app.until(playing(A, 0, 1), 20000, 'A playing from its mix');
    assert.strictEqual(app.state().player.queueLength, 2);
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
    assert.deepStrictEqual(playersSince(k).map((p) => p.id), [A, C, A], 'one player each time a track started');
}, { timeout: 120000 });

test('17. the heart (F1): status.player.favorite for the track playing; taken out (DELETE) and added again (POST) at TIDAL through client.js; the favourites list follows; a 403 is not-available', async () => {
    const app = X.app;
    const kf = X.fake.log.length;
    const writes = () => X.fake.log.slice(kf).filter((e) => (e.method === 'POST' || e.method === 'DELETE') && /\/favorites\/tracks/.test(e.path));
    const fav = () => app.request('favorites', { kind: 'tracks', offset: 0, limit: 50 }).then((a) => a.items.map((t) => t.id));
    await app.request('play', { tracks: [A], index: 0 });
    await app.until((s) => s.player && s.player.track && s.player.track.id === A && s.player.favorite === true, 20000, 'A playing, a favourite');
    let a = await app.request('favorite', { kind: 'track', itemId: A, on: false });
    assert.deepStrictEqual([a.ok, a.favorite], [true, false], JSON.stringify(a));
    await app.until((s) => s.player && s.player.favorite === false, 5000, 'the heart off');
    assert((await fav()).indexOf(A) < 0, 'gone from the favourites, asked from TIDAL again');
    a = await app.request('favorite', { kind: 'track', itemId: A, on: true });
    assert.deepStrictEqual([a.ok, a.favorite], [true, true], JSON.stringify(a));
    await app.until((s) => s.player && s.player.favorite === true, 5000, 'the heart on');
    assert.strictEqual((await fav())[0], A, 'first again: newest first');
    assert.deepStrictEqual(writes().map((e) => [e.method, e.path.replace(/users\/\d+/, 'users/<uid>'), e.form ? e.form.trackIds : null]),
        [['DELETE', '/api/v1/users/<uid>/favorites/tracks/' + A, null], ['POST', '/api/v1/users/<uid>/favorites/tracks', String(A)]]);
    // TIDAL refusing the write (the device login may not be allowed to: checked in the car)
    X.fake.fault({ method: 'POST', path: /\/favorites\/tracks$/, status: 403, body: { status: 403, subStatus: 1001, userMessage: 'Not allowed' } });
    const r = await app.request('favorite', { kind: 'track', itemId: F, on: true });
    assert.deepStrictEqual([r.ok, r.error], [false, 'not-available'], JSON.stringify(r));
    assert(X.fake.data.favoriteTracks.indexOf(F) < 0, 'nothing changed at TIDAL');
    await app.request('stop');
    await app.until((s) => s.player && s.player.state === 'idle', 10000, 'stopped');
}, { timeout: 60000 });

test('18. lyrics (F5): the real service asks TIDAL (through client.js) for tracks/<id>/lyrics once; the LRC as timed lines, the plain words, the provider; again from its cache; a 404 is no lyrics', async () => {
    const app = X.app, FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'tidal', 'lyrics.json'), 'utf8'));
    X.fake.lyrics[A] = FIX.timed;
    const kf = X.fake.log.length;
    const gets = (id) => X.fake.log.slice(kf).filter((e) => e.path === '/api/v1/tracks/' + id + '/lyrics').length;
    const a = await app.request('lyrics', { trackId: A });
    assert.strictEqual(a.ok, true, JSON.stringify(a));
    assert.deepStrictEqual(a.lines.slice(0, 2), [{ ms: 23730, text: 'We drive along the open road' }, { ms: 26100, text: 'the city lights behind us now' }]);
    assert.deepStrictEqual(a.lines[a.lines.length - 1], { ms: 318200, text: '' }, 'the end marker');
    assert.deepStrictEqual([a.plain, a.provider], [FIX.timed.lyrics, 'MUSIXMATCH']);
    assert.deepStrictEqual(require('./fakes/protocol').validateAnswer('lyrics', a), []);
    assert.strictEqual(gets(A), 1);
    await app.request('lyrics', { trackId: A });
    assert.strictEqual(gets(A), 1, 'the second time from the service\'s cache');
    const none = await app.request('lyrics', { trackId: E });
    assert.deepStrictEqual([none.ok, none.lines, none.plain], [true, null, null], 'TIDAL\'s 404: no lyrics, not an error');
    assert.strictEqual(gets(E), 1);
}, { timeout: 30000 });

test('9. log out removes the session file; the app is back on the login screen', async () => {
    const app = X.app;
    assert(fs.existsSync(X.sessionFile));
    const a = await app.request('logout');
    assert.strictEqual(a.ok, true);
    assert(!fs.existsSync(X.sessionFile), 'session.json removed');
    assert(!fs.existsSync(path.join(X.stateDir, 'covers')), 'the cover cache removed');
    await app.until((s) => s.screen === 'LOGIN', 10000, 'the login screen');
    const b = await app.request('favorites', { kind: 'tracks', offset: 0, limit: 50 });
    assert.strictEqual(b.error, 'not-logged-in');
}, { timeout: 30000 });

test('the end: the service ends, its children with it; no process left', async () => {
    // a reference still playing (the long one, when the scenario that waits for it did not run): not waited for
    X.refPlayers.forEach((p) => { try { p.kill('SIGKILL'); } catch (e) { /* gone */ } });
    if (X.app) X.app.close();
    if (X.svc && X.svc.connected) {
        await call('stop').catch(() => null);
        X.svc.disconnect();
    }
    if (X.exited) await Promise.race([X.exited, sleep(10000)]);
    const pids = X.children.map((c) => c.pid).concat(X.svc ? [X.svc.pid] : []);
    try {
        await waitFor(() => pids.every((p) => !alive(p)), 10000, 'every process of the service to end');
    } finally {
        pids.forEach((p) => { try { process.kill(p, 'SIGKILL'); } catch (e) { /* gone */ } });
        if (X.fake) await X.fake.close();
        if (X.dir && !process.env.E2E_KEEP) cp.spawnSync('rm', ['-rf', X.dir]);
        try { fs.unlinkSync(FRAME_FILE); } catch (e) { /* none */ }
    }
}, { timeout: 30000 });

process.on('exit', () => { if (X.svc) { try { X.svc.kill('SIGKILL'); } catch (e) { /* gone */ } } });
run();

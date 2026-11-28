'use strict';
/**
 * V2 (phase 4), the video's picture drawn by the REAL renderer. The question before any code: does mgu-render cut an
 * op 19 whose rect is larger than its surface (negative x or y, wider or higher than the screen)? If it does, "Fill"
 * and "Zoom" are only another rect from the app; if not, the video player would have to cut the frames it writes.
 *
 * A frame file as a player writes it (mgu-render's PROTOCOL.md, "Video": MGVF, I420, here 1280 x 720 in 6 x 6 grey
 * blocks, each its own grey, full range, so every screen pixel says which part of the picture it shows) is put at
 * /dev/shm/mgu-video-cmocan-tidal, and mgu-render replays (`--replay`, Mesa's llvmpipe):
 *   1. a stream of the kit's renderer client alone with op 19 at rects larger than the 1920 x 720 surface;
 *   2. the app's own stream (the app on the kit's display as in the car, tests/lib/kit_display.js, a video playing at
 *      the fake service), once its controls are hidden, in Best fit, Fill and Zoom.
 * In the drawn picture each block of the source must be where the rect puts it, the surface's edge cutting the rest,
 * and nothing else on the screen (no header, no bar).
 *
 * Needs MGU_RENDER=<the binary> (`make test-render`); without it (in `make test`) the test skips. MGU_RENDER_OUT=<dir>:
 * the pictures are kept there as PNG (video-fit.png, video-fill.png, video-zoom.png, video-fill-controls.png).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { test, run } = require('./lib/t');

const RENDER = process.env.MGU_RENDER;
const FILE = '/dev/shm/mgu-video-cmocan-tidal';
const SW = 1280, SH = 720, COLS = 6, ROWS = 6;
const SCREEN = { x: 0, y: 0, w: 1920, h: 720 };
const grey = (c, j) => 20 + 6 * (j * COLS + c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn()) return; await sleep(20); }
    throw new Error('waited in vain for ' + what);
}

/** a player's frame file: MGVF version 1, one slot, I420, full range, w x h in COLS x ROWS grey blocks */
function writeFrameFile(file, w, h) {
    const head = Buffer.alloc(64);
    [0x4656474d, 1, w, h, 1, 0, 1, 0, 1, 0].forEach((v, i) => head.writeUInt32LE(v, i * 4));
    const y = Buffer.alloc(w * h), uv = Buffer.alloc(w * h / 2, 128);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) y[j * w + i] = grey(Math.floor(i * COLS / w), Math.floor(j * ROWS / h));
    fs.writeFileSync(file, Buffer.concat([head, y, uv]));
}
function readPam(file) {
    const b = fs.readFileSync(file), end = b.indexOf('ENDHDR\n');
    assert.ok(end > 0, 'a PAM picture');
    const head = b.slice(0, end).toString('latin1');
    const w = Number(/WIDTH (\d+)/.exec(head)[1]), h = Number(/HEIGHT (\d+)/.exec(head)[1]);
    const d = b.slice(end + 7);
    assert.strictEqual(d.length, w * h * 4, 'RGBA, ' + w + ' x ' + h);
    return { w: w, h: h, d: d, at: (x, y) => { const i = (Math.floor(y) * w + Math.floor(x)) * 4; return [d[i], d[i + 1], d[i + 2]]; } };
}
function replay(stream, name) {
    const tmp = path.dirname(stream), pam = path.join(tmp, name + '.pam');
    const r = childProcess.spawnSync(RENDER, ['--replay', stream, '--out', pam, '--uid', String(process.getuid())], {
        encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, { LIBGL_ALWAYS_SOFTWARE: '1', EGL_PLATFORM: 'surfaceless' }),
    });
    const rlog = String(r.stdout) + String(r.stderr);
    assert.strictEqual(r.status, 0, 'mgu-render --replay ended with ' + r.status + (r.error ? ' ' + r.error : '') + '\n' + rlog);
    assert.ok(/native dialect/.test(rlog), 'the renderer read the stream as mgu-render/1:\n' + rlog);
    assert.ok(!/bad message|at most|already|video \d+:|not shown/.test(rlog), 'nothing refused:\n' + rlog);
    const pic = readPam(pam);
    if (process.env.MGU_RENDER_OUT) {
        const { Canvas } = require('../kit/runtime/canvas');
        const cv = new Canvas(pic.w, pic.h);
        for (let i = 0; i < pic.d.length; i += 4) { cv.d[i] = pic.d[i]; cv.d[i + 1] = pic.d[i + 1]; cv.d[i + 2] = pic.d[i + 2]; cv.d[i + 3] = 255; }
        fs.writeFileSync(path.join(process.env.MGU_RENDER_OUT, name + '.png'), cv.png());
    }
    return pic;
}
/**
 * The drawn picture against the source put at rect r (screen px): every 20 px of the screen, away from a block's
 * edge, has the grey of the source's block there; outside r it is black. Returns { inside, outside, blocks: the
 * blocks seen, as 'col,row' }. area: only the points in that part of the screen.
 */
function check(pic, r, what, area) {
    const seen = {};
    let inside = 0, outside = 0, bad = 0, first = null;
    const bw = r.w / COLS, bh = r.h / ROWS;
    for (let y = 10; y < pic.h; y += 20) {
        for (let x = 10; x < pic.w; x += 20) {
            if (area && (x < area.x || y < area.y || x >= area.x + area.w || y >= area.y + area.h)) continue;
            const got = pic.at(x, y);
            const u = (x + 0.5 - r.x) / bw, v = (y + 0.5 - r.y) / bh;
            if (u < 0 || v < 0 || u >= COLS || v >= ROWS) {
                // (4 px from the rect's edge: its anti-aliased rim)
                if (x < r.x - 4 || x > r.x + r.w + 4 || y < r.y - 4 || y > r.y + r.h + 4) { outside++; if (Math.max(got[0], got[1], got[2]) > 3) { bad++; first = first || 'at ' + x + ',' + y + ' outside the picture: ' + got; } }
                continue;
            }
            const c = Math.floor(u), j = Math.floor(v);
            // away from the block's edges (the texture is filtered across them)
            if (Math.min(u - c, c + 1 - u) * bw < 6 || Math.min(v - j, j + 1 - v) * bh < 6) continue;
            inside++;
            seen[c + ',' + j] = true;
            const want = grey(c, j);
            if (Math.abs(got[0] - want) > 3 || Math.abs(got[1] - want) > 3 || Math.abs(got[2] - want) > 3) { bad++; first = first || 'at ' + x + ',' + y + ': block ' + c + ',' + j + ' is grey ' + want + ', the screen has ' + got; }
        }
    }
    assert.strictEqual(bad, 0, what + ': ' + bad + ' of ' + (inside + outside) + ' points are wrong; ' + first);
    return { inside: inside, outside: outside, blocks: Object.keys(seen) };
}
const rowsOf = (blocks) => blocks.map((b) => Number(b.split(',')[1])).filter((v, i, a) => a.indexOf(v) === i).sort();
const colsOf = (blocks) => blocks.map((b) => Number(b.split(',')[0])).filter((v, i, a) => a.indexOf(v) === i).sort();

if (!RENDER) {
    test('the real renderer cuts an oversized video rect: SKIPPED, no MGU_RENDER (run `make test-render`)', () => {});
} else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-render-video-'));
    writeFrameFile(FILE, SW, SH);

    /** the kit's renderer client alone: one frame, black, op 19 at r */
    async function clientStream(name, r) {
        const { RenderClient } = require('../kit/runtime/renderd');
        const renderd = require('../kit/runtime/renderd');
        const rec = require('../kit/runtime/record');
        const stream = path.join(tmp, name + '.bin');
        const gpu = new RenderClient('cmocan_tidal', { info() {}, warn() {}, error() {} }, { file: stream, native: true });
        gpu.connect();
        await waitFor(() => gpu.ready, 2000, 'the file sink');
        gpu.place({ x: 0, y: 0, w: 1920, h: 720, scale: 1, ox: 0, oy: 0 });
        gpu.show(true);
        renderd.setVideo(1, FILE);
        const f = new rec.Recorder(1920, 720);
        f.clear('#000000');
        renderd.videoOp(f, 1, r.x, r.y, r.w, r.h);
        assert.ok(gpu.frame(f), 'the frame is written');
        gpu.close();
        renderd.setVideo(1, null);
        return stream;
    }

    test('mgu-render, op 19 inside the surface (1280 x 720 at 320, 0): the whole picture, all 36 blocks, black beside it', async () => {
        const r = { x: 320, y: 0, w: 1280, h: 720 };
        const got = check(replay(await clientStream('probe-fit', r), 'probe-fit'), r, 'inside');
        assert.strictEqual(got.blocks.length, 36);
        assert.ok(got.outside > 100, 'the bars are there: ' + got.outside);
    }, { timeout: 180000 });

    test('mgu-render, op 19 HIGHER than the surface with a negative y (1920 x 1080 at 0, -180): the surface\'s edge cuts it, the picture\'s middle two thirds fill the screen undistorted (rows 1 to 4 of 6)', async () => {
        const r = { x: 0, y: -180, w: 1920, h: 1080 };
        const got = check(replay(await clientStream('probe-fill', r), 'probe-fill'), r, 'higher than the surface');
        assert.deepStrictEqual(rowsOf(got.blocks), [1, 2, 3, 4], 'the top and the bottom sixth are cut');
        assert.deepStrictEqual(colsOf(got.blocks), [0, 1, 2, 3, 4, 5], 'the whole width');
        assert.strictEqual(got.outside, 0, 'the screen is filled');
    }, { timeout: 180000 });

    test('mgu-render, op 19 WIDER and higher than the surface with a negative x and y (3200 x 1800 at -640, -540): cut on all four sides', async () => {
        const r = { x: -640, y: -540, w: 3200, h: 1800 };
        const got = check(replay(await clientStream('probe-wide', r), 'probe-wide'), r, 'wider than the surface');
        assert.deepStrictEqual(rowsOf(got.blocks), [1, 2, 3, 4]);
        assert.deepStrictEqual(colsOf(got.blocks), [1, 2, 3, 4]);
        assert.strictEqual(got.outside, 0);
    }, { timeout: 180000 });

    /* ---- the app's own stream ---- */
    const V = require('../apps/cmocan_tidal/video');
    const G = require('./lib/staged_gpu');
    const { kitApp } = require('./lib/kit_display');
    const { createFakeService, defaultState, VIDEO } = require('./fakes/fake_service');

    /** the app in the car's layout, a 1280 x 720 video playing, "videoScale" as given, 4 s gone (or, with `controls`,
     *  just opened: header, bar and overlay still there): its stream, drawn */
    async function appPicture(mode, controls) {
        const sock = path.join(tmp, 'service-' + mode + '.sock');
        const st = Object.assign(defaultState(), { login: 'logged-in' });
        st.player = { state: 'playing', track: VIDEO, position: 30, duration: 175, queueIndex: 0, queueLength: 1, quality: 'HIGH', error: null, skipped: [], video: { file: FILE, width: SW, height: SH } };
        const svc = await createFakeService({ socketPath: sock, state: st });
        let t = 3000000;
        const h = await kitApp({ socketPath: sock, video: true, settings: { videoScale: mode }, kit: { now: () => t } });
        try {
            await waitFor(() => h.app.state().player && h.app.state().player.video, 3000, 'the video');
            h.app.act({ type: 'open-now-playing' });
            await h.frame();
            if (!controls) { t += 4100; await h.frame(); }
            assert.deepStrictEqual(h.logs.filter((l) => /^error|^warn (draw|display)/.test(l)), []);
        } finally { h.close(); await svc.close(); }
        const name = mode + (controls ? '-controls' : '');
        const stream = path.join(tmp, 'app-' + name + '.bin');
        fs.writeFileSync(stream, fs.readFileSync(h.stream));
        const frames = G.messages(fs.readFileSync(stream)).filter((m) => m.type === 7);
        assert.strictEqual(G.videoOps(frames[frames.length - 1].p).length, 1, 'the last frame draws the video');
        return replay(stream, 'video-' + name);
    }

    test('the app\'s stream, Best fit, controls hidden: mgu-render shows the whole 16:9 picture 1280 x 720 in the middle of the 1920 x 720 screen, black bars, nothing else', async () => {
        const got = check(await appPicture('fit'), V.rect(SW, SH, SCREEN, 'fit'), 'Best fit');
        assert.strictEqual(got.blocks.length, 36, 'all of the picture');
        assert.ok(got.outside > 100);
    }, { timeout: 180000 });

    test('the app\'s stream, Fill, controls hidden: mgu-render shows the picture over the whole 1920 x 720 screen, its top and bottom sixth cut (a third of its height), no header, no bar', async () => {
        const got = check(await appPicture('fill'), V.rect(SW, SH, SCREEN, 'fill'), 'Fill');
        assert.deepStrictEqual(rowsOf(got.blocks), [1, 2, 3, 4]);
        assert.deepStrictEqual(colsOf(got.blocks), [0, 1, 2, 3, 4, 5]);
        assert.strictEqual(got.outside, 0, 'no bar anywhere');
    }, { timeout: 180000 });

    test('the app\'s stream, Zoom, controls hidden: mgu-render shows it 1600 x 900 (half way), cut top and bottom, narrower bars left and right', async () => {
        const r = V.rect(SW, SH, SCREEN, 'zoom');
        const got = check(await appPicture('zoom'), r, 'Zoom');
        assert.deepStrictEqual([r.x, r.y, r.w, r.h], [160, -90, 1600, 900]);
        assert.deepStrictEqual(rowsOf(got.blocks), [0, 1, 2, 3, 4, 5], 'a part of every row, the first and the last cut short');
        assert.ok(got.outside > 50, 'bars of 160 px: ' + got.outside);
    }, { timeout: 180000 });

    test('the app\'s stream, Fill, controls shown: the kit\'s header and bar and the overlay are over the picture, and between them the picture is exactly where it is without them (it does not jump)', async () => {
        const pic = await appPicture('fill', true);
        const got = check(pic, V.rect(SW, SH, SCREEN, 'fill'), 'Fill under the controls', { x: 100, y: 140, w: 1700, h: 280 });
        assert.ok(got.inside > 200, 'the picture between header and overlay: ' + got.inside + ' points');
        // the header's strip at the top left is the kit's (black, its tabs), not the picture's row 1 (grey 56 and up)
        const head = pic.at(100, 6);
        assert.ok(Math.max(head[0], head[1], head[2]) < 40, 'the header is over the picture: ' + head);
    }, { timeout: 180000 });
}

run();

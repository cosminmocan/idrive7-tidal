'use strict';
/**
 * desktop_media.js - sound, a video and covers for `make desktop`'s fake TIDAL, so the real players have something to
 * play. Made once with this computer's ffmpeg into build/desktop/media (nothing recorded: tones, FFmpeg's test
 * picture, colours). Without ffmpeg there are none, and the fake TIDAL's tracks play on the silent player.
 *
 *   make(dir, { log }) -> { tones: [Buffer], toneSeconds, video: [{ width, height, bandwidth, segments }], covers: [Buffer] } or null
 *   give(fake, media)  puts them behind the fake TIDAL's catalogue
 */
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const SECONDS = 60, VIDEO_SECONDS = 20, SEGMENT = 2;
const CHORDS = [[220, 277, 330], [247, 311, 370], [262, 330, 392], [196, 247, 294]];
const COLOURS = [['0x23395b', '0x8ea8c3'], ['0x5b2333', '0xf7a072'], ['0x1b4332', '0x95d5b2'], ['0x3c096c', '0xe0aaff']];
const SIZES = [[640, 360, 900000], [1280, 720, 2500000]];

function make(dir, o) {
    const log = (o && o.log) || (() => {});
    const ff = (args) => {
        const r = cp.spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'].concat(args), { encoding: 'utf8' });
        if (r.error || r.status !== 0) throw new Error(r.error ? 'no ffmpeg' : 'ffmpeg: ' + r.stderr.trim().split('\n').pop());
    };
    const file = (name) => path.join(dir, name);
    const done = file('done-1');                 // (its number changes when what is made here does)
    try {
        if (!fs.existsSync(done)) {
            if (cp.spawnSync('ffmpeg', ['-version']).error) return null;
            log('making the fake TIDAL\'s sound and video with ffmpeg (once)');
            fs.rmSync(dir, { recursive: true, force: true });
            fs.mkdirSync(dir, { recursive: true });
            CHORDS.forEach((c, i) => ff(['-f', 'lavfi', '-i', 'aevalsrc=\'' + c.map((f) => '0.12*sin(2*PI*' + f + '*t)').join('+') +
                '\':s=44100:d=' + SECONDS, '-af', 'tremolo=f=0.5:d=0.6', '-ac', '2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', file('tone' + i + '.m4a')]));
            COLOURS.forEach((c, i) => ff(['-f', 'lavfi', '-i', 'gradients=s=320x320:c0=' + c[0] + ':c1=' + c[1] + ':x0=0:y0=0:x1=320:y1=320:nb_colors=2:d=1',
                '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '4', file('cover' + i + '.jpg')]));
            SIZES.forEach((s) => ff(['-f', 'lavfi', '-i', 'testsrc2=size=' + s[0] + 'x' + s[1] + ':rate=25:duration=' + VIDEO_SECONDS,
                '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100:duration=' + VIDEO_SECONDS, '-map', '0:v', '-map', '1:a',
                '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'veryfast', '-g', '25', '-keyint_min', '25', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
                '-ac', '2', '-c:a', 'aac', '-b:a', '128k', '-f', 'hls', '-hls_time', String(SEGMENT), '-hls_list_size', '0', '-hls_playlist_type', 'vod',
                '-hls_segment_filename', file('v' + s[1] + '-%d.ts'), file('v' + s[1] + '.m3u8')]));
            fs.writeFileSync(done, '');
        }
        const bytes = (name) => fs.readFileSync(file(name));
        return {
            tones: CHORDS.map((c, i) => bytes('tone' + i + '.m4a')), toneSeconds: SECONDS, videoSeconds: VIDEO_SECONDS,
            covers: COLOURS.map((c, i) => bytes('cover' + i + '.jpg')),
            video: SIZES.map((s) => ({ width: s[0], height: s[1], bandwidth: s[2],
                segments: String(bytes('v' + s[1] + '.m3u8')).split('\n').filter((l) => /^#EXTINF/.test(l))
                    .map((l, i) => ({ duration: Number(/:([\d.]+)/.exec(l)[1]), data: bytes('v' + s[1] + '-' + i + '.ts') })) })),
        };
    } catch (e) { log('no sound for the fake TIDAL: ' + e.message); return null; }
}

/** the catalogue's tracks and videos play these, and are as long as them */
function give(fake, m) {
    const d = fake.data;
    d.tracks.forEach((t, i) => { if (t && t.id) { t.duration = m.toneSeconds; fake.files[t.id + '.m4a'] = m.tones[i % m.tones.length]; } });
    d.videos.forEach((v) => {
        if (!v || !v.id) return;
        v.duration = m.videoSeconds;
        fake.addVideoHls(v.id, { host: 'manifest.desktop.test', variants: m.video.map((x) => Object.assign({ host: 'cdn' + x.height + '.desktop.test' }, x)) });
    });
    const ids = d.albums.map((a) => a && a.cover).concat(d.playlists.map((p) => p && p.squareImage), d.tracks.map((t) => t && t.album && t.album.cover));
    ids.filter((id, i) => id && ids.indexOf(id) === i).forEach((id, i) => { fake.covers[id] = m.covers[i % m.covers.length]; });
}

/** the frequencies (Hz) a track of the catalogue sounds with */
function chordOf(fake, id) { return CHORDS[fake.data.tracks.findIndex((t) => t && t.id === id) % CHORDS.length]; }

module.exports = { make: make, give: give, chordOf: chordOf };

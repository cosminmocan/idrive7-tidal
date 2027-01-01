'use strict';
/**
 * slow_alsa.js - plays a file through native/common/test/slow_alsa.c, the sound device that gets stuck as the car's did.
 *   slow(start, dir, bin, file)(state, env, during) -> Promise of the player's end, with: h, opens, frames (played in all), state
 *   (the device's afterwards), noticed (s from the first sound to the close), empty (s from the second open to its first sound)
 * Node 8 syntax.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let n = 0;
module.exports.slow = (start, dir, bin, file) => (state, env, during) => {
    const lib = path.join(path.dirname(bin), 'slow-alsa');
    assert(fs.existsSync(path.join(lib, 'libasound.so.2')), 'the stuck device is not built: ' + lib);
    const st = path.join(dir, 'slow-state' + n), log = path.join(dir, 'slow-log' + n++);
    fs.writeFileSync(st, state); fs.chmodSync(st, 0o666);
    const h = start({ env: Object.assign({ MGU_AUDIO: 'alsa:car', LD_LIBRARY_PATH: lib, SLOW_ALSA_STATE: st, SLOW_ALSA_LOG: log }, env) });
    h.feed(file());
    if (during) during(h);
    return h.done.then((r) => {
        const l = fs.readFileSync(log, 'utf8').trim().split('\n').map((x) => x.split(' '));
        const at = (what, i) => { const x = l.filter((y) => y[1] === what)[i]; return x ? Number(x[0]) : NaN; };
        return Object.assign(r, { h: h, state: fs.readFileSync(st, 'utf8'), opens: l.filter((x) => x[1] === 'open').length,
            frames: l.filter((x) => x[1] === 'close').reduce((s, x) => s + Number(x[2]), 0), noticed: at('close', 0) - at('write', 0), empty: at('write', 1) - at('open', 1) });
    });
};

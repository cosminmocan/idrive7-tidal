'use strict';
/**
 * cleanup.js - what the service can leave behind, removed. Adapted from aurelm-tvhplayer's cleanup.js (aurelmarius,
 * GPL-3.0-or-later); ours has no firewall rule.
 *
 *   node cleanup.js   the service's ExecStopPost (also after a crash or a kill): half-written state files (*.tmp), and the
 *                     frame file a video player left (/dev/shm/mgu-video-cmocan-tidal, made by tidal-video,
 *                     docs/PROTOCOL.md section 2: memory, and no video plays once the service has ended).
 *
 * The control socket is never touched: it is the socket unit's, which goes on listening, and systemd makes the file again
 * only when that unit starts. An uninstall stops the unit, and its RemoveOnStop removes the file. So there is no
 * "deactivate" in component.json: the deploy tool runs that on an undo and when another source replaces the tool too.
 *
 * The service writes nothing else outside /var/opt/cmocan-tidal (rule R6); that folder, the units, the sockets.target
 * link, the recmgr name and the uplink's uids.d entry are the deploy tool's to remove. Running it twice is the same as
 * once. It never fails. Paths: CMOCAN_STATE, CMOCAN_FRAME (tests).
 * Node 8.9.4.
 */
const fs = require('fs');
const path = require('path');

const STATE = process.env.CMOCAN_STATE || '/var/opt/cmocan-tidal/state';
const FRAME = process.env.CMOCAN_FRAME || '/dev/shm/mgu-video-cmocan-tidal';

function say(s) { console.log('cmocan-tidal cleanup: ' + s); }

try {
    let names = [];
    try { names = fs.readdirSync(STATE); } catch (e) { /* no state folder */ }
    names.filter((n) => /\.tmp$/.test(n)).forEach((n) => {
        try { fs.unlinkSync(path.join(STATE, n)); say('removed ' + n); } catch (e) { /* gone */ }
    });
} catch (e) { say(e && e.message); }

try {
    if (fs.lstatSync(FRAME).isFile()) { fs.unlinkSync(FRAME); say('removed ' + FRAME); }
} catch (e) { /* none */ }

process.exit(0);

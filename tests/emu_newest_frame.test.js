'use strict';
/**
 * emu_newest_frame.test.js - kit/emu/web/emu-app.js, newestFrame(): of what the app sent since the last repaint only the
 * newest FRAME is drawn, and every other message (atlas, ramp, layer...) stays, whole and in its order. The function is
 * taken out of the page's own source: the page needs a browser, this does not.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');

const source = fs.readFileSync(path.join(__dirname, '..', 'kit', 'emu', 'web', 'emu-app.js'), 'utf8');
const found = /^function newestFrame\([\s\S]*?^}$/m.exec(source);
assert(found, 'newestFrame is in emu-app.js');
const newestFrame = new Function(found[0] + '\nreturn newestFrame;')();

const FRAME = 7;
/** one message: u32 type, u32 length, the body */
function msg(type, body) {
    const b = Buffer.alloc(8 + body.length);
    b.writeUInt32LE(type, 0); b.writeUInt32LE(body.length, 4); b.write(body, 8, 'latin1');
    return b;
}
const read = (u8) => { const b = Buffer.from(u8), out = []; for (let o = 0; o < b.length;) { const n = b.readUInt32LE(o + 4); out.push([b.readUInt32LE(o), b.toString('latin1', o + 8, o + 8 + n)]); o += 8 + n; } return out; };

test('older frames go, everything else stays in its order, before and after the frame that is kept', () => {
    const got = newestFrame([
        msg(1, 'atlas'),
        Buffer.concat([msg(FRAME, 'old'), msg(2, 'ramp'), msg(3, '')]),
        msg(FRAME, 'older too'),
        Buffer.concat([msg(4, 'layer'), msg(FRAME, 'newest'), msg(5, 'after')]),
    ]);
    assert.deepStrictEqual(read(got), [[1, 'atlas'], [2, 'ramp'], [3, ''], [4, 'layer'], [FRAME, 'newest'], [5, 'after']]);
});

test('no frame, one frame, nothing at all', () => {
    assert.deepStrictEqual(read(newestFrame([msg(1, 'a'), msg(1, 'b')])), [[1, 'a'], [1, 'b']]);
    assert.deepStrictEqual(read(newestFrame([msg(FRAME, 'f')])), [[FRAME, 'f']]);
    assert.strictEqual(newestFrame([]).length, 0);
});

run();

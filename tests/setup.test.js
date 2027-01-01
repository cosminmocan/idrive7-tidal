'use strict';
/**
 * setup.test.js - the tools on a developer's computer (mise.toml, mise.lock; docs/SETUP.md) are the ones the project uses
 * elsewhere, and each is locked with a checksum for every kind of computer.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const part = read('mise.toml').split(/^\[tools\]$/m)[1].split(/^\[/m)[0];
const TOOLS = {};
part.split('\n').forEach((l) => { const m = /^(\w+) = "([^"]+)"/.exec(l); if (m) TOOLS[m[1]] = m[2]; });

test('kingfisher is the version GitHub\'s run checks the packages with, and Node the one of the Docker images', () => {
    const ci = /kingfisher\/releases\/download\/v([\d.]+)\//.exec(read('.github/workflows/test.yml'));
    const sum = /echo "([0-9a-f]{64}) {2}kf\.tgz"/.exec(read('.github/workflows/test.yml'));
    assert.strictEqual(TOOLS.kingfisher, ci[1]);
    assert.ok(read('mise.lock').indexOf('sha256:' + sum[1]) > 0, 'the same file, by its checksum');
    assert.strictEqual(TOOLS.node, /node:(\d+)-slim/.exec(read('tools/lint.sh'))[1]);
});

test('every tool is in mise.lock, at the version asked for, with a checksum for Linux and macOS on both processors', () => {
    assert.deepStrictEqual(Object.keys(TOOLS).sort(), ['gh', 'kingfisher', 'node', 'python', 'uv']);
    const lock = read('mise.lock');
    Object.keys(TOOLS).forEach((t) => {
        const own = lock.split('[[tools.' + t + ']]')[1];
        assert.ok(own, t + ' is locked');
        const mine = own.split('[[tools.')[0], v = /^version = "([^"]+)"/m.exec(mine)[1];
        assert.ok((v + '.').indexOf(TOOLS[t] + '.') === 0, t + ' ' + TOOLS[t] + ', locked ' + v);
        ['linux-x64', 'linux-arm64', 'macos-x64', 'macos-arm64'].forEach((p) => {
            const at = mine.split('."platforms.' + p + '"]')[1];
            assert.ok(at && /^\s*checksum = "sha256:[0-9a-f]{64}"/.test(at), t + ' for ' + p);
        });
    });
});

run();

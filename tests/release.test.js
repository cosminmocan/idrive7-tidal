'use strict';
/**
 * tools/release.js: the automatic patch bump (owner's decision 2026-11-27: "bump patch automatically"), one version for
 * the service and the app (owner's decision 2026-12-31). Builds are byte-identical (make dist twice gives the same
 * archives), so a changed package means a changed component; when either changed, both go up. Node 8.9.4 syntax.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run } = require('./lib/t');
const R = require('../tools/release');

const cat = (comps) => ({ schema: 2, components: comps.map((c) => ({ id: c[0], kind: c[0] === 'cmocan-tidal' ? 'tool' : 'app', version: c[1], artifact: { name: c[0] + '@' + c[1] + '.tgz', size: 1, sha256: c[2], url: 'x' } })) });

test('check: only the packages built from this commit, whole, at these versions', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmocan-release-check-'));
    const v = { tool: '0.1.1', app: '0.1.1' }, put = (f, s) => fs.writeFileSync(path.join(dir, f), s);
    const sha = (s) => require('crypto').createHash('sha256').update(s).digest('hex');
    put('commit', 'abc\n'); put('cmocan-tidal@0.1.1.tgz', 'tool'); put('cmocan_tidal@0.1.1.tgz', 'app');
    const c = cat([['cmocan-tidal', '0.1.1', sha('tool')], ['cmocan_tidal', '0.1.1', sha('app')]]);
    put('catalog.json', JSON.stringify(c));
    R.check(dir, 'abc', v);
    assert.throws(() => R.check(dir, 'abd', v), /built from abc, not from abd/);
    assert.throws(() => R.check(dir, 'abc', { tool: '0.1.2', app: '0.1.1' }), /cmocan-tidal 0\.1\.1 was built, but this checkout says 0\.1\.2/);
    put('cmocan_tidal@0.1.1.tgz', 'other');
    assert.throws(() => R.check(dir, 'abc', v), /is not the file its catalog names/);
    put('cmocan_tidal@0.1.1.tgz', 'app'); c.components.pop(); put('catalog.json', JSON.stringify(c));
    assert.throws(() => R.check(dir, 'abc', v), /the catalog lists cmocan-tidal$/);
    fs.readdirSync(dir).forEach((f) => fs.unlinkSync(path.join(dir, f))); fs.rmdirSync(dir);
});

test('nothing published yet: nothing is bumped (the first release keeps its versions)', () => {
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.1.0', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']]), null), []);
});

test('same version, same bytes: unchanged, not bumped', () => {
    const c = cat([['cmocan-tidal', '0.1.0', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']]);
    assert.deepStrictEqual(R.plan(c, c), []);
});

test('either package changed: both get the same next patch', () => {
    const pub = cat([['cmocan-tidal', '0.1.0', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']]);
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.1.0', 'XX'], ['cmocan_tidal', '0.1.0', 'bb']]), pub),
        [{ id: 'cmocan-tidal', from: '0.1.0', to: '0.1.1' }, { id: 'cmocan_tidal', from: '0.1.0', to: '0.1.1' }]);
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.1.0', 'aa'], ['cmocan_tidal', '0.1.0', 'YY']]), pub).map((b) => b.to), ['0.1.1', '0.1.1'], 'the app alone');
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.1.9', 'XX'], ['cmocan_tidal', '0.1.0', 'YY']]), cat([['cmocan-tidal', '0.1.9', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']])),
        [{ id: 'cmocan-tidal', from: '0.1.9', to: '0.1.10' }, { id: 'cmocan_tidal', from: '0.1.0', to: '0.1.10' }], 'different before: the next one above both');
});

test('once both were raised and built again, the plan is empty: the release settles', () => {
    const pub = cat([['cmocan-tidal', '0.1.9', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']]);
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.1.10', 'cc'], ['cmocan_tidal', '0.1.10', 'dd']]), pub), []);
});

test('a version raised by hand is kept, and the other one follows it, also when that one changed or is new', () => {
    const pub = cat([['cmocan-tidal', '0.1.0', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']]);
    const follows = [{ id: 'cmocan_tidal', from: '0.1.0', to: '0.2.0' }];
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.2.0', 'XX'], ['cmocan_tidal', '0.1.0', 'bb']]), pub), follows);
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.2.0', 'XX'], ['cmocan_tidal', '0.1.0', 'YY']]), pub), follows);
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.2.0', 'XX'], ['cmocan_tidal', '0.1.0', 'bb']]), cat([['cmocan-tidal', '0.1.0', 'aa']])), follows);
    // raised, but not above what the other one has published: that number is taken
    assert.deepStrictEqual(R.plan(cat([['cmocan-tidal', '0.1.5', 'XX'], ['cmocan_tidal', '0.1.7', 'YY']]), cat([['cmocan-tidal', '0.1.4', 'aa'], ['cmocan_tidal', '0.1.7', 'bb']])).map((b) => b.to), ['0.1.8', '0.1.8']);
});

test('a version lower than the published one is refused (the car would never take it)', () => {
    assert.throws(() => R.plan(cat([['cmocan-tidal', '0.1.0', 'aa']]), cat([['cmocan-tidal', '0.1.3', 'aa']])), /lower than the published 0\.1\.3/);
});

test('versions compare as numbers, not text', () => {
    assert.ok(R.compare('0.1.10', '0.1.9') > 0);
    assert.ok(R.compare('1.0.0', '0.9.99') > 0);
    assert.strictEqual(R.compare('0.1.0', '0.1.0'), 0);
    assert.throws(() => R.compare('0.1', '0.1.0'), /x\.y\.z/);
});

test('unchanged() is false when only a catalog field changed (a new requirement), though no package did', () => {
    const pub = cat([['cmocan-tidal', '0.1.1', 'aa'], ['cmocan_tidal', '0.1.0', 'bb']]);
    const same = JSON.parse(JSON.stringify(pub));
    same.components[0].artifact.url = 'https://api.github.com/other-address';   // the address differs by design
    assert.strictEqual(R.unchanged(same, pub), true);
    const req = JSON.parse(JSON.stringify(pub));
    req.components[1].requires = { 'mgu-deploy': '0.7.0' };
    assert.strictEqual(R.unchanged(req, pub), false, 'a new requirement must be published');
    assert.deepStrictEqual(R.plan(req, pub), [], 'without a version bump: the package is the same');
    assert.strictEqual(R.unchanged(pub, null), false, 'nothing published yet');
});

function tree() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
    fs.mkdirSync(path.join(d, 'native')); fs.mkdirSync(path.join(d, 'native', 'cmocan-tidal'));
    fs.mkdirSync(path.join(d, 'apps')); fs.mkdirSync(path.join(d, 'apps', 'cmocan_tidal'));
    fs.writeFileSync(path.join(d, 'native/cmocan-tidal/component.json'), '{\n  "id": "cmocan-tidal",\n  "kind": "tool",\n  "version": "0.1.0",\n  "uids": [13150]\n}\n');
    fs.writeFileSync(path.join(d, 'native/cmocan-tidal/service.js'), "'use strict';\nconst VERSION = '0.1.0';\nmodule.exports = VERSION;\n");
    fs.writeFileSync(path.join(d, 'apps/cmocan_tidal/app.json'), '{\n  "id": "cmocan_tidal",\n  "version": "0.1.0",\n  "requires": { "cmocan-tidal": "0.1.0", "mgu-render": "0.6.26" }\n}\n');
    return d;
}

test('bumping the tool writes component.json and service.js, and the app requires the new tool', () => {
    const d = tree();
    R.apply(d, { id: 'cmocan-tidal', from: '0.1.0', to: '0.1.1' });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'native/cmocan-tidal/component.json'), 'utf8')).version, '0.1.1');
    assert.ok(/const VERSION = '0\.1\.1';/.test(fs.readFileSync(path.join(d, 'native/cmocan-tidal/service.js'), 'utf8')));
    const app = JSON.parse(fs.readFileSync(path.join(d, 'apps/cmocan_tidal/app.json'), 'utf8'));
    assert.strictEqual(app.requires['cmocan-tidal'], '0.1.1', 'the app needs the service it was built with');
    assert.strictEqual(app.requires['mgu-render'], '0.6.26');
    assert.strictEqual(app.version, '0.1.0', 'the app\'s own version is its own bump');
    // nothing else in the files changes (the uid stays)
    assert.ok(/"uids": \[13150\]/.test(fs.readFileSync(path.join(d, 'native/cmocan-tidal/component.json'), 'utf8')));
});

test('bumping the app writes app.json only', () => {
    const d = tree();
    R.apply(d, { id: 'cmocan_tidal', from: '0.1.0', to: '0.1.1' });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'apps/cmocan_tidal/app.json'), 'utf8')).version, '0.1.1');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, 'native/cmocan-tidal/component.json'), 'utf8')).version, '0.1.0');
});

test('a bump whose "from" is not what the files say is refused (nothing is written)', () => {
    const d = tree();
    assert.throws(() => R.apply(d, { id: 'cmocan-tidal', from: '0.0.9', to: '0.1.0' }), /files say 0\.1\.0/);
    assert.ok(/const VERSION = '0\.1\.0';/.test(fs.readFileSync(path.join(d, 'native/cmocan-tidal/service.js'), 'utf8')));
});

const LOG = '# Changelog\n\nIntro.\n\n## Unreleased\n\n### What\'s new\n\n- A bar.\n\n### Bug fixes\n\n- A fix,\n  on two lines.\n\n## App 0.1.0, service 0.1.0 (2026-01-01)\n\n### Bug fixes\n\n- Old.\n';
const V = { app: '0.1.1', tool: '0.1.2' };
test('changelog: the Unreleased entries go under the versions and the date; the release page is those entries only', () => {
    const s = R.stamp(LOG, V, '2026-12-29');
    assert.ok(s.indexOf('Intro.\n\n## Unreleased\n\n## App 0.1.1, service 0.1.2 (2026-12-29)\n\n### What\'s new\n\n- A bar.\n') > 0, s);
    assert.ok(s.indexOf('  on two lines.\n\n## App 0.1.0, service 0.1.0 (2026-01-01)') > 0, s);
    assert.strictEqual(R.stamp(s, V, '2026-12-30'), s, 'nothing Unreleased: as it was');
    const n = R.notes(s, V);
    assert.ok(/^## App 0\.1\.1, service 0\.1\.2 \(2026-12-29\)\n/.test(n) && n.indexOf('- A bar.') > 0 && n.indexOf('- A fix,') > 0 && n.indexOf('- Old.') < 0, n);
});
test('changelog: no page without entries for these versions; entries outside the two groups, an empty group, a version used before: refused', () => {
    assert.throws(() => R.notes(LOG, V), /0\.1\.1, service 0\.1\.2: not there/);
    const un = (b) => () => R.stamp('## Unreleased\n\n' + b + '\n', V, '2026-12-29');
    assert.throws(un('Text only.'), /no entry/);
    assert.throws(un('- Loose.'), /outside/);
    assert.throws(un('### Other\n\n- X.'), /Other/);
    assert.throws(un('### What\'s new\n\n- X.\n\n### Bug fixes'), /Bug fixes" is empty/);
    const older = R.stamp(LOG, V, '2026-12-29').replace('## Unreleased\n', '## Unreleased\n\n### Bug fixes\n\n- X.\n');
    assert.throws(() => R.stamp(older, { app: '0.1.0', tool: '0.1.0' }, '2026-12-30'), /is not the newest release/);
    assert.throws(() => R.stamp(LOG, V, 'today'), /yyyy-mm-dd/);
});
test('changelog: a release committed but not published yet takes what came to Unreleased since', () => {
    const s = R.stamp(LOG, { app: '0.1.0', tool: '0.1.0' }, '2026-12-29');
    assert.strictEqual(s, '# Changelog\n\nIntro.\n\n## Unreleased\n\n## App 0.1.0, service 0.1.0 (2026-12-29)\n\n### What\'s new\n\n- A bar.\n\n### Bug fixes\n\n- Old.\n- A fix,\n  on two lines.\n');
});
test('the repository\'s own changelog can be released', () => {
    const text = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
    assert.ok(/^## Unreleased$/m.test(text));
    R.stamp(text, { app: '99.0.0', tool: '99.0.0' }, '2026-12-29');
});

test('the repository\'s own version files agree with each other', () => {
    const root = path.join(__dirname, '..');
    const v = R.versions(root);
    assert.strictEqual(v.tool, v.service, 'component.json and service.js');
    assert.strictEqual(v.appRequiresTool, v.tool, 'the app requires the current service');
    assert.strictEqual(v.app, v.tool, 'one version for both');
});

run();

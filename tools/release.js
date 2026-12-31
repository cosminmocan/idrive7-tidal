'use strict';
/**
 * release.js - the automatic patch bump for `make release` (tools/release.sh). Node 8.9.4 syntax, no npm packages.
 *
 * The service and the app always carry the same version. Builds are byte-identical, so a component changed exactly
 * when its new package differs from the published one at the same version (same sha256 = unchanged). When either
 * changed, both get the next patch of the higher one; a version raised by hand is kept, and the other one follows it.
 *
 *   plan(localCatalog, publishedCatalog|null) -> [{ id, from, to }]
 *   apply(root, { id, from, to })   writes the new version into the files that hold it
 *   versions(root) -> { tool, service, app, appRequiresTool }
 *
 *   node tools/release.js plan <dist catalog.json> <published catalog.json | none>   prints the plan as JSON
 *   node tools/release.js apply '<json plan>'                                        applies it to this checkout
 *   node tools/release.js check <dir> <commit>  the packages GitHub built (its artifact, unpacked in dir) are that
 *                                              commit's, whole, and at this checkout's versions; else it fails
 *   node tools/release.js versions                                                   prints the versions
 *   node tools/release.js stamp <yyyy-mm-dd>   CHANGELOG.md: its Unreleased entries go under this checkout's versions
 *   node tools/release.js notes                prints the release page: those versions' entries (refused without any)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TOOL = 'cmocan-tidal';
const APP = 'cmocan_tidal';
const FILES = {
    component: 'native/cmocan-tidal/component.json',
    service: 'native/cmocan-tidal/service.js',
    app: 'apps/cmocan_tidal/app.json',
};

function parse(v) {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
    if (!m) throw new Error('version ' + v + ' is not x.y.z');
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a, b) {
    const x = parse(a), y = parse(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
}

function nextPatch(v) { const p = parse(v); return p[0] + '.' + p[1] + '.' + (p[2] + 1); }

/** one version for the service and the app (the owner's rule, 2026-12-31): when either changed, both get the same new
 *  one, above everything published; one raised by hand takes the other with it. Nothing changed: nothing is bumped. */
function plan(local, published) {
    const pub = {}, comps = local.components || [];
    ((published && published.components) || []).forEach((c) => { pub[c.id] = c; });
    const highest = (vs) => vs.reduce((a, b) => (compare(a, b) < 0 ? b : a));
    let changed = false, raised = false;
    comps.forEach((c) => {
        const p = pub[c.id];
        if (!p) { raised = true; return; }                // not published yet: goes out as it is, or with the other's version
        const cmp = compare(c.version, p.version);
        if (cmp < 0) throw new Error(c.id + ' ' + c.version + ' is lower than the published ' + p.version + ': the car would never take it');
        if (cmp > 0) raised = true;                       // raised by hand
        else if (c.artifact.sha256 !== p.artifact.sha256) changed = true;
    });
    if (!changed && !raised) return [];
    let to = highest(comps.map((c) => c.version));
    if (changed && comps.some((c) => pub[c.id] && compare(to, pub[c.id].version) <= 0)) to = nextPatch(to);
    return comps.filter((c) => c.version !== to).map((c) => ({ id: c.id, from: c.version, to: to }));
}

/** the same catalog as the published one? Every field of every component counts, except the artifact's address
 *  (the published one is GitHub's asset address by design) */
function unchanged(local, published) {
    if (!published) return false;
    const norm = (cat) => JSON.stringify((cat.components || []).map((c) => {
        const o = JSON.parse(JSON.stringify(c));
        if (o.artifact) delete o.artifact.url;
        const sorted = {};
        Object.keys(o).sort().forEach((k) => { sorted[k] = o[k]; });
        return sorted;
    }).sort((x, y) => (x.id < y.id ? -1 : 1)));
    return norm(local) === norm(published);
}

/** dir holds what GitHub's `package` job made for this commit: the commit it names, and both packages as its catalog
 *  says, at the versions v; throws saying what is wrong */
function check(dir, commit, v) {
    const made = fs.readFileSync(path.join(dir, 'commit'), 'utf8').trim();
    if (!commit || made !== commit) throw new Error('the packages were built from ' + made + ', not from ' + commit);
    const comps = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8')).components;
    const want = {};
    want[TOOL] = v.tool; want[APP] = v.app;
    if (comps.map((c) => c.id).sort().join() !== Object.keys(want).sort().join()) throw new Error('the catalog lists ' + comps.map((c) => c.id).join(', '));
    comps.forEach((c) => {
        if (c.version !== want[c.id]) throw new Error(c.id + ' ' + c.version + ' was built, but this checkout says ' + want[c.id]);
        if (c.artifact.name !== c.id + '@' + c.version + '.tgz') throw new Error('the package of ' + c.id + ' is called ' + c.artifact.name);
        const data = fs.readFileSync(path.join(dir, c.artifact.name));
        if (crypto.createHash('sha256').update(data).digest('hex') !== c.artifact.sha256) throw new Error(c.artifact.name + ' is not the file its catalog names');
    });
}

/* ---------- the files that hold the versions: each edit changes only the version text ---------- */

function read(root, f) { return fs.readFileSync(path.join(root, FILES[f]), 'utf8'); }

function versions(root) {
    const app = JSON.parse(read(root, 'app'));
    const svc = /const VERSION = '([^']+)';/.exec(read(root, 'service'));
    return {
        tool: JSON.parse(read(root, 'component')).version,
        service: svc ? svc[1] : null,
        app: app.version,
        appRequiresTool: app.requires && app.requires[TOOL],
    };
}

/** replace exactly one occurrence of `re` in a file's text, or throw */
function replaceOnce(text, re, by, what) {
    let n = 0;
    const out = text.replace(re, function () { n++; return by.apply(null, arguments); });
    if (n !== 1) throw new Error(what + ': expected one version to change, found ' + n);
    return out;
}

function apply(root, b) {
    parse(b.to);
    const v = versions(root);
    const writes = [];
    if (b.id === TOOL) {
        if (v.tool !== b.from || v.service !== b.from) throw new Error(TOOL + ': the files say ' + v.tool + ' (service.js ' + v.service + '), not ' + b.from);
        writes.push(['component', replaceOnce(read(root, 'component'), /("version"\s*:\s*")([^"]+)(")/, (m, a, x, c) => a + b.to + c, FILES.component)]);
        writes.push(['service', replaceOnce(read(root, 'service'), /(const VERSION = ')([^']+)(';)/, (m, a, x, c) => a + b.to + c, FILES.service)]);
        // the app needs the service it was built and tested with
        writes.push(['app', replaceOnce(read(root, 'app'), /("cmocan-tidal"\s*:\s*")([^"]+)(")/, (m, a, x, c) => a + b.to + c, FILES.app + ' requires')]);
    } else if (b.id === APP) {
        if (v.app !== b.from) throw new Error(APP + ': the files say ' + v.app + ', not ' + b.from);
        writes.push(['app', replaceOnce(read(root, 'app'), /("version"\s*:\s*")([^"]+)(")/, (m, a, x, c) => a + b.to + c, FILES.app)]);
    } else {
        throw new Error('unknown component ' + b.id);
    }
    // every edit was checked first; only then is anything written
    writes.forEach((w) => fs.writeFileSync(path.join(root, FILES[w[0]]), w[1]));
}

/* ---------- the changelog: every release says what is new and what is fixed ---------- */

const UNRELEASED = '## Unreleased', GROUPS = ['### What\'s new', '### Bug fixes'];
const CHANGELOG_URL = 'https://github.com/cosminmocan/idrive7-tidal/blob/main/CHANGELOG.md';
const heading = (v) => '## App ' + v.app + ', service ' + v.tool;

/** the text under the first heading for which is(line) holds, or null */
function section(text, is) {
    const lines = text.split('\n'), at = lines.findIndex((l) => /^## /.test(l) && is(l));
    if (at < 0) return null;
    let end = at + 1;
    while (end < lines.length && !/^## /.test(lines[end])) end++;
    return { at: at, end: end, lines: lines, body: lines.slice(at + 1, end).join('\n').trim() };
}
/** every entry under "What's new" or "Bug fixes", neither of them empty; else why not */
function wrong(body) {
    let group = null, n = 0;
    const count = {};
    body.split('\n').forEach((l) => {
        if (/^#/.test(l)) { group = l; count[l] = 0; } else if (/^- \S/.test(l)) { n++; if (group) count[group]++; else count.none = 1; }
    });
    if (!n) return 'no entry';
    if (count.none) return 'an entry outside "What\'s new" and "Bug fixes"';
    const bad = Object.keys(count).filter((g) => GROUPS.indexOf(g) < 0 || !count[g])[0];
    return bad ? '"' + bad + '" is empty or not one of ' + GROUPS.join(', ') : null;
}
/** the entries of one group of a section, or '' */
function group(body, name) {
    const lines = body.split('\n'), at = lines.indexOf(name);
    if (at < 0) return '';
    const rest = lines.slice(at + 1), end = rest.findIndex((l) => /^#/.test(l));
    return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}
/** the changelog with its Unreleased entries under the versions and the date; unchanged when there are none. A release
 *  that was committed but never published takes what came to Unreleased since: its entries go after its own, group by group */
function stamp(text, v, date) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error('date ' + date + ' is not yyyy-mm-dd');
    const s = section(text, (l) => l === UNRELEASED);
    if (!s || !s.body) return text;
    const why = wrong(s.body);
    if (why) throw new Error('CHANGELOG.md, Unreleased: ' + why);
    const mine = section(text, (l) => l.indexOf(heading(v) + ' (') === 0);
    if (mine && mine.at !== s.end) throw new Error('CHANGELOG.md: ' + heading(v).slice(3) + ' is not the newest release');
    const parts = mine ? [mine.body, s.body] : [s.body];
    const body = GROUPS.map((g) => {
        const entries = parts.map((p) => group(p, g)).filter(Boolean);
        return entries.length ? g + '\n\n' + entries.join('\n') : '';
    }).filter(Boolean).join('\n\n');
    return s.lines.slice(0, s.at).concat([UNRELEASED, '', heading(v) + ' (' + date + ')', '', body, ''], s.lines.slice(mine ? mine.end : s.end)).join('\n');
}
/** the release page for these versions */
function notes(text, v) {
    const s = section(text, (l) => l.indexOf(heading(v) + ' (') === 0);
    const why = s ? wrong(s.body) : 'not there';
    if (why) throw new Error('CHANGELOG.md, ' + heading(v).slice(3) + ': ' + why);
    return s.lines[s.at] + '\n\n' + s.body + '\n\n[All changes](' + CHANGELOG_URL + ')\n\n---\n\nThe car\'s Store reads this release (`catalog.json`). To install: '
        + 'Store → Settings → Add source → `cosminmocan/idrive7-tidal` → Releases.\n';
}

module.exports = { check: check, stamp: stamp, notes: notes, unchanged: unchanged, plan: plan, apply: apply, versions: versions, compare: compare, nextPatch: nextPatch };

if (require.main === module) {
    const argv = process.argv.slice(2);
    const root = path.join(__dirname, '..');
    const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
    try {
        if (argv[0] === 'plan' && argv.length === 3) {
            console.log(JSON.stringify(plan(readJson(argv[1]), argv[2] === 'none' ? null : readJson(argv[2]))));
        } else if (argv[0] === 'apply' && argv.length === 2) {
            // the tool first: its bump also changes the app's requirement
            JSON.parse(argv[1]).sort((a, b) => (a.id === TOOL ? -1 : b.id === TOOL ? 1 : 0)).forEach((b) => {
                apply(root, b); console.log(b.id + ': ' + b.from + ' -> ' + b.to);
            });
        } else if (argv[0] === 'stamp' && argv.length === 2) {
            const f = path.join(root, 'CHANGELOG.md');
            fs.writeFileSync(f, stamp(fs.readFileSync(f, 'utf8'), versions(root), argv[1]));
        } else if (argv[0] === 'notes' && argv.length === 1) {
            process.stdout.write(notes(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), versions(root)));
        } else if (argv[0] === 'unchanged' && argv.length === 3) {
            console.log(unchanged(readJson(argv[1]), argv[2] === 'none' ? null : readJson(argv[2])) ? 'yes' : 'no');
        } else if (argv[0] === 'check' && argv.length === 3) {
            check(argv[1], argv[2], versions(root));
        } else if (argv[0] === 'versions' && argv.length === 1) {
            console.log(JSON.stringify(versions(root)));
        } else {
            console.error('usage: release.js plan <catalog.json> <published.json|none> | apply \'<plan json>\' | versions');
            process.exitCode = 2;
        }
    } catch (e) {
        console.error('release: ' + e.message);
        process.exitCode = 1;
    }
}

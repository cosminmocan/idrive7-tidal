#!/bin/sh
# release.sh [<owner>/<repo>] - `make release`: build, bump the patch of the service and the app together when either changed, test, commit,
# push, and publish the Store's `catalog` release (docs/INSTALL.md). The owner's rules (2026-11-27): the catalog
# layout, patch versions bumped automatically, nothing secret ever leaves this computer.
#
#   1. refuses unless on main, with a clean tree, level with origin/main: what is published is what is committed;
#   1a. refuses without a changelog entry (tools/changelog-check.sh): every release says what is new and what is fixed;
#   1b. the release gate (tools/release-gate.sh, task T1): make lint, test, test-player, test-video-player and e2e as
#      x86-64, the car's CPU; refuses if any fails, before anything is asked of GitHub, built or published;
#   2. make dist, and the published catalog.json (none before the first release);
#   3. tools/release.js plan: when a component's new package differs from the published one at the same version, the
#      service and the app both get the next patch, the same one (byte-identical builds: "differs" = "changed"); applied, rebuilt, planned
#      again until nothing more changes (a new service version changes the app's requirement, so the app follows);
#   4. nothing changed since the published release: stops, nothing is published;
#   5. CHANGELOG.md's Unreleased entries go under the new versions; make test, then a commit "Release ..." (pre-commit scan) and a push (pre-push scan);
#   6. tools/publish-catalog.sh, which scans exactly what it uploads before uploading, and shows those entries on
#      the release page.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
REPO=${1:-$(git remote get-url origin | sed -E 's#^(https://github.com/|git@github.com:)##; s#\.git$##')}
NODE="docker run --rm -u $(id -u):$(id -g) -v $ROOT:/w -w /w node:22-slim node"
OUT=dist/idrive7-tidal

[ "$(git branch --show-current)" = main ] || { echo "release: switch to main first" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "release: commit or remove the changes first (git status)" >&2; exit 1; }
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "release: main is not level with origin/main" >&2; exit 1; }

sh tools/changelog-check.sh || { echo "release: refused: no changelog entry; nothing was published" >&2; exit 1; }
sh tools/release-gate.sh || { echo "release: refused: the tests failed as x86-64 (the car's CPU); nothing was published" >&2; exit 1; }

PUB=build/published-catalog.json
rm -f "$PUB"; mkdir -p build
if gh release view catalog -R "$REPO" >/dev/null 2>&1; then
    gh release download catalog -R "$REPO" -p catalog.json -O "$PUB" --clobber
    echo "release: published now: $($NODE -e "const c=require('/w/$PUB');console.log(c.components.map(x=>x.id+' '+x.version).join(', '))")"
else
    echo "release: nothing published yet: this is the first release"
fi
PUBARG=$([ -f "$PUB" ] && echo "$PUB" || echo none)

make dist
bumped=0
i=0
while :; do
    plan=$($NODE tools/release.js plan "$OUT/catalog.json" "$PUBARG")
    [ "$plan" = "[]" ] && break
    i=$((i + 1)); [ "$i" -le 3 ] || { echo "release: the versions do not settle after 3 rounds: $plan" >&2; exit 1; }
    $NODE tools/release.js apply "$plan"
    bumped=1
    make dist
done

if [ -f "$PUB" ] && [ "$bumped" = 0 ]; then
    same=$($NODE tools/release.js unchanged "$OUT/catalog.json" "$PUB")
    [ "$same" = yes ] && { echo "release: nothing changed since the published release: nothing to publish"; exit 0; }
fi

$NODE tools/release.js stamp "$(date +%F)"
$NODE tools/release.js notes > build/release-notes.md
if [ -n "$(git status --porcelain)" ]; then
    make test
    v=$($NODE tools/release.js versions)
    git add CHANGELOG.md native/cmocan-tidal/component.json native/cmocan-tidal/service.js apps/cmocan_tidal/app.json
    git commit -q -m "Release: $v

The service and the app share one version, raised by make release when either package changed.

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
    git push -q origin main
fi

sh tools/publish-catalog.sh "$REPO"
echo "release: done: $($NODE tools/release.js versions)"

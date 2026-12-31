#!/bin/sh
# release.sh [<owner>/<repo>] - `make release`: publish what GitHub built and tested for the car (docs/INSTALL.md). Nothing is
# compiled here: GitHub's runners are x86-64, the car's CPU, and every push to main is linted, tested and packaged there
# (.github/workflows/test.yml, read-only). This computer checks, raises the versions, scans and publishes. The owner's
# rules (2026-11-27, 2026-12-31): the catalog layout, the versions raised automatically, nothing secret ever leaves
# this computer, the car's packages built by GitHub only.
#
#   1. refuses unless on main, with a clean tree, level with origin/main: what is published is what is committed;
#   2. refuses without a changelog entry (tools/changelog-check.sh): every release says what is new and what is fixed;
#   3. waits for GitHub's run for exactly this commit, refuses unless all of it passed, and takes its packages, checked
#      against their catalog, the commit and this checkout's versions (tools/release.js check);
#   4. tools/release.js plan against the published catalog.json: when either package differs from the published one at
#      the same version, the service and the app both get the next patch, the same one (byte-identical builds: "differs"
#      = "changed"). Nothing changed since the published release: stops, nothing is published;
#   5. the new versions, and CHANGELOG.md's Unreleased entries under them, go into a commit "Release ..." (pre-commit
#      scan) and a push (pre-push scan); then step 3 again, for that commit;
#   6. tools/publish-catalog.sh, which scans exactly what it uploads before uploading, and shows those entries on
#      the release page.
# Stopped or refused once step 5 has committed: run it again (level with GitHub); it pushes that commit if it was not,
# goes on with its versions, and puts entries that came to Unreleased since under them. Stopped while step 5 was writing:
# `git restore` the four files first.
# RELEASE_POLL: seconds between two looks at the run (20). Tested by tools/test-release.sh (`make test-release`).
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
REPO=${1:-$(git remote get-url origin | sed -E 's#^(https://github.com/|git@github.com:)##; s#\.git$##')}
node_() { docker run --rm -u "$(id -u):$(id -g)" -v "$ROOT:/w" -w /w node:22-slim node "$@"; }
OUT=dist/idrive7-tidal
POLL=${RELEASE_POLL:-20}
refuse() { echo "release: refused: $1; nothing was published" >&2; exit 1; }

[ "$(git branch --show-current)" = main ] || { echo "release: switch to main first" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "release: commit or remove the changes first (git status)" >&2; exit 1; }
git fetch -q origin main
# its own commit, whose push failed the last time
if [ "$(git rev-parse HEAD~1)" = "$(git rev-parse origin/main)" ]; then
    case "$(git log -1 --format=%s)" in "Release: "*) git push -q origin main ;; esac
fi
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "release: main is not level with origin/main" >&2; exit 1; }

sh tools/changelog-check.sh || refuse "no changelog entry"

# from_github: GitHub's packages for HEAD into $OUT, once its whole run has passed
from_github() {
    sha=$(git rev-parse HEAD)
    echo "release: waiting for GitHub to test and build $sha"
    looks=0 none=0 errors=0
    while :; do
        # one line: <id> <status> <conclusion>; empty while GitHub has not made the run yet
        r=$(gh run list -R "$REPO" --workflow test.yml --event push --branch main --commit "$sha" --limit 1 \
            --json databaseId,status,conclusion --jq '.[] | "\(.databaseId) \(.status) \(.conclusion)"') || r=error
        case "$r" in
            *" completed "*) break ;;
            error) errors=$((errors + 1)) ;;
            "") none=$((none + 1)) errors=0 ;;
            *) none=0 errors=0 ;;
        esac
        [ "$errors" -lt 15 ] || refuse "GitHub does not answer (gh run list, above)"
        [ "$none" -lt 15 ] || refuse "GitHub has no test run for this commit"
        looks=$((looks + 1))
        [ "$looks" -lt 360 ] || refuse "GitHub's run did not end"
        sleep "$POLL"
    done
    id=${r%% *}
    [ "${r##* }" = success ] || refuse "GitHub's run $id for this commit ended with \"${r##* }\" (gh run view $id)"
    rm -rf "$OUT"; mkdir -p "$OUT"
    gh run download "$id" -R "$REPO" -n packages -D "$OUT" || refuse "GitHub's run $id has no packages (kept 30 days; a new commit on main makes new ones)"
    node_ tools/release.js check "$OUT" "$sha" || refuse "the packages of GitHub's run $id are not this commit's"
}
from_github

PUB=build/published-catalog.json
rm -f "$PUB"; mkdir -p build
if gh release view catalog -R "$REPO" >/dev/null 2>&1; then
    gh release download catalog -R "$REPO" -p catalog.json -O "$PUB" --clobber
    PUBARG=$PUB
else
    echo "release: nothing published yet: this is the first release"
    PUBARG=none
fi

same=$(node_ tools/release.js unchanged "$OUT/catalog.json" "$PUBARG")
[ "$same" = no ] || { echo "release: nothing changed since the published release: nothing to publish"; exit 0; }
plan=$(node_ tools/release.js plan "$OUT/catalog.json" "$PUBARG")
if [ "$plan" != "[]" ]; then
    sh tools/changelog-check.sh . new || refuse "no changelog entry for what changed"
    node_ tools/release.js apply "$plan"
fi
node_ tools/release.js stamp "$(date +%F)"
node_ tools/release.js notes > build/release-notes.md

if [ -n "$(git status --porcelain)" ]; then
    v=$(node_ tools/release.js versions)
    git add CHANGELOG.md native/cmocan-tidal/component.json native/cmocan-tidal/service.js apps/cmocan_tidal/app.json
    git commit -q -m "Release: $v

The service and the app share one version, raised by make release when either package changed.

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
    git push -q origin main
    from_github
    plan=$(node_ tools/release.js plan "$OUT/catalog.json" "$PUBARG")
    [ "$plan" = "[]" ] || refuse "the versions do not settle: $plan"
fi

sh tools/publish-catalog.sh "$REPO"
echo "release: done: $(node_ tools/release.js versions)"

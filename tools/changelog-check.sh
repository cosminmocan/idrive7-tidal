#!/bin/sh
# changelog-check.sh [<root> [new]] - the first step of `make release`: no release without a changelog entry (the owner's
# rule, 2026-12-29). Passes when CHANGELOG.md has an entry ("- ...") under "## Unreleased", or when its newest release
# is the versions in this checkout (a release that was committed but not uploaded is run again).
# With "new" only an entry under "## Unreleased" will do (the versions are about to go up).
# Plain sh, so it answers before the wait for GitHub's run. Tested by tools/test-release.sh.
ROOT=${1:-$(cd "$(dirname "$0")/.." && pwd)}
F=$ROOT/CHANGELOG.md
[ -f "$F" ] || { echo "changelog: no CHANGELOG.md" >&2; exit 1; }
awk '/^## /{on=($0=="## Unreleased")} on&&/^- /{f=1} END{exit !f}' "$F" && exit 0
ver() { sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1; }
A=$(ver "$ROOT/apps/cmocan_tidal/app.json"); S=$(ver "$ROOT/native/cmocan-tidal/component.json")
[ "${2:-}" != new ] && [ -n "$A" ] && [ -n "$S" ] && case "$(grep '^## ' "$F" | grep -vx '## Unreleased' | head -n 1)" in "## App $A, service $S ("*) exit 0 ;; esac
echo "changelog: write what changed under \"## Unreleased\" in CHANGELOG.md (What's new, Bug fixes)" >&2
exit 1

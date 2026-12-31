#!/bin/sh
# lint.sh - `make lint`: ESLint, ShellCheck and Ruff, each in Docker, at once. Exits 1 when any finds something.
# The rules: tools/lint/eslint.config.js, pyproject.toml ([tool.ruff]); ShellCheck's are its own, with the exceptions
# written where they are. The kit (kit/) is another repository's: only real mistakes count there, its scripts not at all.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT" || exit 1
T=$(mktemp -d "${TMPDIR:-/tmp}/lint.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT
me=$(id -u):$(id -g)

{ docker run --rm -u "$me" -e HOME=/tmp -v "$ROOT:/w" -w /w node:22-slim sh -c '
    [ tools/lint/node_modules/.package-lock.json -nt tools/lint/package-lock.json ] || npm ci --prefix tools/lint --ignore-scripts --no-audit --no-fund --loglevel=error || exit 2
    tools/lint/node_modules/.bin/eslint -c tools/lint/eslint.config.js .' > "$T/eslint" 2>&1; echo $? > "$T/eslint.rc"; } &
{ git ls-files '*.sh' tools/git-hooks | grep -v '^kit/' | tr '\n' '\0' |
    xargs -0 docker run --rm -v "$ROOT:/mnt:ro" koalaman/shellcheck:v0.12.0 -x -P native/tidal-player > "$T/shellcheck" 2>&1; echo $? > "$T/shellcheck.rc"; } &
{ docker run --rm -v "$ROOT:/io:ro" -w /io ghcr.io/astral-sh/ruff:0.17.8 check --no-cache . > "$T/ruff" 2>&1; echo $? > "$T/ruff.rc"; } &
wait

bad=0
for l in eslint shellcheck ruff; do
    if [ "$(cat "$T/$l.rc")" = 0 ]; then echo "ok    $l"; else echo "FAIL  $l"; sed 's/^/      /' "$T/$l"; bad=1; fi
done
exit $bad

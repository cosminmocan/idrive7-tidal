#!/bin/sh
# run-tests.sh <node8|current> - every tests/*.test.js in Docker on one Node version, one line per file.
# node8: node:8.9.4-slim (the car's Node); current: node:22-slim. Both on this computer's own CPU (the Mac: arm64),
# or as x86-64, the car's CPU, with ARCH=amd64 (tools/arch.sh). RUN_TESTS_DRY_RUN=1 prints the docker command only.
# Exits non-zero when any file fails. Nothing is installed: the repository is mounted read-only.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
case "${1:-}" in
    node8)   IMAGE=node:8.9.4-slim ;;
    current) IMAGE=node:22-slim ;;
    *) echo "usage: $0 node8|current" >&2; exit 2 ;;
esac
. "$ROOT/tools/arch.sh"
if [ -n "${RUN_TESTS_DRY_RUN:-}" ]; then echo "docker run --rm --platform=$PLATFORM -v $ROOT:/w:ro -w /w $IMAGE sh -c ..."; exit 0; fi
# JOBS files at a time (half this computer's CPUs, 8 at most, unless set): the tests wait on timers more than they
# compute, but some measure time, so never one per CPU. JOBS=1 runs them one after another. Each file's lines are
# printed together, once it ended.
CPUS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
JOBS=${JOBS:-$((CPUS / 2 > 8 ? 8 : CPUS / 2 < 1 ? 1 : CPUS / 2))}
docker run --rm --platform="$PLATFORM" -e JOBS="$JOBS" -v "$ROOT:/w:ro" -w /w "$IMAGE" sh -c '
    echo "== $(node --version) ($(uname -m)), $JOBS at a time"
    R=$(mktemp -d); export R
    # a whole file gets 5 minutes at most (each test inside also has its own limit, tests/lib/t.js)
    # ALONE first, by itself: it checks that the service leaves nothing in the temp folders, which every other file uses
    ALONE=tests/service_state.test.js
    [ -f "$ALONE" ] || { echo "$ALONE is not there" >&2; exit 1; }
    run() { xargs -P "$1" -I{} sh -c "
        n=\$(basename {} .test.js)
        if timeout 300 node {} >\$R/\$n.out 2>&1; then echo \"ok    {}\"
        else : >\$R/\$n.failed; { echo \"FAIL  {}\"; sed \"s/^/      /\" \$R/\$n.out; } >\$R/\$n.report; cat \$R/\$n.report; fi"; }
    echo "$ALONE" | run 1
    ls tests/*.test.js | grep -vxF "$ALONE" | run "$JOBS"
    failed=$(find "$R" -name "*.failed" | wc -l)
    ran=$(find "$R" -name "*.out" | wc -l); want=$(ls tests/*.test.js | wc -l)
    echo "== $(node --version): $failed file(s) failed"
    [ "$ran" -eq "$want" ] || { echo "only $ran of $want files ran" >&2; exit 1; }
    [ "$failed" -eq 0 ]
'

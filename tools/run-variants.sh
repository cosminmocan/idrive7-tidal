#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# run-variants.sh <binary> <variable> <what> <test files...> - inside a player's test container (tidal-player's
# test-player.sh, tidal-video's test-video.sh): every file against every variant in $VARIANTS, with <variable> set to
# the player under test:
#   release   $OUT/<binary>, the build for the unit
#   asan      $OUT/<binary>-asan, with ASan + UBSan (TIDAL_PLAYER_SANITIZER=1)
# $JOBS at a time: the player plays at the speed of sound, so a test mostly waits. Every file has its own folder and its
# own player; the longest files go first. One line per file, a failure with its output (all of them with
# TIDAL_PLAYER_VERBOSE). $LIMIT: seconds a file may take. Non-zero when a file failed or did not run.
set -u
BIN=$1 VAR=$2 WHAT=$3; shift 3
R=$(mktemp -d) || exit 1
export BIN VAR R
want=0
for v in $VARIANTS; do
    case $v in release|asan) ;; *) echo "run-variants: no variant \"$v\" (release, asan)" >&2; exit 2 ;; esac
    want=$((want + $#))
done
# shellcheck disable=SC2016  # expanded by the inner sh
for v in $VARIANTS; do
    for f in "$@"; do
        case $f in *player_gain*|*video_player.test*) n=0 ;; *) n=1 ;; esac
        echo "$n $v $f"
    done
done | sort -s -k1,1n | cut -d' ' -f2- | xargs -P "$JOBS" -L1 sh -c '
    variant=$1 f=$2
    out=$R/$variant-$(basename "$f")
    if [ "$variant" = asan ]; then bin=$OUT/$BIN-asan san=1; else bin=$OUT/$BIN san=0; fi
    if env "$VAR=$bin" TIDAL_PLAYER_SANITIZER=$san timeout "$LIMIT" node "$f" >"$out" 2>&1; then
        { echo "ok    $variant $f"; [ -z "${TIDAL_PLAYER_VERBOSE:-}" ] || sed "s/^/      /" "$out"; } >"$out.report"
        : >"$out.ok"
    else
        { echo "FAIL  $variant $f"; sed "s/^/      /" "$out"; } >"$out.report"
    fi
    cat "$out.report"' run
ok=$(find "$R" -name '*.ok' | wc -l)
echo "== $WHAT tests: $((want - ok)) file(s) failed"
[ "$want" -gt 0 ] && [ "$ok" -eq "$want" ]

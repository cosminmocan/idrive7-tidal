#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# test-player.sh [test files...] - runs tests/player_*.test.js against the real player, in the test image
# (ubuntu:18.04 linux/amd64 with Node 8.10, ffmpeg for the tone fixtures, libasound), twice: the binary built for
# the unit (build/out/tidal-player) and the ASan + UBSan build (build/out/tidal-player-asan). The tests run as
# root in the container (the privilege tests need it); they start the player as nobody unless a test is about root.
# The repository is mounted read-only. JOBS files at a time (tools/run-variants.sh), one per CPU unless set: they play at
# the speed of sound and mostly wait. One line per file, as tools/run-tests.sh; exits non-zero on any failure.
# On this computer's own CPU (tools/arch.sh; the Mac: the arm64 build in build/arm64/out, image
# tidal-player-test:1-arm64); ARCH=amd64: the unit's x86-64 binary in build/out, in tidal-player-test:1, as before T1.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$here/../.." && pwd)
. "$root/tools/arch.sh"
IMAGE=${TIDAL_PLAYER_TEST_IMAGE:-tidal-player-test:1$ARCH_SUFFIX}
files=${*:-}
JOBS=${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)}
docker run --rm --platform "$PLATFORM" -v "$root:/w:ro" -w /w -e JOBS="$JOBS" -e FILES="$files" -e TIDAL_PLAYER_VERBOSE="${TIDAL_PLAYER_VERBOSE:-}" \
    -e OUT="/w/native/tidal-player/$ARCH_BUILD/out" -e VARIANTS="${TIDAL_PLAYER_VARIANTS:-release asan}" "$IMAGE" sh -c '
    set -u
    sh tests/fixtures/player/make-tones.sh /tmp/fixtures >/dev/null
    export TIDAL_PLAYER_FIXTURES=/tmp/fixtures
    echo "== $(node --version), $(uname -m), $($OUT/tidal-player --version)"
    LIMIT=600 sh tools/run-variants.sh tidal-player TIDAL_PLAYER player ${FILES:-tests/player_*.test.js}
'

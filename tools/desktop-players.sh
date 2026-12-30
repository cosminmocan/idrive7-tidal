#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# desktop-players.sh [native|docker] - the real players for this computer, for `make desktop` (docs/DESKTOP.md).
#   native (the default)  g++ and make: FFmpeg n6.1.2 (the pinned archive of native/tidal-player/build.sh, checked by
#                         sha256) once, with what both players need, then their own build.mk; into build/desktop/players.
#                         Linux only.
#   docker                the repository's own Docker builds for this computer's CPU (native/*/build.sh)
# The car's binaries (make player, make video-player) are not made here and do not change.
set -eu
# a system's own compiler settings (CachyOS, makepkg: -march, LTO, hardening) and the caller's make variables stay out:
# the players are built with their own flags, as for the car
unset CC CXX LD AR NM RANLIB CPPFLAGS CFLAGS CXXFLAGS LDFLAGS LTOFLAGS MAKEFLAGS MFLAGS MAKEOVERRIDES GNUMAKEFLAGS CPATH LIBRARY_PATH || :
ROOT=$(cd "$(dirname "$0")/.." && pwd)
case "${1:-native}" in
    docker)
        command -v docker >/dev/null || { echo "docker is missing" >&2; exit 1; }
        make -s -C "$ROOT/native/tidal-player" test-target
        make -s -C "$ROOT/native/tidal-video" test-target
        exit 0 ;;
    native) ;;
    *) echo "usage: $0 [native|docker]" >&2; exit 2 ;;
esac

[ "$(uname -s)" = Linux ] || { echo "the players build natively on Linux only (they play through ALSA)" >&2; exit 1; }
need="g++ make curl tar strip sha256sum"
case "$(uname -m)" in x86_64) need="$need nasm" ;; esac      # (FFmpeg's fast H.264 decoder)
miss=
for t in $need; do command -v "$t" >/dev/null || miss="$miss $t"; done
[ -z "$miss" ] || { echo "missing:$miss. Arch: sudo pacman -S --needed base-devel nasm alsa-lib pipewire-alsa; Debian: sudo apt install build-essential nasm curl pipewire-alsa. Or: make desktop-players HOW=docker" >&2; exit 1; }

B=$ROOT/build/desktop/players
FF=$B/ffmpeg
pin() { sed -n "s/^$1=\([0-9a-f]*\).*/\1/p" "$ROOT/native/tidal-player/build.sh"; }
rev=$(pin ff_rev); sum=$(pin ff_sha256)
[ -n "$rev" ] && [ -n "$sum" ] || { echo "no FFmpeg pin in native/tidal-player/build.sh" >&2; exit 1; }
id="desktop-1 $rev"            # change when the configure line changes: FFmpeg is rebuilt
mkdir -p "$B"

if [ "$(cat "$FF/.flags" 2>/dev/null)" != "$id" ]; then
    tarball=$ROOT/native/tidal-player/build/ffmpeg-$rev.tar.gz
    if [ ! -f "$tarball" ]; then
        tarball=$B/ffmpeg-$rev.tar.gz
        [ -f "$tarball" ] || { curl -fsSL -o "$tarball.part" "https://github.com/FFmpeg/FFmpeg/archive/$rev.tar.gz" && mv "$tarball.part" "$tarball"; }
    fi
    echo "$sum  $tarball" | sha256sum -c --quiet - || { echo "$tarball is not the pinned FFmpeg: delete it and try again" >&2; exit 1; }
    rm -rf "$B/src" "$FF"
    mkdir -p "$B/src"
    tar xzf "$tarball" -C "$B/src" --strip-components 1
    echo "building FFmpeg (once, a few minutes): $B/build.log"
    # the two configure lines of native/tidal-player/build.sh and native/tidal-video/build.sh in one (both players decode
    # sound with FFmpeg's plain C code, whatever is built in: av_force_cpu_flags(0))
    # (its version: its own, not a `git describe` of this repository)
    export GIT_CEILING_DIRECTORIES="$B"
    (cd "$B/src" && ./configure --prefix="$FF" \
        --disable-everything --disable-programs --disable-doc --disable-avdevice --disable-avfilter \
        --disable-swscale --disable-postproc --disable-network --disable-autodetect --disable-iconv \
        --enable-avformat --enable-avcodec --enable-swresample \
        --enable-demuxer=flac --enable-demuxer=mov --enable-demuxer=aac --enable-demuxer=mpegts \
        --enable-parser=flac --enable-parser=aac --enable-parser=h264 \
        --enable-decoder=flac --enable-decoder=aac --enable-decoder=h264 \
        --enable-static --disable-shared --enable-pic && make -j"$(getconf _NPROCESSORS_ONLN)" && make install) >"$B/build.log" 2>&1 \
        || { tail -25 "$B/build.log" >&2; echo "FFmpeg was not built: $B/build.log" >&2; exit 1; }
    rm -rf "$B/src"
    echo "$id" > "$FF/.flags"
fi

# (LOADER empty: this computer's own loader, not the car's)
for p in tidal-player tidal-video; do
    make -s -C "$ROOT/native/$p" -f build.mk target FFMPEG="$FF" OUT="$B/out" LOADER=
    "$B/out/$p" --version
done
echo "built: $B/out (make desktop uses them)"

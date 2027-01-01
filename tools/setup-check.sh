#!/bin/sh
# setup-check.sh - is everything there that this project needs on a computer? One line each; for what is missing, what to
# do. It changes nothing. The last step of `mise bootstrap` (mise.toml, docs/SETUP.md). Exits 1 when something is missing.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
bad=0
ok() { echo "ok       $1"; }
miss() { echo "MISSING  $1"; echo "         $2"; bad=1; }
has() { command -v "$1" >/dev/null 2>&1; }

for t in git make node python3 uv gh kingfisher ffmpeg; do
    if has "$t"; then ok "$t"; else miss "$t" "mise bootstrap   (and mise's tools on the PATH: docs/SETUP.md)"; fi
done

if [ "$(uname -s)" = Linux ]; then
    if has g++ && { [ "$(uname -m)" != x86_64 ] || has nasm; }; then ok "the compiler (make desktop-players)"; else miss "g++ or nasm (make desktop-players)" "mise bootstrap packages apply"; fi
fi

if (cd "$ROOT" && node -e 'process.exit(require("./tools/desktop").findBrowser() ? 0 : 1)') 2>/dev/null; then ok "a browser (make desktop)"
else miss "Chromium or Chrome (make desktop)" "Arch: mise bootstrap packages apply; Debian: sudo apt install chromium; Ubuntu: sudo snap install chromium; or BROWSER_BIN=<path> make desktop"; fi

if ! has docker; then
    case "$(uname -s)" in
        Darwin) miss docker "Docker Desktop, OrbStack or Colima" ;;
        *) miss docker "Arch: mise bootstrap packages apply; Debian, Ubuntu: sudo apt install docker.io docker-buildx, or https://docs.docker.com/engine/install" ;;
    esac
elif docker info >/dev/null 2>&1; then
    if docker buildx version >/dev/null 2>&1; then ok docker; else miss "docker buildx" "Arch: docker-buildx; Debian's docker.io: docker-buildx; Docker's own: docker-buildx-plugin"; fi
else
    miss "docker is installed but does not answer" "start it: sudo systemctl enable --now docker; allow yourself: sudo usermod -aG docker \$USER, then log in again (that group is as good as root)"
fi

# who a commit says it is from: the address itself is not shown
if (cd "$ROOT" && [ "$(git config core.hooksPath)" = tools/git-hooks ]); then ok "the git hooks"; else miss "the git hooks" "make hooks"; fi
case "$(cd "$ROOT" && git config user.email)" in
    *@users.noreply.github.com) ok "the address on your commits is GitHub's no-reply one" ;;
    *) miss "a no-reply address on your commits: as it is, they would publish your own, or have none" "git config user.email <the one at https://github.com/settings/emails>" ;;
esac
exit $bad

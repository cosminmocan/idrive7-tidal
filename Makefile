# cmocan-tidal. Everything runs in Docker; see WORKPLAN.md section 3.
.PHONY: test test-node8 test-node-current test-render e2e player test-player hooks test-hooks release soak dist usb

# The tests (test, test-player, test-video-player, e2e, soak, test-render) run on this computer's own CPU: arm64 on the
# Mac, natively. ARCH=amd64 make <target> runs them as x86-64, the car's CPU (tools/arch.sh; docs/arm64.md). The car's
# binaries (make player, make video-player, check-target, dist) are x86-64 whatever ARCH says. Day to day GitHub makes
# them: it runs all of this as x86-64 on every push, and `make release` publishes the packages it built.
ARCH ?= $(shell uname -m | sed -e 's/^x86_64$$/amd64/' -e 's/^aarch64$$/arm64/')
export ARCH
ARCH_SUFFIX = $(if $(filter amd64,$(ARCH)),,-$(ARCH))

test: test-node8 test-node-current

test-node8:
	@sh tools/run-tests.sh node8

test-node-current:
	@sh tools/run-tests.sh current

# the app's pictures drawn by the real renderer: mgu-render built from mgu-store at a fixed commit (cloned into
# build/, its own test image with Mesa's llvmpipe), replaying the byte stream the app sends (tests/render_*.test.js,
# tools/test-render.sh). Not part of `make test` (there those tests skip)
test-render:
	@sh tools/test-render.sh

# the end-to-end test (task I1, tests/e2e.test.js): the fake TIDAL, the real service with its client.js child, the
# real player writing WAVs, the real video player (task V1d: software decode, its frame file in /dev/shm), the
# app's client and model; in the player's test image (ubuntu:18.04 for ARCH, Node 8.10),
# unprivileged. Not part of `make test` (there it skips)
e2e:
	@$(MAKE) -s -C native/tidal-player test-target
	@$(MAKE) -s -C native/tidal-video test-target
	@docker image inspect tidal-player-test:1$(ARCH_SUFFIX) >/dev/null 2>&1 || sh native/tidal-player/build.sh image
	@sh tools/e2e/run.sh

# ---- the car app (stream D): the kit's build.py, preview.js and emu.js in Docker (Python 3 + Node 22) ----
# The image is made once from node:22-slim with python3 added. Without oap-sdk/ (BMW's SDK, never in the repository)
# the build is --preview-only: a staged app in dist/cmocan_tidal, no installable package.
.PHONY: app app-preview emu
KIT_IMAGE = cmocan-tidal-kit
KIT_IMAGE_MAKE = printf 'FROM node:22-slim\nRUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*\n' | docker build -q -t $(KIT_IMAGE) - >/dev/null
KIT_RUN = docker run --rm -u "$$(id -u):$$(id -g)" -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/w" -w /w $(KIT_IMAGE)
APP_BUILD = if [ -f oap-sdk/index.js ]; then python3 kit/tools/build.py cmocan_tidal; else python3 kit/tools/build.py --preview-only cmocan_tidal; fi

app:
	@$(KIT_IMAGE_MAKE)
	@$(KIT_RUN) sh -c '$(APP_BUILD)'

# preview/cmocan_tidal/main_gfx-*.png: the built app on the kit's stubbed head unit, talking to the fake service
# (tests/fakes/fake_service.js, logged in); preview/screens/screen-*.png: every screen in every state (tools/screens.js)
app-preview:
	@$(KIT_IMAGE_MAKE)
	@$(KIT_RUN) sh -c 'python3 kit/tools/build.py --preview-only cmocan_tidal && rm -rf preview/cmocan_tidal preview/screens \
		&& (node -e "require(\"./tests/fakes/fake_service\").createFakeService({ socketPath: \"/tmp/cmocan-preview.sock\", state: { login: \"logged-in\" } })" & sleep 1; \
		    CMOCAN_TIDAL_SOCK=/tmp/cmocan-preview.sock node kit/tools/preview.js dist/cmocan_tidal preview/cmocan_tidal wait=2 render) \
		&& node tools/screens.js preview/screens >/dev/null && echo "preview/screens: $$(ls preview/screens | wc -l) pictures"'

# the kit's live emulator: http://localhost:8077 (Ctrl-C ends it), the app talking to the fake service (logged in;
# EMU_LOGIN=logged-out for the login screen)
EMU_LOGIN ?= logged-in
emu:
	@$(KIT_IMAGE_MAKE)
	@docker run --rm $$(test -t 0 && echo -it) --name cmocan-tidal-emu -u "$$(id -u):$$(id -g)" -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 -e CMOCAN_TIDAL_SOCK=/tmp/cmocan-emu.sock -p 127.0.0.1:8077:8078 -v "$(CURDIR):/w" -w /w $(KIT_IMAGE) sh -c \
		'node -e "require(\"./tests/fakes/fake_service\").createFakeService({ socketPath: \"/tmp/cmocan-emu.sock\", state: { login: \"$(EMU_LOGIN)\" } })" & \
		 exec node kit/tools/emu_forward.js 8078 8077 cmocan_tidal --port 8077'

# the app on this computer, without Docker (docs/DESKTOP.md): the real service, the app in the emulator, a window with
# the car's screen; the fake TIDAL, or REAL=1: your account, logged in from the app's own login screen. Ctrl-C ends it.
#   make desktop [REAL=1] [LOGIN=1] [PORT=8077] [OPEN=0] [PLAYERS=fake] [AUDIO=alsa:default|null|wav:<folder>]
#   make desktop-players sound and video for it: the players built for this computer with g++
#   make desktop-logout  deletes the real account's session (reference/desktop)
#   make test-desktop    tests/desktop.test.js: the app used and looked at in a headless Chromium
.PHONY: desktop desktop-players desktop-logout test-desktop
NEED_NODE = command -v node >/dev/null || { echo "node is missing. Arch: sudo pacman -S nodejs; Debian: sudo apt install nodejs" >&2; exit 1; }
desktop:
	@$(NEED_NODE)
	@exec node tools/desktop.js $(if $(filter 1,$(REAL)),--real) $(if $(filter 1,$(LOGIN)),--login) $(if $(PORT),--port $(PORT)) \
		$(if $(PLAYERS),--players $(PLAYERS)) $(if $(AUDIO),--audio $(AUDIO)) $(if $(filter 0,$(OPEN)),--no-open)

desktop-players:
	@sh tools/desktop-players.sh

desktop-logout:
	@$(NEED_NODE)
	@node tools/desktop.js --logout

test-desktop:
	@$(NEED_NODE)
	@DESKTOP=1 node tests/desktop.test.js

# the player (stream B): built in Docker, ubuntu:18.04 amd64; see native/tidal-player/README.md
player:
	@$(MAKE) -s -C native/tidal-player target check-target

# the player's own tests (tests/player_*.test.js) against the real binary and its ASan/UBSan build, in
# ubuntu:18.04 for ARCH with Node 8.10 (in `make test` they skip: node:8.9.4's glibc is too old for the binary)
test-player:
	@$(MAKE) -s -C native/tidal-player test-bins
	@sh native/tidal-player/tools/test-player.sh

# the video player (task V1a): built in Docker, ubuntu:18.04 amd64, and checked for the unit (x86-64, glibc <= 2.27,
# only libc/libm/libdl/libpthread/librt linked; libasound, libmfxhw64, libva, libva-drm opened at run time); see
# native/tidal-video/README.md
.PHONY: video-player test-video-player
video-player:
	@$(MAKE) -s -C native/tidal-video target check-target

# its tests (tests/video_player*.test.js) against the binary and its ASan/UBSan build, in ubuntu:18.04 for ARCH with
# Node 8.10 and ffmpeg 3.4 (the clips are made there); the music player decodes the reference sound. In `make test`
# they skip. On arm64 there is no Intel Media SDK: software decoding (as everywhere but in the car)
test-video-player:
	@$(MAKE) -s -C native/tidal-player test-target
	@$(MAKE) -s -C native/tidal-video test-bins
	@docker image inspect tidal-video-test:1$(ARCH_SUFFIX) >/dev/null 2>&1 || sh native/tidal-video/build.sh image
	@sh native/tidal-video/tools/test-video.sh

# the install packages (task I2, docs/INSTALL.md): dist/idrive7-tidal/ (catalog.json, the tool kit, the app, its
# icon), checked (check-target on the player inside, kingfisher, mgu-store's usb-repo, tests/dist.test.js); mgu-store
# is cloned into build/mgu-store at a fixed commit (MGU_STORE=<a checkout> to use another, tools/dist.sh)
dist: player video-player
	@sh tools/dist.sh

# dist/idrive7-tidal onto a USB stick for the car's Store: make usb STICK=/Volumes/<name>; or the published release:
# make usb STICK=/Volumes/<name> FROM=github:<owner>/<repo> (asks for a token: only a private repository needs one)
usb:
	@sh tools/dist.sh usb "$(STICK)" "$(FROM)"

# the linters in Docker, all at once: ESLint (also: nothing in the app or the service that the car's Node 8.9.4 lacks),
# ShellCheck and Ruff; versions pinned in tools/lint.sh and tools/lint/package-lock.json. CI runs it on every push
.PHONY: lint
lint:
	@sh tools/lint.sh

# the kingfisher secret scan on every commit and push (docs/SECRETS.md); run once after cloning
hooks:
	@git config core.hooksPath tools/git-hooks && echo "hooks installed: pre-commit and pre-push scan with kingfisher (docs/SECRETS.md)"

# the hooks against a scratch repository (needs kingfisher on this computer)
test-hooks:
	@sh tools/test-git-hooks.sh && sh tools/test-scan-dist.sh && sh tools/test-repo-email.sh

# publish the packages GitHub built and tested for main: raises the service's and the app's shared version, commits,
# pushes, waits for GitHub's run, scans, uploads the Store's catalog release (tools/release.sh). Compiles nothing here
release:
	@sh tools/release.sh

# release.sh against a made-up GitHub in a scratch repository (git, sh and node; nothing is published)
.PHONY: test-release
test-release:
	@sh tools/test-release.sh

# I3, the long run: 2 hours of the real service, client and player with random faults, detached (tools/e2e/soak.sh);
# the verdict lands in build/soak/report.json. A shorter one: make soak SOAK_SECONDS=600
SOAK_SECONDS ?= 7200
soak:
	@$(MAKE) -s -C native/tidal-player test-target
	@docker image inspect tidal-player-test:1$(ARCH_SUFFIX) >/dev/null 2>&1 || sh native/tidal-player/build.sh image
	@sh tools/e2e/soak.sh $(SOAK_SECONDS)

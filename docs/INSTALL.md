# Installing TIDAL in the car

Two components go on the head unit through the MGU Store ("Store", robertnisipeanu/mgu-store):

| Component | What it is | Runs as |
|---|---|---|
| `cmocan-tidal`, "TIDAL service" (a **tool**) | the service: the TIDAL login, the library, the player (`tidal-player`, an x86-64 program) | root; its internet as uid 13150 through mgu-uplink; the player as nobody (group `mgu_alsa`) |
| `cmocan_tidal`, "TIDAL" (an **app**) | the tile and the screens | its own app user; it talks only to the service's socket, so it needs no internet of its own |

The app **requires** the service and a renderer (`mgu-render`, or any renderer already installed), and the service
requires `mgu-deploy` and `mgu-uplink`: installing the app installs whatever of these is missing first. Both are
for iDrive 7 only (`mguHmi: ["ID7"]`).

Before the first install the car needs the Store itself (mgu-store's `mgu-install.js first-install`, which also puts
on `mgu-render` and `mgu-uplink`), and the uplink online (the phone's hotspot or tethering) for the login and music.

## Why this layout: the Store's catalog, in a release

The Store reads a repository in one of three layouts (mgu-store `docs/PUBLISHING.md`). This repository uses the
**catalog** layout, published as a GitHub release named `catalog`, and the same folder serves the USB stick:

| | Catalog release (used) | Repo tree (`mgu-repo.json`) | Plain release assets |
|---|---|---|---|
| The tool with its prebuilt player | yes: the tool kit is an asset | only with `tidal-player` (1.6 MB) **committed to git**, inside `native/cmocan-tidal/` | no: every asset is read as an app |
| The app without BMW's SDK | the package ships no `node_modules/oap-sdk`; the head unit generates it from a stock BMW app (its donor) at install | built on the head unit by `kit/tools/build.py` with the donor's SDK | as the catalog |
| Private repository | yes: each artifact at its asset's API address, downloaded with the car's token | yes (the whole repository's tarball, with the token) | yes |
| The app requires the tool and a renderer | yes (`requires` in `catalog.json`) | yes | no |
| Downloads checked | size and sha256 from `catalog.json` | no hash | size only |
| USB stick | the same folder, as it is | a copy of the checkout | the packages only, without the requirements |

The repo tree is what idrive7-apps and aurelmarius' apps use, and it would build the app on the head unit (fitted to
that unit's interface catalog by `build.py`), but it needs the player binary in git. That is the owner's decision;
until then there is no `mgu-repo.json` here (a repo tree without the tool could list the app but never install it).
What the off-unit build loses: `build.py` fits the app's SOME/IP manifest to the unit's own interface catalog only
when it builds on the unit; the Store's deploy tool still takes out interfaces the unit lacks altogether. The
interfaces this app uses are checked against the car's catalog in task D9.

**No BMW SDK anywhere (rule R10).** `make dist` gives `build.py` two placeholder files of ours in place of the SDK
and takes `node_modules/` out of the package again (`tools/dist_app.py`). The app's `javascript/app.js` is our
`main.js` as it is; the kit asks for `require('oap-sdk')` by name, and the deploy tool generates that module on the
head unit (mgu-store `deploy/README.md`, "Packages built elsewhere"). `make dist` runs that very step of mgu-store
(`tools/oap_link.js`) with mgu-store's made-up test donor to show it works on our package.

## 1. Build the packages

```sh
make dist
```

Everything runs in Docker. It builds the player (`make player`, with its `check-target`), clones mgu-store at a fixed
commit into `build/mgu-store` (only its `deploy/hu`, `tools/oap_pack.js`, `tools/oap_link.js` and
`deploy/mgu-install.js` run, in Docker), and writes **`dist/idrive7-tidal/`**:

| File | What |
|---|---|
| `catalog.json` | the two components: versions, sizes, sha256, requirements, titles, the icon |
| `cmocan-tidal@<v>.tgz` | the tool kit, packed by mgu-store's `deploy/hu artifact` from `native/cmocan-tidal/component.json` (the player included) |
| `cmocan_tidal@<v>.tgz` | the app, an OAP package in npm format (`package/...`), without `node_modules/` |
| `cmocan_tidal.png` | the app's icon for the Store's list |

Then it checks them, and stops on the first failure: `check-target` on the player taken out of the tool kit, a
kingfisher scan of everything in both packages (unpacked), mgu-store's `usb-repo` on a scratch stick, mgu-store's
preparation of the app (above), and `tests/dist.test.js` on Node 8.9.4 and current Node (ids and versions, iDrive 7,
internet, R10, no token, account, TIDAL session or car address, the player byte for byte).

**Versions.** The car updates a component only to a higher version. The service and the app always have the same one
(the owner's rule, 2026-12-31). `make release` (below) does it: when either new package differs from the published one
(builds are byte-identical, so a different package means a changed component), both get the next patch version and the
car reinstalls both. The app `requires` that service version. A minor or major version is raised by hand in
`native/cmocan-tidal/component.json` and `service.js`, and in `apps/cmocan_tidal/app.json` with its `requires`
(`tests/release.test.js` checks the files agree).

## 2. Publish

```sh
gh auth status        # signed in with an account that may write this repository
make release          # on main, clean, level with GitHub
```

**GitHub builds the car's packages, this computer publishes them** (the owner, 2026-12-31). Every push to main is linted,
tested and packaged as x86-64, the car's CPU, on GitHub's runners (`.github/workflows/test.yml`, read-only, no secret).
`make release` compiles nothing: it waits for the run of the commit it is on, refuses unless all of it passed, and takes
its packages. When something changed since the published release it raises the shared version (above), commits and pushes
that (both through the secret-scan hooks), waits for GitHub's run of that commit too, and publishes its packages with
`tools/publish-catalog.sh`. When nothing changed it stops and publishes nothing. Refused after its commit (a test
failed, say): run it again; it goes on with those versions. What came to "Unreleased" in between goes under
them too. `make test-release` checks all this against a made-up GitHub.

**Changelog.** Every release says what is new and what is fixed: the entries under "Unreleased" in `CHANGELOG.md`.
Without one `make release` refuses before anything else; else it puts the versions and the date over them, and they
become the text of the release page. The car's Store does not show them (its catalog has no field for it).

The publishing step makes the release `catalog` the first time (not "latest", not a draft), uploads the two packages
and the icon, then writes and uploads `catalog.json` with each artifact's API address, and removes assets it no
longer names. **Before any upload** it scans exactly what goes up with kingfisher (`tools/scan-dist.sh`: every file,
the packages unpacked), and the release's `catalog.json` again before it goes up: an upload is not a git push, so
the git hooks never see it. The release's tag `catalog` is made by GitHub on the default branch.

## 3. A token for the car (only for a private copy)

This repository is public: the car reads it without a token, and nothing here needs one. For a private copy, make a
fine-grained token on GitHub (**Settings → Developer settings → Personal access tokens → Fine-grained tokens**) for
**only that repository** with **Contents → Read-only**, and nothing else. Keep it out of the repository. The car gets it
from the Store's phone page (Settings → its QR code → Tokens) or over SSH with mgu-store's `mgu-install.js token`; the
Store sends it only to api.github.com. When it expires the car stops seeing updates.

## 4. Add the source and install

1. Car parked, ignition on, on stable power; the uplink online.
2. Store → **Settings → Add source** → `cosminmocan/idrive7-tidal` → choose **Releases**. The source shows `ok`
   (`auth-needed` is a private repository without a token that reaches it: section 3).
3. Install **TIDAL** (the app). The Store installs the **TIDAL service** first (and `mgu-render` or `mgu-uplink` if
   they are missing), then the app.
4. **Restart the head unit** (Store → **Restart head unit**). A new tool's units start only after a restart (the
   head unit's recmgr reads its list at boot), and until then the Store shows the service as waiting for the next
   start. After the restart the service's socket is there and starts the service on the app's first request.
5. Open TIDAL: the QR code shows; scan it with the phone and approve the login on TIDAL's page.

**An update** restarts the service if it runs, so music that plays stops: press play to go on. The Store keeps the new version
only if that very version answers; else it goes back to the one before. **Undo update** and an install from another source
restart it the same way.

**"The TIDAL service is too old"** in the app: the app is newer than the service that runs. Update the TIDAL service in the
Store too, or, if the Store shows both with the same version, restart the head unit.

**Coming from 0.1.11 or older**, two things still go the old way, because the Store runs the installed version's own steps:

- Installing this from **another source** than the one it came from fails, and the app then finds no service (and no update
  works) until the head unit restarts. Update from the usual source first; from then on any source works. (A stick made with
  `FROM=github:...`, below, counts as the GitHub source.)
- **Undo update** back to 0.1.11 or older leaves the newer service running. Restart the head unit afterwards.

## 5. Offline: from a USB stick

A stick formatted FAT32 or exFAT. Either:

- **What was published** (the stick then counts as the GitHub source: what it installs updates later from GitHub,
  and the other way round):

  ```sh
  make usb STICK=/Volumes/<stick> FROM=github:cosminmocan/idrive7-tidal
  ```

  It asks for a token at a hidden prompt (mgu-store's `usb-repo`); this repository needs none, a private copy does.

- **This checkout's build**, without publishing (`make dist` first):

  ```sh
  make usb STICK=/Volumes/<stick>
  ```

  This writes `mgu-repo/idrive7-tidal/` (the catalog folder as it is, with its requirements). It is a source of its
  own: what it installs is updated only from such a stick, and the GitHub source shows those components as installed
  from elsewhere. To move to the GitHub source later, remove both in the Store and install them from GitHub.

Both run `node mgu-install.js usb-repo` of mgu-store in Docker (no Node on the Mac). In the car: put the stick in,
the Store lists the source `usb:<label>/mgu-repo/idrive7-tidal` (or the copy of the GitHub source); install TIDAL as
in section 4 (the requirements come from the Store's own source when the stick does not have them, which needs the
uplink; `mgu-render` and `mgu-uplink` are normally there since the first install), and restart the head unit.

Package files alone also work (`usb-repo <stick> cmocan-tidal@<v>.tgz cmocan_tidal@<v>.tgz` writes
`mgu-repo/local/`), but that catalog carries no requirements: install the service first, then the app.

## 6. Removal

Store → remove **TIDAL** (the app), then the **TIDAL service** (it can be removed once no app requires it). The
deploy tool stops the service and its socket (with them go the socket file and half-written files), then removes
`/var/opt/cmocan-tidal` with the state and the login, the units, the recmgr name and the uplink's uid entry (rule
R11). Restart the head unit. Car check K4 (docs/workplan-v1.md) lists what must be gone.

## What only the car can check

Task K2 (docs/workplan-v1.md section 8): that the source reads; that the Store installs the
service, the app and their requirements in that order and the deploy tool generates `oap-sdk` from the car's own
donor; that the app's tile shows after the restart; that the service starts from its socket and its uid 13150 has
internet through mgu-uplink (and 13150 is free on this car, S4); the QR login, favourites loading, `online`, and
offline within 10 s with the uplink unplugged. The same from a USB stick without internet.

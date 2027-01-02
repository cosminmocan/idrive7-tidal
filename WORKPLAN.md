# cmocan-tidal: work plan

A TIDAL music player for BMW iDrive 7 (MGU head unit). Music and video work in the car.

This file is the single source for the plan. It is written so that someone who
has not seen the earlier discussion can pick up any task.

## Progress

| Task | State | Notes |
|---|---|---|
| S1 | done | `make test` runs on Node 8.9.4 (x86-64) and Node 22 in Docker; a test that never ends fails after 20 s |
| S2 | done | `docs/reference-notes.md` (bmw-test-apps `511c5e0`, bmw-apps, mgu-store) |
| S3 | done | `docs/PROTOCOL.md`; validator `tests/fakes/protocol.js`; fakes `tests/fakes/fake_service.js`, `fake_player.js` |
| S4 | waiting for the owner | commands in `docs/car-facts.md` |
| K0 | assumed passed, not tested | the owner chose to proceed as if the sound path works (2026-11-27); test it before K1 |
| A1–A6 | done, reviewed | branch `stream-a-tidal-client` ((old id)), pushed; 119 tests green on both Node versions |
| A7 | done | run 2026-11-27 with the owner's account: `docs/live-check-results.md`. Session for further live runs: `reference/live-check/session.json` (local only, 0600, git-ignored) |
| B1–B5 | done, reviewed | branch `stream-b-player` ((old id)), pushed; `make player` (check-target) and `make test-player` green; binary 1.6 MB, glibc ≤ 2.27, libasound by dlopen |
| C1–C8 | done, reviewed | branch `stream-c-service` ((old id)), pushed; 89 tests green |
| D0–D8 | done, reviewed | branch `stream-d-app` ((old id)), pushed; 37 screen pictures wait for the owner's approval (D8), QR scan with a phone (D3) |
| D9 | waiting for S4 | needs the car's `someip-interfaces.json` |

### Resume here (next session)

**Now: phase 5** (section 9). Release 1 is out (service 0.1.5, app 0.1.4). Merged after it, not released yet: the
service's start lines in the QR log, and the work of 2026-12-29:

- service: its library's log reaches the service's log; waits measured with a clock that never jumps (`mono.js`); a
  client that kept ending is tried again every 2 minutes; a track address may expire more than once; a refused refresh
  that is not about the login keeps the login; a full track no longer holds up another download (needed for C1's
  look-ahead); a dead address is looked up again;
- app: German, Romanian, Spanish and Simplified Chinese, following the car (`apps/cmocan_tidal/i18n.js`);
- players: the code both had is in `native/common/` (the binaries are byte for byte as before);
- the package without the kit's unused parts; tests in parallel and on GitHub;
- the interface (docs/ui-redesign.md, "Back, Home and the row menus"): the bar is BACK, PLAY / PAUSE, HOME (skipping is
  the steering wheel's; the HMI's left arrow puts the app away, the `hmiBack` trial is gone); a menu on every row
  (queue, radio, album, artist, favourites; Play and Shuffle for a whole list); a Shuffle button over track lists;
  favourite artists; the artist and the album on now playing open with a tap;
- contract 6 (docs/PROTOCOL.md): `playLast`, `artistId`, favourite albums and artists, `favorite` without `on` reads;
- a home screen widget (`apps/cmocan_tidal/widget.js`), in its own commit: only the car can prove it.

**Next:** the owner's car check of release 1 and a QR log (C0's storage lines decide C1); then `make release` and, in
the car, each language once (Settings of the iDrive, the app open) and the car check at the end of docs/ui-redesign.md.

The repository is **public**. E0's open point stands: commits from before the address was rewritten can still be fetched
from GitHub by their exact id until GitHub Support removes them.

### Decision 2026-11-27: AAC 320 for version 1, lossless later

The live check showed TIDAL's device (QR) login is capped at HIGH (AAC 320) even on a HI_RES subscription
(`docs/live-check-results.md`). Version 1 uses the QR login and HIGH. **Lossless is a later step:** try TIDAL's
PKCE (browser) login once on the Mac, see which stream format it gets (plain FLAC, or MPEG-DASH of FLAC segments),
and if it works copy that session to the car. The player keeps its FLAC decoder.

### What S2 changed

- **Model for the player and service: Emby and TVH Player, not Music Assistant.** Music Assistant receives Opus
  over a WebSocket and decodes with libopus only; Emby and TVH fetch an HTTP stream in `client.js` and pipe it to
  the player's stdin, which works in the car.
- **No reference player decodes FLAC** and their FFmpeg reads stdin with no seeking: B1 adds the `flac` decoder
  and the `flac` and `mov` demuxers; A7 decides whether TIDAL's AAC can be read from a pipe (risk 1).
- **Sound permissions:** the car's sound plugin refused root and the tools' internet uid (Emby in the car:
  `snd_pcm_open` "Operation not permitted" as 13101). The player starts as root and drops itself to nobody with
  the groups `mgu_alsa,audio` (Music Assistant's `player.js`). This is in `docs/PROTOCOL.md` section 2.
- **Internet uid:** there is no allocation rule. Taken: 13101 Emby, 13102 myAirPlay, 13103 TVH Player, 13106
  Music Assistant. We use **13150**, to be checked at the car (S4, line 9).
- **Seek and next track:** nobody seeks by byte Range. Emby starts a new player per item; so do we (version 1 is
  not gapless).
- **CA list:** the firmware has no public CA list and Node 8.9.4's own is too old; we ship `cacert.pem` (as they
  do). Part of A1.

---

## 1. Decisions already made

| Topic | Decision |
|---|---|
| Names | repository `idrive7-tidal` (private, github.com/cosminmocan/idrive7-tidal); the car app is `cmocan_tidal`; the background service (a "tool" in Store terms) is `cmocan-tidal` |
| TIDAL side | JavaScript on the car's own Node. A port of the parts of the Python library `tidalapi` that we need. No Python on the car |
| Player | C/C++ with FFmpeg, based on aurelmarius' `tvh-player` |
| Sound | written to ALSA device `plug:smartx:CarLifeMedia_CF_48_STEREO` (car audio source 287), routed to the speakers (sink 1024) by the app through the car's audio manager |
| Quality | version 1: HIGH (AAC 320), the most TIDAL's QR (device) login allows. LOSSLESS (FLAC 16-bit 44.1 kHz) later, through TIDAL's PKCE login. No hi-res: the car input is fixed at 48 kHz stereo |
| Login | TIDAL device login; the app shows the login link as a QR code; the phone approves it over its own internet |
| Login storage | kept by the service, root only, outside the app's data folder |
| Video | the picture while parked, by default; a setting shows it while driving too |
| Licence | GPL-3.0-or-later (we build on GPL code: `tvh-player`, `car_audio.js`) |
| Distribution | made for the owner's own car; the repository and its catalog release are public. The TIDAL client id is the one `tidalapi` ships |
| Install | the Store's **catalog** layout: a GitHub release `catalog` (no binary in git), or a USB stick (`docs/INSTALL.md`). **`make release`** bumps the service's and the app's shared patch version automatically when either changed (owner, 2026-12-31), then publishes; everything uploaded is scanned for secrets first (owner, 2026-11-27) |
| Method | test first (section 3) |
| Where tests run | in Docker (OrbStack). Node is not installed on the Mac and does not need to be |

## 2. The three parts and how they talk

```
 car app  cmocan_tidal  (JS, runs as its own app user)
   | screens, QR code, lists, now playing
   | routes source 287 to the speakers, follows the car's volume
   |
   |  JSON, one object per line, on /run/cmocan-tidal.sock
   v
 service  cmocan-tidal  (JS, started by the app's first connection, never at boot)
   |- service.js   root: the control socket, state, starts the two children
   |- client.js    its own uid with internet: every TIDAL request, the track's bytes
   |- player       nobody (+ group mgu_alsa): bytes in on stdin, sound out to ALSA
   |
   |  HTTPS through mgu-uplink (the only internet the head unit has)
   v
 TIDAL
```

Three written contracts keep the parts independent. They are defined in task
S3 before any part is built, so the parts can be built in parallel against
fakes:

1. **Control socket**: the app's commands and the service's answers.
2. **Player protocol**: track bytes on stdin, commands on fd 3, events as
   `MGU {json}` lines on stdout.
3. **State files**: session, preferences, queue.

## 3. Test-first rules

These apply to every task below.

1. **Test first.** For each behaviour: write the test, run it, see it fail for
   the expected reason, then write the code that makes it pass. A task's
   commit history shows the failing test before the code.
2. **No real network and no real car in automated tests.** Three fakes stand in:
   - a fake TIDAL server (login, library, stream URLs, a file server that can
     stall, drop the connection, answer 401, 429 and 5xx);
   - a fake player (a script that speaks the player protocol);
   - a fake audio manager (as in aurelmarius' `tests/car_audio_claims.test.js`).
3. **Two Node versions.** Every JS test runs in Docker on **Node 8.9.4** (what
   the car runs: no `?.`, no `??`, no `catch {}` without a parameter, no
   `fetch`, no `for await`) and on a current Node. A test that passes only on
   the current one is a failure.
4. **No npm packages in anything that ships.** Tests use Node's built-in
   `assert`, one file per subject, run as `node tests/<name>.test.js`, as the
   reference repos do.
5. **One command.** `make test` runs everything automated and exits non-zero
   on any failure. `make e2e` runs the end-to-end test (task I1).
6. **Car checks are separate.** What only the car can prove is a written
   checklist with an expected result per line (section 8). A checklist line is
   "passed" only when done in the car and written down with the date.
7. **Done means:** the task's tests pass on both Node versions, `make test` is
   green, and the task's "success" line below is true.
8. **No secret ever reaches git.** Every commit and every push is scanned with
   kingfisher by the hooks in `tools/git-hooks/` (`make hooks` once after
   cloning; `make test-hooks` checks them). Every finding is assessed in
   `docs/SECRETS.md` before anything is committed or pushed. Never commit or
   push with `--no-verify`.
9. **Every release has a changelog** (the owner, 2026-12-29): what is new and
   what is fixed, in plain words, under "Unreleased" in `CHANGELOG.md`, written
   with the change itself. `make release` refuses without it and shows it on
   the release page.
10. **The linters pass** (the owner, 2026-12-31): `make lint` finds nothing, on every push (CI) and before every release
   (it publishes only what passed there). A finding is fixed; a deliberate exception is written where it applies, with its reason.

### Safety rules that must each have a test

The head unit punishes mistakes: a crashed app loses its data and is
uninstalled the second time, and a core dump from an unknown program restarts
the whole head unit.

| # | Rule | Where it is tested |
|---|---|---|
| R1 | The app survives any answer from the service: garbage, half a line, a huge line, no answer, a closed socket | D1 |
| R2 | The service survives any input from the app and any answer from TIDAL | C1, A1 |
| R3 | The service's systemd unit has `LimitCORE=1`, memory, CPU and task limits, a start limit, and is enabled only as a socket (never at boot) | C8 |
| R4 | The player never crashes on bad input: it reports `error` and exits cleanly | B2 |
| R5 | The player refuses to run as root | B5 |
| R6 | Nothing is written outside `/var/opt/cmocan-tidal/`, `/run/cmocan-tidal.sock` and the app's own data folder | C7, C8 |
| R7 | The app disconnects only its own audio connection, and never takes the speakers back after the driver chose another source. One exception (A1, 2026-11-28): a connection on source 287 that no app claims (the car's own, brought back after a start) is ended when the driver plays in our app; any other app's claim is respected | D6 |
| R8 | Playback stops when the app has been silent for 90 s (the app closed or crashed) | C6 |
| R9 | ~~Typing a search is blocked while the car moves~~ Lifted 2026-11-28 by the owner: the search keyboard works while driving too (S3) | D7 |
| R10 | No BMW SDK file is in any package or in the repository | I2 |
| R11 | Removing the tool leaves nothing behind | C8, car check K4 |

## 4. Task overview

| Phase | Tasks | Can run in parallel with |
|---|---|---|
| S: setup | S1, S2, S3, S4 | S1, S2 and S4 are independent of each other; S3 follows S2 |
| A: TIDAL client | A1 to A7 | B, C, D |
| B: player | B1 to B5 | A, C, D |
| C: service | C1 to C8 | A, B, D |
| D: car app | D0 to D9 | A, B, C |
| I: integration | I1, I2, I3 | needs A, B, C, D |
| K: car | K0 to K4 | K0 can be done today; the rest are gates |
| Phase 2 | album art, private install, seek, cluster card, lossless, video (section 9) | after the first car install |

After S3, the four streams A, B, C and D share no code until phase I, so four
people (or four agents in separate worktrees) can work at once.

```
S1 ─┬──────────────► A1 ► A2 ► A3 ► A4 ┐
S2 ► S3 ─┬─────────► B1 ► B2 ► B3 ► B4 ► B5 ──► K1
         ├─────────► C1 ► C2..C7 ► C8  ┤
         └─────────► D0 ► D1..D9       ┤
S4 (car facts) ─────────────────► D9   ├─► I1 ► I2 ► I3 ► K2 ► K3 ► K4
K0 (prove the car's sound path, today) ┘
```

---

## 5 to 8. Version 1 (done)

Phase S (setup), the four streams A to D, phase I (integration) and phase K (in the car): their tasks, and the notes of
each phase's start, are in [docs/workplan-v1.md](docs/workplan-v1.md). What the car showed: docs/car-log.md.

---

## 9. Phase 2: after the first car install (planned 2026-11-27)

Version 1 plays music in the car (docs/car-log.md). This phase fixes what the first install showed and adds what
the owner asked for. The rules of section 3 apply to every task: test first, both Node versions, `make e2e` where the
service or player changes, kingfisher on every commit and push, a release with `make release`, and a car check
written into docs/car-log.md.

**The owner's priorities:** album art, installing from the private repository, seek, the track on the instrument
cluster, lossless, video. Only the commit email matters for privacy.

### Overview

| Task | What | Depends on | In parallel with | Needs the owner |
|---|---|---|---|---|
| **E0** | The commit email rewritten in all history | nothing. **First and alone**: it rewrites every commit, so no other branch may exist while it runs | none | a "go" (it force-pushes) |
| **Q0** | Contract 3: `seek`, `log`, what `status` needs for them | E0 | P1, L1a, W1, C1 | no |
| **C1** | Album art on mgu-render | E0 | Q0, S1, D1, K5, W1, P1, L1a | car check |
| **S1** | Seek: service and player | Q0 | C1, K5, W1, D1 (service part after S1: same files) | no |
| **S2** | Seek: the app (bar, knob, long press on the wheel) | Q0 (built against the fake service) | C1, S1, K5, W1 | car check |
| **D1** | The service's log readable in the car | Q0; service part after S1, app part after S2 (same files) | C1, K5, W1 | car check |
| **K5** | The track on the instrument cluster | E0 | C1, S1, S2, D1, W1 | cluster-render installed; car check |
| **W1** | Why the very first start failed | E0 | everything | maybe a log |
| **P1** | Installing from the private repository | E0 (the repository private) | everything | a read-only token; what the Store showed |
| **L1a** | Lossless, step 1: what TIDAL gives a PKCE login | nothing | everything | 5 minutes at the Mac (a browser login) |
| **U1** | The interface made to look and work like BMW's own iDrive 7 apps: **pictures first, for the owner's approval**, then the build | E0 for the design; the build after S2, C1 and K5 are merged (same files) | the design runs beside everything | says what feels wrong; approves the pictures; car check |
| **L1b** | Lossless, step 2: build it | L1a (its result decides the design), S1 merged | V1 | car check |
| **V1** | Video: the design and tasks V0 to V1e below | S1, C1 (done) | L1a, L1b | car check |

```
E0 ─┬─ Q0 ─┬─ S1 ──┬─ D1 (service) ─┐
    │      └─ S2 ──┴─ D1 (app) ─────┤
    ├─ C1 ──────────────────────────┤
    ├─ K5 ──────────────────────────┼─► merge ► make test, make e2e ► make release ► car check ► L1b, V1
    ├─ W1 ──────────────────────────┤
    └─ P1 (with the owner) ─────────┘
L1a (with the owner, any time)
```

Five agents can work at once after Q0: **C1**, **S1 then D1's service part**, **S2 then D1's app part**, **K5**,
**W1**. They touch different files: C1 `kit/runtime/renderd.js` and `apps/cmocan_tidal/covers.js`; S1
`native/**`; S2 `apps/cmocan_tidal/` (nowplaying, progress, wheel, nav, tidal.js); K5 a new
`apps/cmocan_tidal/cluster.js` and one hook in `tidal.js` (merged after S2); W1 reads, and changes at most
`tools/dist_app.py`.

### E0. The commit email

- **Do:** with the repository private: rewrite author and committer of every commit on every branch from
  `<the real address>` to `20535086+cosminmocan@users.noreply.github.com` (git filter-branch `--env-filter`
  or git-filter-repo in Docker; nothing else changes). Remove the agents' old worktrees and their local branches
  first. Force-push every remote branch (each through the pre-push scan), move the `catalog` release's tag to the
  rewritten commit, set `git config user.email` to the no-reply address in this repository.
- **Test first:** `tests/repo.test.sh` (on the Mac, part of `make test-hooks`): fails while
  `git log --all --format='%ae%n%ce'` holds any address other than the no-reply one.
- **Success:** that test passes; `git grep` of the old address over all history finds nothing; the trees of old and
  new `main` are identical (`git diff <old> <new>` is empty); `make test` is green; the release still downloads
  (`gh release download catalog`). Then the owner turns on GitHub's "Keep my email addresses private" and "Block
  command line pushes that expose my email".
- **Known limit:** the old commits stay fetchable by their exact id on GitHub until its cleanup; a request to
  GitHub Support removes them for certain.

### Q0. Contract 3 (the coordinator, before S1, S2 and D1)

- **Do:** in `docs/PROTOCOL.md`, `tests/fakes/protocol.js`, the fake service and the fake player together:
  - `seek {position}` (seconds, 0 to the track's duration): answers at once; `status.player.position` continues
    from there; while the player catches up the state is `loading`; a seek with nothing playing is `bad-request`;
  - the player: `MGU_START_MS` (start playing at this position: what comes before is decoded and thrown away,
    not played, as fast as the input arrives; `tick.pos` starts there);
  - `log {lines}` (at most 200): the service's newest log lines, for the app's QR log;
  - the fake service and fake player follow, so S2 and D1's app part can be built against them.
- **Test first:** the new commands and events in `tests/protocol_examples.test.js` and `tests/fakes.test.js`.
- **Success:** every example validates; the service's and app's suites still pass (the new commands are additions).

### C1. Album art

- **Cause** (docs/car-log.md): the app talks to mgu-render in its own dialect (`mgu-render/1`); the kit's client
  (`kit/runtime/renderd.js`, `_ensureImage`) uploads pixel images only in the other dialect and skips them here.
- **Do:** first look whether a newer idrive7-apps kit already does it (then take that). Else: in the mgu-render
  dialect, upload the picture with mgu-render's own picture message and draw it with its form of op 18
  (mgu-store `native/mgu-render/PROTOCOL.md`: IMAGE with premultiplied RGBA up to 1024 x 1024, op 18 as
  `x y w h r id`; or X_PIXMAP). This is our first change to the kit: keep it small and list it in `kit/ORIGIN.md`.
- **Test first:** (1) `tests/app_covers_gpu.test.js`: a stand-in renderer on a socket that answers as mgu-render/1;
  the app's cover must arrive as a picture upload and be drawn in the frame (fails today: nothing is uploaded).
  (2) **The real renderer**, the check that was missing: record what the app sends and replay it through
  mgu-render itself (`mgu-render --replay`, built in Docker with Mesa's software GL, as mgu-store's own tests do);
  the cover's pixels must be in the picture it draws. `make test-render`.
- **Success:** both green; in the car, covers show on now playing (car check); nothing else on the screens changes
  (the golden pictures stay the same).

### S1. Seek: service and player

- **Design (version 1 of seek):** the service starts a new player for the same track with `MGU_START_MS`; the
  download starts at the file's beginning and the player throws away the sound before the position. Simple and
  exact, no MP4 parsing; the cost is downloading the part that is skipped (3 minutes into an AAC 320 track is about
  7 MB: a few seconds on LTE). A faster seek (jumping in the file with its index) is a later improvement, measured
  first in the car.
- **Tests first:** player: `tests/player_seek.test.js` (a 24 s tone started at 10 s: the WAV equals the reference
  from 10 s on, sample for sample; the first tick says 10; a position past the end ends with `end`; the skipped
  part is not paced: it takes far less than 10 s). Service: `tests/service_playback.test.js` (seek forward and
  back, during pause, twice quickly: one player; position continues; bad positions refused). `make e2e` scenario
  10: seek forward, then back; both WAVs equal the reference from their position.
- **Success:** all green, `make e2e` three times; `make soak SOAK_SECONDS=1200` with `seek` among its faults passes.

### S2. Seek: the app

- **Do:** the progress bar takes a touch and a drag (the position shown follows the finger, one `seek` when it
  lifts); on now playing the knob moves the position in 10 s steps (sent 500 ms after the last step); the steering
  wheel: the signal says "held" while a skip button is down (apps/cmocan_tidal/wheel.js), so a press under 0.7 s
  is skip, as now, and a longer one seeks 10 s for every 0.5 s held. Seeking is allowed while driving (as skip).
- **Tests first:** `tests/app_seek.test.js` against the fake service: each input sends the right `seek`; a drag sends
  one; a short press still skips; a long press never also skips; a late status does not pull the bar back; R1
  holds for the new answers. New golden pictures for the bar while dragging.
- **Success:** green; in the car: finger, knob and long press all seek (car check).

### D1. The service's log in the car

- **Why:** the first car log held only the app's lines; why the video playlist skipped could not be seen.
- **Do:** the service keeps its newest 200 log lines (no token, no address with a token in it: a test checks);
  `log` returns them; the app writes them into its own log when its QR log page opens, marked `svc:`.
- **Tests first:** service: the lines kept, capped, scrubbed. App: the lines appear in the QR log's pages.
- **Success:** green; in the car, the QR log shows why a track was skipped (car check), which also settles the
  video-playlist question.

### K5. The track on the instrument cluster

- **Do:** as TVH Player's `cluster_card.js` (aurelmarius/bmw-apps, GPL-3.0): a card with cover, title and artist
  over the cluster's media widget, drawn through the Store's `cluster-render` tool; shown while a track plays,
  gone on pause, stop and when the app loses the speakers; an optional requirement (without cluster-render the
  app works as today); a setting to turn it off. The CarLife "C" in the car's own menu stays: it is the car's.
- **Tests first:** `tests/app_cluster.test.js` with a stand-in cluster-render socket: the card's layers for a track,
  its removal, no cluster-render installed, garbage from the socket (R1).
- **Success:** green; in the car, the card shows and goes as described and never covers a warning (car check).
- **Needs:** cluster-render installed from the Store (source `robertnisipeanu/idrive-apps`).

### W1. The first start that failed

- **Seen:** 17:01:55, "the SDK created no RHMI application ... rhmiLoadingEnabled off"; the second start worked.
  The kit's `build.py` writes `rhmiLoadingEnabled: true` into the app's config; our package is prepared again on
  the car by the Store.
- **Do:** find out whether the first start after an install always fails (the config the Store's install leaves,
  the kit's own notes on its issue 39), and whether it can be the first of the two exits after which MainApp
  uninstalls an app. Fix it if it is ours (`tools/dist_app.py`); else write down what to expect.
- **Success:** a written cause in docs/car-log.md; a test for any fix; a reinstall in the car starts at once.

### P1. Installing from the private repository

- **Seen:** the owner had to make the repository public to install.
- **Do:** (1) the owner says what the Store showed (`auth-needed`, an error, an empty list) and how the token was
  given. (2) On the Mac, with a fine-grained read-only token of the owner's: mgu-store's own reader against the
  private repository (`make usb STICK=<folder> FROM=github:cosminmocan/idrive7-tidal`; it reads the release and
  downloads each package as the car does). (3) Fix what fails (the catalog's addresses, the token's permissions
  in docs/INSTALL.md).
- **Test first:** for any fix in `tools/dist_catalog.js`, in `tests/dist.test.js`.
- **Success:** step 2 works with the repository private; in the car the source shows `ok` and an update installs
  with the repository private (car check).

### L1a. Lossless, step 1 (research, with the owner): cancelled 2026-11-28, FLAC dropped

- **Do:** `tools/live-check.js --pkce`: prints TIDAL's browser login link; the owner logs in and pastes back the
  address the browser ends on; the tool exchanges it, then asks for a LOSSLESS stream and reports what TIDAL gives:
  a plain FLAC address or a DASH manifest, encrypted or not, and whether `Range` works. The session stays in
  `reference/` (never in git).
- **Success:** the facts in docs/live-check-results.md. They decide L1b: how the PKCE login reaches the car (a
  page on the phone, or the session copied once from the Mac) and whether the player must read DASH.

### U1. An interface like BMW's own apps (the owner, 2026-11-27: "feels very homebrew, a bit counter intuitive")

- **Step 1, design only (no app code changes):** `docs/ui-redesign.md` and pictures in `docs/ui-mock/` of every
  screen (login, library, lists, now playing, search, errors) redrawn in iDrive 7's own manner: its list menus with
  the highlight bar and the knob's focus, its type sizes and spacing, its left-hand option column, its now-playing
  layout of the media player; what each control does with knob, touch and the wheel; and the question of using the
  HMI's **own** list widgets for the library (the kit's `"kind": "menu"` screens: drawn by BMW's HMI itself, so
  they look and behave exactly like BMW's, but without pictures in the rows) with our drawn screen only for now
  playing. Sources: the kit's `docs/rhmi-widgets.md` and the README's screen layout (idrive7-apps), the owner's
  photos of the car's screen, BMW's own media player as the model. No BMW artwork is copied.
- **The owner approves the pictures (or changes them) before step 2.**
- **Step 2, the build:** test first (the state machine's navigation, the golden pictures replaced by the approved
  ones), after S2, C1 and K5 are merged.
- **Success:** the owner's approval of the pictures; then green tests and a car check of every screen with knob,
  touch and wheel.

### L1b

Cancelled 2026-11-28 with L1a: the owner dropped FLAC (Phase 4, "FLAC: dropped").

### V1. Video (planned 2026-11-27, from the live check in docs/live-check-results.md "Video")

**Facts:** TIDAL gives this login video as unencrypted HLS: MPEG-TS segments of 6 s, H.264 + AAC-LC, 180p to 1080p;
and `AUDIO_ONLY` gives the video's sound as one MP4 file. aurelmarius' `tvh-player` (bmw-apps, GPL-3.0) already plays
MPEG-TS H.264 + AAC in the car: the car's Intel Media SDK decodes into mgu-render's frame file
(`/dev/shm/mgu-video-<name>`), the sound goes to the CarLife input.

**The design:**
- **Parked:** the picture full screen with its sound; **driving: the sound only** (`AUDIO_ONLY`, played exactly as a
  track, nothing new in the player). Changing between them (car starts or stops) restarts at the same position
  (seek, S1).
- The service downloads the HLS segments itself (playlist, then segment after segment, through client.js and the
  uplink as the track bytes are) and pipes one continuous MPEG-TS to the player; the player does not touch the network.
- Quality: 720p by default (3.1 Mbit/s on LTE), a setting for 480p / 1080p; no automatic switching in version 1.

| Task | What | Depends on | In parallel with |
|---|---|---|---|
| **V0** | Contract 4: video items in lists (`kind: video`), `play` of a video, `status.player.video` (`picture` / `audio-only`), the player's video options (frame file name, size); fakes | — | — |
| **V1a** | Player: MPEG-TS in, H.264 out to the frame file (Intel Media SDK in the car; a software decoder for the tests on the Mac), AAC to ALSA as now, picture and sound in step. Start from `tvh-player` (`decoder_msdk.cpp`, `mgvf.cpp`, `player.cpp`) | V0 | V1b, V1c |
| **V1b** | Service + TIDAL module: favourite videos and the videos in playlists and mixes; the HLS address; segment download with retry and Range, as tracks; `AUDIO_ONLY` while driving (the app says so); the switch with seek | V0 | V1a, V1c |
| **V1c** | App: video rows (a film mark, the length), the picture page (mgu-render's video op over the page, controls on touch or knob), parked only (kit/parked), the switch to sound only when the car moves | V0 | V1a, V1b |
| **V1d** | e2e: a fake HLS video (generated test picture + tone) through the real service and player (software decode): frames in the frame file, sound equal to the reference; parked to driving and back | V1a, V1b, V1c | — |
| **V1e** | Car: the picture on screen (hardware decode), sound in step, driving = sound only, the CPU and memory limits enough (`CPUQuota` may need 200% as tvh-player) | V1d, release | — |

**Tests first** in each task as in section 3. **What only the car can prove:** the Intel Media SDK decode, the
frame file shown by the real mgu-render (a replay test as C1's covers the drawing), smoothness, the CPU budget.

### Phase 3: after the second car check (planned 2026-11-28; the owner's priorities)

Results: docs/car-log.md, "second install". **Nothing here starts before the owner's go.**

| Task | What | Depends on | In parallel with | Needs the owner |
|---|---|---|---|---|
| **A1** | No sound after a car start until a BMW source was chosen | **the QR log taken while silent** (it now holds the service's lines and the speaker lines) | K6, V1, U2 | the log; answers: does the position move, is there a mute sign, what was the last source before the car was switched off |
| **K6a** | The cluster card must not override the driver's menu choice: shown **only while the media widget is the one selected** (the owner's choice, option a) | a way to know the selected widget: **the car's signal list** (`/etc/oap/someip/someip-interfaces.json`, task S4, never done) | K6b, V1, U2 | one `scp` of that file (or the Live Data app's "Signal Hunter" while switching the widget) |
| **K6b** | A progress bar with the times on the cluster card | nothing | K6a (same file: one agent does both), V1, U2 | car check |
| **V1** | Video (V0, V1a to V1e above) | the owner's go | A1, K6, U2 | car check |
| **L1a** | Lossless step 1: the PKCE login tried once at the Mac | nothing | everything | 5 minutes |
| **U2** | Lists scroll by finger (low priority) | nothing; after K6 and V1's app part to avoid the same files | A1 | car check |

**A1 (how):** first the evidence, no guessing. From the log: the speaker lines (`car audio: connect ...`), the
volume and mute lines, the service's player lines (`audio` open or busy, dropped sound). Then a failing test with the
fake audio manager that reproduces what the log shows, then the fix (if it is the muted or sleeping entertainment:
wake or unmute it when we connect, and never when the driver muted it himself), then the car check: start the car,
open TIDAL, play: sound without touching another source.

**K6a (how):** (1) research with the car's signal list: is there a field that says which content the right dial
shows (cluster-render reports only its own `panel` slot, not the widget slot 0x200); (2) if yes: tests first (the
card shown only while that field says media; dropped within a second when the driver selects something else; back
when media is selected again), then the code in `apps/cmocan_tidal/cluster.js`; (3) **if the car does not say it:
tell the owner; the fallback is option b** (the card for a few seconds at each track change, then the widget is the
car's again). Until K6a is released the owner can switch the card off: Settings, "Show the track on the instrument
cluster".

**K6b (how):** a thin bar with elapsed and total time under the artist, on a small layer of its own (a whole-card
frame each second would be 870 KB a second); tests first with the stand-in cluster-render.

### T1. Native arm64 for development, x86-64 as the release gate (the owner, 2026-11-28; after the video release)

- **Why:** the Mac is Apple silicon; today the JS suite (Node 8.9.4), the player tests, the end-to-end test and the
  soak run as x86-64 under emulation, several times slower.
- **Do:** `make test`, `make test-player`, `make test-video-player`, `make e2e`, `make soak` run on the Mac's own
  architecture (arm64 images: node:8.9.4 and the players' Ubuntu 18.04 image built for arm64, FFmpeg built natively);
  `ARCH=amd64` runs any of them as x86-64 as today. The target binaries stay x86-64 only (`make player`,
  `make video-player`, check-target). **The release gate:** `make release` runs `make test`, `make test-player`,
  `make test-video-player` and `make e2e` once as x86-64 (the car's architecture) before publishing.
- **Know:** FFmpeg's SIMD code differs between x86 and arm, so the sound tests that compare sample for sample need
  the same SIMD switches (as tidal-video already does for its sound) or a small tolerance on arm64; exact on x86-64.
  The Intel Media SDK exists only on x86 (and only in the car): arm64 runs use the software decoder.
- **Success:** each target green on arm64 and on amd64; the arm64 times measured against today's; `make release` still
  refuses when the amd64 gate fails.
- **Done** 2026-11-28 (docs/arm64.md): all six targets green on arm64 and with `ARCH=amd64`; the gate
  (tools/release-gate.sh, tested by `make test-release-gate`, 27/27) refuses before any GitHub call. The sound stays
  exact on arm64 with no tolerance: tidal-player now opens FFmpeg with `av_force_cpu_flags(0)`, like tidal-video
  (x86-64 output byte-identical). Times, arm64 vs emulated amd64: `make test` 329 s vs 589 s, test-player 577 vs
  617, test-video-player 150 vs 170, e2e 277 vs 290, test-render 6 vs 71; the playback-bound tests gain little.

- **Changed** 2026-12-31 (the owner): GitHub builds and tests the x86-64 packages on every push, and `make release`
  publishes those (docs/INSTALL.md, "Publish"); the local gate (tools/release-gate.sh) is gone.

### Releases and car checks in this phase

After each merged group: `make test`, `make e2e`, `make release` (the patch versions go up by themselves), then the
owner updates in the Store and checks the lines above; the results go into docs/car-log.md. A failed line becomes
an automated test first, then a fix.

### Phase 4 (planned 2026-11-28, after the third car visit; the owner's OK given 2026-11-28, wave 1 started)

The car's results: docs/car-log.md, "Third visit"; the log: docs/car-logs/2026-11-28-video-first-run.log.
**V1e passed:** video plays, hardware decoded (`msdk` on /dev/dri/renderD128), 0 decode errors, seek works.

Rules as before: test first, one git worktree per task, development and tests on arm64 (`make test` etc.),
the release through `make release` (its x86-64 gate, then the x86-64 packages).

**Wave 1, four tasks in parallel** (separate files; merged in this order):

- **A1. Sound after the car starts.** Cause, from the log (06:57:07, 08:24:11): `car audio: 287 is in use (2): not
  connecting (waiting for it to let go)`: at start a main connection on source 287 already exists that is not ours
  (the car brings back its last connection), and apps/cmocan_tidal/car_audio.js waits until the owner picks another
  source. **Do:** when no live claim exists (the claims folder is empty after a start) and the connection on 287 is
  the car's restored one, take it over (disconnect it, connect ours; or use it as it is, whichever the audio manager
  allows). A live claim of another app is still respected. **Success:** a test replays the log's sequence and the app
  connects by itself; in the car: sound right after a start, with nothing chosen.
- **V2. Video view.** (a) While a video plays, the whole screen is the picture: tabs, bottom bar, title and seek bar
  all go after 4 s and come back on a touch or a controller step (today only title and seek bar go). (b) Scaling:
  **Best fit** (all of the picture, bars), **Fill** (the screen filled, aspect kept, the picture's top and bottom cut:
  on 1920x720 a 16:9 picture loses a third of its height), **Zoom** (half way between). A button on the overlay steps
  through them; the choice is kept (prefs). First step: whether mgu-render clips an op 19 rect larger than the
  screen (`make test-render` answers it); if not, tidal-video cuts the frame. **Success:** tests for the three rects
  for 16:9, 4:3 and 692x480; the render replay shows the cut picture; e2e scenario for the hidden controls.
- **S3. Search.** The app has a search with a letter row, hidden while the car moves. **Do:** a QWERTY keyboard on
  screen (touch, and the controller steps through keys), with space, delete and digits; results as typed (tracks,
  videos, albums, artists, playlists); usable while driving too (the owner, 2026-11-28). **Spike, half a
  day at most:** BMW's own speller (the RHMI input with the touchpad's handwriting): if the SDK on the car offers
  it to our app, it becomes a second way in; if not, it is dropped. **Success:** e2e: type, results, play one.
- **K6b. The cluster card's progress bar** (apps/cmocan_tidal/cluster.js).

**FLAC: dropped** (the owner, 2026-11-28: "remove the flac altogether and just play the AAC 320 (music wise), we
will have music and the video, and that is more than enough"). Task **F0** takes it out: the Lossless choice
leaves the app's settings, `quality` is HIGH only in the contract and the service, an old prefs.json saying
LOSSLESS is read as HIGH. L1a and L1b (the PKCE login) are cancelled.

**Wave 2** (U2 and the small fixes started 2026-11-28 beside wave 1; K6a waits for the owner's file):

- **K6a.** The cluster card only while the media widget is selected. Needs the car's signal list from the owner
  (`/etc/oap/someip/someip-interfaces.json`) or a Signal Hunter session. The log's "slot locked" (07:12:31) is the
  same matter.
- **U2.** Finger scrolling in lists (low priority).
- **Small:** `openEntryState ... INVALID_UUID` when the app is opened right after a popup (16:36:23); the contract
  gaps V1b named (queue.json `kinds`, prefs.json `videoHeight`, INTERNAL-API additions).
- **Known, harmless:** the first start after an update fails once ("the SDK created no RHMI application", 16:25:37)
  and the next start works (docs/first-start.md).

**Phase 4, released 2026-11-28 as service 0.1.4, app 0.1.3:** A1, V2, S3, K6b, U2, the small fixes, F0 (FLAC
dropped) and the bar over the whole width, all merged; `make release` passed its x86-64 gate. Open from phase 4:
K6a (waits for the car's signal list). Next: the owner's car check, then phase 5.

### Phase 5 (planned 2026-11-28; the owner: "all sounds good", to be started 2026-11-29 on the owner's go)

**Release 1 of phase 5, 2026-11-29: service 0.1.5, app 0.1.4.** Q5, P0, O1, C0, K6c and wave A (F1 favourite, F2
shuffle/repeat, F3 queue + Play next, F4 even volume, F5 lyrics, F6 radio, the row menu) merged; `make release`
passed its x86-64 gate. Next: the owner's car check and QR log (C0's storage lines decide C1); wave B as its inputs
arrive (C1, K7 photo, K8/K6a signal file).

**The order of work (step by step):**

1. **The owner's car check of 0.1.4 / 0.1.3** (the eight lines of the release note) and a QR log. Not a blocker
   for step 2; a failed line becomes a test and a fix that joins release 1.
2. **Four tasks in parallel** (they share no files): **Q5** (contract 5, the now-playing mock, the read-only live
   check L5, and the empty button row on now playing that F1, F2, F5 and F6 fill), **P0**, **O1**, **C0**.
3. **The owner looks at the now-playing mock** (docs/ui-mock) and says yes or what to change.
4. **Wave A, six tasks in parallel** after Q5 is merged: F1, F2, F3, F4, F5, F6.
5. **One merge task** brings wave A together (as in phase 4), redraws the approved pictures, runs `make test`,
   `make e2e`, `make test-render` on arm64.
6. **Release 1**: `make release` (the x86-64 gate, then the car's packages). The owner updates and checks; the QR
   log carries C0's storage lines.
7. **From the owner, any time:** a photo of the cluster with the card (K7); the car's
   `/etc/oap/someip/someip-interfaces.json` copied to `reference/` (K8, K6a).
8. **Wave B**, each when its input is there: C1 (after C0's log), K7 (after the photo), the K8 spike and K6a
   (after the file).
9. **Release 2**, car check.

**K6c. The cluster card: brief, and backs off** (the owner, 2026-11-29: the card kept the cluster, so a call from
the steering wheel could not show; the owner chose "Brief + back off"): the card shows for 10 s when a new item
starts, then gives the slot back; it lets go at once when the car wants the slot, and takes it again only at the
next item. Until K6a (the media widget's signal) replaces it.

**Handwriting: dropped** (the owner, 2026-11-29: "don't add handwriting anymore"), though the Store's speller does
take touchpad handwriting on this car. Search keeps the on-screen keyboard.

**P0. Video's picture only while parked, by default** (the owner, 2026-11-28): the setting "Picture only while
parked" (`videoParkedOnly`) ships ticked; the owner's own choice, once made, is kept as today. The setting itself
is not changed, only its default. To know: a car where the setting was never touched takes the new default, so
after the update the picture hides while moving until the box is unticked once. Test first: a fresh install hides
the picture while moving; a stored `false` still shows it; a stored `true` hides it.


The owner's choices from the suggestions of 2026-11-28. Not wanted now: resume after a start (the car has no
internet of its own), the artist page, TIDAL's home page, sound-only videos, handwriting (the owner tries the
Store's speller first), removing the players' FLAC decoder.

Rules as before: test first, one worktree per task, arm64 for development, `make release` with its x86-64 gate.

**Step 0, alone: Q5, contract 5** (docs/PROTOCOL.md, tests/fakes first), and the now-playing layout with its new
buttons as a mock picture (docs/ui-mock) for the owner to see: favourite, shuffle, repeat, lyrics, queue, radio.
- `favorite {kind, id, on}`; `status.player.favorite`
- `mode {shuffle: bool, repeat: 'off'|'all'|'one'}`; kept in prefs
- `queue` (the list, paged), `jump {index}`, `playNext {id, kind}`
- `radio {trackId}` (TIDAL's track radio as a new queue)
- `lyrics {trackId}` -> `{lines: [{ms, text}] | null, plain: text | null}`
- `prefs.normalize: bool` (default off); the player's gain
- `status.cache` (what is ready ahead, the cache's size)
- One read-only live check with the owner's session (L5): what TIDAL answers for lyrics (timed or plain), track
  radio and the replay-gain fields with the QR login. Writing a favourite is checked in the car, not on the Mac.

**Wave A, in parallel after Q5:**
- **F1 Favourite button** on now playing (tracks and videos); the favourites lists follow.
- **F2 Shuffle and repeat** (off / all / one), as buttons on now playing; the choice kept. Shuffle keeps the
  playing item and shuffles the rest; previous goes back through what was played.
- **F3 Queue view**: what comes next, jump to an item, "play next" from any list row.
- **F4 Even volume** (setting, off by default): TIDAL's replay gain applied in the players, never above full scale.
- **F5 Lyrics view**: a Lyrics button on now playing; timed lyrics scroll with the song, the current line lit,
  a tap on a line seeks there; plain lyrics scroll by hand; "No lyrics for this track" otherwise. Usable while
  driving (the owner's rule for this app).
- **F6 Track radio**: "Radio" on now playing and on a track row.
- **O1 The skip wait**: 0.4 s after the last press of next/previous before a player starts.
- **C0 Storage probe**: the service logs, once per start, the free space and kind (RAM or flash) of the places it
  may write, and its memory limit: it reaches the owner's next QR log and decides C1's design.

**Wave B:**
- **C1 Cache and look-ahead.** (Built 2026-12-30, contract 8, but for the videos: `native/cmocan-tidal/README.md`; 1 GB always
  stays free; the car's free storage is still to be seen in a log.) Two parts. (1) Look-ahead, in RAM: while a track plays, the next two are fetched
  whole (about 10 MB each at AAC 320), so next starts at once and a tunnel does not stop the music; for a video,
  the next video's first segments only. (2) The kept cache, on flash, if C0 shows a place for it: played tracks
  stay, least recently played out first (since 0.1.11 the ones listened to most, `docs/keeping-songs.md`), under a cap (proposed 2 GB, a setting); favourites can be played from
  it with no internet. Flash wear: a track is written once, whole, never rewritten. If C0 shows no flash to
  write, only part 1 is built. Depends on C0's log.
- **K7 The cluster card's background**: the cover, zoomed and blurred, behind the card's right part, where BMW's
  own player shows it (black today). Needs a photo of the owner's cluster with the card, to place it.
- **K8 The playlist on the cluster's wheel list (research first).** BMW's player fills the list the steering
  wheel's thumbwheel scrolls; for our source the car shows its sources. Two ways: feed BMW's list (an internal
  interface, to be found in the car's signal list), or draw our own list on the cluster panel and read the
  thumbwheel. Both need the car's `someip-interfaces.json` (as K6a does). A spike of a day at most says which
  is possible; built only after that.
- **K6a** as before (the same file).

---

## 10. Risks that can change the plan

1. **AAC over a pipe.** If TIDAL's HIGH files have their index at the end,
   the player cannot read them from stdin. A7 answers this. Fallbacks: the
   service downloads the whole track to a temp file first, or version 1
   plays LOSSLESS only.
2. **The sound group.** No repository we read creates the group `mgu_alsa`.
   S4 and K0 tell us whether this car has it.
3. **Uid for internet.** No rule exists (S2). We use 13150; 13101 to 13103
   and 13106 are taken by aurelmarius' tools. S4 line 9 checks the car.
4. **Node version.** The reference repos say the car runs Node 8.9.4 for
   services and 8.16.2 for builds. S4 confirms this car's version; the test
   image follows it.

## 11. What the owner needs to do

| When | What |
|---|---|
| now | K0: try myAirPlay or Music Assistant in the car, for the sound path |
| now | S4: the read-only commands at the car, into `docs/car-facts.md` |
| after A2 to A5 | A7: run the live check once with the TIDAL account |
| after D7 | D8: look at and approve the screen pictures |
| after I2 | K1 to K4 at the car |

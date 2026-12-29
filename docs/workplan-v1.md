# Work plan of version 1 (archive)

Moved out of [WORKPLAN.md](../WORKPLAN.md) as it was, on 2026-12-29: finished work, kept for its reasons. Numbers are its
sections'.

## 5. Phase S: setup

### S1. Repository skeleton and test runner
- **Depends on:** nothing. **Parallel with:** S2, S4, K0.
- **Do:** `git init`. Folders: `apps/cmocan_tidal/`, `native/cmocan-tidal/`
  (service), `native/tidal-player/` (player), `tests/`, `tests/fixtures/`,
  `tests/fakes/`, `tools/`, `docs/`. A `Makefile` with `test`, `test-node8`,
  `test-node-current`, `e2e`. A `tools/run-tests.sh` that runs every
  `tests/*.test.js` in Docker images `node:8.9.4` and a current Node LTS and
  prints one line per file. `.gitignore` with `oap-sdk/`, `dist/`, `build/`,
  `reference/`. `LICENSE` (GPL-3.0-or-later).
- **Test first:** `tests/runner.test.js`, a test that asserts
  `process.version` is one of the two expected versions and that a syntax
  Node 8 lacks (`?.`) is rejected by a small syntax-check helper
  (`tools/check-node8-syntax.js`, run over every shipped `.js` file).
- **Success:** `make test` prints both Node versions green; adding a file
  with `a?.b` to `native/` makes `make test` fail.

### S2. Read the closest existing app and write reuse notes
- **Depends on:** nothing. **Parallel with:** S1, S4, K0.
- **Do:** read **Music Assistant** and **Emby** in
  https://github.com/aurelmarius/bmw-test-apps (a music player that already
  uses source 287), and `native/aurelm-tvhplayer`, `native/tvh-player`,
  `apps/aurelm_tvhplayer` in https://github.com/aurelmarius/bmw-apps. Write
  `docs/reference-notes.md`: which files we copy (with their licence and
  origin commit), which we adapt, and anything they learned in the car that
  changes this plan (for example how they seek, and how they pick a uid).
- **Success:** the notes answer: how Music Assistant feeds its player; how it
  seeks; how the tool's internet uid is chosen and declared (known so far:
  `"internet": true`, `"uids": [n]` in `component.json`; Emby 13101,
  myAirPlay 13102, TVH Player 13103; the rule is in mgu-store
  `deploy/README.md`, "Internet for selected components").

### S3. Write the three contracts
- **Depends on:** S2. **Everything in A, B, C, D depends on this.**
- **Do:** `docs/PROTOCOL.md` with:
  - **Control socket.** Requests `{"id":n,"cmd":...}`, answers
    `{"id":n,"ok":true,...}` or `{"id":n,"ok":false,"error":"<code>"}`.
    Commands: `status`, `login-start`, `login-cancel`, `logout`,
    `favorites`, `playlists`, `playlist`, `album`, `mixes`, `mix`, `search`,
    `cover`, `play`, `pause`, `resume`, `next`, `prev`, `stop`, `prefs`,
    `exit`. Fixed error codes: `offline`, `not-logged-in`, `login-expired`,
    `not-found`, `not-available`, `rate-limited`, `tidal-error`,
    `bad-request`, `busy`. The `status` answer: login state, online state,
    player state (`idle`, `loading`, `playing`, `paused`, `buffering`,
    `error`), track, position, duration, queue position.
  - **Player protocol.** stdin: the track's bytes. fd 3, one command a line:
    `pause`, `resume`, `volume <0..1>`, `quit`. stdout: `MGU {json}` with
    `open` (codec, sample rate, duration if known), `audio` (device state),
    `tick` (every 500 ms: position, state, buffered seconds, dropped), `end`,
    `error` (a code and a text). Environment: `MGU_AUDIO=alsa:<device>`,
    `null` or `wav:<path>`; `MGU_RUN_AS`, `MGU_GROUPS`. Exit codes.
  - **State files** under `/var/opt/cmocan-tidal/state/`: `session.json`
    (0600), `prefs.json`, `queue.json`, `covers/`. Each has a `version`
    field.
- **Test first:** `tests/protocol_examples.test.js` reads every JSON example
  in the document and checks it against a small validator in
  `tests/fakes/protocol.js`. The fakes used by A, B, C and D import the same
  validator, so a part that breaks the contract fails its own tests.
- **Success:** the document exists, every example in it validates, and the
  fake service and fake player (skeletons) answer `status` correctly.

### S4. Car facts (the owner does this at the car; read-only)
- **Depends on:** nothing. **Parallel with:** everything. Needed by D9, K1.
- **Do:** over SSH, run read-only commands and save the output in
  `docs/car-facts.md` (no VIN, no keys):
  - firmware version; `node --version`;
  - is the Store installed, and are `mgu-render` and `mgu-uplink` installed
    and online;
  - `getent group mgu_alsa video` (does the sound group exist, and who made
    it: this is not answered by any repository we read);
  - `aplay -L | grep -i carlife` (is the sound input there);
  - copy `/etc/oap/someip/someip-interfaces.json` to `reference/` (ignored by
    git) and confirm it has `org.genivi.am.commandinterface.CommandControl`
    and `org.genivi.am.routinginterface.RoutingControlObserver`.
- **Success:** every line of `docs/car-facts.md` is filled in. If
  `mgu_alsa` or the CarLife device is missing, stop and re-plan the sound
  path before K1.

---

## 6. The four parallel streams

### Stream A: TIDAL client (JS, pure logic, tested on the Mac in Docker)

All of A lives in `native/cmocan-tidal/` and has no dependency on the car.
Reference for every address and field: `tidalapi` 0.9.0,
https://github.com/EbbLabs/python-tidal (`session.py`, `request.py`,
`media.py`, `user.py`).

Known addresses: device login
`https://auth.tidal.com/v1/oauth2/device_authorization` (scope
`r_usr w_usr w_sub`); tokens `https://auth.tidal.com/v1/oauth2/token` (grant
types `urn:ietf:params:oauth:grant-type:device_code` and `refresh_token`);
API `https://api.tidal.com/v1/` with `countryCode` from `GET sessions`;
stream URL `GET tracks/<id>/urlpostpaywall` with `urlusagemode=STREAM`,
`audioquality=<LOSSLESS|HIGH>`, `assetpresentation=FULL`, answer
`urls[0]`; covers `https://resources.tidal.com/images/<id with / for ->/<w>x<h>.jpg`.

#### A1. HTTPS layer `netx.js`
- **Depends on:** S1, S3. **Parallel with:** B, C, D.
- **Do:** one function for requests over Node's `https`: names resolved
  through DNS servers given to it (on the car: the `dns` list in
  `/run/mgu-uplink/lease.json`; the head unit's own resolver does not reach
  the internet), certificates checked against a bundled CA file
  (`cacert.pem`), timeouts for connect, first byte and idle, a size cap on
  JSON answers, keep-alive.
- **Tests first** (`tests/netx.test.js`, with a local fake DNS server and a
  local TLS server with a test CA): the name is resolved by the given DNS
  server and not the system's; no lease file gives `offline`; a certificate
  not signed by the bundle is refused; each timeout fires; an answer over
  the size cap is cut off with an error; a connection the server closed is
  retried once on a fresh one.
- **Success:** all of the above green on Node 8.9.4.

#### A2. Device login
- **Depends on:** A1.
- **Do:** `login.start()` gives `{url, userCode, expiresIn, interval}` where
  `url` is TIDAL's `verificationUriComplete` with `https://` in front;
  `login.poll()` gives `pending`, `authorized` (with tokens), `expired` or
  `denied`, never polling faster than `interval`.
- **Tests first** (`tests/tidal_login.test.js`, fake TIDAL): each of the four
  outcomes; the interval is kept; a network error during a poll is `pending`,
  not a failure; the link starts with `https://`.
- **Success:** green; the fake server's log shows the exact form fields
  `tidalapi` sends.

#### A3. Session: save, load, refresh
- **Depends on:** A2.
- **Do:** `session.json` written whole (temp file, then rename), mode 0600;
  the access token refreshed shortly before it expires; a 401 answer causes
  one refresh and one retry; several requests that hit 401 together cause
  one refresh; a refresh the server rejects means logged out
  (`login-expired`).
- **Tests first** (`tests/tidal_session.test.js`): a half-written or empty
  file loads as "logged out", never throws; the file's mode is 0600; ten
  parallel requests with an expired token make exactly one refresh call; a
  rejected refresh deletes the session and reports `login-expired`.
- **Success:** green on both Node versions.

#### A4. Library
- **Depends on:** A3. **Parallel with:** A5, A6.
- **Do:** favourite tracks and albums, playlists and their tracks, album
  tracks, mixes and their tracks, search (tracks). Paging until the end or a
  cap. Each track mapped to a small object: id, title, artists, album, cover
  id, duration, `streamReady`, explicit.
- **Tests first** (`tests/tidal_library.test.js`, JSON fixtures recorded once
  from the real API and stripped of personal data): each call's address and
  parameters; paging across three pages; an item with missing fields does
  not break the list; a track that cannot be streamed is marked, not dropped.
- **Success:** green; fixtures contain no account name, email or token.

#### A5. Stream URL
- **Depends on:** A3. **Parallel with:** A4, A6.
- **Do:** ask for the preferred quality, fall back LOSSLESS to HIGH; report
  the codec that was actually granted.
- **Tests first** (`tests/tidal_stream.test.js`): LOSSLESS granted; LOSSLESS
  refused and HIGH granted; both refused gives `not-available`; 429 gives
  `rate-limited` with the wait TIDAL asks for.
- **Success:** green.

#### A6. Cover art
- **Depends on:** A1. **Parallel with:** A4, A5.
- **Do:** fetch a cover at one fixed size, cap its bytes, keep it in
  `state/covers/` with a total size limit, oldest removed first.
- **Tests first** (`tests/tidal_covers.test.js`): the address is built
  correctly; an oversized answer is refused; the cache never exceeds its
  limit; a cached cover is served with no request.
- **Success:** green.

#### A7. Live check against the real TIDAL (manual, on the Mac)
- **Depends on:** A2 to A5. **Not part of `make test`.**
- **Do:** `tools/live-check.js`, run in Docker by the owner with their own
  account: prints the login link as a QR code in the terminal, waits for the
  approval, lists ten favourites, asks for one stream URL in each quality and
  downloads the first 256 KiB of each.
- **Success, all of:** the login completes from the phone; favourites match
  the TIDAL app; the LOSSLESS file starts with `fLaC`; for the HIGH file the
  script reports the container and **whether its index (`moov`) comes before
  the audio (`mdat`)**. That last answer decides how B2 reads AAC (see risk
  1 in section 10). The script also records fresh fixtures for A4.

### Stream B: player (C/C++, built and tested in Docker)

Lives in `native/tidal-player/`. Start from
https://github.com/aurelmarius/bmw-apps `native/tvh-player` (GPL-3.0): keep
its sound path, its control and event format, its privilege drop and its
build; remove video, MPEG-TS and subtitles.

#### B1. Build
- **Depends on:** S1, S3. **Parallel with:** A, C, D.
- **Do:** `build.sh` builds in an Ubuntu 18.04 `linux/amd64` Docker image
  (glibc 2.27, as the head unit): FFmpeg at the commit `tvh-player` pins,
  configured with only `flac`, `aac` decoders, `flac`, `mov`, `aac` demuxers
  and parsers, and the resampler; then the player, FFmpeg linked in
  statically. A second, host build with the address sanitizer for tests.
- **Test first:** `make check-target` (as mgu-render's): the binary is
  x86-64, its loader is `/lib/ld-linux-x86-64.so.2`, it needs no glibc
  symbol newer than 2.27, and its only shared libraries are ones the head
  unit has.
- **Success:** `make -C native/tidal-player target check-target` passes on
  the Apple-silicon Mac through Docker; the binary prints its version.

#### B2. Decode to a WAV file
- **Depends on:** B1. A7's container answer is needed for the AAC path.
- **Do:** bytes on stdin, decoded, resampled to 48 kHz stereo 16-bit, written
  to `wav:<path>`.
- **Tests first** (`tests/player_decode.test.js`, fixtures made by a script
  from generated tones, no copyrighted audio): a 10 s 1 kHz FLAC (16-bit
  44.1 kHz) gives 10 s of 48 kHz output within 20 ms and its loudest
  frequency is 1 kHz; the same for AAC; a mono file plays on both channels;
  a file cut off in the middle ends with `end`, not a crash; random bytes
  give `error` and a clean exit; an empty input gives `error`; all of these
  also under the sanitizer build with no finding (rule R4).
- **Success:** green; no sanitizer report.

#### B3. Control and events
- **Depends on:** B2.
- **Do:** `pause`, `resume`, `volume`, `quit` on fd 3; `open`, `tick`, `end`,
  `error` on stdout as the contract says.
- **Tests first** (`tests/player_control.test.js`): `open` arrives before the
  first `tick`; ticks come every 500 ms and the position grows by 0.5 s;
  `pause` freezes the position and `resume` continues it; `volume 0.5`
  halves the output's peak; `quit` and SIGTERM both end the process within
  2.5 s; an unknown command is ignored.
- **Success:** green; every event validates against the S3 validator.

#### B4. Pacing and a stalling input
- **Depends on:** B3.
- **Do:** play in real time; start after a short prebuffer; when the input
  runs dry report `buffering`, and continue when bytes arrive again.
- **Tests first** (`tests/player_pacing.test.js`): a 10 s file fed at once
  still takes 10 s to play; an input paused for 3 s in the middle gives
  `buffering` then `playing`, and the output has no samples lost and none
  repeated around the gap; the input queue never grows past its limit when
  the sender is faster than playback.
- **Success:** green.

#### B5. ALSA output and privileges
- **Depends on:** B4.
- **Do:** `MGU_AUDIO=alsa:<device>`: libasound loaded at run time, opened
  non-blocking; a busy device is tried again every second and reported in
  `audio`; the device is closed first when ending. The player drops to the
  user and groups in `MGU_RUN_AS` and `MGU_GROUPS` before reading a byte and
  refuses to run as root (rule R5).
- **Tests first** (`tests/player_alsa.test.js`, in Docker with libasound and
  an ALSA `file` device that writes a WAV): the same tone test as B2 through
  ALSA; a device that does not exist gives `audio` with the error and keeps
  trying, no crash; started as root with no `MGU_RUN_AS`, it exits with the
  documented code and plays nothing; started as root with `MGU_RUN_AS=nobody`
  the process's uid is nobody's.
- **Success:** green. The binary is ready for car check K1.

### Stream C: service (JS, the root tool)

Lives in `native/cmocan-tidal/`. Model:
https://github.com/aurelmarius/bmw-apps `native/aurelm-tvhplayer`
(`service.js`, `client.js`, `player.js`, `sockgroup.js`, `cleanup.js`,
`check.js`, `component.json`, `systemd/`). C is built against the **fake
TIDAL** and the **fake player**, so it does not wait for A or B.

#### C1. Control socket
- **Depends on:** S3. **Parallel with:** A, B, D.
- **Tests first** (`tests/service_socket.test.js`): each command in the
  contract gets an answer with the same `id`; half a line, binary garbage,
  a 1 MiB line and an unknown command each get `bad-request` and the
  connection stays usable (rule R2); two clients at once each get their own
  answers; a client that disconnects mid-request causes no exception.
- **Success:** green.

#### C2. The children and their users
- **Depends on:** C1.
- **Do:** `service.js` (root) starts `client.js` as the tool's internet uid
  and the player as nobody. The spawn function is injected so tests run
  without root.
- **Tests first** (`tests/service_children.test.js`): the client is started
  with the configured uid and never as root; the player gets `MGU_RUN_AS`,
  `MGU_GROUPS` and `MGU_AUDIO`; a child that dies is reported in `status`
  and started again at most N times in M minutes; when the service ends,
  both children are ended first.
- **Success:** green.

#### C3. Login commands
- **Depends on:** C1; uses A2 and A3 (or their fakes until A is done).
- **Tests first** (`tests/service_login.test.js`): `login-start` answers with
  the link and code; `status` goes `logged-out`, `login-pending`,
  `logged-in`; an expired code returns to `logged-out` with `login-expired`;
  `login-cancel` stops the polling; `logout` deletes `session.json` and the
  cover cache; after a restart of the service a saved session is
  `logged-in` without a new login.
- **Success:** green.

#### C4. Library commands, caching, offline
- **Depends on:** C3; uses A4 and A6.
- **Tests first** (`tests/service_library.test.js`): each list command
  returns what the fake TIDAL holds; a second call inside the cache time
  makes no request; with no uplink lease the last cached list is returned
  marked `stale`, or `offline` when there is none; `status.online` follows
  the lease file appearing and disappearing.
- **Success:** green.

#### C5. Playback
- **Depends on:** C2, C3; uses A5.
- **Do:** a queue from a context (a list of track ids and a start index);
  `play`, `pause`, `resume`, `next`, `prev`, `stop`; the next track starts
  when the player reports `end`; the track's bytes go from TIDAL to the
  player's stdin with backpressure; a download that breaks is continued
  from the byte it stopped at (an HTTP `Range` request), for 2 minutes, with
  growing waits.
- **Tests first** (`tests/service_playback.test.js`, fake TIDAL file server
  and a fake player that records what it receives): the player receives the
  file byte for byte; with the connection cut three times mid-file, it
  still receives the file byte for byte, in order, nothing twice; a stream
  URL that has expired (403) is asked for again once; after the last track
  the state is `idle`; `next` at the end and `prev` at the start are
  harmless; a track that is `not-available` is skipped and the skip is
  reported; ten `next` commands in one second end with exactly one player
  running.
- **Success:** green; no player process is left over after any test.

#### C6. The app's watch and idle end
- **Depends on:** C5.
- **Tests first** (`tests/service_watch.test.js`, with an injected clock): no
  request for 90 s while playing stops playback (rule R8); a request at 89 s
  keeps it; 10 minutes with no request and nothing playing ends the service
  with exit code 0.
- **Success:** green.

#### C7. State on disk
- **Depends on:** C5.
- **Tests first** (`tests/service_state.test.js`): preferences and the queue
  survive a restart; every write is whole (kill the process during a write
  loop a hundred times: each file is either the old or the new version,
  never half); a file with an unknown `version` is ignored and replaced; all
  paths are under the state folder given at start (rule R6: the test runs
  the service in a temp folder and fails on any file created elsewhere).
- **Success:** green.

#### C8. The tool's package
- **Depends on:** C1 to C7.
- **Do:** `component.json` (`kind: tool`, `mguHmi: ["ID7"]`,
  `internet: true`, `uids`, `requires` for `mgu-deploy` and `mgu-uplink`,
  `files`, `units`, `check`, `deactivate`, `crashNames` with the player's
  name), `systemd/cmocan-tidal.socket` and `.service`, `cleanup.js`,
  `check.js`, `cacert.pem`.
- **Tests first** (`tests/tool_package.test.js`): every file `component.json`
  names exists; the service unit has `LimitCORE=1`, `MemoryLimit`,
  `CPUQuota`, `TasksMax`, `StartLimitBurst`, no `+` commands, and only the
  socket is enabled (rule R3); `cleanup.js` run twice leaves the same state
  and removes the socket and every file the service can create outside its
  folder (rule R11); no file in the package comes from `oap-sdk/`.
- **Success:** green; `deploy/hu artifact` from mgu-store packs the folder
  without an error.

### Stream D: car app (JS)

Lives in `apps/cmocan_tidal/`, built with the idrive7-apps kit
(https://github.com/cauliflowermossgrape/idrive7-apps, MIT). The kit's
`preview.js` and `emu.js` run a built app on the Mac with a stubbed head
unit, no BMW SDK and no car. D is built against the **fake service**.

#### D0. Kit bring-up
- **Depends on:** S1. **Parallel with:** A, B, C.
- **Do:** bring in the kit (`kit/runtime`, `kit/tools`, `kit/platform`), note
  its origin commit. A one-screen app that draws its name. Build and preview
  run in Docker (Python and Node).
- **Test first:** `tests/app_smoke.test.js` builds the app, runs it on
  `hu-stub.js` and asserts that one frame was drawn and no error was logged.
- **Success:** `make app-preview` writes a PNG of the screen; the emulator
  page opens at `http://localhost:8077`.

#### D1. Service client
- **Depends on:** D0, S3.
- **Tests first** (`tests/app_client.test.js`, fake service): requests and
  answers are matched by `id`; a request with no answer times out with an
  error and the next request still works; garbage, half lines, a huge line
  and a closed socket never throw (rule R1); the client reconnects with
  growing waits; a missing socket (the tool is not installed) gives one
  clear state, `no-service`.
- **Success:** green.

#### D2. The app's state machine
- **Depends on:** D1.
- **Do:** one pure function `(state, event) -> state` for the screens:
  `NO_SERVICE`, `OFFLINE`, `LOGIN`, `LIBRARY`, `LIST`, `NOW_PLAYING`,
  `ERROR`. No drawing in it.
- **Tests first** (`tests/app_model.test.js`): every transition; every error
  code from the contract leads to a named screen and message; an unknown
  event leaves the state unchanged.
- **Success:** green; the model has no `require` of the kit or the SDK.

#### D3. Login screen with the QR code
- **Depends on:** D2. **Parallel with:** D4, D5, D6, D7.
- **Do:** the login link as a QR code (a generator in plain JS, MIT: Kazuhiko
  Arase's, as TVH Player ships), with the code and the short address as text
  beside it for typing by hand.
- **Tests first** (`tests/app_qr.test.js`): the matrix for a known link
  equals a stored matrix that was checked once by scanning with a phone;
  the drawn code has a quiet border of four cells and each cell is at least
  6 px; when the code expires the screen offers a new one.
- **Success:** green; the preview PNG's code scans with a phone camera from
  the screen.

#### D4. Lists and moving through them
- **Depends on:** D2. **Parallel with:** D3, D5, D6, D7.
- **Do:** library home (favourites, playlists, albums, mixes), a track list,
  search results. Knob, press, tilt and touch. Only the visible rows are
  drawn. Text the fonts cannot draw (the kit's fonts are ASCII plus a few
  additions) is converted: `ă â î ș ț` and other accented letters to their
  plain letters; anything else to `?`.
- **Tests first** (`tests/app_lists.test.js`): a 500-row list draws at most
  the visible rows per frame; the knob moves one row per step and stops at
  both ends; a press plays from that row; a title of 200 characters is cut
  with `...` inside its column; the conversion table (`Știrile` gives
  `Stirile`); an empty list shows a message, not an empty screen.
- **Success:** green.

#### D5. Now playing
- **Depends on:** D2. **Parallel with:** D3, D4, D6, D7.
- **Do:** cover, title, artist, progress, play or pause, next, previous; the
  steering wheel's skip buttons (`SteeringWheelPushButton.statusSearchSwitch1`).
- **Tests first** (`tests/app_nowplaying.test.js`): each control sends the
  right command; the progress follows `status` and does not jump backwards
  on a late answer; `buffering` and `error` are shown; a missing cover shows
  a placeholder; the wheel's buttons skip only while a track is on.
- **Success:** green.

#### D6. Speakers and volume
- **Depends on:** D2. **Parallel with:** D3, D4, D5, D7.
- **Do:** reuse `car_audio.js` and `car_volume.js` from aurelmarius (GPL-3.0)
  unchanged, with the claims folder they share (`/tmp/aurelm-287/`), so our
  app and theirs hand the speakers to whichever started last. `app.json`
  declares `connect`, `disconnect`, `getListMainConnections`,
  `getListMainSinks`, the broadcasts `volumeChanged` and
  `sinkMuteStateChanged`, and `hookSourceAvailablityStatusChange`.
- **Tests first** (`tests/app_audio.test.js`, the fake audio manager; start
  from their `tests/car_audio_claims.test.js`): the route is asked for only
  while a track plays; pause or stop releases it; only our own connection
  id is ever disconnected; a connection left by a crash in this start of
  the head unit is cleared at start, one from an earlier start is forgotten
  and not disconnected; when our connection disappears (the driver chose
  the radio) playback pauses and the route is not taken back until the
  driver presses play in our app (rule R7); when another app claims the
  speakers later, ours lets go and pauses.
- **Success:** green.

#### D7. Rules while driving
- **Depends on:** D2. **Parallel with:** D3, D4, D5, D6.
- **Do:** `kit/parked` (`Vehicle2.statusCarSpeed2`, moving above 3 km/h).
  While moving: typing a search is closed and blocked; lists, play, pause
  and skip stay available.
- **Tests first** (`tests/app_driving.test.js`): at 0 km/h search opens; at
  10 km/h it does not, and an open keyboard closes; the speed signal going
  quiet after driving still counts as moving; no speed signal at all counts
  as parked (rule R9).
- **Success:** green.

#### D8. Picture tests of every screen
- **Depends on:** D3 to D7.
- **Do:** `tools/screens.js` draws every screen in every state from fixed
  data into PNGs.
- **Test first:** `tests/app_screens.test.js` compares each PNG with an
  approved one in `tests/golden/`; a difference fails and writes the new
  picture beside it for review.
- **Success:** green; the owner has looked at and approved every picture.

#### D9. Signals against the car's catalog
- **Depends on:** D6, **S4** (the car's `someip-interfaces.json`).
- **Do:** `python3 kit/tools/check_signals.py` over `app.json`.
- **Success:** no error; every interface, method and broadcast the app asks
  for exists in this car's catalog. If one is missing, stop: the sound route
  needs re-planning.

---

## 7. Phase I: integration (after A, B, C and D)

### I1. End to end on the Mac
- **Depends on:** A1 to A6, B1 to B5, C1 to C8, D1 to D7.
- **Do:** `make e2e`: in Docker, the fake TIDAL, the **real** service, the
  **real** player writing a WAV, and the app's client and model driven by a
  script.
- **Test first** (`tests/e2e.test.js`), one scenario per line, each must
  pass: log in; play a favourite and get the right tone in the WAV; next
  and previous; pause and resume with no lost audio; the network cut for
  20 s mid-track and playback continues with no lost audio; the uplink gone
  for 3 minutes gives `error` with `offline`, and playing again works when
  it is back; the token expires mid-session and playback continues; the app
  disappears and playback stops after 90 s; log out removes the session.
- **Success:** `make e2e` green three times in a row.

### I2. Packages
- **Depends on:** C8, D0 to D9.
- **Do:** `make dist`: the tool kit `cmocan-tidal@<v>.tgz` and the app
  package `cmocan_tidal@<v>.tgz`; `mgu-repo.json` at the root so the Store
  can read the repository; the app `requires` the tool and a renderer.
- **Test first** (`tests/dist.test.js`): both archives unpack; ids and
  versions inside match the names; `mguHmi` is `["ID7"]`; the app declares
  internet where needed; no path contains `oap-sdk` and no file matches the
  SDK's known module names (rule R10); no file holds a token, an account
  name or an address of the owner's car.
- **Success:** green; `node mgu-install.js usb-repo <folder> <packages>`
  from mgu-store accepts both.

### I3. Long run
- **Depends on:** I1.
- **Do:** 2 hours of playback in Docker with random faults (cuts, stalls,
  401, 429, a player killed).
- **Success:** no crash; the service's memory stays under 100 MiB and does
  not grow over the last hour; no leftover process or open file at the end;
  the WAV's length equals the played time within 1%.

---

## 8. Phase K: in the car

Every step: car parked, ignition on, on stable power. The owner is at the
car; results are written in `docs/car-log.md` with the date.

### K0. Prove this car's sound path with an existing app
- **Depends on:** nothing. **Can be done today.** It needs the Store and
  mgu-uplink on the car.
- **Do:** install **myAirPlay** from the Store source `aurelmarius/bmw-apps`
  (or Music Assistant from `aurelmarius/bmw-test-apps`) and play something.
- **Success:** its sound comes from the car's speakers; the volume knob
  changes it; choosing the radio takes the sound and the app does not take
  it back. **If there is no sound on this car, stop: stream B's sound output
  and D6 must be re-planned before more work is done on them.**

### K1. Our player alone
- **Depends on:** B5, S4, K0.
- **Do:** copy the player and a test tone to the head unit, run it as nobody
  with group `mgu_alsa` into the CarLife device, while myAirPlay's app (from
  K0) holds the route to the speakers.
- **Success:** the tone is heard clean for 60 s; `tick` reports no dropped
  audio; `pause`, `resume` and `quit` work; nothing is left running.

### K2. Internet from the tool
- **Depends on:** I2, K0.
- **Do:** install the tool and the app from a USB stick through the Store.
  Open the app.
- **Success:** the QR code shows; the phone logs in; favourites load; the
  service's status says `online`; with the uplink unplugged the app says
  offline within 10 s and recovers when it is back.

### K3. Version 1 in the car
- **Depends on:** K1, K2.
- **Parked, each must pass:** play a favourite in LOSSLESS; next, previous,
  pause; the wheel's skip buttons; the volume knob and mute, with our volume
  popup; switch to the radio and back (ours pauses, does not take the sound
  back, plays again on a press); a phone call pauses or mutes and returns;
  wireless CarPlay stays connected while ours plays; a navigation prompt is
  heard over the music; reverse gear's parking sounds are heard; ignition
  off and on: the app opens logged in; leave the app with HOME: the music
  plays on; close the app's tile: the music stops within 90 s.
- **Driving, a passenger operates, each must pass:** search cannot be typed;
  30 minutes of playback with no dropout on a normal route; a dead spot or
  a tunnel: the music stops and continues by itself; the head unit stays
  responsive (map, CarPlay) the whole time.
- **Success:** every line passed and logged. Any failed line becomes a test
  in `make test` or `make e2e` first, then a fix.

### K4. Removal
- **Depends on:** K3.
- **Do:** remove the app and the tool in the Store, restart the head unit.
- **Success:** no `cmocan` file, unit, socket, firewall rule or uid entry is
  left (the list in aurelm-tvhplayer's README, "Removal leaves nothing",
  applied to ours); the radio and CarPlay work as before.

# Notes of the phases' starts

**Now: video (V1), the owner's go 2026-11-28:** build, commit, push, until it works; the picture also while driving,
with a setting "Picture only while parked" (off by default then; on by default from P0, 2026-11-29). V0 (contract 4), V1a (`tidal-video`), V1b (service + TIDAL module), V1c (app) and V1d (`make e2e` 15/15 three
times, a real HLS video end to end) done and merged 2026-11-28; the service's limits raised for video (2 cores,
256 MiB). Released; next: the owner's car check (V1e). T1 (arm64) done.

**Now: phase 3** (in section 9: "Phase 3: after the second car check"), waiting for the owner's go, the silent-state
QR log (A1) and the car's signal list (K6a).

**Phase 2 progress:** E0 done 2026-11-27 (all 276 author/committer entries are the no-reply address, content
identical, force-pushed; an old pushed commit is still fetchable by its exact id until GitHub's cleanup: ask GitHub
Support before the repository is ever public again). Q0 done (contract 3: `seek`, `log`, `MGU_START_MS`). The
commit ids written in this file before E0 are the old ones. Done and merged: W1 (docs/first-start.md), C1 (album art; `make test-render` against the real mgu-render), U1 step 1 (the owner chose **A**, docs/ui-redesign.md), S2 + D1's app part (seek in the app; the service's log in the QR log), K5 (the cluster card). Also done and merged: S1 + D1's service part (seek, the service's log), U1 step 2 (the new interface). `make e2e` 12/12
three times on the merged main. Released with `make release`; next: the owner's car check (docs/ui-redesign.md "Car
check", docs/car-log.md), then L1b and V1.

**Now: phase 2 (section 9).** Version 1 is installed and plays in the car (docs/car-log.md). Start with **E0**
(the commit email, needs the owner's go), then **Q0**, then the parallel tasks C1, S1, S2, D1, K5, W1; P1 and L1a
with the owner. What follows here is the history of version 1.

1. **All four streams are merged into `main`** (2026-11-27, A, C, D, B, `make test` green after each;
   `make player` and `make test-player` green after B). `component.json` ships A's real modules and B's real binary
   (`build/out/tidal-player`); the package test now allows only the player's build output to be missing.
2. **Contract 2 is done** (2026-11-27, branch `contract-2`, merged into `main`): `status` carries a pending
   login's link and code, `loginError` (expired or refused), `player.skipped`; album, mix and mixes are paged;
   the default quality is HIGH (AAC 320); the player's rules (fd 3 closing = quit, device retried 30 s, exits 2
   and 3) are written down and the service keeps fd 3 open; the TIDAL module has `loginCancel()`, `track(id)` and
   paged mixes; `docs/INTERNAL-API.md` describes the TIDAL module in the root service. `make test` green three times
   in a row on Node 8.9.4.
3. **Secrets:** every commit and push is scanned with kingfisher (rule 8, `docs/SECRETS.md`).
   **Open points** (small, none blocks phase I):
   - mix covers are always null: TIDAL's mix images are `images.tidal.com/...?token=` addresses, not the
     `resources.tidal.com/images/<id>` ones the cover code fetches;
   - `login-start` while already logged in starts a new login: the contract should say what it does;
   - a mixes `total` is what TIDAL's one page holds (TIDAL's `dataApiPath` follow-up is not used);
   - `service_playback` "a download broken for longer than the outage time ends in offline" timed out once under
     x86 emulation (passed alone 3 of 3, and in every full run since): watch it;
   - the 40 screen pictures wait for the owner's approval (D8), with 3 new and 8 changed in contract 2.
4. **Phase I:** I1 done (2026-11-27): `make e2e`, 9 scenarios with the real service, TIDAL client, player and the
   app's client and state machine against the fake TIDAL, WAVs equal to the reference sample for sample; 11/11
   three runs in a row (~160 s each). It found one bug: `netx.js` took Node 8's `aborted` after a whole answer as a
   break (fixed test-first). Scenarios 6 and 8 use the injected clock. I2 done: `make dist`, the catalog layout,
   **published** as release 0.1.0 (`make release`, automatic patch bump); the service is now 0.1.1 (the netx fix).
   I3 done (2026-11-27, `make soak`): 2 hours, 742 random faults (cuts, outages, expired tokens, 429, killed players,
   pause, next, prev), 636 players, every one's sound equal to the reference; no crash, client.js never restarted,
   one player at a time; service memory 52.7 -> 53.3 MiB (third to last quarter, median), open files steady.
   **Phase I is done. Next: the car (phase K)**: S4 facts, K0 sound path, then K1-K4.


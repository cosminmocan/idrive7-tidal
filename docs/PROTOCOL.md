# cmocan-tidal: the contracts between the parts

Three contracts keep the app, the service and the player independent (WORKPLAN.md, task S3):

1. the **control socket** between the app and the service;
2. the **player protocol** between the service and the player;
3. the **state files** the service keeps.

The validator `tests/fakes/protocol.js` is this document as code. Every example below is checked by
`tests/protocol_examples.test.js`, and every fake and every real part is tested with the same validator.
A change to the contract changes this document, the validator and the test together.

---

## 1. Control socket

| | |
|---|---|
| Path | `/run/cmocan-tidal.sock` (Unix stream socket, created by systemd socket activation) |
| Who connects | the app `cmocan_tidal`, as its own app user; the socket belongs to the app's group |
| Framing | one JSON object per line (`\n`), UTF-8 |
| Request size | at most 64 KiB a line; a longer line gets `bad-request` and is dropped |
| Answer size | at most 1 MiB a line; lists are paged so they stay well under it |
| Order | answers can come in any order; the `id` matches them to requests |
| Polling | there are no pushed events. The app asks for `status` every 1 to 2 s while it runs; that is also how the service knows the app is alive (90 s without a request while playing stops playback, rule R8) |

### Requests

`{"id": <integer ≥ 1>, "cmd": "<command>", ...parameters}`. Paged commands take `offset` (≥ 0, default 0) and
`limit` (1 to 100, default 50): `favorites`, `playlists`, `playlist`, `album`, `mixes`, `mix`, `search`, `artist`. Their answers
carry `total` when it is known.

### Answers

Success: `{"id": n, "ok": true, ...fields}`. Failure: `{"id": n, "ok": false, "error": "<code>"}`, optionally
with `message` (text for the log, not for the screen) and `retryAfter` (seconds). A line that is not a request
at all gets `{"id": null, "ok": false, "error": "bad-request"}`.

| Error code | Means | The app shows |
|---|---|---|
| `offline` | no internet (no uplink lease, or TIDAL unreachable) | "No internet" |
| `not-logged-in` | no session | the login screen |
| `login-expired` | TIDAL refused the saved login; the session was removed | the login screen, "Please log in again" |
| `not-found` | the album, playlist, mix or track does not exist | "Not found" |
| `not-available` | the track cannot be streamed in any allowed quality | the track greyed out; skipped when playing |
| `rate-limited` | TIDAL asked us to wait; `retryAfter` says how long | "Busy, try again shortly" |
| `tidal-error` | any other TIDAL failure | "TIDAL error" |
| `bad-request` | the request does not follow this contract | nothing (a bug: logged) |
| `busy` | the service is starting or a login is already running | retry |

### Objects

| Object | Fields |
|---|---|
| track or video | `kind` (`track` or `video`; absent means track), `id` (integer), `title`, `artists` (list of names), `album` (`{id, title}` or null), `coverId` (string or null), `duration` (whole seconds), `streamReady` (false: cannot be played), `explicit` |
| album | `id`, `title`, `artists`, `coverId`, `numberOfTracks` |
| playlist | `uuid`, `title`, `numberOfTracks`, `coverId` |
| artist | `id` (integer), `name`, `coverId` (the artist's picture; string or null) |
| mix | `id` (string), `title`, `subTitle` (optional), `coverId` |

A **video** (a music video) is an item of the same shape with `kind: "video"`, `album` null and `coverId` its
picture. Videos and tracks have separate id spaces at TIDAL, so `play` says which ids are videos (`kinds`).

Text is as TIDAL sends it (UTF-8). Converting it for the car's fonts is the app's job (task D4).

### Commands

#### `status`

```json request
{"id": 1, "cmd": "status"}
```

```json answer status
{"id": 1, "ok": true, "state": {
  "login": "logged-in", "loginPending": null, "loginError": null, "online": true, "version": "0.1.0",
  "prefs": {"quality": "HIGH"},
  "player": {
    "state": "playing",
    "track": {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"],
              "album": {"id": 17927863, "title": "Discovery"}, "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57",
              "duration": 320, "streamReady": true, "explicit": false},
    "position": 42.5, "duration": 320, "queueIndex": 0, "queueLength": 14, "quality": "HIGH", "error": null,
    "skipped": [{"id": 17927870, "error": "not-available"}]},
  "children": {"client": {"running": true, "restarts": 0}, "player": {"running": true, "exits": 3}}}}
```

| Field | |
|---|---|
| `login` | `logged-out`, `login-pending` or `logged-in` |
| `loginPending` | while `login-pending`: `{url, userCode, expiresAt}` (`expiresAt` in ms since 1970), so the app shows the same code again after it restarts; otherwise null |
| `loginError` | why the last login ended without logging in: `login-expired` (the code ran out) or `login-denied` (refused on the phone); null once a login starts or succeeds |
| `prefs.quality` | always `HIGH` (AAC 320: TIDAL's QR login gets nothing better, and FLAC was dropped, WORKPLAN.md F0) |
| `player.state` | `idle`, `loading`, `playing`, `paused`, `buffering` or `error`; with `error`, `player.error` names it: a control-socket code (section 1), or a player code (`input`, `decode`, `audio`, `internal`, section 2). The app has a message for each |
| `player.track` | the track playing, or null; the service looks it up when it does not know it from a list (after a restart) |
| `player.quality` | what TIDAL granted for this track: `HIGH`, or null while not known yet |
| `player.video` | while a video plays and its picture is there: `{file, width, height}`, the frame file the app gives to the renderer (`/dev/shm/mgu-video-cmocan-tidal`) and the picture's size; else null or absent. The sound of a video plays whether or not the app shows the picture |
| `prefs.videoHeight` | `480`, `720` or `1080` (absent on a service without video) |
| `player.skipped` | the tracks of this queue passed over, newest last, each `{id, error}` (`not-available`, ...); `[]` when none. The app tells the user and greys them out |
| `queueIndex` | -1 with an empty queue |
| `position`, `duration` | seconds; `duration` is null while not known |
| `children` | optional, for the log and the Status page only: the service's child processes |

```json answer status
{"id": 2, "ok": true, "state": {
  "login": "login-pending", "loginPending": {"url": "https://link.tidal.com/ABCDE", "userCode": "ABCDE", "expiresAt": 1795000300000},
  "loginError": null, "online": true, "version": "0.1.0", "prefs": {"quality": "HIGH"},
  "player": {"state": "idle", "track": null, "position": 0, "duration": null, "queueIndex": -1, "queueLength": 0,
             "quality": null, "error": null, "skipped": []}}}
```

```json answer status
{"id": 3, "ok": true, "state": {
  "login": "logged-out", "loginPending": null, "loginError": "login-denied", "online": false, "version": "0.1.0",
  "prefs": {"quality": "HIGH"},
  "player": {"state": "idle", "track": null, "position": 0, "duration": null, "queueIndex": -1, "queueLength": 0,
             "quality": null, "error": null, "skipped": []}}}
```

#### `login-start`

Starts TIDAL's device login. The app shows `url` as a QR code, with `userCode` beside it. The service polls TIDAL;
`status.login` becomes `logged-in`, or goes back to `logged-out` with `status.loginError` when the code expires
(`expiresIn` seconds) or the login is refused. While it is pending, `status.loginPending` carries the same `url` and
`userCode`. A `login-start` while one is pending answers that pending one.

```json request
{"id": 3, "cmd": "login-start"}
```

```json answer login-start
{"id": 3, "ok": true, "url": "https://link.tidal.com/ABCDE", "userCode": "ABCDE", "expiresIn": 300}
```

#### `login-cancel`, `logout`

`login-cancel` stops a pending login (the service stops polling and tells the TIDAL module). `logout` deletes the
session and the cover cache.

```json request
{"id": 4, "cmd": "login-cancel"}
```

```json answer login-cancel
{"id": 4, "ok": true}
```

```json request
{"id": 5, "cmd": "logout"}
```

```json answer logout
{"id": 5, "ok": true}
```

#### `favorites`

`kind` is `tracks`, `albums` or `videos`. Newest first. Playlists and mixes can hold videos among their tracks
(`kind: "video"` items).

```json request
{"id": 6, "cmd": "favorites", "kind": "tracks", "offset": 0, "limit": 50}
```

```json answer favorites
{"id": 6, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false}]}
```

```json answer favorites
{"id": 27, "ok": true, "total": 1, "items": [
  {"kind": "video", "id": 143792065, "title": "Around the World", "artists": ["Daft Punk"], "album": null,
   "coverId": "a1b2c3d4-0000-4000-8000-000000000001", "duration": 175, "streamReady": true, "explicit": false}]}
```

With no internet, a list the service fetched before comes back with `"stale": true`; with none fetched before, the
answer is `offline`:

```json answer favorites
{"id": 7, "ok": true, "stale": true, "total": 1, "items": [
  {"id": 17927863, "title": "Discovery", "artists": ["Daft Punk"], "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "numberOfTracks": 14}]}
```

```json answer favorites
{"id": 8, "ok": false, "error": "offline"}
```

#### `playlists`, `playlist`

```json request
{"id": 9, "cmd": "playlists", "offset": 0, "limit": 50}
```

```json answer playlists
{"id": 9, "ok": true, "total": 1, "items": [
  {"uuid": "36ea71a8-445e-41a4-82ab-6628c581535d", "title": "Road trip", "numberOfTracks": 42, "coverId": null}]}
```

```json request
{"id": 10, "cmd": "playlist", "uuid": "36ea71a8-445e-41a4-82ab-6628c581535d", "offset": 0, "limit": 50}
```

```json answer playlist
{"id": 10, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false}]}
```

#### `album`

```json request
{"id": 11, "cmd": "album", "albumId": 17927863, "offset": 0, "limit": 50}
```

```json answer album
{"id": 11, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false}]}
```

#### `mixes`, `mix`

```json request
{"id": 12, "cmd": "mixes", "offset": 0, "limit": 50}
```

```json answer mixes
{"id": 12, "ok": true, "total": 1, "items": [{"id": "0123456789abcdef0123456789abcd", "title": "My Mix 1", "subTitle": "Daft Punk, Justice", "coverId": null}]}
```

```json request
{"id": 13, "cmd": "mix", "mixId": "0123456789abcdef0123456789abcd", "offset": 0, "limit": 50}
```

```json answer mix
{"id": 13, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": null,
   "coverId": null, "duration": 320, "streamReady": true, "explicit": false}]}
```

#### `search`

`query` is 1 to 200 characters. `kind` says what is searched for: `tracks` (the default when it is absent),
`albums`, `artists`, `playlists` or `videos`. One kind a request; the answer's `items` are that kind's objects (tracks:
track objects; videos: the same with `kind: "video"`; albums, artists, playlists: theirs), paged as every list, with
`total` for that kind. The app asks as the user types (once the typing rests for a moment) and for the kind it
shows; it searches while the car moves too (the owner's decision, 2026-11-28; the service never checked speed).

```json request
{"id": 14, "cmd": "search", "query": "daft punk", "offset": 0, "limit": 50}
```

```json request
{"id": 28, "cmd": "search", "query": "daft punk", "kind": "artists", "offset": 0, "limit": 50}
```

```json answer search
{"id": 28, "ok": true, "total": 1, "items": [{"id": 8847, "name": "Daft Punk", "coverId": "3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10"}]}
```

```json answer search
{"id": 29, "ok": true, "total": 1, "items": [
  {"id": 17927863, "title": "Discovery", "artists": ["Daft Punk"], "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "numberOfTracks": 14}]}
```

```json answer search
{"id": 30, "ok": true, "total": 1, "items": [
  {"uuid": "36ea71a8-445e-41a4-82ab-6628c581535d", "title": "Road trip", "numberOfTracks": 42, "coverId": null}]}
```

```json answer search
{"id": 31, "ok": true, "total": 1, "items": [
  {"kind": "video", "id": 143792065, "title": "Around the World", "artists": ["Daft Punk"], "album": null,
   "coverId": "a1b2c3d4-0000-4000-8000-000000000001", "duration": 175, "streamReady": true, "explicit": false}]}
```

```json answer search
{"id": 14, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": false, "explicit": false}]}
```

```json answer search
{"id": 15, "ok": false, "error": "rate-limited", "retryAfter": 30, "message": "429 from api.tidal.com"}
```

#### `artist`

An artist's tracks (TIDAL's "top tracks" of the artist, most played first), for an artist found by `search`. Track
objects, paged; `not-found` when TIDAL has no such artist.

```json request
{"id": 32, "cmd": "artist", "artistId": 8847, "offset": 0, "limit": 50}
```

```json answer artist
{"id": 32, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false}]}
```

#### `cover`

A cover as a JPEG, 320 x 320, base64. At most 128 KiB before base64. From the service's cache when it has it.

```json request
{"id": 16, "cmd": "cover", "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57"}
```

```json answer cover
{"id": 16, "ok": true, "mime": "image/jpeg", "data": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=="}
```

#### `play`, `pause`, `resume`, `next`, `prev`, `stop`

`play` replaces the queue with `tracks` (1 to 1000 ids, in order) and starts at `index`. The app sends the
ids of the list the user is in. When some of them are videos it also sends `kinds`, as long as `tracks`, each
`track` or `video` (without `kinds` every id is a track). A queue can mix both; `next`, `prev`, `pause`, `seek`
work the same for a video.

```json request
{"id": 28, "cmd": "play", "tracks": [17927864, 143792065], "kinds": ["track", "video"], "index": 1}
```

```json answer play
{"id": 28, "ok": true}
```
 `prev` restarts the track when more than 3 s have played, else goes to the
previous one. `next` on the last track and `prev` on the first are harmless. `stop` ends playback and keeps the
queue. All answer at once; the effect shows in `status`.

**The skip wait.** `next` and `prev` move `status.player.queueIndex` and `status.player.track` to the new item at
once, with `state` `loading` and `position` 0; the service starts fetching and playing it only when no further `next`
or `prev` came for 400 ms, so quick presses start one player, for the last item. A `prev` during the wait goes back
from the new item (which has played 0 s). During the wait `pause` holds it (`paused`, nothing fetched; `resume`
starts it at once), `seek` starts it at once at the position, `play` and `stop` act as always (the waiting item never
starts; after `stop` the queue stays at it).

```json request
{"id": 17, "cmd": "play", "tracks": [17927864, 17927865, 17927866], "index": 1}
```

```json answer play
{"id": 17, "ok": true}
```

```json request
{"id": 18, "cmd": "pause"}
```

```json answer pause
{"id": 18, "ok": true}
```

```json request
{"id": 19, "cmd": "resume"}
```

```json answer resume
{"id": 19, "ok": true}
```

```json request
{"id": 20, "cmd": "next"}
```

```json answer next
{"id": 20, "ok": true}
```

```json request
{"id": 21, "cmd": "prev"}
```

```json answer prev
{"id": 21, "ok": true}
```

```json request
{"id": 22, "cmd": "stop"}
```

```json answer stop
{"id": 22, "ok": true}
```

#### `seek`

Moves the playing (or paused) track to `position`, in seconds from its start (0 or more). It answers at once;
`status.player.position` continues from there, and `player.state` is `loading` while the player catches up. **A seek
while paused stays `paused`** at the new position (an app must not wait for `loading` then; a `resume` during the
catch-up shows `playing` at once). **At or past the end** the next track starts (after the last one: `idle`); a
paused track's next one starts paused. With nothing playing it is `bad-request`. How: the service starts a new player for the track with
`MGU_START_MS` (section 2); the download starts again at the file's beginning.

```json request
{"id": 25, "cmd": "seek", "position": 92.5}
```

```json answer seek
{"id": 25, "ok": true}
```

#### `prefs`

Without parameters it only reads. `videoHeight` is the picture's size asked from TIDAL: `480`, `720` (the default)
or `1080`; it applies from the next video. `quality` is `HIGH` only (AAC 320; FLAC was dropped, WORKPLAN.md F0):
it stays accepted so an app that sends it keeps working, and any other value is `bad-request`.

```json request
{"id": 23, "cmd": "prefs", "quality": "HIGH"}
```

```json answer prefs
{"id": 23, "ok": true, "prefs": {"quality": "HIGH", "videoHeight": 720}}
```

#### `log`

The service's newest log lines (at most 200, `lines` asks for fewer), oldest first, each starting with its time
(`hh:mm:ss`) and at most 300 characters after it. For
the app's QR log, so a problem in the car can be read without a computer. A line never holds a token, and no
address with a token in it.

```json request
{"id": 26, "cmd": "log", "lines": 100}
```

```json answer log
{"id": 26, "ok": true, "lines": ["17:05:07 playing track 17927864 (HIGH, aac)", "17:08:41 track 17927870: not available, skipped"]}
```

#### `exit`

Ends the service (playback stops). It starts again with the app's next connection.

```json request
{"id": 24, "cmd": "exit"}
```

```json answer exit
{"id": 24, "ok": true}
```

---

## 2. Player protocol

The service starts one player process **per track**. Next track = a new player (as Emby's player in
bmw-test-apps; gapless playback is not a goal of version 1).

| | |
|---|---|
| Started by | `service.js` as **root**; the player drops to `MGU_RUN_AS` with the groups `MGU_GROUPS` itself, before it reads a byte (Node cannot give a child extra groups). The car's sound plugin refuses root and the tools' internet uids (Emby in the car: `snd_pcm_open` "Operation not permitted" as uid 13101) |
| stdin | the track's bytes as TIDAL serves them (AAC in MP4; the player also reads FLAC, which its own tests use), from the first byte, read once, never seeked. End of input = the file is complete |
| fd 3 | commands, one a line: `pause`, `resume`, `volume <0..1>`, `quit`. Unknown lines are ignored. **fd 3 closing means `quit`**: so a player never outlives a service that died. The service keeps fd 3 open for the player's whole life |
| stdout | events, one a line: `MGU ` and a JSON object. Any other line is a log line |
| stderr | log lines |
| Output | always **48 000 Hz, stereo, 16-bit**: the player resamples itself, and does not rely on ALSA's `plug:` |

### Environment

| Variable | Default | |
|---|---|---|
| `MGU_AUDIO` | `alsa:plug:smartx:CarLifeMedia_CF_48_STEREO` | `alsa:<device>`, `null` (decode, discard), or `wav:<path>` (tests) |
| `MGU_RUN_AS` | none | user to become; started as root without it, the player refuses to run (exit 3). Started as another user, it is ignored (and logged) |
| `MGU_GROUPS` | `mgu_alsa,audio` | extra groups to take; a group the unit does not have is skipped and logged |
| `MGU_START_MS` | `0` | where playing starts, in ms from the track's start (a seek): the sound before it is decoded and thrown away, not played and not paced (as fast as the input arrives); the first `tick`'s `pos` is this position. Past the end: `end` at once. Not a whole number of ms, or negative: logged, plays from 0; over 24 h: capped. The service sends whole ms, capped at 24 h, and leaves it out for position 0 |
| `MGU_PREBUFFER_MS` | `1500` | sound queued before playing starts, and again after the input ran dry |
| `MGU_ALSA_US` | `64000` | ALSA buffer in µs |

### Events

`open` once, when the input's format is known, before the first `tick`. `codec` is `aac` or `flac` (the service
only gives it AAC). `duration` is null when the input does not say.

```json player-event
{"ev": "open", "codec": "aac", "rate": 44100, "channels": 2, "duration": 320.0}
```

`audio` when the sound device's state changes. `busy`: another player holds it; the player tries again every
second and keeps decoding into its queue meanwhile. After **30 s** without the device it gives up: `error` with code
`audio`, exit 6.

```json player-event
{"ev": "audio", "state": "open", "device": "plug:smartx:CarLifeMedia_CF_48_STEREO"}
```

```json player-event
{"ev": "audio", "state": "busy", "device": "plug:smartx:CarLifeMedia_CF_48_STEREO", "message": "Device or resource busy"}
```

`tick` every 500 ms: `pos` (seconds played), `state` (`playing`, `paused`, `buffering`), `buffered` (seconds
queued), `dropped` (sound frames lost, total). Before playing starts (the prebuffer) and while the device is not
open, the state is `buffering`. Sound the device does not take within 250 ms is dropped and counted in `dropped`;
the clock goes on.

```json player-event
{"ev": "tick", "pos": 42.5, "state": "playing", "buffered": 3.2, "dropped": 0}
```

`end` once, when the whole input has been played. Then exit code 0.

```json player-event
{"ev": "end"}
```

`error` once, last: `code` is `input` (empty or cut-off input before anything played), `decode` (not FLAC or AAC,
or broken), `audio` (the device cannot be opened, after retrying), `internal`.

```json player-event
{"ev": "error", "code": "decode", "message": "no FLAC or AAC stream found"}
```

### The video player (`tidal-video`)

A second program, for videos only: the music player `tidal-player` is not touched by video. Same protocol (stdin,
fd 3, events, exit codes, the environment above, the same sound output), with:

| | |
|---|---|
| stdin | **MPEG-TS** (H.264 + AAC-LC), as TIDAL's HLS segments are, one after another from the service; never seeked |
| `MGU_VIDEO` | `shm:<name>`: pictures go to mgu-render's frame file `/dev/shm/mgu-video-<name>` (mgu-render's PROTOCOL.md, "Video": the MGVF header, I420 or NV12, 3 slots); `null`: decoded and thrown away; default `shm:cmocan-tidal`. The file is made before the player drops root and given to the user it becomes (mgu-render takes a file of the app's uid, of root or of nobody) |
| `MGU_VIDEO_DECODER` | `auto` (default: the car's Intel Media SDK, `msdk`, when it loads, else `sw`), `msdk`, `sw` (libavcodec in software: the tests, and a car where the hardware decoder fails) |
| `MGU_BASE_MS` | the position, in ms from the video's start, of the first byte on stdin (a video started at a later HLS segment after a seek); default 0. `tick.pos` and `MGU_START_MS` are positions in the video, so they include it |
| groups | `MGU_GROUPS` also names `video` (the GPU's render node) |

`open` carries the picture found; a `video` event says how it is decoded and where the pictures go, or that there
is no picture (the sound then plays alone); ticks count pictures shown (`vframes`) and late ones left out
(`vdropped`). Picture and sound are kept in step by the sound's clock.

```json player-event
{"ev": "open", "codec": "aac", "rate": 44100, "channels": 2, "duration": null, "video": {"codec": "h264", "width": 1280, "height": 720}}
```

```json player-event
{"ev": "video", "state": "open", "decoder": "msdk", "width": 1280, "height": 720, "file": "/dev/shm/mgu-video-cmocan-tidal"}
```

```json player-event
{"ev": "video", "state": "error", "decoder": "sw", "message": "the frame file could not be made"}
```

```json player-event
{"ev": "tick", "pos": 42.5, "state": "playing", "buffered": 3.2, "dropped": 0, "vframes": 1062, "vdropped": 2}
```

**Where the picture shows** is the app's matter: the app's setting "Picture only while parked" hides the picture
while the car moves, the sound plays on. By the owner's decision (2026-11-28, task P0) it is on by default; unticked
(a choice the app keeps), the picture shows while driving too.

### Exit codes

| Code | |
|---|---|
| 0 | played to the end, or `quit` / SIGTERM (within 2.5 s, sound device closed first) |
| 2 | bad environment (after an `error` with code `internal`) |
| 3 | refused: running as root (after an `error` with code `internal`) |
| 4 | input error |
| 5 | decode error |
| 6 | audio error |

---

## 3. State files

In `/var/opt/cmocan-tidal/state/` (the folder 0700, root's). Each file is written whole (a temporary file, then a
rename) and has `"version": 1`; a file that does not parse or has another version is ignored and replaced.

### `session.json` (0600)

`expiresAt` is the access token's end in milliseconds since 1970.

```json state session
{"version": 1, "tokenType": "Bearer", "accessToken": "eyJ...", "refreshToken": "eyJ...",
 "expiresAt": 1795000000000, "userId": 123456789, "countryCode": "RO"}
```

### `prefs.json`

What the `prefs` command set: `quality` (`HIGH`) and `videoHeight` (`480`, `720` or `1080`, the
picture size asked for a video). `videoHeight` may be missing (a file written before videos, or none yet): `720`
then. Once a `prefs` command changes anything, both are written. A `videoHeight` that is not one of the three
makes the file invalid (it is replaced by the default: `HIGH`, no `videoHeight`). A file from before F0 may say
`"quality": "LOSSLESS"`: it is read as `HIGH` and the rest of it (`videoHeight`) is kept.

```json state prefs
{"version": 1, "quality": "HIGH"}
```

```json state prefs
{"version": 1, "quality": "HIGH", "videoHeight": 720}
```

### `queue.json`

The queue, so a restart of the service (or the head unit) can continue: `index` -1 with no queue, `position` in
seconds. `tracks` holds the ids of tracks and videos alike; `kinds` (as in `play`: as long as `tracks`, each `track`
or `video`) says which are videos. It is written only when the queue holds a video; without it every id is a
track. A `kinds` of another length, or with another word, makes the file invalid (it is replaced by an empty queue).

```json state queue
{"version": 1, "tracks": [17927864, 17927865, 17927866], "index": 1, "position": 42.5}
```

```json state queue
{"version": 1, "tracks": [17927864, 25958039], "kinds": ["track", "video"], "index": 1, "position": 12}
```

### `covers/`

`<coverId>.jpg`, 320 x 320, at most 128 KiB each and 20 MiB in all; the oldest removed first. Removed at `logout`.

---

## Not part of the contract

How the app shows a video's picture (task V2) is the app's alone: nothing of it is in `status`, in `prefs` or in the
players. The video player always writes whole frames at the size `player.video` says. The app draws them with the
renderer's op 19 in one of three rects (its setting `videoScale`: Best fit, Fill, Zoom; `apps/cmocan_tidal/video.js`);
a rect larger than the screen is cut by mgu-render at its surface's edges (`tests/render_video.test.js`, `make
test-render`). While a video plays, the app takes its header, bar, title and seek bar out of the frame after 4 s
and brings them back on a touch or a controller step (`apps/cmocan_tidal/kitvideo.js`).

How `service.js` talks to `client.js` (the TIDAL client running as the internet uid) is internal to the service
(task C2). The model is aurelm-tvhplayer: JSON lines on stdin/stdout, and the track's bytes in frames (stream id,
length) on fd 4, passed on to the player's stdin with the pipes' backpressure.

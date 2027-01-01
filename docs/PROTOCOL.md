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
`limit` (1 to 100, default 50): `favorites`, `playlists`, `playlist`, `album`, `mixes`, `mix`, `search`, `artist`, `queue`, and contract 7's lists. Their answers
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
| `not-available` | the track cannot be streamed in any allowed quality; for `favorite` and `radio` (contract 5): TIDAL refuses it for this item or this login | the track greyed out; skipped when playing. `favorite`: "Cannot change favourites"; `radio`: "No radio for this track" (artist) |
| `rate-limited` | TIDAL asked us to wait; `retryAfter` says how long | "Busy, try again shortly" |
| `tidal-error` | any other TIDAL failure | "TIDAL error" |
| `bad-request` | the request does not follow this contract | nothing (a bug: logged) |
| `busy` | the service is starting or a login is already running | retry |

### Objects

| Object | Fields |
|---|---|
| track or video | `kind` (`track` or `video`; absent means track), `id` (integer), `title`, `artists` (list of names), `album` (`{id, title}` or null), `coverId` (string or null), `duration` (whole seconds), `streamReady` (false: cannot be played), `explicit`, `artistId` (contract 6, optional: the first artist's id) |
| album | `id`, `title`, `artists`, `coverId`, `numberOfTracks`, `artistId` (contract 6, optional: the first artist's id) |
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
| `queueIndex` | -1 with an empty queue; with shuffle on, the place in the play order (the order `queue` gives) |
| `player.favorite` | contract 5, optional: `true` / `false` whether the item playing (track or video) is one of the account's favourites; `null` while not known (nothing playing, not looked up yet, no internet); absent from a service before contract 5. The app draws the heart from it |
| `player.shuffle`, `player.repeat` | contract 5, optional, both or neither: the play modes the `mode` command set (`false` / `off` on a fresh install); absent from a service before contract 5 |
| `prefs.normalize` | contract 5, optional: even volume (TIDAL's replay gain, section 2 `MGU_GAIN_DB`) on or off; absent from a service before contract 5 |
| `cache` | contract 5, optional; filled since contract 8. `{ahead: [{id, kind, bytes, complete}], keptBytes, keptLimit}`: the next tracks of the queue loaded ahead of play (in memory: bytes so far, complete when whole), and the songs kept in the car (their bytes; what they may take, null when that is not known or nothing is kept) |
| `prefs.keepSongs` | contract 8, optional: songs played often are kept in the car; absent from a service before contract 8 |
| `prefs.eq` | contract 10, optional: the equalizer, ten levels in dB; absent from a service before contract 10 |
| `prefs.debugLog` | contract 9, optional: the debug log is on; absent from a service with nowhere to send it to, or before contract 9 |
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

`kind` is `tracks`, `albums`, `artists` (contract 6) or `videos`. Newest first. Playlists and mixes can hold videos among their tracks
(`kind: "video"` items).

```json request
{"id": 6, "cmd": "favorites", "kind": "tracks", "offset": 0, "limit": 50}
```

```json answer favorites
{"id": 6, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false, "artistId": 8847}]}
```

```json request
{"id": 28, "cmd": "favorites", "kind": "artists", "offset": 0, "limit": 50}
```

```json answer favorites
{"id": 28, "ok": true, "total": 1, "items": [
  {"id": 8847, "name": "Daft Punk", "coverId": "3f3b2b7e-7b0b-4c4d-a8a1-6d3f1d1e2a10"}]}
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

Without parameters it only reads. `normalize` (contract 5): even volume on (`true`) or off (`false`, the default):
TIDAL's replay gain is given to the music player (section 2, `MGU_GAIN_DB`) from the next track on. `videoHeight` is the picture's size asked from TIDAL: `480`, `720` (the default)
or `1080`; it applies from the next video. `quality` is `HIGH` only (AAC 320; FLAC was dropped, WORKPLAN.md F0):
it stays accepted so an app that sends it keeps working, and any other value is `bad-request`.

```json request
{"id": 23, "cmd": "prefs", "quality": "HIGH"}
```

```json answer prefs
{"id": 23, "ok": true, "prefs": {"quality": "HIGH", "videoHeight": 720}}
```

```json request
{"id": 53, "cmd": "prefs", "normalize": true}
```

```json answer prefs
{"id": 53, "ok": true, "prefs": {"quality": "HIGH", "videoHeight": 720, "normalize": true, "keepSongs": false, "eq": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]}}
```

#### `log`

The service's newest log lines (at most 200, `lines` asks for fewer), oldest first, each starting with its time
(`hh:mm:ss`) and at most 300 characters after it. For
the app's QR log, so a problem in the car can be read without a computer. A line never holds a token, and no
address with a token in it.

`start` (added 2026-11-29, optional: an old service leaves it out, an old app ignores it): the start's lines, at
most 8, kept even when the newest 200 moved on: the service's version and its `storage:` lines (C0). A service in
the car runs for hours before a log is read, so these would be gone otherwise.

```json request
{"id": 26, "cmd": "log", "lines": 100}
```

```json answer log
{"id": 26, "ok": true, "lines": ["17:05:07 playing track 17927864 (HIGH, aac)", "17:08:41 track 17927870: not available, skipped"],
 "start": ["09:12:40 cmocan-tidal 0.1.6", "09:12:45 storage: mem 3.7G avail 2.1G; cgroup limit 256M used 38M"]}
```

### Contract 5 (phase 5, Q5, 2026-11-29): favourite, shuffle and repeat, the queue, track radio, lyrics

Seven commands and the optional status fields above (`player.favorite`, `player.shuffle`, `player.repeat`,
`prefs.normalize`, `cache`). **Compatibility:** every new status field is optional, so an app from before contract 5
reads a new service's status as before (it ignores what it does not know), and a new app reads an old service's
status (no favourite known, shuffle and repeat off, no even volume). An old service answers the new commands with
`bad-request` (an unknown command); the app shows nothing for it. No new error code. A request's `id` is the
request's, so the item a command is about is `itemId` (a track's or a video's id, with `kind`) or `trackId` (tracks
only).

#### `favorite`

Adds the item to the account's favourites (`on: true`) or takes it out (`on: false`). `kind` is `track` or `video`
(their ids are separate at TIDAL), `itemId` its id. The answer says what it is now; `status.player.favorite`
follows when the item is the one playing, and the favourites lists (`favorites`) are asked from TIDAL again (not
from the service's cache). Doing what is already so is fine (ok, nothing changes). `not-found`: TIDAL has no such
item; `not-available`: TIDAL refuses the change (the device login may not be allowed to write: checked in the car,
task F1); `offline`, `rate-limited`, `tidal-error` as everywhere.

```json request
{"id": 40, "cmd": "favorite", "kind": "track", "itemId": 17927864, "on": true}
```

```json answer favorite
{"id": 40, "ok": true, "favorite": true}
```

```json answer favorite
{"id": 41, "ok": false, "error": "not-available", "message": "403 from users/<id>/favorites/tracks"}
```

#### `mode`

Sets shuffle (`true` / `false`) and repeat (`off`, `all`, `one`), each optional; without either it only reads. Kept
in `prefs.json` (section 3), so they survive a restart; shown in `status.player`. The answer has both.

- **Shuffle on** keeps the item playing where it is (it plays on) and shuffles the rest of the queue after it; the
  play order is what `queue`, `queueIndex`, `next` and `jump` mean from then on. **Previous** goes back through what
  was played. **Shuffle off** brings back the order the queue was made in, the item playing kept (playing on, at its
  place in that order). A new `play` or `radio` with shuffle on is shuffled the same way: the chosen item first.
  (F2: "the rest" is every other item of the queue, so the item playing becomes the first of the play order,
  `queueIndex` 0, and `next` reaches each other item once. `prev` with nothing played before since the last `play`:
  the item before in the made order with shuffle off, the item again with shuffle on; past 3 s, the item again, as
  always.)
- **Repeat `all`**: after the last item the first (also for `next` on the last); **`one`**: the item playing starts
  again at its end (`next` and `prev` still move, and the new one repeats; an item TIDAL cannot give is skipped, not
  tried again); **`off`**: after the last item playback stops (`idle`), as before. A queue in which nothing can be
  played stops after one round, whatever repeat says.

```json request
{"id": 42, "cmd": "mode", "shuffle": true}
```

```json answer mode
{"id": 42, "ok": true, "shuffle": true, "repeat": "off"}
```

```json request
{"id": 43, "cmd": "mode", "repeat": "one"}
```

#### `queue`

The queue the service plays, paged (`offset`, `limit` as every list), in **play order**: `items` are track and video
objects (section "Objects"), `offset` where they start, `total` the queue's length, `index` the item playing (or
paused, or the one the queue stopped at) in the whole queue, -1 with an empty queue. An item the service cannot
describe (no internet, TIDAL has it no more) still has its place: `title` `"Track <id>"` (`"Video <id>"`),
`artists` `[]`, `album` and `coverId` null, `duration` 0. It never asks TIDAL for more than one page.

```json request
{"id": 44, "cmd": "queue", "offset": 0, "limit": 50}
```

```json answer queue
{"id": 44, "ok": true, "total": 2, "index": 0, "offset": 0, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false},
  {"kind": "video", "id": 143792065, "title": "Around the World", "artists": ["Daft Punk"], "album": null,
   "coverId": "a1b2c3d4-0000-4000-8000-000000000001", "duration": 175, "streamReady": true, "explicit": false}]}
```

#### `jump`

Plays the queue's item at `index` (play order, as `queue` gives it), from its start; the queue stays. Past the
queue's end, or with an empty queue: `bad-request`. Answers at once; the effect shows in `status`.
(Wave A, F2 with F3: it starts at once, without next's skip wait; the item left goes into what `prev` goes back
through, as for `next`. `playNext` puts its item right after the item playing in the play order, and with shuffle
off later it stays right after that item.)

```json request
{"id": 45, "cmd": "jump", "index": 1}
```

```json answer jump
{"id": 45, "ok": true}
```

#### `playNext`

Puts one item (`itemId`; `kind` `track` or `video`, absent: a track) into the queue right after the item playing:
the newest "play next" plays first, as TIDAL's own app does. With an empty queue (or one played to its end) it
becomes the queue and plays. The answer is the queue's new length. A queue of 1000 already: `bad-request`; TIDAL
has no such item: `not-found`.

```json request
{"id": 46, "cmd": "playNext", "itemId": 143792065, "kind": "video"}
```

```json answer playNext
{"id": 46, "ok": true, "queueLength": 15}
```

```json answer playNext
{"id": 47, "ok": false, "error": "not-found"}
```

#### `radio`

Replaces the queue with TIDAL's track radio for `trackId` (`tracks/<id>/radio`, up to 100 tracks, the track itself
first: docs/live-check-results.md, L5) and plays its first item, as `play` would. The answer is the new queue's
length; the app asks `queue` for the items. `not-found`: no such track; `not-available`: TIDAL has no radio for it
(the queue is left as it was).

F6, 2026-11-29: when the track asked for is the item on (playing, paused or loading: the now-playing button), it is
not started again: it plays on where it is, as the new queue's first item, and the radio's other tracks follow it.
The queue holds each track once, the track itself first (put there if TIDAL's list has it elsewhere or not at all),
without the tracks TIDAL says cannot be streamed. When `tracks/<id>/radio` fails (an error or an empty list), the
track's own mix (`tracks/<id>` `mixes.TRACK_MIX`, read as `mix`) stands in for it (L5: the same items).

```json request
{"id": 48, "cmd": "radio", "trackId": 17927864}
```

```json answer radio
{"id": 48, "ok": true, "queueLength": 98}
```

```json answer radio
{"id": 49, "ok": false, "error": "not-available", "message": "404 from tracks/17927864/radio"}
```

#### `lyrics`

A track's lyrics (`tracks/<id>/lyrics`, L5). `lines`: the timed lines, `[{ms, text}]` in time order (`ms` whole, from
the track's start; `text` may be empty: a pause), from TIDAL's LRC `subtitles`, at most 1000 lines of at most 500
characters; null when TIDAL has no timed lyrics. `plain`: the words as text, lines separated by `\n`, at most
50 000 characters; null when none. Both null: **no lyrics for this track** (TIDAL's 404), an ok answer, not an
error. `provider`: optional, TIDAL's `lyricsProvider` (to credit it), or null. A video has no lyrics: the app asks
only for tracks. `not-found` is not used for "no lyrics".

```json request
{"id": 50, "cmd": "lyrics", "trackId": 17927864}
```

```json answer lyrics
{"id": 50, "ok": true, "provider": "MUSIXMATCH", "plain": "One more time\nWe're gonna celebrate",
 "lines": [{"ms": 0, "text": ""}, {"ms": 23730, "text": "One more time"}, {"ms": 26100, "text": "We're gonna celebrate"}]}
```

```json answer lyrics
{"id": 51, "ok": true, "lines": null, "plain": null}
```

```json answer lyrics
{"id": 52, "ok": false, "error": "offline"}
```

### Contract 6 (2026-12-29): the queue's end, favourite albums and artists, artist ids

One command, `playLast`; `favorites` has the kind `artists`; `favorite` has the kinds `album` and `artist`, and without
`on` it only reads; tracks, videos and albums carry `artistId`. **Compatibility:** `artistId` is optional and an app from
before ignores it. A service from before answers `playLast` and the new kinds with `bad-request`; the app then says that
the service needs an update (a menu's question whether an item is a favourite: nothing).

#### `favorite`, contract 6

`kind` `album` or `artist` as for `track`: `users/<id>/favorites/albums` and `/artists`, and those lists are asked from
TIDAL again. Whether the device login may write them is not checked in the car yet. Without `on` nothing changes: the
answer says whether the item is a favourite (from the ids the service keeps, read from TIDAL every 5 minutes at most).

```json request
{"id": 53, "cmd": "favorite", "kind": "album", "itemId": 17927863, "on": true}
```

```json request
{"id": 54, "cmd": "favorite", "kind": "artist", "itemId": 8847}
```

```json answer favorite
{"id": 54, "ok": true, "favorite": false}
```

#### `playLast`

Puts one item (`itemId`, `kind` as for `playNext`) at the queue's end: last in the play order, and with shuffle on last
in the made order too. The answer, the empty queue, the full one and an unknown item are as for `playNext`.

```json request
{"id": 55, "cmd": "playLast", "itemId": 17927864}
```

```json answer playLast
{"id": 55, "ok": true, "queueLength": 16}
```

```json answer playLast
{"id": 56, "ok": false, "error": "bad-request", "message": "the queue is full (1000)"}
```

### Contract 7 (2026-12-30): more to browse

Additive. A service from before answers a command it does not know, or a known field with a value it does not know, with
`bad-request`; the app then says that the service needs an update. A field it does not know it ignores, and answers as
if it were not there: so `favorites` says in its answer which `order` it is in (below).

#### `radio`, contract 7

`artistId` in place of `trackId` (one of the two, not both): the artist's radio (`artists/<id>/radio`, up to 100 tracks;
when that fails or is empty, the artist's own mix, `artists/<id>/mix`, read as `mix`). It is the new queue as TIDAL orders
it, without the tracks that cannot be streamed; when its first track is the one on, that one plays on. `not-available`:
TIDAL has no radio for this artist (the queue is left as it was).

```json request
{"id": 57, "cmd": "radio", "artistId": 8847}
```

```json answer radio
{"id": 57, "ok": true, "queueLength": 100}
```

#### `favorites`, contract 7

`order`, optional, sorts the list: `tracks` by `DATE`, `NAME`, `ARTIST`, `ALBUM` or `LENGTH`; `albums` by `DATE`, `NAME`,
`ARTIST` or `RELEASE_DATE`; `artists` by `DATE` or `NAME`; `videos` by `DATE`, `NAME` or `ARTIST`. `DATE` (when it was added;
the default) and `RELEASE_DATE` give the newest first, the others go up. TIDAL sorts, so pages follow each other in any order.
The answer has the same `order` when the request had one. Without it (a service from before contract 7) the list is in
`DATE` order whatever was asked for: the app shows it as that and says that the service needs an update.

```json request
{"id": 58, "cmd": "favorites", "kind": "albums", "order": "RELEASE_DATE", "offset": 0, "limit": 50}
```

```json answer favorites
{"id": 58, "ok": true, "total": 1, "order": "RELEASE_DATE", "items": [
  {"id": 17927863, "title": "Discovery", "artists": ["Daft Punk"], "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "numberOfTracks": 14, "artistId": 8847}]}
```

#### `artistAlbums`, `artistVideos`

An artist's albums, in TIDAL's order (`artists/<id>/albums`), or with `filter` `EPSANDSINGLES` its singles
and EPs; an artist's music videos (`artists/<id>/videos`). Album and video objects, paged; `not-found` when TIDAL has no
such artist.

```json request
{"id": 59, "cmd": "artistAlbums", "artistId": 8847, "offset": 0, "limit": 50}
```

```json request
{"id": 60, "cmd": "artistAlbums", "artistId": 8847, "filter": "EPSANDSINGLES"}
```

```json answer artistAlbums
{"id": 59, "ok": true, "total": 1, "items": [
  {"id": 17927863, "title": "Discovery", "artists": ["Daft Punk"], "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "numberOfTracks": 14, "artistId": 8847}]}
```

```json request
{"id": 61, "cmd": "artistVideos", "artistId": 8847}
```

```json answer artistVideos
{"id": 61, "ok": true, "total": 1, "items": [
  {"kind": "video", "id": 143792065, "title": "Around the World", "artists": ["Daft Punk"], "album": null,
   "coverId": "a1b2c3d4-0000-4000-8000-000000000001", "duration": 175, "streamReady": true, "explicit": false}]}
```

#### `similar`

Albums like an album, or artists like an artist (`kind` says which `itemId` is): `albums/<id>/similar`,
`artists/<id>/similar`. That kind's objects, paged. When TIDAL has none (its 404), the list is empty, not an error.

```json request
{"id": 62, "cmd": "similar", "kind": "artist", "itemId": 8847}
```

```json answer similar
{"id": 62, "ok": true, "total": 1, "items": [{"id": 4050, "name": "Justice", "coverId": null}]}
```

```json answer similar
{"id": 63, "ok": true, "total": 0, "items": []}
```

#### `browse`

TIDAL's moods and genres, page by page. Without `page` the top; `page` is an id from an earlier answer (the service makes
them; TIDAL's paths are not seen here). `kind` says what the page lists:

- `pages`: more to open, `{page, title, of}`. `of`, optional, says what is in it: `tracks`, `videos`, `albums`, `artists`,
  `playlists` or `mixes`; without it, it is a page of its own.
- `tracks` (videos too, with `kind` `video`; `of` `videos` opens such a list), `albums`, `artists`, `playlists`, `mixes`: the
  contract's objects.

A page of TIDAL's with several sections is a list of them, one with a single section is that section's list; sections of a kind
not named here are left out, so a page can be empty (`pages`, no `items`). Paged. An id stays good over a restart of the
service; one TIDAL has no page for (any more): `not-found`. `partial` `true`, optional: not all of it is there. Either a
part did not come (what TIDAL has not answered within 8 seconds is left out): the next request asks TIDAL again; or TIDAL counts
more than it gives: then the list is kept as any other.

```json request
{"id": 70, "cmd": "browse"}
```

```json answer browse
{"id": 70, "ok": true, "kind": "pages", "total": 2, "items": [
  {"page": "5b1c9f02", "title": "Moods & Activities"},
  {"page": "a07c33e1", "title": "Genres"}]}
```

```json request
{"id": 71, "cmd": "browse", "page": "5b1c9f02-91d0c7aa", "offset": 0, "limit": 50}
```

```json answer browse
{"id": 71, "ok": true, "kind": "pages", "total": 1, "items": [
  {"page": "5b1c9f02-91d0c7aa-0c4e7711", "title": "Party Playlists", "of": "playlists"}]}
```

```json answer browse
{"id": 72, "ok": true, "kind": "playlists", "total": 1, "items": [
  {"uuid": "4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e", "title": "Party", "numberOfTracks": 50, "coverId": null, "own": false}]}
```

#### `folders`, `folder`

The folders the account keeps playlists in, by name, and the playlists in one: `folderId` is an `id` from `folders`. Both paged.
They are only read: no command makes, fills, renames or removes a folder. An account without folders: no `items`, `total` 0; a
folder that is gone: `not-found`. Playlists as in `playlists`; `own` is there when their creator tells (this list of TIDAL's
does not name the ones the account made). A folder inside a folder is not listed.

```json request
{"id": 73, "cmd": "folders", "offset": 0, "limit": 50}
```

```json answer folders
{"id": 73, "ok": true, "total": 1, "items": [
  {"id": "9b0c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4", "title": "Car", "numberOfPlaylists": 2}]}
```

```json request
{"id": 74, "cmd": "folder", "folderId": "9b0c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4", "offset": 0, "limit": 50}
```

```json answer folder
{"id": 74, "ok": true, "total": 1, "items": [
  {"uuid": "4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e", "title": "Party", "numberOfTracks": 50, "coverId": null, "own": false}]}
```

#### `playlists`, contract 7

A playlist object says whether it is one of the account's own: `own` `true` or `false`; absent when it is not
certain whose it is (an artist's playlist, a type or listing TIDAL has not used before) (and from a service before contract 7). With `own` `true` in the request the answer has only the account's own
playlists, each with `own` `true` (`users/<id>/playlists`): what `playlistAdd` can add to. A service from before ignores
the field and answers with all of them, none with `own`: the app then says that the service needs an update.

```json request
{"id": 64, "cmd": "playlists", "own": true, "offset": 0, "limit": 50}
```

```json answer playlists
{"id": 64, "ok": true, "total": 1, "items": [
  {"uuid": "36ea71a8-445e-41a4-82ab-6628c581535d", "title": "Road trip", "numberOfTracks": 42, "coverId": null, "own": true}]}
```

#### `playlistAdd`

Puts a track (`trackId`) at the end of one of the account's own playlists (`uuid`). `added` `false`: it was in it already
(the service has looked), nothing changed. When the playlist was changed elsewhere meanwhile the service reads it again and tries once more. When
TIDAL's answer is lost the service looks whether the track arrived before it answers with the error. `not-available`: not
one of the account's own, TIDAL refuses the change, or it did not add the track (it has it no longer). It can take longer than other commands: an app waits up to a minute.

```json request
{"id": 65, "cmd": "playlistAdd", "uuid": "36ea71a8-445e-41a4-82ab-6628c581535d", "trackId": 17927864}
```

```json answer playlistAdd
{"id": 65, "ok": true, "added": true}
```

```json answer playlistAdd
{"id": 66, "ok": false, "error": "not-available", "message": "not one of the account's own playlists"}
```

#### `favorite`, contract 7

`kind` `playlist` (`itemId` its uuid) and `mix` (`itemId` its id), with `on` and without as for the others; the lists
`playlists` and `mixes` are asked from TIDAL again. The saved mixes come after the daily ones in `mixes`; when
not all of them come within 8 seconds (or some cannot be read) the answer has the ones that did, and `partial` `true`: the app
says that the list is incomplete, and the next request reads them all anew.

TIDAL's call that takes a saved playlist out also deletes the user's own playlists and their folders. So the service reads the
playlist and the account's whole listing of playlists first, and refuses (`not-available`, nothing sent) unless both say that it
is somebody else's: of type `USER` with another user as its creator, or `EDITORIAL` (TIDAL's own), and listed as a favourite.
The user's own, a folder, an artist's playlist, and one of any other type stay; so does every one while the listing cannot be
read to its end (then that error, or `not-available`). An app offers it only for a playlist with `own` `false`.

A playlist that lies in one of the user's folders counts as a favourite (`favorite` `true`) and is never added: TIDAL's call
names the top as the place, and could take it out of its folder. The service reads the folders before each adding and refuses
(`not-available`, nothing sent) when it is in one of them, or when they cannot be read to the end.

```json request
{"id": 67, "cmd": "favorite", "kind": "playlist", "itemId": "4b1c2d3e-0f9a-4b8c-9d7e-6f5a4b3c2d1e", "on": false}
```

```json request
{"id": 68, "cmd": "favorite", "kind": "mix", "itemId": "0123456789abcdef0123456789abcd", "on": true}
```

```json answer mixes
{"id": 70, "ok": true, "partial": true, "total": 1, "items": [
  {"id": "0123456789abcdef0123456789abcd", "title": "My Mix 1", "subTitle": "Daft Punk", "coverId": null}]}
```

```json answer favorite
{"id": 69, "ok": false, "error": "not-available", "message": "not taken out: the account's own playlist"}
```

### Contract 8 (2026-12-30): songs kept in the car

With `prefs {keepSongs: true}` (off by default) the service keeps the tracks listened to in the car (30 s at least), and plays them
from there, also with no internet. At most 2 GB, and 1 GB of the storage always stays free; when it is full the ones listened to
most stay, lately more than long ago ([keeping-songs.md](keeping-songs.md)). `keepSongs: false`, `logout` and another account's login delete them all. A track object in
a list's or the queue's answer has `saved: true` when it is kept (absent otherwise). With no internet the queue goes on with
its next track that is in memory or kept, when it comes to one that is not; a track the user chose answers as before
(`offline`). No command gives a file out.

#### `saved`

The songs kept, the last played first, paged. Works with no internet. Empty when `keepSongs` is off, and 30 days after TIDAL
last gave this account a stream address (until it does again).

```json request
{"id": 75, "cmd": "saved", "offset": 0, "limit": 50}
```

```json answer saved
{"id": 75, "ok": true, "total": 1, "items": [
  {"id": 17927864, "title": "One More Time", "artists": ["Daft Punk"], "album": {"id": 17927863, "title": "Discovery"},
   "coverId": "24f52ab0-e7d6-414d-a650-20a4c686aa57", "duration": 320, "streamReady": true, "explicit": false, "saved": true}]}
```

#### `prefs`, contract 8

```json request
{"id": 76, "cmd": "prefs", "keepSongs": true}
```

```json answer prefs
{"id": 76, "ok": true, "prefs": {"quality": "HIGH", "videoHeight": 720, "normalize": false, "keepSongs": true}}
```

### Contract 9 (2026-12-31): the debug log

With `prefs {debugLog: true}` (off by default) the service keeps what it logs, what is played, searched and asked for, and how
the head unit does, in `debug/`, and sends it by itself to the project's Sentry (`debuglog.js`; README.md lists what). Nothing
of the login is ever in it (`debugclean.js`). `debugLog: false` deletes what is kept, and so does `logout` (the setting stays as it is). `prefs.debugLog` is in `status` and in the
`prefs` answer only when the service has somewhere to send it to (`debugdest.js`); without, the request is taken and nothing changes.

```json request
{"id": 77, "cmd": "prefs", "debugLog": true}
```

```json answer prefs
{"id": 77, "ok": true, "prefs": {"quality": "HIGH", "videoHeight": 720, "normalize": false, "keepSongs": false, "debugLog": true}}
```

#### `debug`

The app's own log lines and what was done in it (at most 100: `level` `info`, `warn` or `error`, `text`, and optional `data`, an
object of numbers, texts and booleans whose names are `debugclean.js`'s), and its version, for the debug log. Cleaned as the
service's own. With the debug log off nothing is done with them; the answer is the same.

```json request
{"id": 78, "cmd": "debug", "app": "0.1.8", "lines": [
  {"level": "info", "text": "car audio: source available"}, {"level": "info", "text": "screen", "data": {"screen": "LIST", "title": "Tracks"}}]}
```

```json answer debug
{"id": 78, "ok": true}
```

### Contract 10 (2027-01-01): the equalizer

`prefs {eq: [ten levels]}`, whole dB from -12 to 12 for 31, 62, 125, 250, 500, 1000, 2000, 4000, 8000 and 16000 Hz, for this
app's sound only (the car's own sound settings are not touched). All 0 (the default) is off: the sound is not changed at all. The item playing takes a change at once, every later one from
its start (section 2, `MGU_EQ` and the command `eq`). `prefs.eq` is in `status` and in the `prefs` answer; the app sends `eq` only to a
service that has it there. Anything else than ten such numbers is `bad-request`.

```json request
{"id": 79, "cmd": "prefs", "eq": [6, 4, 0, 0, -3, 0, 0, 0, 2, -2]}
```

```json answer prefs
{"id": 79, "ok": true, "prefs": {"quality": "HIGH", "videoHeight": 720, "normalize": false, "keepSongs": false, "eq": [6, 4, 0, 0, -3, 0, 0, 0, 2, -2]}}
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
| fd 3 | commands, one a line: `pause`, `resume`, `volume <0..1>`, `eq <ten numbers>` (contract 10, as `MGU_EQ`; at once, gliding), `quit`. Unknown lines are ignored. **fd 3 closing means `quit`**: so a player never outlives a service that died. The service keeps fd 3 open for the player's whole life |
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
| `MGU_GAIN_DB` | `0` | contract 5 (even volume, task F4): a gain in dB applied to every sample before the volume, a decimal number from `-30` to `+12`. The service sends it only with `prefs.normalize` on and a track whose gain TIDAL gives (`playbackinfopostpaywall`: `trackReplayGain`, docs/live-check-results.md L5), else leaves it out. It is `trackReplayGain` (TIDAL's gain to its reference level), lowered so that `trackPeakAmplitude` times the gain is at most 1.0 (never above full scale). The player does not clip either way: a sample the gain would take past full scale is held at full scale. Not a number, or outside the range: logged, 0 dB. The video player takes it too (TIDAL gives no gain for videos: the service leaves it out) |
| `MGU_EQ` | none | contract 10 (the equalizer): ten numbers of dB from `-12` to `12`, one space between: a peak an octave wide at each of 31, 62, 125, 250, 500, 1000, 2000, 4000, 8000 and 16000 Hz, just before the volume. What they raise the loudest pitch by, together, is taken off all of the sound, so a boost makes the rest quieter instead of distorting. All 0, or absent: the sound byte for byte as without it. Not understood: logged, none. Left out by the service when all are 0. The command `eq` changes it while it plays. The video player takes it too |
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
the clock goes on. While a device that got stuck is opened anew (1.2 s, the second time 3 s) the state is `buffering` too, and `pos` may
be up to 65 ms less than in the tick before.

With an ALSA device a tick also says what the device did (contract 9, each optional; measured only, nothing depends on it):
`xruns` (times it had run dry or failed and was brought back, total), and since the tick before: `taken` (frames it took) in
`taken_ms` (of the monotonic clock: 48 a ms when its rate is right), `again` (writes it took nothing of), `part` (only a part),
`late_ms` (the longest the output thread woke after its time), `cpu_ms` and `eq_ms` (contract 10: processor time of the whole
player, and of its equalizer alone), `delay_min_ms` and `delay_max_ms` (sound it held; absent
when it was not asked).

```json player-event
{"ev": "tick", "pos": 42.5, "state": "playing", "buffered": 3.2, "dropped": 0}
```

```json player-event
{"ev": "tick", "pos": 42.5, "state": "playing", "buffered": 3.2, "dropped": 0, "xruns": 0, "taken": 24064, "taken_ms": 500.1, "again": 0, "part": 1, "late_ms": 0.4, "cpu_ms": 15.2, "eq_ms": 1.904, "delay_min_ms": 38.2, "delay_max_ms": 61.0}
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

`expiresAt` is the access token's end in milliseconds since 1970. `names` (contract 9, optional): what TIDAL's token answer calls
the account (`firstName`, `username`, ...), kept only so that the debug log can leave it out.

```json state session
{"version": 1, "tokenType": "Bearer", "accessToken": "eyJ...", "refreshToken": "eyJ...",
 "expiresAt": 1795000000000, "userId": 123456789, "countryCode": "RO"}
```

### `prefs.json`

What the `prefs` and `mode` commands set: `quality` (`HIGH`), `normalize` (contract 5: `true` / `false`; absent:
`false`), `keepSongs` (contract 8: `true` / `false`; absent: `false`), `debugLog` (contract 9, the same), `eq` (contract 10: ten levels; absent: all 0), `shuffle` (`true` / `false`; absent: `false`), `repeat` (`off`, `all`, `one`; absent: `off`) and `videoHeight` (`480`, `720` or `1080`, the
picture size asked for a video). `videoHeight` may be missing (a file written before videos, or none yet): `720`
then. Once a `prefs` command changes anything, both are written (`eq` up to a second after its last change). A `videoHeight` that is not one of the three
makes the file invalid (it is replaced by the default: `HIGH`, no `videoHeight`). A file from before F0 may say
`"quality": "LOSSLESS"`: it is read as `HIGH` and the rest of it (`videoHeight`) is kept.

```json state prefs
{"version": 1, "quality": "HIGH"}
```

```json state prefs
{"version": 1, "quality": "HIGH", "videoHeight": 720}
```

```json state prefs
{"version": 1, "quality": "HIGH", "videoHeight": 720, "normalize": true, "shuffle": true, "repeat": "all"}
```

```json state prefs
{"version": 1, "quality": "HIGH", "videoHeight": 720, "keepSongs": true}
```

```json state prefs
{"version": 1, "quality": "HIGH", "videoHeight": 720, "eq": [6, 4, 0, 0, -3, 0, 0, 0, 2, -2]}
```

A `normalize`, `eq`, `shuffle` or `repeat` of another type or word makes the file invalid, as `videoHeight` does. With
shuffle on, `queue.json` keeps the queue in play order (what `queue` answers); the order before shuffling is the
service's own matter (it may be lost at a restart: then shuffle off keeps the play order).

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

### `saved/`

The songs kept in the car (contract 8; `saved.js` has the format): `<track id>.bin`, each encrypted (AES-256-GCM), `key` and
`index.json`. The service's alone; removed when `keepSongs` is turned off, at `logout` and with another account.

### `debug/`

The debug log (contract 9; `debuglog.js` has the format): `<n>.jsonl`, 64 KB each and 5 MB in all at most (none is written with less than 1 GB free), and `state.json` (a
random id made when it was turned on). A file goes once it is sent; all of it when `debugLog` is turned off and at a logout (then a new id).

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

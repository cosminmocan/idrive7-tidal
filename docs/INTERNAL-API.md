# Internal module interfaces (stream A ↔ stream C)

The service (stream C) uses the TIDAL client (stream A) as JavaScript modules. These interfaces let C build and
test against fakes of A, and A's modules drop in with no change to C. Node 8.9.4 syntax; Promises; no npm packages.

## Where each part runs

| Process | Runs as | Holds |
|---|---|---|
| `service.js` | root | the control socket, the state folder (0700, root's), **the TIDAL module (`lib/tidal.js`)**: the session and the cover cache are written only by root |
| `client.js` | the internet uid 13150 | **only the network**: `lib/netx.js`. The service gives `createTidal` a `netx` with exactly the shape below, whose `request` goes to `client.js` over IPC (JSON lines on stdin/stdout) and whose `openStream` bytes come back in frames (stream id, length) on fd 4 |
| the player | root, then nobody (+ `mgu_alsa`, `audio`) | the sound (docs/PROTOCOL.md section 2) |

Why the TIDAL module is not in `client.js`: as uid 13150 it could not write `session.json` into the root-only state
folder, and the login must stay root's (WORKPLAN.md, decisions). The mgu-uplink lets only 13150 out, so every byte
from TIDAL still goes through `client.js`.

Ownership in `native/cmocan-tidal/`:

| Owner | Files |
|---|---|
| A | `lib/netx.js`, `lib/tidal/*.js`, `lib/tidal.js` (the entry), `cacert.pem` |
| C | `service.js`, `client.js`, `player.js`, `playback.js`, `state.js`, `sockgroup.js`, `cleanup.js`, `check.js`, `component.json`, `systemd/` |

## Errors

Every rejected Promise from A's modules is an `Error` with:

- `code`: one of the control-socket error codes in `docs/PROTOCOL.md` (`offline`, `not-logged-in`,
  `login-expired`, `not-found`, `not-available`, `rate-limited`, `tidal-error`, `bad-request`), so C passes it on
  unchanged;
- `retryAfter` (seconds, optional) with `rate-limited`;
- `status` (the HTTP status, optional), for the log.

## `lib/netx.js` (A1)

```js
const netx = createNetx({
    leasePath: '/run/mgu-uplink/lease.json',   // its "dns" list resolves names; no file = offline
    caFile: '/var/opt/cmocan-tidal/current/cacert.pem',
    // tests: resolver: (host) => Promise<ip>, ca: <PEM string>, now: () => ms
});

netx.online()                     // -> boolean: the lease file is there and lists a DNS server
netx.request({ method, url, headers, body, timeoutMs, maxBytes })
                                  // -> Promise<{ status, headers, body: Buffer, timing }>; body capped at maxBytes; timing: { dns, connect, tls, reused } (ms, contract 9)
                                  //    (default 4 MiB); rejects with code 'offline' or 'tidal-error'
netx.openStream({ url, headers, timeoutMs })
                                  // -> Promise<{ status, headers, stream: Readable, timing }> for the track's bytes;
                                  //    resolves with ANY HTTP status (the caller checks it: 200, 206, or not);
                                  //    follows up to 3 redirects; `request` never rejects because of a status;
                                  //    the caller sends "Range: bytes=<n>-" to continue after a break (TIDAL's
                                  //    stream servers answer 206, docs/live-check-results.md);
                                  //    the stream errors (never just ends) when the connection breaks or
                                  //    stays idle past timeoutMs
netx.close()                      // ends kept-alive connections
```

## `lib/tidal.js` (A2 to A6)

```js
const tidal = createTidal({
    netx,
    sessionFile: '/var/opt/cmocan-tidal/state/session.json',
    coverDir: '/var/opt/cmocan-tidal/state/covers',
    // tests: baseUrls: { auth, api, images }, now: () => ms
});

tidal.loggedIn()                          // -> boolean (a session is loaded)
tidal.loginStart()                        // -> Promise<{ url, userCode, expiresIn, interval }>; url starts with https://
tidal.loginPoll()                         // -> Promise<{ state: 'pending' | 'authorized' | 'expired' | 'denied' }>
                                          //    'authorized': the session is saved; never polls faster than interval
tidal.loginCancel()                       // stops a pending login: the next loginPoll() answers 'expired'
tidal.logout()                            // -> Promise: session file and cover cache deleted; stops a pending login

// lists: items are the objects of docs/PROTOCOL.md ("Objects"); total when TIDAL says
tidal.favorites(kind, offset, limit, order) // kind 'tracks' | 'albums' | 'artists' | 'videos' -> Promise<{ items, total }>
                                          //    (users/<id>/favorites/<kind>, newest first); 'videos': video items
                                          //    (kind: 'video'); another kind rejects with bad-request. order (contract 7):
                                          //    see PROTOCOL.md; absent DATE; one the kind has not: bad-request
tidal.playlists(offset, limit)
tidal.playlist(uuid, offset, limit)       // read from playlists/<uuid>/items (not /tracks): its tracks and its
                                          //    videos (kind: 'video') in the playlist's order; an item of
                                          //    another type is left out
tidal.album(albumId, offset, limit)
tidal.mixes(offset, limit)                // paged as the others (the module pages TIDAL's answer itself if
tidal.mix(mixId, offset, limit)           //    TIDAL does not), total always given; a mix's items can be videos
                                          //    too (a video mix, or a mixed list)
tidal.track(trackId)                      // -> Promise<track>: one track by id (contract object), for "now playing"
                                          //    after a restart; rejects with not-found
tidal.video(videoId)                      // -> Promise<video>: one video by id (GET videos/<id>; kind: 'video',
                                          //    album null, coverId its picture), as track() for a video in the
                                          //    queue; rejects with not-found
tidal.search(query, offset, limit, kind)  // kind 'tracks' (also when absent) | 'albums' | 'artists' | 'playlists' | 'videos':
                                          //    that kind's objects; any other kind rejects with bad-request
tidal.artist(artistId, offset, limit)     // the artist's top tracks -> Promise<{ items: tracks, total }>; not-found
// contract 7
tidal.artistAlbums(artistId, offset, limit, filter)   // filter absent or 'EPSANDSINGLES' -> { items: albums, total }; not-found
tidal.artistVideos(artistId, offset, limit)           // -> { items: videos, total }; not-found
tidal.similar(kind, id, offset, limit)    // kind 'album' | 'artist': the ones like it; TIDAL's 404 is an empty list
tidal.browse(page, offset, limit)         // moods and genres (lib/tidal/browse.js): { kind, items, total, partial | short }; page: an id from an answer,
                                          //    undefined: the top; not-found. partial: something did not come (in 8 s): ask again; short: TIDAL gives no more
tidal.playlists(offset, limit, true)      // only the account's own (users/<uid>/playlists); every playlist has own: true | false, or none
tidal.playlistAdd(uuid, trackId)          // -> Promise<true (added) | false (it was in it)>; not-available: not an own one, refused, not added
                                          //    (lib/tidal/playlist.js; ETag, one retry on a 412, a lost answer looked into)
tidal.setFavorite / isFavorite            // kinds 'playlist' (uuid) and 'mix' (id) too; a playlist is taken out only when it and the
                                          //    account's whole listing both say it is somebody else's, and put in only when it is in none of the
                                          //    folders (read each time: 2 questions + 2 for each folder, 3 at a time); else not-available, nothing sent
tidal.folders(offset, limit)              // the account's playlist folders (lib/tidal/folders.js), read only: { id, title, numberOfPlaylists }
tidal.folder(folderId, offset, limit)     // the playlists in one
tidal.mixes(offset, limit)                // the saved ones after the daily ones; partial: true when not all of those came in 8 s; read anew each time
// an answer for an account whose login is gone, or was followed by another one, never comes: login-expired or not-logged-in (lib/tidal.js forAccount)
tidal.artistRadio(artistId)               // as radio(trackId): artists/<id>/radio, else the artist's mix; not-available

tidal.streamUrl(trackId, quality)         // quality 'HIGH' -> Promise<{ url, codec: 'aac', quality: 'HIGH',
                                          //    gain: { trackReplayGain, trackPeakAmplitude } | null }>
                                          //    HIGH (AAC 320) only (F0: FLAC dropped); any other quality is
                                          //    bad-request, an answer not HIGH AAC is not-available. F4: asked
                                          //    from playbackinfopostpaywall (its BTS manifest's one address, the
                                          //    track's gain beside it); urlpostpaywall (gain null) when that is
                                          //    refused, a 5xx or unplayable; a 429 or no uplink is passed on
tidal.videoUrl(videoId, height)           // height 480 | 720 | 1080 -> Promise<{ url, quality: 'HIGH' | null }>
                                          //    (videos/<id>/urlpostpaywall, videoquality HIGH); url is TIDAL's HLS
                                          //    master playlist with every picture size: the service picks the
                                          //    variant itself (playback.js with lib/tidal/hls.js chooseVariant:
                                          //    the highest not above `height`, else the lowest); the module only
                                          //    checks height (else bad-request). No address, an encrypted one,
                                          //    401, 403 or 404: rejects with not-available
tidal.cover(coverId)                      // -> Promise<Buffer> JPEG 320x320, at most 128 KiB, cached in coverDir
```

### Contract 5 (phase 5): what wave A adds to the module

Names fixed now so F1, F4, F5 and F6 can build in parallel; each task adds its own function and its tests (against
`tests/fakes/fake_tidal.js`, which already answers lyrics, radio and playbackinfo: docs/live-check-results.md, L5).

```js
tidal.setFavorite(kind, id, on)           // F1. kind 'track' | 'video' | 'album' | 'artist' -> Promise<true | false> (what it is now):
                                          //    POST users/<uid>/favorites/<kind>s (form trackIds / videoIds / albumId / artistId) or DELETE
                                          //    users/<uid>/favorites/<kind>s/<id>; 401 / 403: not-available
                                          //    (built: lib/tidal/favorite.js; a DELETE's 404 resolves false)
tidal.isFavorite(kind, id, background)    // F1. -> Promise<boolean>: from the favourites' ids the module keeps (setFavorite puts
                                          //    its change into them at once). Read page by page, 200 ms apart, for the heart of what
                                          //    plays (background true) 1 s apart and after whatever else is asked for; again after
                                          //    5 min: the newest page, and the rest only when something changed
tidal.lyrics(trackId)                     // F5. -> Promise<{ lines: [{ms, text}] | null, plain: string | null,
                                          //    provider: string | null }>: tracks/<id>/lyrics, LRC subtitles parsed;
                                          //    a 404 resolves { lines: null, plain: null, provider: null }
tidal.radio(trackId, limit)               // F6. -> Promise<{ items: tracks, total }>: tracks/<id>/radio (the track
                                          //    itself first, as TIDAL gives it); 404: not-available
tidal.streamUrl(trackId, 'HIGH')          // F4 (built): adds { gain: { trackReplayGain, trackPeakAmplitude } | null } to
                                          //    its answer (from playbackinfopostpaywall: urlpostpaywall has no gain)
```

A 401 from TIDAL is handled inside `tidal.js` (one refresh, one retry, A3); C never sees it. A refresh TIDAL
refuses rejects with `login-expired` after the session is deleted.

## Test fakes

- A provides `tests/fakes/fake_tidal.js`: a local HTTP(S) server playing TIDAL's auth, API, images and a file
  server (stall, cut, 401, 403, 429, 5xx on demand). Used by A's tests, and by I1.
- C writes its own in-process fakes of `netx` and `tidal` with exactly the shapes above (in its tests), so it
  does not wait for A.

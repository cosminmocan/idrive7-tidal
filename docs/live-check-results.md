# Live check results (task A7)

Run 2026-11-27 on the Mac in Docker (node:8.9.4-slim, x86-64) with stream A's code (`stream-a-tidal-client`
@ (old id)), against the real TIDAL, with the owner's account. The login came from tuidal's saved device-login
session (one refresh). Recorded answers, scrubbed: `reference/live-check/fixtures/` (git ignores `reference/`).

| Question | Answer |
|---|---|
| The bundled `cacert.pem` trusts TIDAL | yes: `auth.tidal.com`, `api.tidal.com` and the stream servers |
| Refresh with tidalapi's device client | works (HTTP 200); access token valid 14 400 s (4 h); **no new refresh token returned** (not rotated) |
| `GET sessions` | works with the access token alone; gives `userId` and `countryCode` (NG from this network: TIDAL takes it from the IP) |
| Favourites | 933 tracks, listed correctly |
| Account | `PREMIUM`, `ACTIVE`, `highestSoundQuality: HI_RES` |
| **LOSSLESS with the device login** | **granted HIGH (AAC) on both `urlpostpaywall` and `playbackinfopostpaywall`**, for a track tagged `LOSSLESS` and `HIRES_LOSSLESS` |
| HIGH | AAC-LC (`mp4a.40.2`) in MP4, not encrypted (`encryptionType: NONE`), ~9.7 MB for 4 min |
| AAC file layout | top-level boxes `ftyp moov free mdat`: **index before audio, not fragmented: readable from a pipe** (risk 1 closed) |
| `Range` on the stream servers | **yes**: HTTP 206 with `Content-Range` (a broken download can continue) |
| `playbackinfopostpaywall` | answers a BTS manifest (`application/vnd.tidal.bts`) with one plain URL, the same AAC file |

## What it means

- **The device login (the QR login) gets AAC 320 at most**, whatever the subscription. tidalapi's history:
  "Add PKCE login for HiRes"; its PKCE example is the one that lists FLAC. Lossless needs TIDAL's **PKCE** login
  (a browser login that ends on a `https://tidal.com/android/login/auth?code=...` address which must be handed
  back to the program). Not tried yet.
- tuidal had the same limit (its session is a device login, `is_pkce: false`); its fallback to HIGH is silent.
- **Version 1 can be AAC 320 with the QR login**, with nothing else changed: the player (stream B) decodes AAC,
  the file can be piped, and a break can be continued with `Range`.
- Lossless is a separate step: try a PKCE login once (on the Mac), and see which stream format TIDAL gives it
  (a plain FLAC, or an MPEG-DASH manifest of FLAC segments, which the player would also have to read).

## Video (run 2026-11-27, same session, read-only)

One of the owner's 23 favourite videos (a 175 s music video tagged `MP4_1080P`), `videos/<id>/urlpostpaywall` with
`urlusagemode=STREAM`, `assetpresentation=FULL`:

| `videoquality` | Answer |
|---|---|
| `HIGH` | an HLS master playlist (`application/vnd.apple.mpegurl`) on `im-fa.manifest.tidal.com`, **no `#EXT-X-KEY`: not encrypted**. Five variants, all `avc1` (H.264) + `mp4a.40.2` (AAC-LC): 320x180 (0.46 Mbit/s), 640x360 (0.72), 854x480 (1.5), 1280x720 (3.1), 1920x1080 (6.4) |
| variant | `#EXT-X-PLAYLIST-TYPE:VOD`, `#EXT-X-TARGETDURATION:6`, 30 segments for 175 s, **MPEG-TS** segments (`.ts`, `video/mp2t`, first byte 0x47); the first 1080p segment 3.6 MB |
| `MEDIUM`, `LOW` | the same kind of HLS address |
| `AUDIO_ONLY` | an MP4 address on `amz-pr-fa.audio.tidal.com`: **the video's sound alone**, as a track |

What it means: the device (QR) login gets video, unencrypted, as MPEG-TS with H.264 and AAC: the same format
aurelmarius' `tvh-player` already plays in the car (MPEG-TS in, H.264 decoded by the car's Intel Media SDK into
mgu-render's frame file, AAC to the CarLife input). And while driving, a video can be played as `AUDIO_ONLY`, like a
track, with no picture at all.

## Phase 5, L5: lyrics, track radio, replay gain (run 2026-11-29, read-only)

Run on the Mac in Docker (node:8.9.4-slim, arm64) with `tools/live-check.js --record` (branch `q5-contract5`), the
owner's saved device-login (QR) session from `reference/live-check/`, against the real TIDAL. **GETs only**: nothing
was written to the account (no favourite changed; writing a favourite is checked in the car, task F1). Recorded
answers, scrubbed (no token, no stream address, no account id): `reference/live-check/fixtures/` (`lyrics_<id>.json`,
`track_radio.json`, `track.json`, `playbackinfo_HIGH.json`; git ignores `reference/`). The lyrics' words are not copied
here.

| Question | Answer |
|---|---|
| `GET tracks/<id>/lyrics` at `api.tidal.com/v1` with the QR login | **answers** (no need for `listen.tidal.com`). 2 of 4 tracks had lyrics; the other two **404** (`not-found`): "no lyrics" is a normal answer, not a fault |
| Its shape | `{trackId, lyricsProvider, providerCommontrackId, providerLyricsId, lyrics, subtitles, isRightToLeft}`. `lyrics`: plain text, `\n` between lines (blank lines between verses). `subtitles`: **LRC**, one line `[mm:ss.xx] text` each |
| **Timed?** | **yes**, both tracks with lyrics had timed lines (61 and 104 lines, the first at 23.7 s and 30.4 s; the plain text has a few more lines: the blank ones). The last LRC line is an empty one at the song's end. Provider: `MUSIXMATCH` (both) |
| `GET tracks/<id>/radio?limit=10` | **answers**: a page of ordinary track objects (`limit`, `offset`, `totalNumberOfItems` 98, `items`), all 10 streamable, **the track itself first** |
| The track's own mix | `GET tracks/<id>` carries `mixes: {TRACK_MIX: "<mixId>"}`; that mix (`pages/mix`, the module's `mix()`) answers 98 items too: the same radio, a fallback if `tracks/<id>/radio` ever goes |
| Replay gain, `playbackinfopostpaywall` HIGH | granted `HIGH`; **`trackReplayGain` -6.23, `trackPeakAmplitude` 0.990757, `albumReplayGain` -9.84, `albumPeakAmplitude` 0.990984** (dB and linear peak, 1.0 = full scale), beside the BTS manifest (`mp4a.40.2`, `encryptionType: NONE`, one URL) |
| Replay gain, `urlpostpaywall` HIGH (what the service uses today) | **none**: no gain field |
| Replay gain, the track object (`tracks/<id>`, also every track in lists and the radio) | `replayGain` -9.84 and `peak` 0.990757: **the album's gain with the track's peak**, not the track's gain |

### What it means for contract 5 (docs/PROTOCOL.md)

- **Lyrics** (F5): the service asks `tracks/<id>/lyrics`; `subtitles` parsed into `lines: [{ms, text}]` (timed),
  `lyrics` into `plain`; a 404 is `{lines: null, plain: null}` ("No lyrics for this track"), not an error. Timed
  lyrics are the usual case, so the scrolling view with the current line lit is worth building.
- **Track radio** (F6): `tracks/<id>/radio` with the QR login, track objects as in any list; the radio already starts
  with the track itself (the service must not add it twice). `limit` up to 100 gives the whole radio (98 here).
- **Even volume** (F4): the per-track gain is only in `playbackinfopostpaywall`. The service either moves from
  `urlpostpaywall` to `playbackinfopostpaywall` for HIGH (same file: the BTS manifest's one URL), or asks it beside
  it. The list objects' `replayGain` is the album's; usable as a fallback, not as the track's. The gain the player
  gets (`MGU_GAIN_DB`) is capped so that `trackPeakAmplitude` times the gain stays at or under 1.0.

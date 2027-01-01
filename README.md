# idrive7-tidal

A TIDAL player for BMW iDrive 7 (MGU) head units: music (AAC 320) and music videos, on the car's own screen
and speakers, with the iDrive controller, touch and the steering wheel buttons.

A personal, unofficial project. Not affiliated with TIDAL or BMW.

## What it does

- Log in by scanning a QR code with your phone.
- Your favourites (tracks, albums, artists, videos), playlists, mixes, and search with an on-screen keyboard.
- The bar on every screen: Back, Play / Pause, Home (straight to the library, while the music plays on). Next and
  previous are on the steering wheel: press to skip, hold to wind. The car's own left arrow puts the app away; the
  music plays on, and the app is where you left it.
- A Shuffle button over every track list, for the whole list.
- Hold a row (or the controller) for its menu. A track: Play next, Add to queue, Radio, Go to album, Go to artist,
  add to or remove from favourites. An album, playlist, mix or artist: Play and Shuffle; albums and artists also
  as favourites.
- Now playing: tap the artist or the album to open it.
- A widget for the home screen: what plays, with its cover and progress. (Not tried in a car yet.)
- Music and video. Video is decoded in hardware, with Best fit, Fill or Zoom. By default the picture shows only
  while parked; a setting turns that off.
- In the car's display language: English, German, Romanian, Spanish or Simplified Chinese, following the iDrive's
  own setting. Any other language shows English. Titles in Chinese are drawn as they are.
- Now playing in the instrument cluster, with the cover and a progress bar: for 10 seconds when a track or video
  starts, and at once out of the way when the car wants that place (the phone, the call list), until the next track.

## Install

Through the [MGU Store](https://github.com/robertnisipeanu/mgu-store) on the head unit: add this repository as a
source and install **TIDAL**. The Store installs the **TIDAL service** with it. Details: [docs/INSTALL.md](docs/INSTALL.md).

What changed in each release: [CHANGELOG.md](CHANGELOG.md).

## How it's built

| Part | Where | What |
|---|---|---|
| Service | `native/cmocan-tidal/` | Node 8 on the car: TIDAL login, library, queue, playback (runs the players) |
| Players | `native/tidal-player/`, `native/tidal-video/` | C++ and FFmpeg: AAC to the car's sound input; H.264 via Intel Media SDK to the renderer |
| App | `apps/cmocan_tidal/` | The screens, drawn through [mgu-render](https://github.com/robertnisipeanu/mgu-store) |
| Kit | `kit/` | The app runtime, from [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) (MIT; changes listed in `kit/ORIGIN.md`) |

The app talks to the service over a local socket ([docs/PROTOCOL.md](docs/PROTOCOL.md)).

## Develop

Everything a computer needs for it, in one go, with [mise](https://mise.jdx.dev): `mise trust && mise bootstrap`
([docs/SETUP.md](docs/SETUP.md)).

`make desktop` runs the app on your computer, in a window with the car's screen, to try it without the car:
[docs/DESKTOP.md](docs/DESKTOP.md) (needs Node, Python and Chromium, no Docker).

Everything else needs Docker only. Tests run on the computer's own CPU (x86-64, or arm64 on a Mac); the car's packages are built for
x86-64. Every push runs the tests on GitHub (`.github/workflows/test.yml`).

```sh
make lint          # ESLint, ShellCheck, Ruff; also: nothing the car's Node 8.9.4 lacks
make test          # unit tests, Node 8.9.4 and current Node
make e2e           # the real service, players and app against a fake TIDAL
make release       # publish to the Store's catalog what GitHub built and tested for the car
```

`make hooks` installs the git hooks (a secret scan before every commit and push). The Python tools that need a package
(baking fonts, rendering icons) run in `.venv`: `uv sync`, then `uv run python <tool>`.

**Another language:** copy a file of `apps/cmocan_tidal/locales/`, name the car's language in it (`hmiLanguages`,
`rhmiTexts`) and translate its `words`; `tests/app_i18n.test.js` says what is missing, has no glyph or is cut on a
screen. New letters go into the fonts with `tools/bake_locale_fonts.py`. Pictures of every screen in a language:
`node tools/screens.js preview/de de`.

## Credits

Built on idrive7-apps (the kit), robertnisipeanu's mgu-store and idrive-apps, aurelmarius (bmw-apps: the car audio
path, tvh-player) and tidalapi. Licence: GPL-3.0 ([LICENSE](LICENSE)).

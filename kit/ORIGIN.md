# kit/: origin

Copied from **github.com/cauliflowermossgrape/idrive7-apps** at commit
`f54fc279d309ca12eba129b676d755c6f02f5a06` (branch `main`), MIT licence (`kit/LICENSE`, the repository's
root `LICENSE`).

| Folder | What | Licence |
|---|---|---|
| `runtime/` | the app runtime the build copies into every app (`kit/mgu`, `canvas`, `display`, `parked`, fonts, ...) | MIT |
| `tools/` | `build.py`, `preview.js`, `emu.js`, `hu-stub.js`, `check_signals.py`, `make_icon.js`, ... | MIT |
| `platform/` | `permissions.json`, the template `build.py` puts in each package | MIT |
| `emu/` | the emulator's web page and the draw engine as WebAssembly (`emu.js` serves it) | page MIT; `emu/wasm`, `emu/web/gfx` GPL-3.0-or-later (built from mgu-render) |

Copied unchanged but for what "Our changes" below lists. Two files are ours, not the kit's: `tools/emu_video.js` (an app's
video in the emulator, below) and `tools/emu_forward.js` (runs `emu.js` inside Docker for
`make emu`: `emu.js` listens on 127.0.0.1 only, so it passes the container's published port on to it; and `emu.js`
builds with `build.py`, which wants BMW's SDK, so a `python3` first on its PATH adds `--preview-only`: the
emulator runs the staged app, no SDK and no stand-in for it are needed). Not copied (not needed by this app): `kit/renderd` (the GPU renderer's C source and
prebuilt binary: it comes with the MGU Store on the car), `kit/localization` (non-English fonts and
catalogues of the kit's fixed-language builds: this app has its own words, `apps/cmocan_tidal/locales`), `kit/icons` (the kit's own apps' icons).

BMW's SDK (`oap-sdk/`) is not part of the kit and is never in this repository. `build.py --preview-only`
stages an app without it (the preview, the emulator and the tests use that); an installable `.mgu` needs the
SDK extracted from your own head unit (`kit/tools/extract_sdk.js`, see the kit's README, section 3.1).

The kit's own `tools/test_*.js` are its tests for its own apps (they need those apps): they are kept as
they came and are not run by `make test`.

## Our changes

Kept as small as they can be, so a newer kit can be copied over them and the change made again (or dropped once
the kit has it). Each has its tests in `tests/`.

| File | Change | Why | Tests |
|---|---|---|---|
| `runtime/renderd.js` | On a connection in mgu-render's own dialect (`mgu-render/1`), pixel images (`record.js` `setImage`, op 18) are uploaded as that dialect's pictures (message 10: `id, w, h`, RGBA, sent opaque; a side of 1024 at most, a bigger one is not sent and a warning says so once), and the frame's words are sent as a copy with each op 18 in that dialect's form, `x y w h r id` (r 0). The recording itself keeps the kit's `id ver x y w h`, so the software path (`record.js` `play`) and `display.js` are untouched; the upstream dialect is sent as before. Before, the kit uploaded nothing there and logged `renderd: pixel images need the upstream dialect`: no album art in the car (docs/car-log.md, 2026-11-27, row 7). The kit at `f54fc27` (still its newest on 2026-11-27) has no such change. | The app needs `mgu-render/1` for touch and the controller on one connection, and draws covers | `tests/app_covers_gpu.test.js`; `make test-render` (`tests/render_covers.test.js`: the real mgu-render replays the app's stream) |
| `runtime/renderd.js` | Video in mgu-render/1 (mgu-render's PROTOCOL.md, "Video", IterioDev's protocol 4): X_READY's caps bit 16 is `info.video`; `setVideo(id, file)` names a player's frame file (`/dev/shm/mgu-video-<name>`), `videoOp(r, id, x, y, w, h)` records op 19 (`x y w h r id`: the newest frame fitted into the rect); a frame that draws it is preceded by message 13 (VIDEO: u32 id, the path, NUL padded) once per naming, a video forgotten goes with message 14 (DROP_VIDEO); the op walker knows op 19 (6 words), so pictures after it keep mgu-render/1's form; while a video is named the last frame is sent again when nothing went for 750 ms (a shown app talks at least once a second). Nothing changes for an app that names no video, or on the upstream dialect (it never gets 13 or 14). | The app shows TIDAL's music videos (V1c), drawn by mgu-render from the frame file the service's video player writes | `tests/app_video_gpu.test.js` |
| `runtime/record.js` | `play` (the software path) passes over op 19 (6 words) instead of stopping there: no picture in software, the rest of the frame drawn | A frame with a video drawn in the HMI's own image (the kit's fallbacks) keeps what lies over the picture | `tests/app_video_gpu.test.js` |
| `runtime/mgu.js` | `openEntry` (opening the main screen on a tile or widget tap, and at start): a refusal with `INVALID_*` (`INVALID_UUID`, `INVALID_COMPONENTID`) is asked again 0.8 s later, 3 tries for a tap (6 at start, as before), logged as an INFO line; an ERROR line only for another error (at once, no retry) or a refusal on the last try. One chain at a time, its waits included: a tap while one is under way joins it. Before, a tap got no retry at all (only the open at start was given tries), and a tap in the 0.8 s wait of the start's retries began a second chain. The kit at `f54fc27` has no such change. | The car's log (docs/car-log.md, third visit; docs/car-logs/2026-11-28-video-first-run.log 16:36:23): opened right after a popup, `openEntryState ... INVALID_UUID` and an ERROR line | `tests/kit_entry.test.js` |
| `runtime/display.js`, `runtime/gauges.js` | The slim bar where the kit runs the screen (full layout): its buttons share the width right of the back arrow column equally (`buttons()`), instead of standing at the HMI's button places (which took about half the width); with a bar, the page sits right under the header and the bar starts at the page's bottom (`_place` sets `place.barTop`, `barTop()`), so it is taller (about 79 px on 1920 x 720) and no dead strip shows between page and bar; `menuBar` slim grows its labels only up to a 60 px bar | The owner, 2026-11-28: the bar was "about half the width it should be", with dead space between it and the list (docs/ui-mock/a-tracks.png). Taps and the controller reach the kit's own bar there, not the HMI's buttons under it |
| `runtime/i18n.js`, `runtime/mgu.js` (`wireSettings`) | `use(code, words)`: another language while running (the kit has one fixed at build time), `onChange(f)`; the settings' rows are written again then; Romanian's plural rule; German and Romanian keep a text's capitals as Spanish does | The app follows the car's display language | `tests/app_i18n.test.js`, `tests/app_main.test.js` |
| `runtime/kitpages.js`, `runtime/qrlog.js` | A long text is translated whole before it is cut into lines, and Chinese may break between characters; the settings history translates its parts; "Page 1 / 3" for "Page 1 of 3" | The same | `tests/app_i18n.test.js` |
| `runtime/i18n.js` | `caseLike()` looks for a small second letter without `\p{Ll}`, which Node 8.9.4 throws at | In Spanish and Romanian, a text the kit draws with an English word in small letters stopped that page's drawing | `tests/app_i18n.test.js` |
| `runtime/sheet.js`, `runtime/display.js` | A sheet is told more of what is done to it: `act(x, y)` where the tap was, `scroll(dy, { x, y0, y })` where the finger came down and is, `move(d, true)` when the controller was pushed up or down instead of turned; the settings pass it on to an app's own sheet. A sheet that takes none of it works as before | The equalizer's sliders (`apps/cmocan_tidal/equalizer.js`): a slider goes to the finger, and pushing up raises it | `tests/app_equalizer.test.js` |
| `runtime/fonts.js`, `runtime/fonts/` | `covers(family, code point)`; for `cjk` the size that has every character of the text. `label`, `bold`, `light`, `num`: 70 accented letters added after the kit's glyphs, which are unchanged. `cjk`: our own atlas (our words at 40 px, common characters at 24 px). Made by `tools/bake_locale_fonts.py` | Titles and translations with their letters | `tests/app_i18n.test.js`, `tests/app_lists.test.js` |
| `tools/build.py` | An app's `locales/` folder is copied as it is, and gives the HMI's own text files (tile, bar, settings) their languages | The same | `tests/dist.test.js` |
| `tools/emu.js` | `--preview-only` (build without the SDK), `--data <folder>` (the app's settings elsewhere); forked with an IPC channel it says when it listens and how the app does, and ends when its parent has gone | `make desktop` (tools/desktop.js) runs it without Docker | `tests/desktop.test.js` |
| `tools/emu.js`, `emu/web/emu-app.js`, `emu/web/index.html` | `{t:'ccu', hold}`: the controller's long press (`frontRotaryEncoderPushButton` 2), key `L` | The app's row menus open on it | `tests/desktop.test.js` |
| `tools/emu.js`, `tools/emu_video.js` (new) | X_READY offers video (16); the app's VIDEO and op 19 are drawn on the page as a pixmap filled from the player's frame file | The page's draw engine opens no files | `tests/emu_video.test.js` |
| `emu/web/emu-app.js` | What the app sends is drawn once a repaint, only the newest frame (every other message still in its order; twice a second on a page that does not repaint), not each frame on arrival | WebGL without a graphics card: a slow page got frames faster than it drew them, never caught up (a repaint in 10 s, no screenshot at all) | `tests/desktop.test.js` |
| `emu/web/` | `?panel=none` and the key `P` (no side panel), `?screen` (the screen alone), `window.emu.state()` for a script; a tile without an icon shows no broken picture | `make desktop`'s window, `tools/desktop-drive.js` | `tests/desktop.test.js` |
| `tools/hu-stub.js` | `wireSettings` gets the kit's `onLanguage` | The Settings button did nothing (`ReferenceError: onLanguage is not defined`) | `tests/desktop.test.js`'s settings picture |

The Store's package leaves out what this app cannot load: the kit's unused modules, fonts and translation catalogues
(`tools/dist_app.py`, `trim`).

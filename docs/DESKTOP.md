# The app on your computer

The real app and its real service on a PC, in a window with the car's 1920 x 720 screen, with mouse and keyboard: to try
a change without going to the car. TIDAL is a fake one by default (nothing leaves your computer), or your own account.
No Docker. What only the car can show is [at the end](#what-it-cannot-prove).

`mise trust && mise bootstrap` installs all of this page's packages ([SETUP.md](SETUP.md)); by hand:

## CachyOS, Arch

```sh
sudo pacman -S --needed git make nodejs python chromium ffmpeg
git clone https://github.com/cosminmocan/idrive7-tidal.git
cd idrive7-tidal
make desktop
```

A window opens; Ctrl-C in the terminal ends everything. Google Chrome, Brave, Vivaldi or Edge do as well as Chromium
(`BROWSER_BIN=<path> make desktop` for another one); without any of them the address is printed, for Firefox too. The
first start takes up to a minute: ffmpeg makes the fake TIDAL's sound, video and covers. Without ffmpeg it starts at
once, without covers, and silent even with the players of the next chapter.

- **Debian, Ubuntu:** `sudo apt install git make nodejs python3 chromium ffmpeg` (Node 16 or newer: `node --version`).
- **macOS:** `brew install node python ffmpeg` and Chrome.

```sh
make desktop                # the fake TIDAL, logged in
make desktop LOGIN=1        # the fake TIDAL, logged out: Enter in the terminal approves the code on the screen
make desktop REAL=1         # your account
make desktop PORT=9000      # another port than 8077
make desktop OPEN=0         # no window: the address only
make desktop PLAYERS=fake   # silent, though the players are built
```

## Sound and video

Until the players are built the app is silent and shows no video: a stand-in plays each track in real time, so position,
pause, next and the queue work all the same. To hear and see it, once (a few minutes), and again when `make desktop`
says that their source is newer:

```sh
sudo pacman -S --needed base-devel nasm alsa-lib pipewire-alsa     # CachyOS, Arch
sudo apt install build-essential nasm curl pipewire-alsa            # Debian, Ubuntu
make desktop-players
```

It builds the car's two players for your computer with g++: FFmpeg from the pinned archive (its hash is checked), then
`native/tidal-player` and `native/tidal-video`, into `build/desktop/players`. The compiler settings of your system
(CachyOS' `CFLAGS`) are left out, and the car's own binaries are not touched. The folder of your clone must have no space
in its path. On macOS there are no players: they play through ALSA.

`make desktop` then uses them by itself. The sound goes to ALSA's `default` device, which `pipewire-alsa` hands to
PipeWire; `make desktop AUDIO=alsa:<device>` names another one (`aplay -L` lists them), `AUDIO=null` is silent. Videos
are decoded by the processor (the car's Media SDK is not used), 720p; their picture shows while the car stands still, as
in the car: `P`, Vehicle signals, moves it.

## Mouse and keys

| The car | Here |
|---|---|
| a finger | the mouse: click, hold (a row's menu), drag |
| the controller turned | the wheel, or `[` and `]` |
| pressed | `Enter` |
| pressed long (a row's menu) | `L` |
| pushed left, up, right, down | the arrow keys |
| the car's left arrow: puts the app away | `Backspace` |
| the home button | `H` |
| the app's tile | click it, or `O` |

`P` shows the panel: the app's log, its settings, a screenshot button, car signals (speed). The search keyboard is the
app's own: click its keys. A saved change under `apps/` or `kit/runtime/` restarts the app; one in
`native/cmocan-tidal/` needs `make desktop` again.

## Your account

`make desktop REAL=1` talks to TIDAL as the car does and shows the QR code on the app's login screen: scan it with your
phone. It is your real account: a favourite added or removed here is added or removed there. You stay logged in; the
session, the queue and the covers are in `reference/desktop/`, readable by you only, and git ignores `reference/`. Never
copy that folder anywhere public: whoever has it is logged in as you.

To log out, stop `make desktop`, then `make desktop-logout`: it deletes the folder. To end the session at TIDAL too,
remove the device in your TIDAL account's settings.

The page listens on 127.0.0.1 only. From another computer: `ssh -L 8077:localhost:8077 <this computer>`, then
<http://localhost:8077>.

## From a script

`tools/desktop-drive.js` uses the app as a person would, in a headless Chromium, and takes pictures of the screen:

```sh
node tools/desktop-drive.js 'tap 600 185' settle 'shot /tmp/tracks.png' 'tap 600 267' 'wait player.state=playing' 'status player'
```

It starts its own desktop on a free port and ends it again. `--attach` uses the `make desktop` that runs already. Without
steps it reads them from its input, one a line, and says `ok` after each. All steps are at the top of the file.

`make test-desktop` runs `tests/desktop.test.js` this way (a minute or two; with the players built also their sound, into WAV files, and a
video's picture) and leaves its pictures in
`build/desktop/shots/`. It is not part of `make test`.

## When something is wrong

| It says | Do |
|---|---|
| `port 8077 is in use` | another `make desktop` runs: stop it, or `PORT=8078` |
| `no WebGL 2 context` in the window | turn on hardware acceleration in the browser |
| no sound, and the player says `audio` in the service's log | `aplay -D default /usr/share/sounds/alsa/Front_Center.wav` (alsa-utils) must be heard first |
| the app shows an error | `P` for the app's log; the service's is `build/desktop/service.log`, with your account `reference/desktop/service.log` |

## What it cannot prove

- the car's sound: its routing, volume, other sources taking over;
- the instrument cluster, the steering wheel buttons, the home screen widget;
- video decoded by the car's hardware, drawn by its own renderer, and the car's speed (the processor here is much faster);
- which press the car's controller sends for a long press (here `L` sends the one the app expects);
- the car's languages: it is English here.

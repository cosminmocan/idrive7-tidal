# Changelog

What changes for whoever drives with it. Every release needs an entry: write it under "Unreleased", in plain words,
under "What's new" or "Bug fixes". `make release` refuses without one, puts the versions and the date over it, and
shows it on the release page. Releases before 0.1.5 are in the git history only.

## Unreleased

## App 0.1.13, service 0.1.13 (2027-01-02)

### What's new

- The app now tells you when the TIDAL service is an older version than the app, and what to do: update it in the Store, or
  restart the head unit. It says so each time you open the app, and on the equalizer's page, which may do nothing until then.
- For developers: the debug log now also says when the equalizer is opened and how its sliders are set.

## App 0.1.12, service 0.1.12 (2027-01-02)

### Bug fixes

- An update now takes effect at once. Until now the old TIDAL service could go on running after an update, until it had not been used for
  ten minutes or the head unit restarted, and new things in the app (such as the equalizer) did not work until then. Music
  that plays during an update now stops: press play to go on.
- A new version that does not work is now noticed, and the Store goes back to the one before.
- "Undo update", or an install from another source, no longer cuts the app off from its service. Two things remain once, when coming
  from 0.1.11 or older: update from the source you used before, not from another one, and if you undo this update, restart
  the head unit afterwards.

## App 0.1.11, service 0.1.11 (2027-01-02)

### What's new

- A ten-band equalizer, at the bottom of Settings: a slider each from 31 Hz to 16 kHz, 12 dB up or down, by touch or with the
  controller. A change is heard while you make it. It is only for this app: the radio, Bluetooth and the car's own sound settings
  stay as they are. What you raise does not distort: the rest gets quieter instead, so turn the volume up if you need to. Off at
  first.

- "Keep songs" chooses better. Until now a song was kept after you played it to its end twice. Now a song is kept the first time you
  really listen to it (30 seconds or more) while there is room. When the 2 GB are full, the songs you play most stay, and what
  you play these weeks counts for more than what you played months ago. Songs you skip at once are never kept. It is still
  off until you turn it on in Settings, 1 GB of the car's storage always stays free, and the songs kept so far stay.

- For developers: with the debug log on, the app and the service also tell how long things take (drawing, a press to its picture, start-up, answers) and
  more of how the head unit does (storage and network traffic, signal strength, memory limits). `node tools/perf-report.js` puts two
  releases next to each other and says what got slower or fails more often. It also tells what
  the equalizer costs the processor, for each song. Still off by default, with nothing told of
  the time it was off (only how long the app and the service took to start), and still nothing of the login, names, places or the VIN.

## App 0.1.10, service 0.1.10 (2027-01-01)

### Bug fixes

- Choppy, lagging sound after the car has slept: the app now notices it within about two seconds and restarts its connection
  to the speakers by itself. You hear a pause of about a second, then the song goes on where it was. It tries twice a song at
  most. This is made from what the debug log showed, and is not yet proven in the car; the debug log now says whether it helped.

## App 0.1.9, service 0.1.9 (2026-12-31)

### What's new

- A debug log, to help find faults. It is off by default, and Settings does not show it by itself. While it is on, the app
  records what you play and search, what you open and press in the app, the faults it meets, how downloads go, and how the
  car's computer is doing (memory, storage, processor, temperature), and sends that by itself, over the car's internet, to
  the app's developer through Sentry (sentry.io).
- The debug log never contains your TIDAL login, account name or mail, Wi-Fi names or passwords, the car's chassis number,
  where the car is, or your phone's name, number or contacts.
- The debug log also shows glitches in the sound, when the car's computer went to sleep and woke up, and when the app's
  connection to the speakers was made, lost or taken by another source. This is to help find why music can sound choppy after
  a long stop. That fault is not fixed yet.
- Turn the debug log off, or log out, and it is deleted from the car. What was already sent stays with Sentry.

### Bug fixes

- In Spanish and Romanian, the car could stop drawing a settings page when it had to translate a word in small letters.

## App 0.1.8, service 0.1.8 (2026-12-31)

### What's new

- The app and its service now have the same version number. Nothing else changes from the release before.

## App 0.1.6, service 0.1.7 (2026-12-30)

### What's new

- An artist's radio: in an artist's menu, and under the new More button over an artist's tracks.
- More also opens an artist's albums, singles and EPs, videos, and similar artists. An artist's menu has Albums, an album's
  has Similar albums.
- Sort your favourites: the new Sort button over favourite tracks, albums, artists and videos. Each list remembers how you
  sorted it.
- Save a track to one of your playlists: Save to... in a track's menu. Favourites are the first choice there.
- Keep playlists of other people and of TIDAL, and mixes: hold one for Add to favourites or Remove from favourites. (Not yet
  playlists made by an artist.) Saved mixes are under Mixes, after the daily ones. Your own playlists can never be removed from the car.
  One that you keep in a folder already counts as a favourite and stays in its folder.
- Moods & genres, in My music under Videos: TIDAL's playlists, albums and tracks for a mood or a genre.
- Folders: when you keep playlists in folders, a button over Playlists opens them. (Only to look and play: folders are changed
  on the phone.)
- Music goes on where there is no signal: the song playing and the next two are loaded ahead. When there is still no internet
  after that, the queue goes on with its next song that is in the car.
- Songs you play often can be kept in the car: turn on "Keep songs" in Settings. A song played to its end twice is kept and
  plays without internet, from any list or from the new Available offline in My music. At most 2 GB is used, and 1 GB of the
  car's storage always stays free; the song not played for longest makes room. They are encrypted, and gone when you turn it off or
  log out. Videos are not kept.
- Nothing changes in the car: the app can also be tried on a computer, with sound and video,
  `make desktop` (docs/DESKTOP.md).

### Bug fixes

- A list that answers late, or fails after you went on, no longer replaces the screen you are on.
- A long list whose next part failed while you were elsewhere loads on when you come back to it.
- A row's menu closes when its list loads again and something else has come to that row: a choice is never made for another
  item than the one it was opened on.
- What was asked for one TIDAL account is never shown after another one logged in.
- When TIDAL asks to wait, every list says so in words, and opens again after the wait. The app also asks TIDAL less often:
  your favourites are read slowly in the background, and only the newest when nothing changed.
- A short message about something that worked has a white tick, not the warning triangle.

## App 0.1.5, service 0.1.6 (2026-12-29)

### What's new

- The bar at the bottom is Back, Play / Pause and Home on every screen. Next and previous are on the steering wheel.
- The car's left arrow puts the app away. The music plays on, and the app opens again where you left it.
- Hold a track (a finger, or the controller) for its menu: Play next, Add to queue, Radio, Go to album, Go to artist,
  add to or remove from favourites.
- Hold an album, playlist, mix or artist to play or shuffle all of it. Albums and artists can also be favourites.
- A Shuffle button over every track list.
- Favourite artists in My music.
- Now playing: tap the artist or the album to open it.
- A widget for the home screen: what plays, with its cover and progress. Not tried in a car yet.
- The app follows the car's language: German, Romanian, Spanish and Simplified Chinese, else English. Titles keep their
  accents, and common Chinese characters are shown.

### Bug fixes

- A temporary TIDAL error no longer logs you out.
- The part that talks to TIDAL is always started again after a failure; it used to be given up after a few.
- A long pause or a slow connection no longer ends a track when its address expires more than once.
- Waiting times are right when the car's clock jumps.
- A track that is fully loaded no longer holds up the next download.
- The QR log always has the service's start lines.

# An interface like BMW's own apps: the proposal (U1, step 1)

> **Changed since (2026-12-29, the owner):** the bar is **BACK, PLAY / PAUSE, HOME** on every screen; next and previous
> are the steering wheel's. The HMI's left arrow only puts the app away. The rules in force are in the last section,
> "Back, Home and the row menus"; where the sections before it name PREVIOUS / NEXT or the back arrow trial, they
> are the history.

The owner, after the first install: "the app feels very homebrew, the design of it is a bit counter intuitive; could
its interface resemble the original iDrive 7 apps more?"

This is a proposal with pictures. No app code is changed. The owner approves or changes it; then step 2 builds it
(WORKPLAN.md section 9, U1).

- Pictures: `docs/ui-mock/*.png`, 1920 x 720, the whole centre display. Made by `tools/ui-mock.js` with the kit's
  own canvas, fonts and themes, so they show only what the kit can draw.
  Again: `docker run --rm -v "$PWD:/w" -w /w cmocan-tidal-kit node tools/ui-mock.js` (the image `make app-preview` builds).
- In every picture the title strip's home button, the status icons, the clock and the back arrow are **BMW's
  frame, sketched** from the owner's photos with shapes of our own. The app's name and tabs in the header and the
  bar at the bottom are the kit's, placed as the kit places them.
- **How sure the findings are:** section 1 was worked out from the code (the app and the kit's
  `kit/runtime/display.js`) and from the car's log (`docs/car-log.md`: renderer `mgu-render/1` with touch and
  controller, full-screen layout). Nothing in it was tried in the car for this document. Section 6 lists a
  five-minute check that confirms it.

## 1. What is counter-intuitive today

### The cause behind most of it: two programs handle the knob, and the car uses the other one

The app has its own rules for the controller (`apps/cmocan_tidal/nav.js`): knob moves the row, press chooses, push
left goes back one level, push right opens now playing, and now playing starts with the knob on Play / Pause.

In the car these rules do not run. With the Store's renderer the kit "runs the screen" and keeps the controller for
itself (`kit/runtime/display.js:204`: the app's handler is called only when the kit does not own the screen). The
kit's rule is one long chain for the knob: **the header's tabs, then everything on the page, then the bar**
(`display.js` `_ring`, line 272). `nav.js` is used only without the renderer, and in the tests. So the tests show an
interface the car does not have.

### Screen by screen

| Where | What happens in the car | Evidence | What an iDrive user expects |
|---|---|---|---|
| Every screen | The first knob step puts the focus on the **SETTINGS tab in the header**, not on the list. Until then a press does nothing | `display.js:385`: the first turn lands on the tab of the page shown, and with no page tabs that is place 0 of the chain, Settings | The list already has a highlighted row; turning moves it |
| Every screen | **Back never goes up one level.** The HMI's back arrow and the BACK key close the app's only screen, so they leave the app. Push left moves the focus to whatever lies to the left (the SETTINGS tab from the upper rows, PLAY / PAUSE in the bar from the lower ones); a second push left from there leaves the app | The app is one RHMI state (`app.json`: one screen); `display.js:374` `_toward`, `_back` | Back = one level up, everywhere |
| Every screen | Push right from a list row jumps to **LIBRARY** in the bar (the only thing to the right of the row's centre). The app meant it to open now playing (`nav.js:34`) | `display.js` `_toward` | A push sideways does the same thing on every screen |
| Every screen | The bar shows PLAY / PAUSE, NEXT, LIBRARY. **There is no PREVIOUS** (the photos show it). The app's button is called `BTN_PREV`, and that is the kit's name for "previous page", which it removes from the bar | `display.js:50` `PAGER`, line 949 | Previous beside Next |
| Every screen | Two highlight styles at once, in two colours: the app's own cyan row (`screens.js:22`, a fixed colour) and the kit's white ring with a red glow. The car's frame is red | `screens.js:22`; `display.js` `_drawChrome` | One highlight, in the theme's colour |
| Library | LIBRARY in the bar is the only way up, and it always goes to the top and forgets the lists that were open and where the knob was in them | `model.js:269` (`stack: []`) | Up one level, position kept |
| A list just opened | **The two highlights can sit on different rows, and the press follows the ring, not the filled row.** The kit keeps its focus by the row's number ("row 2"), the app starts a new list at row 0. Open Playlists (the third row of the library): the cyan row is the first playlist, the ring is on the third, and a press opens the third. Picture: `ui-mock/today-playlists.png` | `display.js:438` (the focus is a key, never reset); `model.js` `newFrame` (`sel: 0`) | The first row is highlighted and a press opens it |
| A long list | The knob leaves the list at its ends: up into SETTINGS, down into the bar. In a list of 500 tracks the bar can be reached with the knob only by going through all 500 rows | `_ring`: one chain | The knob stays in the list; the bar is one push down |
| A track list | One line per track with three columns spread over the whole width (title left, artist in the middle, time at the far right): the eye travels 1500 px to read one row. No sign of which track is playing. Position in the list: "8 of 120" counts what is loaded, not where the knob is | `listview.js` `COLS`; `screens.js` `drawList` | Title with the artist under it; the playing track marked; "12 of 120" |
| A track list | A track that cannot be played is grey but can still be chosen; the message then covers the bottom row | `screens.js` `drawToast` (golden `screen-list-tracks-unavailable.png`) | Greyed rows are skipped by the knob; messages do not cover rows |
| A track list | Choosing a track **jumps to now playing** by itself. To pick another track of the same list with the knob: 7 steps to LIBRARY in the bar, press, 8 steps back up to the list's row, press, and scroll to the place again | `tidal.js:149` (`played`), `model.js:292` | Stay, or come back with one move |
| Now playing | Play / Pause and Next exist twice on one screen (three pills on the page, and the bar), Previous once. The knob needs 3 steps and a press to pause: SETTINGS, Previous, Pause. The app's "starts on Play / Pause" is in `nav.js` only | `screens.js:236`; `_ring` | One set of controls; press = pause |
| Now playing | Pills with words, a cyan filled pill for the main action, a cyan progress bar | `screens.js` `drawNowPlaying` | Quiet type, the theme's colour only on the focused control |
| Search | 40 keys in keyboard rows, but the knob walks them as one line: 1 to 0, then Q to P, ... The first step is SETTINGS again; Search is the 40th place. The "starts on Q" is in `nav.js` only | `screens.js:147`; `_ring` | BMW's speller: one row of letters the knob turns through |
| Texts | Letters outside ASCII lose their marks (Știrile becomes Stirile) and anything else becomes "?" (東京 Nights becomes "?? Nights"), although the kit has a Chinese font | `text.js:37`; `kit/runtime/fonts/cjk.json` | Titles as they are written |
| Login, errors | Round pills as buttons; texts centred in the middle of the screen. Works, but looks unlike the car's own messages | `screens.js` `drawLogin`, `drawError` | A message with a short list of choices under it |

## 2. The proposed structure

Three places, shown as **tabs in the header** (the kit's own tabs, as its other apps have them): **LIBRARY**,
**NOW PLAYING**, **SETTINGS**. The tab of the place shown is underlined. **The bar is the same on every screen:
PREVIOUS, PLAY or PAUSE (the word says what a press does), NEXT.**

```
LIBRARY                                   NOW PLAYING                SETTINGS
  My music ──► Favourite tracks ─────────►  (cover, title,            (the kit's own
           ──► Favourite albums ► tracks ►   progress)                 settings list,
           ──► Playlists ► tracks ───────►                             unchanged)
           ──► Mixes ► tracks ───────────►
           ──► Search (letters, results) ►
           ──► Now playing
```

### One rule for the controller on every screen

| Input | Does |
|---|---|
| Turn the knob | Moves the highlight inside the list (or along the controls). It stops at both ends and never leaves into the header or the bar. Greyed rows are skipped |
| Press | Opens the row, plays the track, presses the control |
| Push left | **Back, one level.** From My music: leaves the app, as BMW's back does |
| Push right | To NOW PLAYING while a track is on. On now playing: to the list that is playing, at the playing track |
| Push down | To the bar (it remembers its button; first time PLAY / PAUSE). Push up returns to the row left |
| Push up | From the first row: to the header's tabs (turn, press) |
| HMI back arrow, BACK key | The same as push left. This part needs a trial in the car first (section 4, option A) |
| Touch | A tap on a row, a tab or a bar button does what a press there does. A finger drags a list |
| Steering wheel | Right / left: next / previous track, as today. Long press: seek, as task S2 builds it |
| Bar: PREVIOUS, PLAY / PAUSE, NEXT | The same on every screen |

A list that is opened again shows the row it was left on. Choosing a track starts it and **stays in the list**; the
playing mark moves to it. (Question 2 below: or go to now playing, as today.)

### Per screen

**My music** (`a-home.png`)

| Input | Does |
|---|---|
| Turn | Favourite tracks, Favourite albums, Playlists, Mixes, Search, Now playing (only while a track is on; the last row, so the others never move) |
| Press | Opens the row |
| Push left | Leaves the app |

**A list of albums, playlists or mixes** (`a-albums.png`)

| Input | Does |
|---|---|
| Turn | Row by row; the next 50 load before the end is reached (as today). The caption counts the highlighted row: "2 of 23" |
| Press | Opens its tracks |
| Push left | Back to My music, on the row it was opened from |

**A track list** (`a-tracks.png`, `a-notice.png`)

| Input | Does |
|---|---|
| Turn | Row by row. A track that cannot be played is grey, says "Not available", and is skipped |
| Press | Plays from this track on (the list is the queue, as today) |
| A long title | Cut with "…"; on the highlighted row it moves sideways after a second, as BMW's lists do |
| A message ("This track cannot be played here") | In the caption line for 5 seconds, in the warning colour. It never covers a row |

**Now playing** (`a-now-playing.png`)

| Input | Does |
|---|---|
| On arrival | The focus is on PAUSE in the bar: a press pauses at once |
| Turn | PREVIOUS, PAUSE, NEXT |
| Push up | To the progress line: turn = seek (as S2 builds it), press or push down = done |
| Push left | Back to where one came from |
| Push right | The list that is playing, at the playing track |
| The page | Cover; the list's name and "3 of 14"; title, artist, album; the progress line with both times; the next track's name when the list is known; the sound quality, small. No buttons on the page: the controls are the bar's, once |

**Search** (`a-search.png`)

| Input | Does |
|---|---|
| Turn | Along one row: A to Z, 123 (digits), space, delete, OK |
| Press | Adds the letter; OK searches |
| Push down | To the results (a normal track list). Push up: back to the letters |
| Push left | Back to My music |
| Touch | A tap on a letter adds it |
| While driving | No typing, as today (the letters are grey, one line says why). The last results stay and can be played |

**Login** (`a-login.png`): the QR code on the left, as the kit's own QR page has it; two numbered steps and the
code on the right; one choice, "New code". Only SETTINGS in the header. The bar is there but has nothing to do
(the kit cannot hide it on one page only).

**Errors** (`a-error.png`): a full page only when nothing else can be shown (no internet, no service, not found):
a headline, one sentence, and the choices as a short list with the first one highlighted. Push left = back. All
other errors are the one-line message in a list's caption.

## 3. The visual rules

All sizes are in the app's own units (the page is 1600 x 520; the kit scales it by 1.164 onto the screen), so the
build uses these numbers as they are.

| | Rule |
|---|---|
| Colours | Every colour comes from the kit's theme (`ctx.theme()`), none is fixed in the app: background `bg`, text `text`, second line and captions `dim`, **focus `sel`** (red in M Tricolour, the car's theme today), messages `warn`. The theme is the app's own setting (Settings, Colour theme: M Tricolour, M Red, Ice White, Night Amber). The kit does not read the car's own colour scheme; what the owner picks there, the whole app follows. Run `THEME=m_red` or `THEME=ice` on `tools/ui-mock.js` to see the others |
| The theme's colour | Used for one thing only: where the controller is. Not for the progress line, not for "primary" buttons, not for the playing mark (those are white) |
| The highlight | One, the same everywhere: the row's plate filled with the focus colour at 26 %, a 2.5 px edge in the full colour, corners 10. Text stays white and does not move. In the bar and the header: the kit's own highlight (it is already this colour) |
| Type | The kit's fonts (Ubuntu; BMW's own font is not ours to use). Headlines `light` 50 to 54 (54 is the largest size that has all letters). Row text `label` 27 (two-line rows) or 30 (one-line rows). Second line 20, captions 24, times and counts 22. Nothing smaller than 20. No bold except the login code |
| Rows | 70 high, six on a screen, a hairline between them. Left to right: number or playing mark (48 to 100), cover 52 x 52, title over artist, time at the right edge |
| Margins | 40 left and right; captions and row text on fixed lines, the same on every list |
| Position | "3 of 120" at the top right counts the highlighted row; a thin bar at the right edge shows where one is |
| Icons | Drawn by us from lines and circles (`tools/ui-mock.js` `ICON`): heart, disc, list, bars, magnifier, the three-bar playing mark, arrows, the warning triangle. No BMW artwork, no TIDAL artwork |
| Covers | 52 px in lists (option A only), 400 px on now playing. No cover: a grey tile with a note, as today |
| Words | Short, sentence case, no full stops in rows. "Favourite tracks", not "Fav. tracks". The bar's words say what a press does ("PAUSE" while playing) |
| Letters | The fonts are baked again with the accented Latin letters (the kit's `bake_fonts.py`), and Chinese and Japanese titles use the kit's own atlas instead of "?". The pictures still show "Stirile": they use today's fonts |

## 4. The decision: who draws the lists

**A. We draw every screen, in BMW's manner** (pictures `a-*.png`).

**B. BMW's HMI draws the library and the lists; we draw only now playing, search's letters, login** (pictures
`b-*.png`, sketches: in the car these lists look exactly like the car's own, which we cannot reproduce on the Mac).

**C. A mix:** the HMI draws My music (six fixed rows, and the settings in the same list); we draw the lists.

What the kit's HMI lists are (`kit/tools/build.py`, `"kind": "menu"`): a screen made of a **fixed number of rows
decided when the app is built**. Each row is one of BMW's widgets: one line of text, two lines of text, two columns,
or a checkbox. The app can change a row's text, hide a row and grey it out. There is no list that asks the app for
rows as it scrolls in the kit, no picture in a row that we know works, and no keyboard widget.

| | A: ours, in BMW's manner | B: BMW's own lists | C: mix |
|---|---|---|---|
| Looks like BMW's | Close: same structure, our font and our highlight | **Exactly**, with the car's own font, highlight, scrolling and animation | The first screen exactly, then ours: two looks side by side |
| Back arrow and BACK key | Must be built: when the HMI closes our screen while a list is open, the app goes up one level and opens its screen again. **Not tried in the car; it may flicker.** Push left works in any case | **Native**: every list is its own screen with a parent, the HMI does it | Native from the first list to My music; inside our lists as A |
| Covers in rows | Yes | **No** (text only) | In lists yes |
| The playing track | A mark | Only as a word in the second line ("Playing") | Mark |
| A track that cannot be played | Grey, skipped by the knob, "Not available" | Greyed by the HMI (whether the knob skips it is the HMI's choice; to be seen in the car) | As A |
| Long titles | Cut, and moving on the highlighted row (we build it) | The HMI cuts them its own way | As A |
| Long lists | Any length, loaded 50 at a time without the user noticing | **A fixed pool, 50 rows per screen**; after them a row "More tracks, 51 to 100 of 120", before them "Previous 50" (picture `b-tracks-end.png`). Every page is 50 to 100 text updates sent to the HMI one by one; how long that takes in the car is not known | As A |
| Accented and Chinese letters | After the fonts are baked again | **Yes, at once**: BMW's font | Mixed |
| Search | Our row of letters | Our row of letters too (no keyboard widget), then results in an HMI list | As A |
| The bar (Previous, Pause, Next) | On every screen | **Only on now playing.** In lists: the steering wheel, or go to now playing | Not on My music |
| The theme's colour | The kit's theme | The car's own | Mixed |
| Can be seen and tested on the Mac | **Yes**: pictures compared in the tests, the emulator | **No**: the lists exist only in the car. The tests can check the texts sent, not the look | Half |
| Work | About the size of the present app's screens again: `screens.js`, `listview.js`, `nav.js` rewritten, the model's back and focus, the golden pictures; two small hooks into the kit's display (the controller, as the app already hooks its focus in `tidal.js:208`; the bar's focus) | Less drawing, but new ground: three or four HMI screens with 50 rows each in `app.json`, a paging model, texts pushed row by row, and **several visits to the car** because nothing shows on the Mac. The widget names are "known to work", not documented by BMW (`docs/rhmi-widgets.md` in the kit) | Both kinds of work, less of each |
| What it cannot do | Be pixel-identical to BMW; use BMW's font | Covers, a playing mark, the bar in lists, one smooth long list, a preview on the Mac | A single look |

One fact worth knowing: on this renderer the kit's own author stopped using HMI lists even for the settings and
draws them himself ("sheets", `kit/runtime/sheet.js`; the QR log page in the owner's photos is one). So B goes
against the direction the kit is moving in.

**Recommendation: A.** The complaint is mostly about behaviour (where the knob goes, what Back does, two
highlights), and A fixes exactly that while keeping covers, the playing mark, the bar on every screen and lists of
any length; it can also be checked on the Mac before each car visit. B would give the true BMW look for the lists,
but pays for it with no covers, lists cut into pages of 50 and development that only shows its result in the car.
The one thing B does better for certain, the HMI's own Back, is the first thing step 2 tries in the car for A; if
it cannot be made to work well, C (My music as an HMI list) is the fallback, not B.

## 5. Questions for the owner

1. **A, B or C?** (Recommended: A.)
2. **After choosing a track: stay in the list** (proposed; the playing mark moves, push right shows now playing)
   **or go to now playing** as today?
3. **The controls on now playing: the bar's PREVIOUS / PAUSE / NEXT only** (proposed: one set, BMW's toolbar
   manner, 48 px high) **or three large round buttons on the page** as well (easier to hit with a finger, but then
   they exist twice)?
4. **Track rows: two lines with a small cover, six rows on a screen** (proposed) **or one line without covers,
   seven rows**, closer to BMW's plain lists?
5. **Is "Now playing" as the last row of My music wanted**, when the NOW PLAYING tab and push right already lead
   there?

## 6. Five minutes in the car that confirm section 1

With a track playing, on the library: (1) turn the knob one step: does SETTINGS in the header light up? (2) Open
Playlists: are two different rows marked, and which one does a press open? (3) In a list, push the controller left
twice: does the app close? (4) Is there a PREVIOUS in the bar? If any answer is "no", that row of the table in
section 1 is wrong and the plan for step 2 changes with it; the proposed structure does not depend on it.

## 7. Step 2, in order (after S2, C1 and K5 are merged)

1. In the car: can the app reopen its screen one level up after the HMI's Back? (An hour; decides A or C.)
2. Tests first: the model's navigation (back one level, position kept, greyed rows skipped, stay in the list after
   play), the controller's rule table of section 2, `BTN_PREV` renamed so the bar shows it.
3. The screens from the approved pictures; the golden pictures replaced by them, drawn in the frame as here.
4. The fonts baked again; the car check of every screen with knob, touch and wheel.

## The owner's decisions (2026-11-27)

| Question | Decision |
|---|---|
| A, B or C | **A**: we draw every screen, in BMW's manner |
| After choosing a track | the proposal: **stay in the list** (the owner does not mind either way) |
| Controls on now playing | the proposal: **only the bar's PREVIOUS / PAUSE / NEXT** |
| Track rows | the proposal: **two lines with a small cover, six per screen** |
| "Now playing" as the last row of My music | left to us: **kept**, shown only while a track is loaded (it carries the track's name, and a knob-only user reaches it without leaving the list) |

## Step 2: what was built (branch phase2-u1-build)

Option A, as the pictures and the decisions above. Where it differs from the proposal, and why:

- **Push up** from a list goes to the header's tabs from any row (not only from the first): one rule, and turning
  never leaves the list. From the bar push up returns to the row; on now playing push up goes to the progress line
  first, then the tabs. Search: push up from the results goes to the letters, push down from the letters to the
  results.
- **Long titles** are cut with "..."; the sideways scroll of the highlighted row is not built.
- **Accented and Chinese letters**: the fonts are not baked again yet (step 4); text.js still turns them into plain
  letters and "?". The middle dot "·" is kept (the kit's fonts have it).
- **Touch**: a tap on a row, a choice, a letter, a tab or a bar button does what a press does. A finger dragged on
  a list moves it with the finger (task U2, apps/cmocan_tidal/listtouch.js): 12 px of movement makes it a drag,
  which never plays a row; a flick glides on a little and stops on a row; the selection stays on a row shown; near
  the end of what is loaded the next page is asked for. The row's short press flash of the kit is gone for rows
  (the app does the tap itself); the selection moving to the row and its playing mark remain.
- **Errors** that end on a page of their own (not found, busy, TIDAL error) offer "Back" only.

How the controller rule holds where the kit runs the screen (`apps/cmocan_tidal/kitfocus.js`): two methods of the
kit's display object are wrapped from the app, as tidal.js already wrapped `_focus`, and `kit/runtime` is unchanged.
`_ccu` (where the renderer's controller events go once the kit runs the screen) hands every event to the app's rule
(`nav.js`) unless one of the kit's sheets (the settings, the QR log) is open; `_drawChrome` draws no ring of its own on
the page. After every change the kit's focus is set (`_focus`) to where the app's is: the bar button or tab the kit
lights, or the page target the app highlights. Bar and tab presses from the controller go through the kit's `_click`
and `_openTab`, as a touch does. `BTN_PREV` is now `BTN_PREVIOUS` (the kit drops `BTN_PREV` from its bar as "previous
page"); `BTN_LIBRARY` is left out of the kit's bar (LIBRARY is a tab).

**HMI back:** `apps/cmocan_tidal/hmiback.js`: when the HMI hides the app's screen while a list, now playing or an error
is open, the app pops one level and opens its screen again. In the stub (tests/app_hmiback.test.js, the kit's display
with a stand-in HMI) this works. The app cannot tell the HMI's back from the home key, the media key or another app
taking the screen: all only hide it. So it is a **trial behind a setting**, "Back arrow: one level up in lists
(trial)", off by default. Push left is back one level in any case.

### Car check (what only the car can show)

| # | Do | Expected |
|---|---|---|
| 1 | Open the app, turn the knob one step | The second row of My music is highlighted (red plate); nothing lights in the header |
| 2 | Open Playlists | One highlight, on the first playlist; a press opens that one |
| 3 | In a playlist, push left twice | Playlists (on the row it was opened from), then My music; a third push left leaves the app |
| 4 | Push down, turn, press | The bar lights PREVIOUS / PAUSE / NEXT in turn; the press acts; push up returns to the row |
| 5 | Push up from a list, turn to SETTINGS, press | The kit's settings open; push left closes them; the controller is back on the row |
| 6 | Choose a track | It plays; the list stays, the playing mark (three bars) is on the track; push right opens now playing with PAUSE lit |
| 7 | Now playing: push up, turn | The progress line is highlighted; the knob winds 10 s a step, one seek after the last step |
| 8 | Bar word | PAUSE while playing, PLAY when paused or stopped, on every screen |
| 9 | Covers | Small covers in the track, album, playlist rows (placeholders while they come), the big one on now playing |
| 10 | Setting "Back arrow: one level up in lists (trial)" on; in a playlist tap the HMI's back arrow, then the BACK key | One level up, the screen comes back; note any flicker. Then press HOME in a list: does the app wrongly come back? If it does, the trial stays off (push left remains the way back) |
| 11 | Steering wheel | Short press: next / previous; long press: winds (as S2) |
| 12 | Touch | A tap on a row, a tab, a bar button, a letter acts as a press; a finger drag on the progress line seeks |
| 13 | Finger on a list (U2) | In a long playlist drag up and down slowly: the rows follow the finger without lag or jumps and nothing plays; a quick flick goes on a few rows and stops on a row (smooth, not jerky: else note it); drag to the end of what is loaded: more rows come; after a drag turn the knob: the highlight goes on from a row shown; search's results scroll too |

## Search with a keyboard (task S3, phase 4, 2026-11-28)

The owner, after the third car visit: "the search function, either show a qwerty keyboard on screen, or allow me to
use the trackpad to write letters". Decided: a QWERTY keyboard on the screen, usable while driving too (rule R9, typing
only while parked, is lifted). This replaces the one row of letters of section 2 ("Search") and `a-search.png` is now
the page as the app draws it (`tools/screens.js`, case `search-keyboard-results`; the other states are
`tests/golden/screen-search-*.png`).

**The page** (1600 x 520 units, scaled 1.164 onto the screen):

| Part | Where | What |
|---|---|---|
| The text typed | left, y 50, 900 wide | the text with a caret; on its right what the search is doing: "Searching...", "37 tracks", "The search failed", or a message |
| The keyboard | left, under it: five rows of 78 from y 114, columns of 90 | `1` to `0`; `Q` to `P`; `A` to `L`; `Z` to `M`; Clear, space, Delete. A letter key is 105 x 91 px on the screen, space 524 px wide. The keys' touch areas touch each other: no dead strips |
| The kinds | right, y 50, 570 wide | Tracks, Albums, Artists, Playlists, Videos; the one searched for is underlined |
| The results | right, under them: five rows of 78 | a cover, the name over a second line (tracks and videos: artists, album; albums: artist, number of tracks; playlists: number of tracks; artists: "Artist"), a track's time, a video's mark, the playing mark |

Why beside and not under: the page is 520 units high. A keyboard with keys a finger hits while driving needs about 390
of them; under it two result rows would be left. Beside it there are five, and the keys are still 105 px wide.

**Results as typed.** The list follows the text 700 ms after the last key (`apps/cmocan_tidal/search.js`), from two
letters on, one request for the kind shown (the contract's `search` with `kind`); the last results stay on the screen
while the next load. Choosing another kind searches it at once. The text is kept when the page is left.

**A result** does what its kind does elsewhere: a track plays (the results are the queue, the page stays), a video
plays and goes to now playing, an album or a playlist opens its tracks, an artist opens the artist's tracks (TIDAL's
top tracks of the artist; the contract's `artist`). Back from there returns to the results.

**The controller** (the one rule of section 2, with the page's three places):

| Where | Turn | Press | Up | Down | Left | Right |
|---|---|---|---|---|---|---|
| The keys (it starts on Q) | key by key in reading order, stopping at 1 and at Delete | types the key | the key above; from the digits: the tabs | the key below; from the bottom row: the bar | back to My music | the results (none yet: the kinds) |
| The results | row by row | plays or opens | the kinds | the bar | the keys | now playing, while a track is on |
| The kinds | along them | searches that kind | the tabs | the results (none: the bar) | the keys | now playing, while a track is on |

A finger anywhere does what a press there does, and the controller's highlight follows it.

**BMW's own speller** (the HMI's text input, which is where the touchpad's handwriting would be) was looked into as
a second way in (a spike; nothing of it is built):

- **Not as an RHMI component.** The kit's build knows no input component (`kit/tools/build.py` `WIDGETS`: labels,
  buttons, a checkbox, a drop-down; the staged `rhmiData` of this app has only state, title, button, checkBox,
  dropDownMenu, label), and no app code here gets the touchpad: the controller gives knob, press and tilt
  (`kit/runtime/display.js`, `frontRotaryEncoder*`), the screen gives touches through the renderer.
- **But as a use case, yes.** The MGU Store's own app opens the HMI's full-screen free-text speller through the
  SDK's use case factory: mgu-store `apps/robertn_store/src/speller.js` (`app.getUseCaseFactory()`,
  `factory.create('02076b22-d19b-4aef-9e8c-0d7305d8b88c')`, `proxy.start` with the title as parameter 4; the text so
  far comes with every keystroke as parameter 102, parameter 105 says OK was pressed; ABORTED / FAILED / COMPLETED
  without it means the speller was left). Its offline test (`tools/test_speller.js`) is written from how "the HMI's
  speller did on a test unit"; the app's drawn layer is suspended while the speller is up (`store.js` `_spell`). Our app has the same SDK object (`ctx.app`, `kit/runtime/mgu.js`) and its
  manifest already carries the `usecasemanagement` permissions the kit's build adds to every app.
- **Not known from here:** whether that speller offers handwriting on this car's touchpad (nothing in the kit or
  the Store's sources says so), and whether our manifest's narrower
  `UseCaseRegistry` entry (`useCaseIds`, `registryUpdate`, `getProvider`; the Store's is `"*"`) is enough.
- **How it would be wired, if wanted:** a key on the search page ("Handwriting"), which suspends our drawn layer,
  opens the speller with the title "Search TIDAL" and the text typed so far is replaced by what comes back on OK
  (then the normal `search-submit`); left without OK: nothing changes. About a day with its tests (a stand-in for
  the use case factory, as the Store's `tools/test_speller.js` has), and one car visit to see it.

### Car check (what only the car can show)

| # | Do | Expected |
|---|---|---|
| 1 | My music > Search | The keyboard on the left, Q highlighted; "Type a name to search TIDAL" on the right |
| 2 | Type "daft" with a finger, at a normal pace | Each letter appears at once; under a second after the last one "Searching...", then tracks on the right and their number |
| 3 | Every key once, the edge keys (1, 0, Q, P, Clear, Delete) with the thumb from the driver's seat | Each types what it shows; no key needs a second try |
| 4 | Turn the knob, press; push up, down | The highlight walks the keys in reading order; a press types; up and down change rows; from the bottom row down is the bar |
| 5 | Push right, turn, press | The highlight is on the first result; the pressed track plays; the page stays, the playing mark is on it |
| 6 | Push up, turn to Albums, press; press on an album | The albums; the album's tracks open; push left returns to the albums |
| 7 | Artists: press on one; Playlists; Videos | The artist's tracks (a playable list); a playlist's tracks; a video plays and goes to now playing |
| 8 | The same while driving (a passenger types) | Everything works as when parked |
| 9 | A name with no result ("qqqq"); the car offline | "No tracks found"; the "No internet" page |

## Now playing with six more buttons (phase 5, Q5, 2026-11-29): for the owner to approve

Pictures: `docs/ui-mock/np-phase5.png` (the row, with a favourite, shuffle on, repeat one, the controller on Repeat),
`np-lyrics.png` (the Lyrics view open; the words in it are made up), `np-queue.png` (the Queue view open, the controller
on the next track). np-phase5 is drawn by the app's own code (`tools/screens.js` case `now-playing-buttons`); in the
other two the app draws the frame and the row, and `tools/ui-mock.js` sketches the view's content (tasks F5, F3 build it).

| | Rule |
|---|---|
| The row | Six buttons under the progress line, right above the bar's PREVIOUS / PAUSE / NEXT, in the right column (the cover stays): **Favourite** (heart), **Shuffle**, **Repeat** (word: Repeat / Repeat all / Repeat one), **Radio**, **Lyrics**, **Queue**. An icon over a word, a quiet plate |
| Size | Each button's touch area is its whole slot: 170 x 88 in the page's units, about 198 x 102 px on the screen (25 x 13 mm), side by side with no dead strip; the bar's buttons stay as they are |
| States | On: white icon and word with a short white line under the word (a filled heart for a favourite). Off: grey. Not for this item: faint (Radio and Lyrics for a video). The theme's colour only where the controller is, as everywhere |
| Controller | Arrives on PAUSE as before. Push up: the row (on the button used last; the first time Favourite); turn along it; press presses. Push up again: the progress line, again: the tabs. Push down goes back the same way. Left: back (a view open: closes it first) |
| The views | Lyrics and Queue open in place of the title and the progress line; the cover, the row and the bar stay; the button of the view open is lit; pressed again (or push left) it closes |
| Moved to make room | The title, artist and album 4 to 12 px higher, the progress line from 372 to 318, "Next" now on the times' line between them; a video's note ("Video picture needs the GPU renderer") where an album would be. Over a video's picture (V2) there is no row: its overlay stays as it is |
| While driving | The row and both views work while driving (the owner's rule for this app) |

## Back, Home and the row menus (2026-12-29)

The owner: "we don't need previous / next buttons, as we can do that from the steering wheel and the left toggle; we do
need a back button, a pause button and a home button. The left arrow would simply minimise the app."

| | Rule |
|---|---|
| The bar | **BACK, PLAY / PAUSE, HOME**, the same on every screen (`BTN_BACK`, `BTN_PLAY`, `BTN_LIBRARY`; the kit draws it, `kit/runtime` is unchanged) |
| BACK | One level up, exactly as the controller pushed left (`nav.js` back); on My music it leaves the app |
| HOME | My music, on its first row, from anywhere; the lists opened are closed, the music plays on. The LIBRARY tab differs: it goes back to where the library was left |
| The HMI's left arrow | Puts the app away: the music goes on, and the app opens again where it was. The trial that turned it into "one level up" (`hmiback.js` and its setting) is removed |
| Next, previous | The steering wheel (short: skip, long: wind). In the queue view a press on a row jumps to it |
| Shuffle | A button at the right end of a track list's caption, shown when the list has something to play. Push up from the rows: the button; again: the tabs. It loads the whole list (1000 at most) and plays it shuffled from a random track |
| A row's menu | Opened by a finger held on the row or the controller's long press. A track or video: Play next, Add to queue, Radio (tracks), Go to album, Go to artist, Add to / Remove from favourites. An album, playlist, mix, artist: Play, Shuffle, Go to artist (albums), the favourites (albums, artists). Only what that row can do is offered; a list's own album or artist is left out. Rows of 70, never under the kit's header (`rowmenu.js` TOP) |
| My music | Favourite tracks, albums, artists, Playlists, Mixes, Search; below them Videos, and Now playing while a track is loaded |
| Now playing | A tap on the artist or the album opens it (a small arrow shows it can); back returns to now playing |

Not wanted (the owner): an artist page, TIDAL's own home page.

### Car check (what only the car can show)

| # | Do | Expected |
|---|---|---|
| 1 | The bar | BACK, PAUSE, HOME; each acts, from the controller and by touch |
| 2 | In a playlist tap the car's left arrow, open TIDAL again | The app was put away, the music played on, the playlist is shown again |
| 3 | Hold a track with a finger, then the controller on another | The menu; all six items readable, none under the header |
| 4 | Shuffle on a long list, by touch | Hit at the first try; "Loading...", then a random track; the wheel's next stays in that list |
| 5 | Add an album and an artist to the favourites, then remove them | TIDAL's phone app shows the same. "Can't change favourites": the QR login may not write; send a QR log |
| 6 | Now playing: tap the artist, then BACK | The artist's tracks, then now playing |
| 7 | Home screen: add the TIDAL widget, small and big; play, pause, skip; restart the car | It is in the widget list; the cover, title, artist and bar follow within a second or two; nothing is cut at the edges; a tap opens TIDAL. A placed widget makes the car start the app by itself: note whether the start of the car or the sound suffers |

## More to browse (contract 7, 2026-12-30)

| | Rule |
|---|---|
| Buttons in the caption | Up to two, at the right end of a list's caption (`captionbar.js`): the ones the list has, Shuffle always the last. Push up from the rows: the last one; the knob goes along them; up again: the tabs |
| Their menus | The plate of a row's menu, under the button; push left, BACK or a tap beside it closes only the menu |
| Sort | Over the four favourites lists: "Sort: Date added", and a menu of the ways that list can be sorted, the one in use marked. Choosing one loads the list again from its first row; each list keeps its choice (`sort.json` in the app's data folder) once it came so. When it does not come (no internet, TIDAL refuses) the rows that were there come back, with a note; a list opened in an order that cannot be had comes in date order. A list sorted anew is no longer "the list that plays" (push right on now playing) until it is in the order it plays in |
| More | Over an artist's tracks (Go to artist, now playing's artist, a search result): what else TIDAL has of the artist: Radio, Albums, Singles and EPs, Similar artists, Videos. Each opens a list; push left comes back. It is there also while the tracks load or when there are none |
| Save to... | In a track's menu, where the favourites were (a video keeps them). A list over the one the track is in: the favourites first (there at once, whatever the playlists do), then the account's own playlists. A press goes back to that list, on the same row, and says "Saving..." there; then "Added to X", "Already in X" or "Can't add to X", on whatever screen is on. Without an answer it does not claim a failure: "No answer from TIDAL yet. Check X." |
| Playlists, mixes | Favourites in the menu of a mix, and of a playlist that is certainly somebody else's (`own` false). Never on an own playlist: TIDAL's call would delete it; the service refuses too (it also reads the account's whole list of playlists first) |
| Moods & genres | The eighth row of My music. TIDAL's own pages: a row with four tiles opens another page; a section shows its kind's icon and, at the right, its word (Playlists, Tracks, ...). A page with one section is that list at once. No menu on these rows; the lists they end in are lists as any other. Push left goes one page back |
| Folders | A button over Playlists, only when the account has folders (asked each time Playlists opens; the list does not wait for it). The folders by name, the playlists in one, a playlist. Nothing in there is changed: a playlist in a folder has Play and Shuffle only, its favourites are in Playlists |
| Incomplete | At the right of a list's caption, where "Not up to date (offline)" is: TIDAL did not send all of it in time (many saved mixes). Opening the list again shows the rest |
| Row menus | An artist: Play, Shuffle, Radio, Albums, the favourites. An album: Play, Shuffle, Go to artist, Similar albums, the favourites |

### Car check (what only the car can show)

| # | Do | Expected |
|---|---|---|
| 1 | Now playing: tap the artist; More > Radio, with the controller, then by touch | The artist's radio plays; now playing says "Radio: <artist>". "No radio for this artist" on several known artists: send a QR log |
| 2 | Favourite tracks: Sort, each way in turn; the same for albums, artists and videos; close the app, open it again | Each time the list is in that order, also far down; the choice is kept. "TIDAL could not sort this list": note which one |
| 3 | An artist's More: Albums, Singles and EPs, Similar artists, Videos; hold an album: Similar albums | Each list is the right one and complete (compare a long one with the phone); an album without similar ones: "Nothing here yet."; a video plays |
| 4 | Hold a track: Save to..., a test playlist of your own; the same track again; then, from the phone, change the playlist and add another track | "Added to X", then "Already in X"; the tracks are at the end of the playlist on the phone; each time you are back on the row you came from |
| 5 | Hold a playlist of somebody else and a mix: Remove from / Add to favourites; hold one of your own playlists; hold a playlist of somebody else that lies inside a folder | They go and come back, on the phone too; your own playlist has only Play and Shuffle; the one in a folder goes too (if "Can't change favourites": note it); found again in the search it is a favourite until then, and it is never added while it is in a folder. "No answer from TIDAL yet": the note changes when it comes. Do it first with a playlist that does not matter. "Can't change favourites": send a QR log |
| 6 | My music > Moods & genres: a mood, a section of it, play something; a genre the same way; push left back to My music | Each page has rows; compare one mood with the phone (sections missing, lists cut short: note which). An empty page says "Nothing here yet.": send a QR log |
| 7 | On the phone put a playlist of your own and one of somebody else into a folder. My music > Playlists: Folders over the list; a folder, a playlist in it, play it; hold a playlist there; push left back to My music | The folders and what is in them are the phone's; Play and Shuffle are all a playlist there offers; each push goes one up. Are the playlists in folders in Playlists too? Note it (`tools/live-check.js` counts it). Without folders there is no button |

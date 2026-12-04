# Piano Kiosk

The Piano Kiosk is a dedicated, always-on touch app that lives on a tablet bolted to a
digital piano. It turns the instrument into a self-contained learning and play station:
the player sits down, the screen lights to a live keyboard, and from one home menu they
can watch video courses, follow sheet music, jam to albums, record themselves, drive a
beat machine, or trigger note-driven games — all reacting in real time to the keys they
press. It is a sibling of the Fitness app: a full-screen surface outside the general
screen framework, built for one room, one instrument, and a finger or a falling chord as
the only input it needs.

This document is the map of the whole stack — the runtime it lives in, the app that
renders, the MIDI pipeline that feeds it, the sound path, the modes, and the backend it
talks to. For the physical build and tablet provisioning see `ops:docs/reference/piano/kiosk-setup.md`;
for the game engines see [piano-games.md](./piano-games.md).

---

## The stack at a glance

```
  ┌─────────────────────────────────────────────────────────────┐
  │  Tablet (SM-T590, Android 10) — Fully Kiosk Browser          │
  │  full-screen WebView · window.fully JS interface             │
  │  ┌───────────────────────────────────────────────────────┐  │
  │  │  Piano SPA  (React, route = /piano)                    │  │
  │  │   chrome · home menu · 8 modes · games                 │  │
  │  │   ▲ MIDI context     ▲ sound context   ▲ playback ctx  │  │
  │  └───┬───────────────────┬──────────────────┬────────────┘  │
  │      │ Web MIDI (BLE)    │ MIDI out          │ WebSocket     │
  └──────┼───────────────────┼──────────────────┼───────────────┘
         │                   │                  │
   WIDI Master         the piano's         DaylightStation backend
   BLE-MIDI adapter    onboard voices      (config · Plex · devices ·
   → the piano                            studio takes · screen control)
```

Four layers cooperate:

1. **The kiosk runtime** — Fully Kiosk Browser (FKB) hosts the SPA full-screen and exposes
   a `window.fully` JavaScript interface for system actions (launch an Android settings
   screen, restart the WebView, manage the back button). FKB is what makes a web app behave
   like a fixed-function appliance.
2. **The SPA** — a React single-page app rooted at `/piano`. It owns routing, the persistent
   chrome, the home menu, and the eight modes. It never unmounts; modes mount and unmount
   beneath it as the player navigates.
3. **The MIDI + sound path** — the browser reads the piano over Web MIDI (delivered via a
   WIDI Master Bluetooth-MIDI adapter), turns raw bytes into a live note stream every part
   of the UI can subscribe to, and sends voice and effect changes back out to the piano (or
   to a local rendering bridge).
4. **The backend** — DaylightStation serves the piano's configuration, proxies Plex media
   for the content modes, controls the tablet screen for the screensaver, and persists
   studio recordings.

---

## Entry and routing

The app mounts once at `/piano` and stays mounted for the life of the kiosk. Above the
router it installs the things that must outlive any single view: the configuration
provider, body theming, and the render watchdog. Routing then branches on how many pianos
the household has. A single-piano household serves every mode directly under `/piano`
(no piano id in the URL); a multi-piano household keeps a chooser at `/piano` and gives
each instrument its own `/piano/<pianoId>` subtree, one kiosk per piano. Everything below
resolves a `basePath` from this decision and navigates relative to it, so the same mode
code works whether or not a piano id is present in the path.

Each piano resolves its configuration and then wraps its subtree in the MIDI, sound, and
playback providers before rendering the shell. The shell is the persistent chrome plus a
route table — one route per mode, with data-rich views carrying their identifiers in the
URL (a course and lecture, an album and track, a score). Because that state lives in the
route, a deep view survives a reload and a hardware back press walks the player back out
one level at a time rather than dumping them at the menu.

---

## Configuration

A piano's behaviour is data, not code. The household keeps one piano configuration file
that the backend serves to the app on load; the app resolves a single piano's settings by
layering its per-piano overrides over shared defaults over built-in fallbacks. The result
describes the keyboard's note range, which MIDI input to prefer, the hardware device
profile, the Plex collections that feed the content modes, the note combinations that
launch each game, the inactivity timeout, the optional screensaver, the optional evening
curfew, and an optional "open Bluetooth settings" affordance for re-pairing.

Two ideas keep this clean. First, **nothing about the host platform is assumed** — the
Bluetooth-settings launcher, for example, is configured per piano rather than hard-coded,
so a non-Android client simply omits it. Second, **the served file is the one the app
reads** — a piano can have more than one configuration file in the data tree, but only the
one the backend endpoint parses takes effect, so kiosk settings must land in that file to
matter.

---

## The MIDI pipeline

A single hook is the MIDI authority for the whole app. On mount it requests Web MIDI
access, binds the preferred input (the keys arrive over Bluetooth through a WIDI Master
adapter, so the browser only ever sees an already-paired port), and begins translating
incoming messages into two shared structures: a live map of currently-held notes and a
rolling history of recent note events with start and end times. Note-on adds to both;
note-off closes the matching history entry; control changes such as the sustain pedal and
the onboard reverb/chorus selectors update their own state. A periodic sweep trims notes
that never received an end and discards history old enough that no visualization still
needs it, which keeps the falling-note display honest without unbounded growth.

That stream is published through a context, so every consumer — the home-screen keyboard,
the waterfall, the chord staff, the games, the studio recorder, the MIDI monitor — reads
the *same* notes from the *same* source. The same hook also owns MIDI **output**: program
and bank changes to pick a voice, control changes for effects, local-control toggles, an
all-notes-off panic, and scheduled playback for replaying a recorded take back through the
instrument. On a development machine with no hardware attached, number-row keys stand in
for MIDI notes so the UI can be exercised without a piano.

> **The real transport is more involved than "Web MIDI both ways."** On the kiosk, MIDI
> **IN** is read natively by the piano-bridge APK and relayed to the browser over WebSocket
> (bridge-first, with a Web-MIDI fallback for non-kiosk clients), while MIDI **OUT** is a
> direct browser Web MIDI write — two different transports over one shared BLE device. For
> the full topology, the reasoning behind every choice, the compromises, the resilience
> risks, and the debugging playbook, see **[midi-architecture.md](./midi-architecture.md)**.

---

## The sound path

The piano makes its own sound. Selecting an instrument sends a program (and, where needed,
bank) change out the MIDI port, while Room sound and Chorus use the configured effect
dialect, route, transport, and resend policy. The set of available instruments and the
effect mappings come exclusively from the configured **hardware device profile** — a
module that encodes one instrument's catalog and effect controls as the single source of
truth for that model. The
[Suzuki MDG-400 profile](../../../frontend/src/modules/Piano/PianoKiosk/devices/suzukiMdg400.js)
is the worked example: General-MIDI voice families plus onboard folk voices, with reverb
and chorus addressed by their documented control numbers.

Player sound state is `{ voice, reverb, chorus }`. Saved sounds and the named player's
automatically remembered last sound use that shape; legacy preset `volume` fields are
ignored. The device-wide Piano level is owned separately by the mix context, stored per
`pianoId`, and is never changed by switching players or recalling a saved sound.

Connection state is likewise centralized. One provider maps MIDI input, MIDI output, and
bridge availability to `connecting`, `ready`, `input-only`, `output-only`, or `offline`.
The chrome, reconnect banner, and Piano maintenance consume that result rather than
interpreting transport flags themselves. Repair is one guarded sequence: reset the native
bridge when present, reacquire browser MIDI, wait for a fresh ready binding, then reassert
the current instrument, effects, and Piano level. Non-kiosk browsers skip only the native
bridge reset. The app remains usable while disconnected; the banner is the sole
player-facing interruption.

## Performance assessment and evidence

Learn, Polish, Exercises, Flashcards, Piano Hero, and timed game challenges use
the shared immutable [performance assessment](./performance-assessment.md)
lifecycle. Score ranges, bank instances, and charts compile to canonical onset
events with stable logical note and part identities. Free and metronome runs are
wait-for-correct and never report placement; only explicitly cued material uses
tempo-aware matching.

Learn and exercise practice write `purpose: practice` evidence without gaining
curricular authority. Pass challenges use the same result schema but may satisfy
their stored requirement. `performance/attemptEvidence.js` is the common client
and evidence builder for Learn, Exercises, and Gaming, so activity identity,
provider/rubric versions, interrupted-attempt policy, and persistence telemetry
do not vary by surface. Native arcade collision and piano-as-controller commands
remain outside musical assessment.

---

## The modes

The home menu is a grid of eight modes. Each is a self-contained route subtree with its
own data source; the chrome and the live keyboard are the only things they share.

| Mode | What it is | Fed by |
|------|------------|--------|
| **Courses** (Videos) | Watch piano lessons and lectures — a grid of courses, a lecture list, then a player with A/B looping, variable speed, a watch log, and a live staff sidebar showing the chord under the keys. A player in `courseAccess.disabledFor` (piano.yml; same shape as `gameAccess`) is not offered the courses at all: the tile is disabled ("Not part of your piano"), every `/videos` route incl. deep links shows "Courses are off" (`courseAccessPolicy.js`, checked in `Videos.jsx` when no `source` is passed, so Playalong/Singalong stay open), and the home strip drops their course card. | A Plex collection of video courses |
| **Music** | A jukebox: browse albums and playlists in a cover-flow carousel, then a now-playing screen that can dim to a glow and slide up a play-along keyboard. | Plex albums and playlists |
| **Sheet Music** | Browse scores through a Courses-style tab strip, one tab per configured collection; MusicXML files are engraved live and played along with (Listen/Learn/Polish/Perform, tap-to-seek, a moving cursor). Scanned page-image scores fall back to a page viewer. | Media folders of `.musicxml`/`.mxl` files, one per tab (e.g. `media/docs/sheet-music/video-games/`), listed by the generic content API; a Plex collection still works for page-image scores |
| **Studio** | Free play that records the MIDI stream to a take and replays it back out the instrument; takes persist on the backend. | The live MIDI stream + saved takes |
| **Producer** | A beat-and-loop launcher: keys below a split fire drum one-shots, keys above play melodically over a looping bed. | Local audio kits |
| **Games** | A full-screen picker and host for note-driven games. | The MIDI stream + game engines |
| **Composers** | A study reference for the masters. *(Planned.)* | — |
| **Exercises** | Learning workspace and full [exercise-bank](./exercise-bank.md) catalog. Its home resumes the selected learner's next required/enrolled program step or video exit checkpoint; Hanon is a visible 30-step opt-in program with sequential gates and mastery tempos. Browse has URL-addressable musical and per-user progress filters. Detail and run views use real `MusicNotation` engraving, separate wait-for-correct Practice from criterion-bearing Pass challenges, and project progress from the shared attempt ledger. Teacher assignments use the teacher-gated Planning console. Replaced the hard-wired Lessons mode; `/piano/lessons` redirects. | Bank content at `data/content/music/`; learning state under per-user and household piano YAML |

Games deserve their own note: they plug in through a registry and can be launched either
by tapping a tile or by playing a configured chord combination on the keys. Both entrances
share the School completion gate: the active player unlocks Games after `complete` or
`no_work_today`; `incomplete`, a missing identity, or an unavailable completion read stays
locked with an explanation that names whose day it is reading. A household member School
does not track as a learner is not gated at all — see
[games-budget-gate.md](./games-budget-gate.md) for why "not a learner" and "a learner
whose day cannot be judged" must not collapse into one answer. The kiosk refreshes the derived state while mounted and when
the tab becomes visible, so finishing work unlocks the tile without a reload. Guest has no
School identity and stays locked: the kiosk asks Guest to choose their own profile. Their engines and rules are
documented separately in [piano-games.md](./piano-games.md). Two further gates sit below
that School check when the household enables them — a daily game-time budget and a short
played challenge at every match boundary — and are documented in
[games-budget-gate.md](./games-budget-gate.md).

---

## Shared surfaces

A few components appear across many modes because they are the kiosk's visual vocabulary:

- **The keyboard** — a configurable-range visual keyboard (88 keys by default) that lights
  the notes being held. It memoizes individual keys so a single note press does not
  re-render the whole keyboard, supports target/wrong-note highlighting and rebuildable
  keys for games, and an optional split zone for Producer.
- **The waterfall** — falling-note bars driven entirely by CSS animation off the note
  history, so motion costs no per-frame JavaScript.
- **The chord staff** — a live grand staff that shows the peak chord under the hands,
  detects the key signature from a rolling buffer, and decays shortly after release.
- **The chrome** — a persistent header carrying a breadcrumb trail and a Sound chip. Tap
  the chip to open **Sound** — a full-canvas sheet with a family rail (Mine, Pianos,
  Keys & Organs, Guitars & Bass, Strings, Voices, Winds & Brass, Synths, World, Drums &
  Fun), a one-tap voice grid that sizes its tiles to the family (2 × 2 up to 4 × 6, so a
  short family fills the column), and a "now" column: the current voice's picture and
  name, a "Hear it" audition, and Reverb / Chorus / Piano level as level ladders (a bar
  per step, lit up to the chosen one; `StepGrid variant="meter"`). A chosen family,
  voice or step turns ivory; green is kept for Hear it. Hold the chip for 550ms to open
  adult-only **Piano maintenance**, laid out by what a grown-up is doing: a health card
  (verdict, Keys / Sound / Bridge, Repair connection at its foot) with Record feedback
  under it (children find the hold too: each recording is reviewed on its content and a
  silly one pauses the recorder, see `__docs/reference/core/feedback-recorder.md`); **Check the sound** (Play test note, Stop stuck notes); **Tools**, each of
  which opens its own view in place of the page (Bluetooth pairing, Diagnostics, Click
  timing — one entry each in the `TOOLS` registry in `OperatorDrawer.jsx`, where Patch
  finder slots in). In Bluetooth pairing (`BluetoothPanel.jsx`) each control (audio and
  MIDI per device, Bluetooth power, scan, pair/forget, a pairing reply) holds its own intent
  under the shared settle rule (`shared/contracts/intent/settle.mjs`, the web counterpart of
  the phone's "Intent versus actual"): the pressed button shows the target ("Connecting
  MIDI…") until a status read begun after the bridge accepted agrees; pressing it again
  meanwhile sends nothing, and a press for another device opens its own intent beside it (one intent per row and device address; power and scan keep one each). After 15 s, or at
  once when the bridge reports an error, the actual comes back with plain words for 4 s
  ("MIDI didn't connect to <device>", with the bridge's reason). Commands go through one
  newest-wins serializer for the bridge (`shared/contracts/intent/serialize.mjs`), each row and
  address its own waiting slot: one command in flight; only a row's newest waiting press is sent,
  other rows' presses wait in tap order, and a press that waited over 5 s is dropped with
  "… : Too slow to send; try again". A command that fails after a newer press on its row
  opened is stale: it is logged (`stale: true`) and its error is not shown. Log events:
  `piano.bluetooth.intent-opened`, `intent-closed`, `intent-contradicted`. Then a power strip along the bottom for Turn off display, Restart
  piano app and Reboot tablet, red at rest and amber while armed (two taps each). Voice tiles carry colour
  illustrations from `media/img/music/instruments/`, with the family icon as the fallback
  when a voice has none. Neither sheet scrolls at 1280×800; the backend-free screenshot
  harness (`tests/manual-harnesses/piano-settings-harness/run.sh`) renders both sheets at that size
  and fails on a scrolling body, a cut label or a blank icon. There is deliberately no
  Settings gear. Connection health, the reconnect banner, and Maintenance share one connection model,
  so only Maintenance exposes diagnostics, Bluetooth pairing, repair, or recovery actions.
- **Full screen** — hides the header so whatever is on screen gets the room. Two states.
  The **kiosk's**: a toggle at the end of the header (in the top-right corner while the
  header is hidden, so the way back is one tap), remembered on the device so it survives
  the reload a deploy causes. **Board games'** own (Chess, Checkers, Connect Four): a board
  game opens in full screen, with its keyboard shortened, and the toggle in its rail foot
  beside the settings gear steps out for that game only — not remembered, so the next
  board game opens full screen again. While a board game is on screen the kiosk draws no
  toggle of its own. Configured by `boardGameFullscreen` in the piano config; see the game
  platform reference for the keys, the log events and what each board gains. The
  connection banner still shows in full screen — a lost piano is the one thing it must
  never hide. Every other screen simply gains the header's height. Leaving a game in full
  screen takes two taps — the toggle, then the Games crumb.
- **Icons** — inline single-colour SVGs that inherit their button's colour.
- **Transport primitives** — the touch controls shared by every player-style mode
  (Sheet Music, Courses, Music, Karaoke/Singalong/Playalong): a single button shape
  for any transport action, and a centered modal sheet for any control that offers a
  set of discrete choices — direct-pick ladders for stepped values (loop range,
  tempo percent, transpose semitones) rather than a slider or a stepper the player
  has to nudge repeatedly. Volume is the one affordance every player exposes the
  same way: a single button opens a sheet with Media and MIDI levels as five-step
  ladders and a Log/Linear curve toggle, so turning the piano or the media down
  works identically no matter which mode is open. Karaoke and play-along add a
  key-change control beside volume — lower/raise buttons transpose the song's
  audio in whole semitones (±6, pitch-shifted live in the browser without
  changing tempo), the value face between them shows the current offset and
  taps back to the natural key, and every song opens untransposed. Every button in this family is
  an inline SVG on a ≥48px touch target — no text glyphs or emoji — so the same
  visual grammar reads the same across the whole kiosk. There is one bank of these
  components, not one per mode: the Courses video player's whole chrome row
  (restart, skip-back/forward, play/pause, rate, A/B loop, fullscreen, volume) is
  built from the same buttons as Sheet Music's transport bar, down to shared
  arming/active states for the loop buttons — no mode reimplements its own
  transport controls.
- **Skip presses are governed** (`modes/Videos/skipGovernor.js`, used by
  Courses and Singalong). Presses less than 700 ms apart form one burst, and a
  burst may move forward by at most 60 s in total. A deliberate double tap still
  gives +60, but a held or mashed button cannot fly through a lesson. Back skips
  are never limited. On a sequential lecture a forward skip also stops at the
  furthest point watched; the scrubber already worked that way. Dropped presses
  log `piano.video.skip-dropped` (sampled). In the 2026-10-28 incident a child
  pressed +30 every 200–300 ms while the video was stalled, and the saved
  lesson position jumped by minutes.
- **Only a person's notes count for presence** (`PianoKiosk/humanNoteClassifier.js`,
  `PianoKiosk/useHumanNotes.js`). On a sequential lecture the "still there? play
  this note" prompt opens after `engagement_timeout_seconds` (90 s) with no note
  *a person played*, and the lecture's `engaged` flag is set only by such a note.
  The piano's rhythm/style button streams a drum pattern out of the same BLE-MIDI
  port; before 2026-11-12 every one of those notes reset the timer, so the prompt
  never appeared and lessons were credited with nobody at the piano. What the
  piano sends (raw piano-port takes, which keep the channel): keys on channel 1,
  the rhythm on **channel 10** (GM kick 36, side-stick 37, hi-hat 42, congas
  62–64, triangle 80/81, shaker 82; other styles use 33–54), auto-accompaniment on
  channels 5–9 and 11–13. The bridge forwards notes **without a channel** (payloads
  up to p35), so the classifier drops a channel it is told about (any channel but
  1–4) and otherwise recognises the loop by shape: a 10 s window of ≥20 notes,
  ≥40% core GM-percussion pitches and ≥70% percussion-range pitches, held 20 s
  (3 s when the same rhythm restarts within a minute). While it runs, notes on the
  loop's own pitches are dropped; anything else the child plays counts. Clockwork
  streams (≥12 onsets on a ±5 ms grid, velocity flat within 2 — playback echoed by
  the piano) are dropped too. MIDI clock/start/stop/active-sensing never become
  notes (the bridge and `parseMidiMessage` discard real-time bytes). The prompt
  answers only from human-held keys and never asks for a pitch the loop is
  playing. Measured on every piano-port take Oct–Nov 2026 with the channel
  stripped: 99.0% of channel-1 notes kept, 97.6% of channel-10 notes dropped (the
  rest are the 20 s arm-up); all 19 loop-only tablet takes since 2026-10-29 now
  go ≥90 s without a human note, so the prompt fires. Child notes *on* a loop
  pitch (D4–E4 congas) are lost while the loop runs. Logs:
  `piano.presence.rhythm-loop` (on/off + pitches), `piano.presence.note-filtered`
  (sampled, with reason), `piano.presence.summary` (human/machine counts on leave).
  If the bridge payload ever adds `ch` to `note.on` frames, `usePianoBridgeNotes`
  already passes it through and the channel rule takes over.
- **Stall telemetry.** The kiosk registers the bridge's `GET :8770/wifi` as the
  Player's link probe (`PianoKiosk/bridgeWifiProbe.js`), so every video stall
  also logs `playback.stalled.link` with the tablet's RSSI, link speed, band,
  BSSID and recent throughput. See `__docs/reference/player/README.md`
  ("Slow links") and runbook §7c.

---

## The kiosk runtime and resilience

Running unattended on a fixed appliance means the app has to manage its own environment and
recover from the rough edges of an aging WebView.

- **FKB interface.** A small wrapper (`frontend/src/lib/fkb.js`) around the kiosk's page
  bridge, `window.fully` on Fully Kiosk or `window.daylight` on the DaylightStation Android
  kiosk app, is the app's hand on the system:
  it can launch an Android target (such as the Bluetooth settings screen for re-pairing),
  react when FKB returns to the foreground after another app exits, and route the hardware
  back button through the app's own history. Every call is a no-op when the interface is
  absent, so the same code runs in a normal browser during development.
- **Inactivity return.** After a configured idle period with no notes and no touch, the app
  walks back to the home menu — unless playback is keeping it alive, which video and music
  signal through the playback context.
- **Screensaver.** Where a piano is configured with a screen device, idle time sleeps the
  tablet's display and a played note wakes it, with quiet-hours and during-playback
  guardrails. It is driven above the connect gate, so a tablet parked on the "connect your
  piano" screen (no MIDI connected) still sleeps after idle rather than staying lit forever.
- **Curfew.** A configured evening window (`curfew:` in the piano config — off unless the
  household sets it) greys the home menu out on the piano's own tablet (an ordinary browser stays usable): every mode tile and every control on the
  home desk stops responding, so no one starts a course, a video,
  karaoke or a game after hours. The piano itself is untouched — sitting down and playing
  still auto-enters Studio, and the menu's live keyboard stays playable — so evening
  practice works exactly as it does at noon; only screen-driven content closes. `start`
  and `end` are local `HH:MM` (start inclusive, end exclusive; `start > end` means an
  overnight window), and the kiosk re-evaluates on a 30s timer, so a wall tablet parked on
  the menu for days crosses the boundary without a reload.
  **The day's assigned lesson is the exception** (owner, 2026-11-20): a child who still
  owes today's School piano lesson (a video lesson or a PianoChallenge) sees that lesson
  alone under curfew, at any hour of the window, with the caption "Screen time is over for
  tonight, except today's lesson." The progress strip, the Sheet Music column and every
  tile stay shut. Once School discharges the day the menu goes back to the plain curfew
  view. Curfew is enforced on the menu only, so a lesson already playing is never cut off.
  `piano.curfew.lesson-open` (info, `{ pianoId, userId, courseId, lessonId, challengeId }`)
  logs each time the curfew view shows an owed lesson.
- **Household clock, not the tablet's.** Curfew and screensaver quiet hours are read in
  the household timezone (`system.yml` → `timezone`), which the backend serves beside the
  piano config as `householdTimezone` (`GET /api/v1/admin/apps/piano/config`) and the
  resolver exposes as `config.timezone`; the window math uses `Intl.DateTimeFormat` in that
  zone (`timeWindow.js`). The tablet's own zone is a Settings toggle — on 2026-10-09 it was
  switched to America/Chicago, the device clock ran two hours ahead, and curfew closed a
  child's lesson at 17:00 Pacific. A missing or invalid zone falls back to the device clock
  (fail-open). `piano.curfew.change` logs the `timeZone` it used (`null` = device clock).
- **Click timing.** The metronome click reaches the ear late on the tablet (Bluetooth
  A2DP), so timed runs anchor the click to the grading clock and play it early by
  `timing.clickLeadMs`, which a grown-up measures with **Piano maintenance → Click
  timing** (a 24-click tap-along). See
  [sheet-music-player.md](./sheet-music-player.md#metronome-click-anchored-grid-and-click-lead).
- **Reload guard.** During states where an accidental pull-to-refresh would lose work (a
  recording in progress), a guard intercepts the unload.
- **Render watchdog.** A passive sensor measures frame-presentation rate and logs jank
  episodes, giving visibility into compositor stalls on the tablet. It can also self-heal
  by restarting the WebView, but that action is gated and currently disabled: on this
  hardware a restart does not recover a stalled frame clock and only churns the UI, so the
  watchdog runs as an instrument, not an actuator. See
  [performance.md](./performance.md) for what stalls on this device and why.

---

## Backend involvement

The backend is the piano's quartermaster, not its brain. It serves the **piano
configuration** the app loads on startup; it proxies **Plex** for the courses and music
collections; it exposes **local media** for Producer kits and for Sheet Music (MusicXML
scores listed from a folder and streamed verbatim); it offers **screen
control** for the screensaver and **device profiles** for hardware metadata; and it
persists **studio takes** under the piano so recordings survive reloads and redeploys.
Everything the modes fetch goes through the shared API helper, which handles auth and error
logging, so a backend outage degrades gracefully rather than breaking the surface.

---

## Where things live

| Concern | Path |
|---------|------|
| App root + routing | `frontend/src/Apps/PianoApp.jsx` |
| Home menu, chrome, tiles | `frontend/src/modules/Piano/PianoKiosk/Piano{Menu,Chrome,Tile}.jsx` |
| Configuration | `frontend/src/modules/Piano/PianoKiosk/PianoConfig.jsx` · `data/household/piano/config.yml` (path from `shared/contracts/householdConfig.mjs`) |
| MIDI pipeline | `frontend/src/modules/Piano/PianoKiosk/{useWebMidiBLE,PianoMidiContext,usePianoBridgeNotes,midiDecode}.js[x]` · `noteHistory.js` |
| MIDI architecture, compromises & risks | [midi-architecture.md](./midi-architecture.md) |
| Sound + device profiles | `frontend/src/modules/Piano/PianoKiosk/{PianoSoundContext,usePianoVoiceBridge,instrumentSpec}.js[x]` · `devices/` |
| Modes | `frontend/src/modules/Piano/PianoKiosk/modes/{Videos,Music,SheetMusic,Studio,Producer,Games,Exercises,Composers}/` |
| Games | `frontend/src/modules/Piano/gameRegistry.js` · `frontend/src/modules/Piano/Piano*Game*/` |
| Shared components | `frontend/src/modules/Piano/components/` · `PianoKiosk/icons/` |
| Transport primitives | `frontend/src/modules/Piano/PianoKiosk/transport/` |
| Kiosk runtime | `frontend/src/lib/fkb.js` · `PianoKiosk/{useInactivityReturn,usePianoScreensaver,useReloadGuard,useRenderWatchdog,useVanishingControls}.js[x]` |
| Backend | `__backend/src/4_api/v1/routers/piano.mjs` · `__backend/src/4_api/v1/routers/admin/apps.mjs` |
| Hardware + setup | `ops:docs/reference/piano/kiosk-setup.md` |
| Game engines | [piano-games.md](./piano-games.md) |
| Game time budget + match gate | [games-budget-gate.md](./games-budget-gate.md) |
| Video lesson credit (session good-faith judgement via the decision gateway, presence ladder, warm-up before credit, preschool mode) | [lesson-engagement.md](./lesson-engagement.md) |
| Game platform (host, chrome kit, families) | [piano-game-platform.md](./piano-game-platform.md) |
| Grid addressing (keys→squares: permutations, config, difficulty ladder) | [grid-addressing.md](./grid-addressing.md) |
| Sheet music player | [sheet-music-player.md](./sheet-music-player.md) |
| Composer (notation editor — spec, not yet built) | [composer.md](./composer.md) |
| Performance + jank | [performance.md](./performance.md) |
| Performance assessment and evidence | `frontend/src/modules/Piano/performance/{assessmentSession,attemptEvidence}.js` · [performance-assessment.md](./performance-assessment.md) |
| Exercise bank (performable items, seeds and instances) | [exercise-bank.md](./exercise-bank.md) |

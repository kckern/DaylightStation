# Sheet Music Player

The piano kiosk's engraved-score mode: browse a folder of scores, open a MusicXML
file, and practice it through a four-mode learning progression with per-notehead
light-up. Lives in `frontend/src/modules/Piano/PianoKiosk/modes/SheetMusic/`,
engraving through the shared OSMD renderer in
`frontend/src/modules/MusicNotation/renderers/`.

Listen is the only mode that sends demonstration MIDI. Learn uses the engraved
score as an open passage roadmap and launches focused `ExerciseRun` training
modules from it. Polish remains transport-driven and timing-aware; Perform
remains presentation-only.

## Chrome layout

- **Top:** the standard always-on breadcrumb (`PianoChrome`) — `🎹 › Sheet
  Music › [thumb] {title} › ⦿ {Mode}`. The mode publishes two crumbs via
  `usePianoBreadcrumb`: a title crumb carrying a small square score thumbnail,
  and a trailing **mode crumb** (icon + the current mode's name — Listen,
  Learn, Polish, or Perform). The mode crumb is tappable even though it's the
  last (current) segment: it opens a centered **Mode** sheet listing all four
  modes with their icons; picking one switches modes and closes the sheet.
  This is how **every** mode — including Perform — changes mode; there is no
  in-bar mode selector. Back = the breadcrumb's parent crumb. Score titles
  come from the score's own metadata (an explicit title, then the MusicXML's
  embedded work title); a score with neither falls back to a title derived
  from its filename rather than showing a bare "Score".
- **Bottom:** a pinned transport bar with a **stable three-zone grid**: an
  empty left zone (keeps the center cluster truly centered) · metronome,
  restart, play/pause, the **loop group** (Learn only), position readout
  (center) · hand toggles, Key, Tempo, View menu, Volume (right). The
  geography never reshuffles — modes **disable/dim controls in place** instead
  of unmounting them, so Play is always where Play was; the loop group is the
  one deliberate exception (it doesn't exist outside Learn, so it unmounts
  rather than lying with disabled chrome), and **Perform** is the other (bar
  strips to zero chrome — see "Perform" below). One button grammar throughout:
  shared inline-SVG icons (no text glyphs/emoji), ≥48px touch targets, one
  radius, **blue = a setting is on** (metronome armed, loop active), **green =
  the transport is running**. Buttons that open a sheet cue it with a small
  icon rather than a uniform affordance — Key and View show a chevron, while
  Tempo shows the quarter-note glyph it always carries. **Key and Tempo are
  modal sheets**, not popovers: tapping the button opens a centered modal
  sheet with its own scrim, a direct-pick ladder of steps, and a close
  affordance — one tap commits and dismisses, so there's no separate "confirm"
  step. The **View** menu is the same sheet shell — size and
  keyboard-visibility controls only, no metadata list and no layout choice (see
  "The page" below); keyboard visibility is
  a switch (`ToggleSwitch` — a real `role="switch"` track, not a checkbox);
  size is a discrete tap-commit stepper, so the score repaints once per step.
  **Volume** opens the same volume sheet every player in the kiosk uses —
  Media and MIDI levels as five-step ladders, with a Log/Linear curve toggle —
  so turning the piano or the media down works identically here as in
  Karaoke, Music, or a video course.
- **Key abbreviations:** the Key sheet's grid cells show the short form —
  `DM` / `F#m` (`M` = major, `m` = minor) — with the semitone offset as a
  sub-label; the transport bar's own readouts keep the long form ("D major").
- **Tempo ladder:** percent steps `60 · 70 · 80 · 90 / 100 / 110 · 125 · 150 ·
  175`, deliberately centered so 100% sits dead-center of the grid rather than
  at an edge.

## Browsing scores

The score grid is a Courses-style browser: `sheetmusic.collections` in
`piano.yml` names an ordered set of `{label, ref}` folders/collections, each
becoming a tab (`Video Games`, `TV Shows`, …) above the grid; a household with
a single collection gets the tabless grid unchanged. The last tab a player
picked is remembered per device, so returning to Sheet Music opens where they
left off.

### Progress rail

With a player picked, each poster of a piece that player has started carries a
**progress rail** along its bottom, on a solid charcoal band: the same passage map
and count as the home strip's piece card (`PieceProgress` in `desk/PianoHomeDesk.jsx`,
see [home-desk.md](home-desk.md#cards)): a tomato, a flower, a Bronze coin or a Gold
coin per passage in score order (an untouched tomato faded, a due review dull), the
Polish gem or diamond at the end of the row, and the Bronze count (plus Gold once
there is one). The coins are laid out by the strip's `coinLayout`, so a short piece
has one row with the count beside it and a long one two or three rows under it.

The grid reads `GET /api/v1/piano/activity/desk/:userId` (every piece with
progress, projected as the strip projects its one) each time it mounts, so a poster
is current after the player comes back from a score, and again when the player
changes. A piece counts as started (`pieceStarted` in `deskModel.js`) once any
passage has a step earned or is past its tomato, or it holds a Polish stone; a piece
only opened, a scanned page-image score, or any score with no player picked has no
rail. A failed read draws no rails (log `piano.score-grid.progress-failed`, warn;
`piano.score-grid.progress-loaded`, debug, `{ userId, started }`).

### Posters

A score's poster is the same-name picture beside it in the library
(`fur-elise.jpg` next to `fur-elise.musicxml`). The tile, the loading splash and
the home desk all use it, and it is hidden from the listing as the score's
sidecar. Raster scans win: `.jpg`, `.jpeg`, `.png`, `.webp`, then `.svg`. With no
poster the grid draws its engraved plate stand-in.

A score without a scan can get a **generated** SVG poster from the admin
(Content → Sheet music, see [Admin: sheet music](#admin-sheet-music)): **Generate poster** on a score's page cuts the first two
systems from the engraving on screen, and **Generate missing posters** on the
library page walks the visible scores that have none, one engraving at a time in
an off-screen host, with a progress line, Stop, and a list of failures. Both
upload to `POST /api/v1/admin/sheet-music/poster?id=<score id>` (body: the SVG
text as `image/svg+xml`, at most 300 KB), which writes `<basename>.svg` beside
the score. Only `.musicxml`/`.mxl` scores take a poster. The server accepts plain
static SVG by allow-list (`portable/music/svgSafety.mjs`): UTF-8 text with no XML
declaration, byte-order mark or control characters; an `<svg>` root in the SVG
namespace, and no namespace but SVG and XLink; only the shape, text and grouping
elements VexFlow draws with; only presentation and geometry attributes (no
`style`, no `on*`), with no character references in their values; and no
references at all (no `<use>`, `href` or `clip-path`: a kilobyte of nested
`<use>` can hang the kiosk's browser, and VexFlow never draws one). It refuses a score that
has a scan (`has-scan`, it would never show) and never replaces an SVG it did not
generate (`poster-exists`; a generated poster carries
`data-daylight-poster="generated"` on its root element). The browser serializer
strips the engraving to the same allow-lists before uploading. Fonts are not
inlined: the music glyphs are paths, but measure numbers and other text stay
`<text>` and render in the viewing device's own fonts. The stream route serves
every SVG as `image/svg+xml; charset=utf-8` with
`Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:`,
so opening one directly runs nothing. Logs:
`piano.sheetmusic.poster-saved`, `.poster-rejected`; admin
`admin.sheetmusic.poster-generated`, `.poster-failed`, `.posters-start|done|cancelled`.

## Modes — a learning progression

Four modes, **Listen · Learn · Polish · Perform**, selected from the header's
Mode sheet (see "Chrome layout" above). Each has one job and the chrome tells
the truth about what that job is:

| Mode | Identity | Transport chrome |
|------|----------|-------------------|
| **Listen** | Pure playback — a jukebox that performs the score | Restart/Play · metronome (session-local, off by default) · hand toggles · Key/Tempo/View/Volume. No looping. |
| **Learn** | Open passage roadmap with a config-defined hand/timing ladder | Score roadmap plus passage ladder; a selected rung opens a dedicated `ExerciseRun` |
| **Polish** | Real-time scored runs, always whole-piece | Play + count-in · metronome (on by default, persisted) · hand toggles · settings. No looping. |
| **Perform** | The music stand | No transport bar; the pedals, the page turner, a swipe or a tap turn pages |

**Which mode a score opens in.** With Learn's roadmap on (`sheetmusic.learn.roadmap`,
the default), a score opened from the library opens in **Learn**, so the passage path
is on screen from the first moment. A `?play=` launch opens the mode it names and starts
it; a `?mode=` link opens the mode it names without starting anything (the home strip
sends an all-Gold piece to `?mode=polish`); a `learnPassage` link opens Learn. When the household names `sheetmusic.defaultMode`,
or the roadmap is off, a score opens in the mode it was last left in on this device,
then in `defaultMode` (`listen` unless configured).

A practice **loop/range is Learn-only state**: leaving Learn for Listen or
Polish clears it, and re-entering Learn re-derives a fresh one from practice
history (see "Learn: landing and the state matrix" below) rather than
restoring whatever was there before. Listen always plays the whole piece;
Polish always grades the whole piece — a range they can't hold would be a lie
the chrome tells.

### One hands model

A single "active hands" concept applies in all four modes — `HandsControl`'s
two icon-only toggles (left-/right-hand glyphs, no text label) on a standard
two-staff (grand-staff) score:

- **Listen** — which hands the kiosk *performs*. An inactive staff is engraved
  but silent, not just dimmed. Playing along shows what you are holding (see
  "Live input" below), but nothing in Listen gates, advances or grades on it.
  Both hands on is the
  default; either or both can be off (an all-off Listen is a valid "just
  watch the page" state, since the kiosk is doing the playing either way — the
  only floor is Learn/Polish's own).
- **Learn / Polish** — which hands *the user* is responsible for: advancement,
  grading, and the keyboard's lit target set all read the same active-hands
  value. At least one hand always stays on here — an empty selection would
  deadlock advancement.
- The on-screen keyboard defaults hidden in Listen (nothing is "yours" to
  play along with) and shown in Learn/Polish; the View sheet's keyboard
  switch always overrides, remembered per mode for the session.

**Non-grand-staff scores** (a single staff, or three or more) keep the older
labeled-chip control instead of the two hand icons — one chip per staff.
Learn/Polish toggle a chip on/off the same way; Listen cycles a chip through
Play/You/Mute. For these scores the hands preference and practice-history
buckets always collapse to a single "both" bucket; per-staff dimming still
applies to whichever chip staff is deselected.

**Staff dimming** (Listen/Learn/Polish, grand-staff scores): a deselected
staff is faded rather than hidden, so the shape of what you aren't playing
stays visible for context. The fade is applied to the engraving itself — the
staff's own group in the rendered notation — not to an overlay laid on top of
it. Everything on that staff fades together, including the stems, beams and
ledger lines that reach outside the staff, and the fade has no edges of its
own to notice. Because the ink itself is dimmed, live overlays — the cursor,
wet ink, note chips — are unaffected and need no stacking order to stay clear
of it.

The current-step notehead itself is recolored directly on the engraved SVG
rather than drawn as an overlay: it takes a subtle near-black ink, the same
fixed shade in every mode (only the cursor band keeps the per-mode accent
color). A note struck correctly takes a warm dark brown with a soft
drop-shadow — a fixed color, independent of mode or the current-step ink, so
"hit" always reads the same regardless of what's playing. It reads as ink
rather than as the kiosk's accent green, which keeps the page looking engraved
instead of lit up like a game.

## The page: whole systems in every mode

The score never scrolls, in Listen, Learn, Polish or Perform. A window shorter
than the piece would always slice a staff at its edge, so the score is shown as
**pages of whole systems** (`systemPaging.js`, `useSystemPaging.js`).

- **What a page holds.** As many whole systems as fit the window, fitted to their
  ink (with a 10px margin) and centred. Everything above and below the page is cut
  away between systems, in the widest strip that carries no ink, so a page never
  shows a sliver of its neighbour. The last page is always a full one, so it may
  repeat a system of the page before it.
- **Nothing drawn on the score is cut.** The cut between pages never runs through
  a mark: it falls in clear paper or not at all. The cuts above the first system
  and below the last trim nothing (the engraving's own edges, or past them for ink
  drawn outside), so a ring, a halo or a low ledger note on the first or last page
  is whole. In Learn the passage numbers stand in paper the engraving keeps for
  them: the renderer is asked for `systemHeadroom` (OSMD's
  `MinSkyBottomDistBetweenSystems` and `PageTopMargin`, set in CSS px whatever the
  zoom, so changing it is a repaint, not a re-engrave), enough for the number at
  its largest (the achievement ring at the top of its pop) over every system's ink
  (`PASSAGE_NUMBER_ROOM`, `passageNumberHeadroom`). Each number is placed by
  `passageNumberPlacements`: a fixed lift over its staff, or over the ink in its
  own column when that stands higher (a slur, a stem, a ledger note), so it never
  sits on the music. **A passage number is whole or not drawn** (2026-11-24): its
  disc (with a selected one's ring, `PASSAGE_NUMBER_HALO`) is a **head** of the system
  under it (`systemCuts(systems, height, ink, heads)`): no page cut falls below a head,
  and under one the cut goes to the bottom of the free paper above it (a head that
  reaches up into the system above cannot be kept whole without cutting that system, so
  that gap is cut as if it had none, and the net below hides the disc). Before, a head
  was plain ink and the cut fell in the widest free strip, which could be under a
  number standing tight on the stems of the system above: Santa Claus at 1280×800 showed
  C, D and E cut at their tops on page 2, and the owner saw F cut at the foot of the page
  above. As a safety net `LearnPassageLayer` draws a disc only when it is whole inside
  the page view (`view`: the page's cut inside the window). A sweep of eight scores at
  1280×800 and 1280×720 (54 page views) found no clipped disc, with or without the net. The passage box and
  outline reach every notehead of the bars (ledger notes too), not only the staff.
  `ScoreOverlays.journey.test.jsx` checks all of this in Chromium on a score that
  climbs to C7 in its first system and drops to C1 in its last: every number, box
  and engraved mark is either whole or off the page, and no number touches ink.
- **The page turner** (`ScorePager`) stands in the paper's right margin in every
  mode: a tall up button, a tall down button and one pip per page, with no words.
  A swipe up or left turns forward, down or right turns back.
- **The page follows the cursor** (Listen, Polish, and Learn's direct practice).
  A cursor that is off the page is turned to, with its system at the top. While
  the music runs the page also turns **ahead** of the cursor, like a page-turner
  at a music stand: when the cursor reaches the last system showing and more
  follow, that system slides to the top and the next ones come into view, so they
  can be read before they are needed and the cursor never leaves the screen. A
  turn that would bring nothing new into view waits. With one system to a page the
  turn comes as the cursor crosses to the next system. Stopped, a tap on the last
  system seeks there and the page stays.
- **A page turned by hand** stays until the cursor next moves, so the piece can be
  browsed while stopped; while it plays, the page returns to the cursor on its
  next note.
- **Polish's clock is the heard clock.** The count-in's clicks are planned on the
  performance clock and mapped through the output clock with the click lead
  (`useCountIn`, `epochToContextMap`), so they are heard when planned, not the
  device's output latency later; the transport starts ON the count's planned last
  beat (`play({ atPerfMs })`), not when the count's timer fires; the metronome is
  anchored to the transport's position 0 with the same lead (`piano.click.anchored`
  with `mode: polish`), planned when the count-in is, with no click before the run's
  first beat (`notBeforeEpochMs`), so that beat is clicked too; a seek or a
  rebuild-resume re-derives the grid from the transport, and a tempo change restarts
  it from the anchor; and the run stays open `timingToleranceMs × 5` past its last
  note (`tailMs`) so the last bar can still be played a little late. Before
  2026-11-25 the Polish click free-ran from whenever React started it and was never
  latency-compensated: about 0.3 s behind the grade on the piano tablet's speaker.
- **A turn is view state only.** It moves and clips the engraving and touches no
  clock: the transport, the count-in, the metronome grid and its click lead, and
  Polish's grading all run exactly as they do without one. The slide of a cursor
  turn is a 260ms transform of the already-painted notation (no repaint per
  frame; none at all under `prefers-reduced-motion`); for that moment the cut is
  the union of both pages. Turns by button, swipe, pedal, tap or passage are
  immediate.
- **Size.** The View sheet's size steps re-engrave and re-page. A size at which a
  single system is taller than the window cannot show a whole system, so the
  largest size is the largest at which one still fits, read off the engraving on
  screen: larger steps are disabled in place, and a size that stops fitting
  (the keyboard switched on) steps down to it (`score.size.fit`, with `from`
  and `to`). In the Learn roadmap at the default size, a narrow single system
  re-engraves to fit the available width and height, with its ink centered on
  the page. If the larger engraving wraps or overflows, it returns to the
  default size. A size picked in View takes precedence when returning to Learn.
- **Many pages.** Past twelve pages the pips give way to one track with a marker.
- **No "Across" layout.** The one-line layout could only be read by scrolling and
  cut bars at both edges of the screen, so the layout choice is retired and the
  score is always engraved down the page. It was a per-visit toggle and was never
  saved, so no stored choice is lost.
- **Before the systems are known** (the moment between the first paint and the
  geometry walk) the sheet is not yet paged.

Logs: `score.page.turn` (`mode`, `from`, `to` as system indexes,
`by: button|swipe|passage|cursor|pedal|tap`).

Scanned page-image scores (`ScoreViewer`) are a different viewer and still
scroll their page images.

## Listen

The kiosk performs the active hands at a settable tempo and key; the other
hands, if any are deselected, sit silent and dimmed rather than disappearing.

**One tap to hear it** (2026-11-30; in a week children left Learn for Listen 27 times, tapped the
score up to 13 times before finding Play, and waited a median 17 s from opening a piece to sound):

- **Choosing Listen in the mode sheet plays at once, from the top** (`onModePick`). A mode restored
  on opening, or named by a `?mode=` link, still starts nothing.
- **The Learn path's Listen** (headphones and the word, beside All; the headphones alone below
  900px) switches to Listen and plays the whole piece from the top. Not drawn on the office screen.
- **In Listen, stopped, a tap on the music plays from the note tapped.** A tap while it plays only
  moves it, as before.
- All three go through `toggleRun`, as a finger on Play does. A request waits for Listen mode, a
  fresh engraving and a stopped transport, and lapses after `LISTEN_PLAY_WAIT_MS` (3 s). Each logs
  `score.listen.play-request` `{ scoreId, via: 'mode-sheet' | 'learn-path' | 'score-tap', step }`
  before its `score.transport.play`.
A **session-local metronome** (off by default, never persisted) is available
as a free-running click at the practice tempo — offered only when the score's
tempo map has a single entry, since a free-running click has no one BPM to
lock to across a mid-piece tempo change; scores with tempo changes keep the
metronome disabled-in-place rather than ticking against a ritardando.

## Live input

In Listen, Learn and Polish, the score answers what you are **currently
holding**. A pitch written where the cursor is turns that printed note green —
the engraved notehead itself is recoloured, so the answer can never appear
beside the note it is answering. A pitch that is *not* on the page has no
printed note to recolour, so it is drawn instead: at the pitch you played, in
the cursor column, spelled from the sounding key so a transposed score still
reads correctly. Outside Learn's gate it sits recessed rather than hidden, so
you can see what you actually played; inside the gate a non-match is answered by
the red wrong-note ink instead (see below). Releasing the key restores the page.

A note you land also flashes briefly. Without that, a note that *completes* a
step would show nothing at all: the cursor advances the instant you satisfy it,
before the screen can paint, which in a passage of single notes is every correct
note you play.

Outside Learn's gate, the rule deliberately ignores which hands are active: it
answers "is this on the page right now?", not "is this your job right now?" —
the only question that still means something in Listen, where the hand toggles
pick what the kiosk performs rather than what you owe. Inside Learn's active
gate, the rule narrows to the hands the player is responsible for, so the page
cannot call a note green while the gate is calling it wrong.

While Learn's gate is grading, a note that isn't written at the cursor draws
nothing here, because the gate already answers it with the red wrong-note ink.
That division is what keeps one glyph per keypress instead of two.

Perform has no live input, as it has no chrome of any kind.

## What each colour on the staff means

One rule holds the page together: **a colour belongs to exactly one channel.**

The **engraving** carries the score's own state, in value rather than hue — the
printed black, a near-black once the cursor reaches it, a pulse toward brown
while a note is still owed, and brown once it is struck. Keeping this channel
free of saturated colour is what keeps the page looking engraved rather than lit
up like a game.

**Your playing** is reported as it happens, and is the only place saturated
colour appears: green the instant you play a note correctly, red the instant you
play a wrong one. Both are marks about an EVENT — what you just did — never
about which keys happen to be down. That distinction matters: the cursor
advances in the same instant you satisfy a note, so held state is only ever read
against the note *after* the one you played, and on a repeated note a key still
held from before would otherwise be called correct while the gate waits for a
press that never came. A held pitch that isn't written where you are draws a
recessed grey ghost — the one thing held state can honestly say.

**Regions** carry place, and recede. The cursor band is one neutral slate in
every mode, because "you are here" means the same thing in all of them and the
mode is already named in the breadcrumb. The practice loop — its band and its
two handles — is a muted orange, deliberately not the green a correctly played
note wears: a loop marks where you are working, it does not judge how you are
doing. Its band reaches out to the barlines rather than stopping on the first
and last noteheads, so the range never appears to slice through the notes it is
asking you to play. Polish's
per-measure washes keep their green, amber and red — they cover a whole bar and
never sit on a notehead, so they read as scoring rather than as note state.

Green means one thing only: you are playing the right note, right now.

## Learn: landing and the state matrix

### Guided passage learning

The score remains the map. Rehearsal regions are never crossed; within each
region the planner balances passages targeting four bars (normally three to
five). The [passage path](#passage-path-and-board) under the score names the next
unit and shows every passage of the piece. A stale passage URL shows an
explanation and the available choices.

A child uses two screens in Learn: the score with its path and board, and the
**drill screen**. There is no preparation page and no result page.

#### The drill screen

Opening a passage lands on the Exercises run surface (`ExerciseRun` inside
`LearnLab`), on the passage's current step, ready to play. `LearnCoach` is glue:
it chooses the step, hands the passage to the drill as sets and reps, records each
take with the coach, and hands the drill the ends of its coach rail (the passages and the level
ladder). It draws no practice screen of its own.

**Two rails** (2026-11-24, owner approved; Fable evaluation). The drill is three bands on both the
tablet (1280×800) and the office (1280×720), and the score gets at least 75% of the canvas (it had 39%
under five bands):

| Band | Height | What |
|------|--------|------|
| **Status line** (`.piano-learn-lab__toolbar`) | 64 CSS px tablet, 56 office | the piece's poster (2:3, the line's height); `<title> · <bars> · <step instruction>` on one line; the **prompt slot** (content-sized, up to `--learn-prompt-w`: ready, the start prompt; counting, the count; during a take, empty; after a take, the way on); tablet only, the speed, the click volume and Back (‹, an icon) at 48px; then, at the far right, the player's avatar and name |
| **The score** (`.piano-exercise-run__stage`) | the rest | the engraving, edge to edge between the rails; nothing of the run's own is drawn over it |
| **Coach rail** (`.piano-learn-lab__rail`) | 72 CSS px | three fixed zones: the passage coins (`PassagePath variant="rail"`, about 44px, the unit being drilled ringed, tomatoes and flowers as on the path) · this passage's step dots, or after a take the docked result · the level ladder with its word (`LevelLadder variant="word"`: `Bronze`, no count) |

The status line **replaces the app's top bar** while a drill is open: on the tablet the drill claims
the kiosk's full screen (`useBoardGameFullscreen('sheet-music-learn')`, its toggle hosted and not drawn,
so `PianoChrome` steps aside and comes back on leaving; the kiosk's remembered choice is untouched); on
the office the launcher's `SHEET MUSIC` bar is hidden while the stage holds a drill
(`.tetris-fullscreen:has(.piano-learn-lab) > .office-game-chrome`, `office/OfficeSheetMusic.scss`).
The run draws into the rails through `ExerciseRun slots={{ prompt, rail }}` (portals): its count-in
and its way on into the prompt slot, its step pills, live Right/Wrong count and docked result into the
rail's middle zone; its own grid is then the score alone (`data-rails="host"`). **No fact twice:** the
passage letter is only its coin, the bars only the status line, the level only the ladder's word.
Gone: `Learn <letter>`, the bars caption under the coin, the step strip's coin and
`<letter> · steps to <level>`, `N of M`, the uncoached lab's `Set n of m · Rep n of m` line (the pills
say it), and the `SHEET MUSIC` bar while drilling. **Nothing moves between states**: every rail and
zone keeps its height and width in ready, counting, running, paused, listening and result (checked box
by box in real Chromium: `LearnDrillScreen.journey.test.jsx` "two rails", and the office flow's "two
rails on the office canvas"). **The keyboard row is drawn for every learner** (owner, 2026-11-28; it
had been off without a learner entry since 2026-11-24): dark while the take goes well, and **on a miss
the wrong key shows red and the owed key(s) pulse** (`PianoKeyboard` `pulseTarget`, an opacity pulse;
`ExerciseRun` sets it under the default `after-wrong` policy while the miss stands). Only
`keyboardHints: never` removes the row; the pitch-free rhythm step draws none (the office always draws it).
The score's share is about 72% on the tablet. **Green means pass** (owner, 2026-11-28): on every timed step but
Mastery, a take whose every note was hit inside its window, none off-beat and no wrong key, passes its
timing even under the 0.8 placement bar (`policy.inWindowPasses`, set by `learnPracticeRequirement`;
decided in `assessmentAttempt.js`). The placement score is still recorded. Mastery (Gold) keeps the bar.
The coach reads the same verdict: `passedFor` (`shared/music/learnCoach.mjs`) counts placement as met on a
non-Mastery cued step when the take's `verdict.passed` is true and `verdict.failed_criteria` does not name
placement, so a green take earns its credit and the coach moves on. (Until 2026-11-29 the coach re-judged
placement against the bar, refused a pass the run had already taken, and the office kiosk sat on the finished
take with no card and no way on.) If the two ever disagree again, `LearnCoach` logs
`piano.learn.coach.verdict-disagrees` and starts the next take of the same step instead of waiting.
The status line leads with the piece (owner, 2026-12-02): its poster (`score.splashImage`, the same-name sidecar
scan, else the generated poster; with none, the desk's tinted ♪ stand-in, `PosterArt compact`), then its title
(`piano-learn-lab__piece`), the bars and the step. The title is the first part to give way (to an ellipsis, then
wholly, its `·` with it); the step ellipsizes only when too long for the line on its own; the bars never shrink. The score's share there is about 70% of the 1280×720 canvas.

- **Steps per lap.** The progress row shows only the steps of the lap the step
  being played belongs to: on the Bronze/Silver lap the hands, together and the
  check; on the Gold lap the rhythm, the beat, each hand with the beat, the timed
  rungs and score tempo. Later-lap steps are not drawn (never a row of locks). On
  the coach rail the steps are **dots**: each step's rep pills, ringed while it is
  the one being played; the current step's name is the status line's, every
  step's is its accessible name. A **one-hand step's reps are that hand**
  instead of a dot (2026-12-03: `right`, `left`, a timed rung for one hand, a
  hand warm-up; `display.pill` from `passageDrill`, drawn by DrillProgress's
  `GlyphPill`): grey to do, bright while played and filling gold from the
  bottom with the take's notes, gold once banked. A circle is always both hands. The row has no head of its own (the coin beside
  it is the unit's). The skipping modes still decide which of the shown steps can
  be started.
- **Sets and reps.** Every step shown is one set in the
  drill's progress row, and the clean takes it needs are its reps. A set is named
  by a picture, not a word: the two hands with the resting one unlit (right hand,
  left hand, together), the **silver coin** over the Silver check, `Rhythm`, each
  hand with the first speed (`50%`, the hand that rests unlit), then every timed
  step as the metronome with its speed (`50%`, `70%`, `85%` by default, read from
  the plan, never a fixed list), and the **gold coin** over the step at score tempo. So the row
  reads as the way to each coin. A step with no picture (an authored ladder)
  keeps its words. The words stay as each set's accessible name. A Gold step
  with no fixed count (two good takes out of the last three) shows two reps.
  `passageDrill()` in `LearnCoach.jsx` builds this projection; `DrillProgress`
  draws `display.icon` when a set carries one.
- **Starting.** Nothing is pressed. A free take arms on its first correct note and
  a timed take counts in on any key, exactly as in Exercises. The coach hears that
  a step was chosen (`selection`) when the take begins, not when the passage opens.
- **Choosing a step.** Tapping a set runs that step, and it is the only chooser:
  each set is a full touch target. This is how a child goes straight to "together"
  or the Silver check (the silver coin), and after Silver to the full passage at
  score tempo (the gold coin). There is no separate "change practice" screen.
  Which sets can be tapped depends on the [skipping mode](#skipping-steps); a set
  that cannot be started yet is a disabled button, and outside `strict` its picture
  is dimmed under a small lock (the piano `lock` icon).
- **The status line** (two rails, 2026-11-24). Fixed regions, so the heading
  does not shift between states: the piece's poster and title; after a `·` on the same line, the bars (`Pickup + bars 1–4`, muted:
  `barLabel` in `resolveLearnPlan.js` names a printed bar 0 **Pickup**, so 0..4 reads `Pickup + bars 1–4`,
  1..4 `Bars 1–4`, 0..0 `Pickup`), then after another `·` the step's instruction (`Tap the rhythm`, bold); the **prompt** (`Press a key to start` over `or a pedal` while a
  timed take is ready, `Play the first note to begin` for a free one; nothing during a take, or during
  the 900 ms hold before a missed cue's count restarts, when keys are ignored (`onPhase` reports
  `cue-restart` then, a phase of its own that counts as a take under way: Pause, no settings); empty on a
  the way on after a result) with the run's count-in in it while counting, and on the tablet the
  actions beside it; the **settings** (the speed button, `100%` with the flag at full speed, and the
  click volume button), removed with their slot kept during a take or Listen, and on a free step not drawn at all
  (no slot: the room goes to the piece's title); then **Back** (‹, named
  where it goes: `Back to score`), and last the player's avatar and name (on the office too, which draws
  no actions). No status-line control is ever shown through `opacity`,
  `visibility: hidden` or an `is-quiet` state. Every band (status line, score, coach rail) has a fixed
  height. The prompt slot is sized to its content, up to `--learn-prompt-w` (`flex: 0 0 auto`,
  `max-width`), so the step and the piece's name keep the room it does not need; the bands do not move
  when a take starts, pauses or ends, when the result appears, or while listening (checked box by box in real Chromium:
  `LearnDrillScreen.journey.test.jsx`). A drill on part of the passage is named by the bars it covers,
  by their printed numbers (`measureRangeLabel` in `resolveLearnPlan.js`, from the score's measures that
  `ScorePlayer` hands `LearnCoach` as `measures`): `Bar 2`, and on a score with a pickup the first two
  bars are `Pickup + bar 1`, never `Bars 1–2`. The recovery buttons (`Practice bars 2–3`), the pass
  card's `Next:` and a step down without a name are worded the same way. Saving is mentioned only when it failed (**Progress not saved**, **Retry saving**). A lost
  piano is announced once, by the app's banner.
- **Actions follow the take** (one button style: icon + short label, neutral surface, no green;
  `ExerciseRun onPhase` tells `LearnLab` the run's phase). Before a take (and after one): **Listen**.
  During a take: **Pause**, and on a free step (notes, hands, together, Silver) **Listen** beside it.
  Paused: **Resume** and **Start over**, and on a free step **Listen**; Start over never appears before
  a take. Listening: **Pause** (↔ **Play**) and **Stop**. Listen always wears the headphones (`listen`),
  never the ▶ of Play and Resume, including as its mark alone beside a result's actions. After a miss the result's actions (below)
  take the slot. **Skip rhythm** is never offered before a try.
- **Speed** (`LearnTempoTrack.jsx`, 2026-11-24). One header button showing the chosen percent (with
  the flag at 100%) that opens an opaque **speed sheet**: one button of at least 96px per stop, the
  percent big and, only here, the bpm small beneath; ladder rungs labelled as such, earned rungs filled,
  the stops a pass at the chosen speed would also fill lit, and the sheet says so (`A pass at 85% also
  earns 50, 70, 85%`). No slider, no drag, no − / +. The stops are the plan's own Gold rung tempos
  for the unit (read from the plan, never a list in code), the step's tempo, 100%, and one stop about halfway (to the nearest 10)
  between two rungs 20 or more apart (`tempoTrackStops` in `tempoStages.js`; for 30·50·75·100 that is
  30·40·50·60·75·90·100). The step's own tempo is the floor (a child may go faster, never
  slower), except on the rhythm step, which also goes down to the plan's lowest timed rung. During a
  take or Listen the button is removed (its slot kept). The choice is kept by the coach for
  that step (`coachTempoTrack`, `tempoChoice`), applies to the next take, resets when the step changes,
  and is logged `piano.learn.tempo.choose` (`from`, `to`, `step`). A plain rung outside the coach offers
  its tempo stages on the same track, and a take at or above the stage it was set credits it.
- **Chosen tempo = test-out** (owner ruling 2026-11-23). A take is recorded at the tempo played, with
  the step's own beside it (`task.stepTempoPercent`, outside the key). One pass at a tempo chosen above
  the step's makes every Gold-lap step of the unit (same bars, hands the take covered) at or below it
  ready at once, the rhythm step (a warm-up, whatever its own tempo) and the one-hand beat steps included, with
  achievements of provenance `tested-out` (`applyChosenTempo` in `shared/music/learnCoach.mjs`); steps
  above it are untouched. A pitch-free rhythm take tests out rhythm steps only; a beat take, beat steps
  only. Before the take the strip lights the steps a pass would fill (`passFills`, `data-preview`); the
  pass card says `Passed at 75%` / `Everything up to 75% done`. A miss at a chosen tempo changes nothing
  (no step is charged, no smaller step offered); two in a row go back to the step's tempo, and the
  result line says `Back to 50%` (`piano.learn.tempo.snap-back`).
- **Next rung offer** (Stage 6, the "Auto BPM" idea, as an offer and never an automatic jump). After a passing take of
  a plan Gold step at its own tempo whose cleanliness is at least `AUTO_STEP_CLEAN` (0.9), while that step's next take
  waits, the status line shows one touch button **Try it faster · 60%**: the next stop of the step's own tempo track
  (`nextRungOffer` in `LearnCoach.jsx`, from `coachTempoTrack`, so the plan's rungs, never a list). Tapping it sets the
  track to that stop; the take that follows is an ordinary chosen-tempo take, so the test-out rules above apply
  unchanged (a pass tests the step out, a miss changes nothing). Never offered on the rhythm step, the no-beat step, the
  warm-up, a review, a free or beat task, a recovery drill, a take already at a chosen tempo, or the top rung (score
  tempo). The pass card itself is a 2.2 s cover that takes no touch (`RepInterstitial`), so the button stands on the
  status line under it and stays until a take starts or another step is chosen; when the pass clears the step, the
  next step is faster anyway and nothing is offered. **Touch only:** the office keyboard-only menu has no free key
  (`office/officeMenu.js` is full, C4 to C5), so the office screen does not draw it. Logs
  `piano.learn.coach.next-rung-offer` `{ from, to }` when shown and `piano.learn.coach.next-rung-taken` on the tap.
- **Click volume** (`LearnClickVolume.jsx`): one button, a speaker with level bars, opening an opaque
  sheet of four big level pictures (Soft · Medium · Loud · Max). Each tap sounds two clicks at that
  level (`playClickPair`) and closes the sheet; usable mid-take. Persisted as before (`clickLevel.js`).
- **Pedals are any key.** Sustain, soft and sostenuto (CC 64/66/67, pressed down past 64, rising edge
  only; a held or half pedal acts once) do what any key does on the drill: start the count-in of a cued
  take, the press being beat one (`piano.exercise-countdown-started` `reason: 'pedal'`, `downbeat: true`),
  and take the result card's way on (`piano.exercise-retry` `via: 'pedal'`). A pedal never reaches
  `activeNotes`, so it is never graded; CC 7 and every other controller does nothing. They arrive on the
  raw MIDI tap (`subscribeRaw`); the bridge feeds every control change there (channel 0 when its frame
  has none). Every rising edge is logged once as `piano.exercise-pedal` `{ controller, value, acted:
  'start' | 'continue' | null, ignored: 'listening' | 'not-prepared' | 'paused' | 'not-cued' | 'counting' |
  'playing' | null }`, so a pedal that did nothing says why (a pedal during the count it started is
  `counting`; one during the take after the count is `playing`).
- **A pass** shows the drill's own rep card (`RepInterstitial`): `Set 3 of 8
  clear`, the score, `Next: On your own`. The next step is already mounted under it.
- **Silver and Gold.** The take that certifies the passage closes the drill's
  curtain (`GateCeremony`, the game gate's) over the stage. On the closed curtain
  the passage's icon turns over into its silver or gold coin above `Silver!` or
  `Gold!`, a short chime sounds and the passage's token on the path turns at the same
  moment. The curtain then parts onto what is next (`Next`, the next passage's
  icon and bars) and the screen moves there. It lasts five seconds
  (`PASSAGE_CEREMONY_MS`), with the verdict held for about two.
- **The whole piece.** When that take finishes the piece, the curtain carries
  every passage instead: one coin per passage, turning in a wave above
  `All Silver!` or `All Gold!`, with the longer chime, while every token on the path
  turns with it. It lasts 7.6 seconds (`PIECE_CEREMONY_MS`). Silver parts onto
  `Next: Go for Gold`; Gold parts onto the piece's title. The screen then returns
  to the score, which celebrates nothing itself.
- **A miss** docks the drill's result in the **coach rail's middle zone**, in the steps' place at
  their size, so the score and its verdict marks never move or resize (`ExerciseRun
  resultPresentation="docked"` drawn into `slots.rail`, `.is-docked.is-on-rail`; `role="alertdialog"`
  without `aria-modal`, since it sits inside the lab's own dialog). It is pictures, not sentences: a
  neutral retry mark (never green for a miss), the coach's one short line (`Almost on your own`,
  `A tap went missing`), a meter per thing the take was asked, an icon with a fill (notes, clean notes,
  on the beat; on the rhythm step taps and on the beat only), green only where it met its bar, and the
  take's **Right / Wrong** pills. The card waits out the resolve hold (`RESOLVE_HOLD_MS`, 700 ms) and
  arrives once. **Its way on is the status line's prompt slot**: on the tablet the coach's buttons, the
  primary (the brightest neutral) the smaller practice the coach recommends after two misses
  (`Practice bar 2`, `Practice the left hand`, `Try a little slower · 75%`), otherwise **Try again**,
  then **Later** (named "Come back to this later") and, on the rhythm step after any miss, **Skip**
  (named "Skip rhythm"), short words so every way on fits the slot; a key and a pedal mark lead them
  while there are two or fewer, and **Listen** stays beside them as its mark alone; on the office the
  words `Play any key to try again` (the menu holds the rest). **Releasing the keys and
  playing any key, or pressing a pedal, takes the primary** (`onResultContinue`), so a child never has
  to reach for the glass to take the help. A key counts only once the card has been up `RESULT_ARM_MS`
  (700 ms) after the hold fired, and only after every key has been released: a key during the hold
  would have repeated the take before the coach recorded the miss, and a note played on past the end
  would switch the child onto the help step. The office's words appear (their room held all along)
  when a key would act, and the card then carries `data-result-armed="true"`
  (`piano.exercise-result-armed` logs it).
  `piano.exercise-retry` logs `via: 'piano'` or `'pedal'` with `action: 'host'` (the
  coach's primary) or `'repeat'` (a run with no host action).
- **Listen** plays the step's bars and parts to the child on the piano INSIDE the drill, at the take's
  tempo (the step's or the chosen one): the header shows **Pause** (↔ **Play**) and **Stop**, the score's
  cursor moves to the event that is sounding and the keyboard lights its keys, and a thin progress bar
  with a headphone mark takes the coach rail's middle zone (`ExerciseRun demonstration`,
  `Exercises/useRunDemonstration.js`, driven by the score transport with MIDI timestamps; panic on stop).
  The child's keys and pedals start nothing while it plays, and it records nothing. When it ends (or on
  Stop) the drill is ready to play, but **a key arms the take only after the drill's settle window**
  (`armSettleMs`, 500 ms, the same one a new run waits out) **and once every key has been released since
  the end**: children playing along with the demonstration struck a key 80-100 ms after it ended and
  armed a count-in they were not ready for (2026-11-25, 11-29). Such a key logs
  `piano.exercise-input-ignored` `reason: 'listen-settle'` (`sinceListenMs`, `keysReleased`). Pedals are
  unaffected.
- **Listen during a free take** (2026-11-30). A free step's first note starts the take, so a child who
  touched a key had lost Listen behind Pause, Start over, Listen. Listen beside Pause (or beside Resume
  when paused) leaves the take uncredited, as Start over does (`piano.learn.take-abandoned`
  `reason: 'listen'`), and plays from a fresh run. A timed take does not offer it: its count is the take.
  Logs: `piano.learn.control` `listen`/`listen-pause`/`listen-play` (a listen from a take or a pause adds
  `during: 'take' | 'paused'`), `piano.learn.listen.stop` (`reason: stop|end|key`).
- **Listen first, hands on the keys** (2026-12-02). When the hands join on a passage the child still reads
  note by note, the coach plays the bars before the child plays them, with no touch: the child's median
  response was 1.5-2.4 s a note over five days, and he pressed Listen himself four times in a row. The
  rule is the shared coach's (`wantsListenFirst(evidence, task, segment)` in `shared/music/learnCoach.mjs`;
  `projectCoach` sets `recommended.listenFirst`): a `together`, `nearly` ("Almost on your own") or
  `silver` step at depth 0, never a Gold step. The evidence is the passage's depth-0 takes of ANY of those
  three steps, not the step's own: with none at all the hands are joining here for the first time and it
  listens first; otherwise the newest of them that timed its notes decides, at `LISTEN_FIRST_MEDIAN_MS`
  (1200) or more a note (`result.diagnostics.response_median_ms`), and takes with none timed mean no.
  Never when the unit already holds the step's certificate (the held clean check, a "Practice Bronze"
  replay) or the step is a review (`task.review`). Hand steps, hands warm-ups and drills never listen first. `LearnCoach` judges it for the step being played, however the passage was
  opened (the recommendation, the rail, Previous / Next), and passes `LearnLab` `autoListen` once per step per
  child a sitting (a set of `profile:taskKey` kept while Learn is open, across passages; a take or the child's
  own Listen on the step spends it too, so a retake or the next rep never listens first). `LearnLab` plays it once,
  while still `ready` for its first take: never in a take, never after one, never over the child's own
  Listen, and only once a rep card or ceremony has gone. The office screen plays it only when its piano
  can sound notes. Its end hands the drill back ready ("Play the first note to begin"). **A key played
  while the coach plays the bars stops them and is the take's first note** (owner, hands on the keys): the
  run hears it (`ExerciseRun` `demonstration.onKey`, called once, a chord included), logs
  `piano.learn.listen.stop` `reason: 'key'`, and plays the key on as if at "Play the first note to begin"
  with no listen-settle wait: a free take grades it, a cued take counts in from it. The piano plays its own
  sound, so that stop sends no all-notes-off: the demonstration releases only its own notes still held or
  still due (`useRunDemonstration` `releaseForKey`, every sounding instance of a pitch); one on a pitch the
  child is holding is released when that key comes up (`releaseKept`), or on leaving. Note-ons already handed
  to the piano within the lookahead (up to 400 ms ahead) still sound briefly after the stop: they cannot be
  recalled without a panic, which this path never sends. Stop, the end and leaving keep the panic. A Listen the child
  chose keeps playing under their keys (children play along with it) and keeps the settle rule above. The flag
  is the kiosk's: it is stripped before a selection or a take is sent to the coach. Logs:
  `piano.learn.control` `listen` with `auto: true`, and `piano.learn.listen` `auto: true`.
- **The piano's echo of a Listen is never the child's key** (2026-12-02). The piano sends every note it is
  sent back to MIDI in, +80 to +300 ms after the note is due to sound (recorded: first notes at due+81, +94
  and +130; later notes of a phrase at +169 to +293). The note is handed to the bridge up to ~400 ms before
  it is due (`midi.out.note-at` logs that hand-over and its `inMs`), so the echo must be timed from the due
  time, not the log line. All three listen-first plays on record were stopped by the echo of their own first
  note, and the take graded the demonstration's echoed notes. Every note-on a demonstration hands the piano is
  kept as `{ pitch, sentAt }`, `sentAt` the epoch time the note is due (`midiEchoLedger.js` `noteSent`, called
  from `useRunDemonstration` when the send is accepted; one ledger per page, so it outlives a take's remount).
  `ExerciseRun` takes the echoes out where it takes its keys (`withoutEchoes`), so every consumer behind it
  (the Listen's `onKey`, arming, the count-in, the onset log, grading, the drawn keyboard) shares one
  filter: an incoming note-on of the same pitch from `ECHO_EARLY_TOLERANCE_MS` (50, clock and scheduling
  jitter) before to `ECHO_WINDOW_MS` (1200) after an unconsumed send's due time consumes that one send (the
  oldest) and is dropped, its note-off with it. A key earlier than that is the child's, and the send stays for
  its echo. One send absorbs at most one echo; sends expire by due time, judged when a key arrives; a key of
  another pitch is never dropped. A real key of the same pitch inside the window is dropped (the accepted
  cost: a child playing along on the coach's note has that key taken as the echo, and the real echo ~100 ms
  later counts as the key). It covers the child's own Listen too, whose last notes' echoes can land after the
  500 ms settle wait. Log: `piano.learn.echo-dropped` (sampled, 20 a minute, aggregated) with `pitch`,
  `msSinceSent` (from the due time; may be slightly negative).
- **Every touch in a drill is logged** (`piano.learn.touch`, one capture-phase listener on the `LearnLab`
  root): `label` (the touched control's accessible name or text), `zone` (`result`, `prompt`, `status-line`,
  `rail`, `keyboard`, `score`, `settings`, `other`), `control`, `pointer`, `phase` (ready, countdown,
  running, paused, done, listening), `resultShown`, the coach step (`skill`, `depth`, `reason`) and the run's
  context. A drill is meant to run from the piano; these lines are how to find each junction that still
  sends a child to the glass. Until 2026-11-29 the result card's buttons logged nothing of their own.
  Each touch also says who made it (`learnTouch.js`): `source` (`finger` for touch, `pen`, `mouse`,
  `synthetic` when the event is not trusted, `bridge-pulse` for a trusted event with no pointer type and a
  0x0 contact (the piano bridge's TouchPulser keep-awake micro-swipe, at x≈2, y≈3 on the toolbar, ~33 ms
  after a note-on), else `unknown-device`), `trusted`, `pointerId`, `primary`,
  `width`/`height`/`pressure` (contact size), `x`/`y`, `targetTag`/`targetClass`, and `msSinceNote` (ms since
  the last piano key-down, null if none yet). `piano.learn.touch-summary` (info) is told once per take cycle (the take plus
  its result card), when the next take starts, on abandon, or when the lab closes: `take` (the one that
  ended), `outcome` (`done` once the take reached done, else `abandoned`), `total`/`bySource`/`byZone`, and
  the same tally split as `duringTake` and `afterTake` (touches before / after the take reached done, so
  result-card taps show up as `afterTake`); no summary for an untouched cycle, nor for one touched only by
  `bridge-pulse` (the bridge's keep-awake swipe is not a touch of the take; mixed in with real touches it is
  counted in `bySource` as usual).
  `_msg:"piano.learn.touch" AND _time:7d | stats by (data.source, data.zone) count()`
- **Coins and board.** The coach rail's left zone is the piece's passages as coins
  (the path's tokens, without its caption, bars, practice mark, ladder, Listen or All), this unit
  ringed; a coin opens its unit (`piano.learn.path.open`). On the tablet a tap on the ladder at
  the right end opens the board between the rails, and a card opens its unit. On a unit that holds
  its first certificate the ladder also swipes back and forward a level, and the unit's coin on it
  goes back (see [Practice Bronze / Practice Silver](#practice-bronze--practice-silver-manual-door-and-the-ladders-swipe)).

**Verdict marks** (◂ ▸ ○ ×) hang off the noteheads, on the side away from
the stem: under a stem-up note, above a stem-down one (`verdictAnchor` in
`Exercises/ScorePassage.jsx`). Placed under the whole stavenote group they sat
under the stem tip, and the passage's ink-fitted viewBox cut off the ones under
low notes. The viewBox keeps two staff spaces of air above and below the ink
(`passageLayout.js`) so a mark beside the highest or lowest notehead fits.
A right note carries no mark (2026-11-24): green already says right, and a tick under
every hit was clutter. Early ◂ / late ▸ (which way) and missed ○ / wrong × (which red)
keep theirs, because colour cannot say those (`VERDICT_MARK` in `ScorePassage.jsx`).

**Timing on the slowed steps.** Any cued step below score tempo (the 50/60/75%
steps, slower-beat recoveries, authored slower stages) grades with
`placementFullCreditShare: 0.6` (`learnPracticeRequirement` in `LearnLab.jsx`):
full placement credit reaches 60% of each note's window instead of 40%. What
counts is the tempo the take is played at (the coached task's tempo, the set's
entry in `tempoPercents`, or the picked stage), not the rung's configured
`tempoPercent`. The pass bar (placement 0.8) and the window itself do not
change, and a note outside its window still earns nothing. Score tempo (Gold),
test-out and untimed steps keep the 0.4 curve. `piano.learn.coach.take` and
`piano.learn.terminal` carry `placementShare` (0.6, or null on the strict
curve), so placement scores from before and after the wider share can be told
apart. See `performance-assessment.md`.

The engraved passage is contained in the stage at every size: the passage,
renderer, the engraver's own wrapper around its SVG, and the SVG each hold one
definite grid cell, so a two-system grand staff can never grow past the paper.
(The engraver's wrapper once sized itself to the page, and a two-system grand
staff was cropped top and bottom on the tablet.) A passage that takes two systems
is engraved once more with its last system justified (`stretchLastSystem`), so
the second line runs the width of the first and never stops halfway across blank
paper; a one-system passage is left alone and scaled up to the stage. The stage frames the **measured ink**, not
the engraver's page: `ScorePassage` reads the engraving's bounding box and
`passageLayout.js` shows it with one and a half staff spaces of air on every
side, so a passage is as large as its stage allows (a two-system grand staff is
about a fifth larger than on the engraver's page). Staves and bars are always
inside the frame, whatever was measured. Without a measurement the page is used,
trimmed where every system stops short. This applies to every `ScorePassage`, in
Exercises too.

**The score is shown only at its final size** (2026-11-24). Every take re-engraves its
passage, and a passage can be engraved two or three times before it is accepted
(smaller, then justified); before its layout is fitted the staff stood at the
engraver's own size and then filled its stage (in the office flow, 40px of staff then
93px), on every take. `ScorePassage` sets `data-engraving-ready` on
`.piano-score-passage` once a layout is accepted and fitted to the stage (a layout
the fitter cannot place, with no staff boxes, counts as ready rather than never), and
`Exercises.scss` keeps `.musicxml-renderer` at `visibility: hidden` until then (the
placeholder that says a score cannot be read is never hidden). The stage shows its
paper meanwhile; there is no fade and no timer. A passage that cannot be fitted
(`passage-too-dense`: more than two systems at the smallest readable scale;
`passage-layout-unbalanced`: the balanced line break did not hold) is never ready, so
in its place the stage says so in plain text, in that same never-hidden placeholder
("These bars are too many to show at once." / "These bars could not be laid out to
fit."), and the host still hears `onUnrunnable(reason)`. The office flow
(`office-sheet-music.runtime.test.mjs`) samples the drawn staff scale on every frame
for 1.5 s after **Try again** and expects one value, the one before the retry.

**Tied notes are one note, held.** An eighth tied to a quarter is struck once: the
quarter is the eighth held on. The engraver's cursor walk (`osmdRender.js`) keeps a
tie's held heads out of `steps` (there is nothing to strike there, so the cursor goes
from the struck note straight to the next onset) and publishes them in the layout's
`ties` (`{ onsetQuarter, startOnsetQuarter, midi, staff, measure, durationQuarters,
tie: 'stop'|'both', el }`); the struck note carries `tie: 'start'`. `ScorePassage`
hands both to `compileScoreExpectation`, which folds each held head into the note that
struck it: that note's `durationQuarters` runs to the tie's end and it is marked
`tied`. When a take is judged, a held head is painted with the verdict (and mark) of
the note that struck it. **Striking a tied note again is neither asked for nor
wrong** (`tieRestrike` in `assessmentAttempt.js`, recorded in the attempt's `ignored` with
reason `tie_restrike`): untimed, while the tie reaches the cursor's position and
nothing there has been struck yet; timed, while the clock is inside the tie. Past the
tie's end the same pitch is an extra note again. The rhythm step is the exception:
there a tie is exactly what is being learned, so its taps never carry `tied` and a
tap on a held note is an extra tap (`rhythmOnly.js`). Sheet Music's own Learn lap and
Polish (`ScorePlayer`) compile with the same held heads, so they forgive a re-strike
the same way. `LearnTies.journey.test.jsx` plays a tied bar in both hands in Chromium,
re-strikes the held quarter, and checks the cursor, the tally and every painted head.

**Bars are named as printed.** The take's result line (`coachFeedback` in
`shared/music/learnCoach.mjs`) takes a `barLabel(start, end)` that names measure
indices by the score's printed numbers (`measureRangeLabel`); a score with a pickup
numbers it 0, so "Bar 24 is the tricky spot" on a bars 21–24 passage, never "Bar 25",
and "You can play pickup + bars 1–4 on your own". Without it (no score numbers) the
wording falls back to index + 1.

**The tally is never on the music.** In the drill the Right / Wrong pills are on the coach rail from
the first note, in a fixed slot of their own beside the step dots (so the dots never move when it
appears or grows), and after a take on the docked result; the early, late and missed story is the
score's verdict marks. Nothing is drawn over the notation, so the paper keeps no strip for them. The journeys assert that the tally's box and the score's share no
area. A run with no host rails (Exercises) keeps them at the stage's top right, over a reserved 3rem
strip of the paper (`.piano-exercise-run__score:has(.piano-score-passage)`).

Stems and noteheads were checked in the drill at 1280x800 and 1280x748 across all
twelve passages of a real score, through the ready, playing, resolve and result
states: every stem touches a notehead. The drill puts no CSS transform on an
engraved note, which is what keeps them together.

Logs (`piano-learn-coach`): `piano.learn.coach.step`, `piano.learn.coach.take`
(`reason`, `passed`, `tempoPercent`, and the result's `placement`,
`completeness` and `cleanliness` to 3 decimals; `placement` is null on an
unpaced take), `piano.learn.coach.pick`, `piano.learn.coach.skip` (see
[Skipping steps](#skipping-steps)), `piano.learn.coach.certified`
(`level`, `piece`, `next`), `piano.learn.coach.set-aside`,
`piano.learn.coach.unavailable`, `piano.learn.celebrate` (`scope: passage|piece`,
`level`, `passages`, `sounded`; logged as the verdict lands), and `piano.learn.rail.select` with
`source: learn-rail|learn-board`.

### Bronze, Silver, Gold and Diamond (the learning program)

A piece is learned in passages (the admin-approved Learn segments) and then played
through as joins. Stored values keep their old names (`silver`, `gold`); what a
child sees is:

| Unit | Own pace (notes) | With the click (timing) |
|---|---|---|
| Passage | **Bronze** (stored `silver`) | **Gold** |
| Join | **Silver** | **Gold** |
| Final join (the whole piece) | **Piece Silver** | **Diamond**, played in Polish |

**Joins** are plan segments the coach derives itself (`kind: 'join'`, built by
`buildJoinTree` in `shared/music/learnCoach.mjs`; nobody edits them): adjacent passages
pair up (1–2, 3–4, 5–6), then pairs of pairs (1–4), and an odd unit out carries to the
next level, until the top join spans the whole piece. `plan.segments` keeps them in play
order (P1 P2 J1–2 P3 P4 J3–4 J1–4 P5 P6 J5–6 J1–6), which is also how keys and saved
states are written. A one-passage piece has no joins; its Bronze is piece Silver.

**Laps** (2026-11-23 night) decide what is recommended, never what can be played:

1. **Bronze lap**: every passage, in order, until each has its first certificate. No join
   is recommended or offered on the path while a passage is short of Bronze.
2. **Silver lap**: the joins in merge-tree order, lowest level first (A+B, C+D, E+F, then
   A–D, …), the whole piece last. A join's level is one more than its highest member's.
3. **Gold lap** (after piece Silver): one interleaved order for every piece, the final join's tree
   walked bottom-up in play order so each join comes straight after its second half (A, B, A+B, C, D,
   C+D, then the joins of joins; the final join has no Gold and stays out, `goldLapOrder`). Each stop
   is the unit's clean Silver check when it is *held* (Silver earned under an older bar, the new one
   not met: "Play it with no wrong notes to open Gold"), else its next Gold step. The target is the first
   unit not yet Gold; a join is never the target before both halves have Gold, and a unit set aside today
   goes to the back. A join with no Silver yet (the piece was played through first) is a stop on its next Silver
   step once both its halves have Gold. The target is ONE value, `projection.recommended` with `piece.nextPassageId` (null
   before piece Silver), and the passage rail, the home strip and the step after a celebration read only
   those. The rhythm and metronome steps are Gold-lap steps. With `certification.goldHoldOvernight: true` (off by
   default) the Gold steps are not recommended on the day the piece got Silver; see [Consolidation](#consolidation-gold-the-day-after-piece-silver-and-the-warm-up-r4).
4. **Diamond**: Polish.

`projectCoach` exposes `lap` (`bronze | silver | gold | diamond`) and `lapProgress`
(`{ done, total }` for that lap). A child is always on exactly one lap. A unit of a later
lap chosen from the path or the board still plays and records (a join played before every
passage is Bronze keeps its Silver; a backfilled A, B Bronze + A–B Silver + C untouched
recommends C). A drill in progress continues on whatever unit it belongs to. `piece.total/silver/gold` count passages only; `piece.joins`
(`total/silver/gold`), `piece.pieceSilver` and `piece.polishReady` describe the rest.

**Test out first.** A passage or join nobody has touched opens on its hints-off check
(*Play it on your own*); passing it is the metal, with the steps behind it shown done. A
miss (or any earlier take on it) opens the ladder at the right hand, left hand, together,
*Almost on your own* (`nearly`, below), then the check. `sheetmusic.learn.certification.testOutFirst: false` restores the old
order. **Per learner** (Stage 6): `sheetmusic.learners.<id>.testOutFirst: true | false` sets it for one learner, over
the household and the piece (`learnerCertification` in `shared/music/learnCoach.mjs`, fed to `resolveLearnPlan` as its
`user` layer by `learnUserLayer`; the home desk applies the same entry over the household and the piece
(`pieces.<scoreId>.certification`, merged deeply), so its next step agrees with the drill. The desk cannot see a
category-level certification: the kiosk keys `categories.<name>` by the score listing's category, which a saved record
does not carry, so set a learner- or piece-level value when the desk must agree). A
learner who reads slowly or is new to the hands together opens every new passage on the right hand. **Why not
placement:** the durable PianoChallenge profile (`PianoChallengeProfileService`, `pianoChallenge.startLevel` in the
learner's piano preferences) holds one id from the household's game-gate repertoire, written by the PianoChallenge
placement run and read only by the Games gate as its entry level. It names an ask level (single keys up to notation
drills), not how a child reads a score or coordinates the hands, so Learn does not map it onto where a piece opens;
the learner's own setting does that job. Two misses on a whole join drill the hand that broke (when one hand is clearly
worse) across the whole join, or **the join** (the last bar of the first unit and the first
bar of the next) when the seam's bars are worse than every bar away from it. Otherwise, when
the misses sit inside **one half** (it carries at least three quarters of the missed and wrong
notes in `result.spans`), the coach **steps down** to that half: the smaller join or the
passage, played at the join's mode, tempo and parts (`reason: 'smaller-join'`, `stepDown:
<half id>`, depth + 1, parent the join's task). Passing it (two of the last three) steps back
up to the join; a step down that keeps missing can step down again, and inside a passage the
bar ladder takes over. It is practice, never a demotion: no coin is taken, the half's
certificate is not asked for again, and the drill has its own key (tagged `step-down`) and
proves none of the half's steps (no counts, evidence or achievements; `carryGold` ignores
it). A review of a join (see **Review** below) steps down the same way when it is missed twice
(a drill under a review is offered even though the unit is certified). The server accepts
a step down only when its bars are exactly the named half's. Words: the result card says
**Play C–D** (the half's name on the path), the drill's title is `Play C–D`, the path's
caption `Play C–D first` with the half's token ringed (on the drill's coach rail, the half's coin
ringed). Then the generic bar-then-hand ladder.

**Piece Silver** is the final join's check: the large ceremony, the `piano-piece`
`silver` entry in the piece log and the piece gem. A piece log `silver` entry written
before joins existed (every passage Silver) stays and is never paid twice; that child
meets the joins next. **Join Gold** unlocks when the join has Silver and both halves are
Gold: it tests out at score tempo (both hands), then 50%, 75%, 100%. The final join has no
Learn Gold: its timed play is Polish, which opens (`piece.polishReady`) when every passage
and every join below the top is Gold. The final join is reviewed like any other unit, on
its check, when its freshness comes due (**Review** below; this replaced the old retention
run every three days).

Each passage keeps its two certifications: the first moves the learner on, **Gold**
certifies playing with the metronome at score tempo. Gold is optional and never changes
the recommended next step. Passing Gold also grants the first certificate.

The recommendation is the first unfinished Silver-track step in the first unit of the
current lap without its first certificate. A drill in progress comes first, then a due
review (**Review** below). Gold work and
reviews keep their own resume slot. On the Gold lap the score offers the next Gold unit.
A Gold won off the lap (before piece Silver) leaves for the coach's next unit.

**Play it on your own** is the Silver check: all playable parts, the learner's own
pace, no metronome, no lit keys and no stuck-ladder note names. It can be attempted
at any time. Two straight misses on a Silver step or drill offer **Come back to this
later**, which skips that passage until the next household day, or until the
learner starts a take on it again: choosing a set-aside passage from the path brings
it back, smaller steps and all (until 2026-11-20 a passage reopened that way got no
smaller steps for the rest of the day, only **Try again** on the whole check). If
every remaining passage is set aside, the earliest returns. The check ends as a miss after
`stallSeconds` with no newly matched note, including when the first note is never found.

**Silver bars by unit size.** No one-and-done: the smallest units are error-free, bigger ones are more
permissive, and an allowance keeps anyone from being walled in. The check's bar depends on its unit
(completeness is 1 always; the bar is on cleanliness):

| Unit | Bar | Checks needed | Allowance |
|---|---|---|---|
| `passage` (one passage; Bronze. A one-passage piece's passage too) | 1.0, zero wrong keys | 2 passing checks, not necessarily in a row, across takes and days | After 3 *failed* checks of that unit in one household day, a check at 0.95 or better counts as **one** of the two. At least one of the two must be fully clean. |
| `pair` (a non-final join of exactly two passages) | 1.0 | 1 | After 3 *failed* checks in one day, a check at 0.95 or better counts. |
| `wide` (every other join, and the final join always, even over two passages) | 0.9 | 1 | None. |

**Almost on your own** (`nearly`, 2026-12-02; the allowance moved from 5 failed checks to 3 the same day). Between the
note steps (80% clean) and a check with no wrong key at all sits one free step at 95% clean, notes and lit keys still
shown (no `assist: 'none'`), all playable parts: `{ skill: 'nearly', label: 'Almost on your own', mode: 'free', track:
'silver', criteria: { completeness: 1, cleanliness: 0.95 } }`, one pass (`stepPasses`). It is in the generated ladder
right after `together` (or `notes` for a one-part unit) and before `silver`, only when the unit's Silver bar is 1.0
(passages and pairs with the defaults; never a `wide` join), and only while the note steps ask less than 95% (a
household `criteria.cleanliness` of 0.95 or more would make it repeat `together`). Authored ladders are left alone.
Its recovery drills are note practice at the note steps' criteria (80%), like a check's drills; the step itself still
asks 95% when the drill hands back to it. Its key carries its
criteria, so it is its own step; a `together` take at 95% or better proves it too (the credit any passing take gives the
steps it meets), so a clean child goes straight on to the check. A learner already past `together` keeps every
achievement and failed-check count and lands on `nearly`; a unit with Silver shows it done (certified units' Silver
steps are all ready), so no unit gains an open step. The home desk's step count (`passageProgress` `steps.total`) grows
by one; the flower (`FLOWER_AFTER`) is unchanged, since it already comes from `together`. On the kiosk the step uses
together's two-hands picture (the notes picture on a one-part unit) with the set name "Almost on your own". Why: a child
passed `together` at 80% with 8 wrong notes, then faced two takes with zero wrong keys over 39 notes; his best was 94%.
Tests: `shared/music/learnCoach.silverBars.test.mjs` ("Almost on your own").

The progress is additive saved state, never the capped evidence: `state.silverBar[unit] = { clean, allowed,
lastDay }` and `state.silverFails[unit] = { dayKey, count }` (failed checks per household day, reset on a new
day). While the allowance is open the check is judged at the lower threshold, so the verdict the kiosk shows
agrees with the count; the take is still counted `clean` only if it reached the bar. An allowance take counts
only while it moves the unit toward met (a passage must still end with a clean check, so its second allowance
take cannot count): that take is "Close: now one with no wrong notes", neither a pass nor a failed check, and the
verdict threshold goes back to the bar. The kiosk sends the check with the threshold it is judged at; the server
counts against the plan's own bar, so the two differ only in recovery and streak bookkeeping, never in the count.
Recovery drills of a failed check take the note steps' criteria and shed the unit's bar; every failed check
still counts toward `silverFails` however many drills lie between. The result card says
"That one counts" for one check of several and "Close enough: that one counts" for an allowance take. The
drilling between checks is the free note steps; a failed free take shows its trouble-spot badges (see
Trouble-spot badges). Logged as `piano.learn.silver-bar` `{ unit, kind, cleanliness, counted, clean, allowed,
met, allowanceOpen }` when a check is judged. A unit's check keeps its key whatever its bar, so earned
certificates are kept.

**Certificates earned under an older bar** keep their coin, but Gold on that unit does not open until the
unit's bar is met. The Gold lap routes through it: the coach recommends the unit's Silver check with
`reason: 'silver-bar'` (see Gold lap above; `projection.recommended`), worded "Play it with no wrong notes to open Gold" for a
passage or pair and "Play it once more to open Gold" for a wide join. Only units that have Gold are gated (the
final join has none), and units with no check of their own (Gold or legacy certificates) are not gated. A gated
unit's Gold steps are locked in every skipping mode, so a Gold step cannot be picked around the bar; it offers
"Come back later" after two checks missed in a row today, so the child is never walled on a check. When the unit
meets its bar again the card says "Gold is open" and there is no coin ceremony.

Policy comes from `sheetmusic.learn.certification` and resolves through the same
household, category, piece, user and user-piece layers as other Learn settings (the per-unit blocks merge
field by field). The values below are the code defaults:

```yaml
sheetmusic:
  learn:
    certification:
      silver:
        stepPasses: 1      # clean takes per step before the check
        stallSeconds: 30   # time without a new correct note
        passage: { cleanliness: 1,   checkPasses: 2, allowance: { after: 3, cleanliness: 0.95 } }
        pair:    { cleanliness: 1,   checkPasses: 1, allowance: { after: 3, cleanliness: 0.95 } }
        wide:    { cleanliness: 0.9, checkPasses: 1 }
      flower:
        after: both-hands  # when a passage is partway: both-hands | together | first-step
      goldHoldOvernight: false  # true: no Gold step is recommended until the day after piece Silver (Consolidation)
    goldTempos: [50, 70, 85, 100]  # the Gold ladder's speeds: ascending, 1-100, the last 100
    minBpm: 60                     # no rung plays slower than this (lifted at the score's tempo)
    tomatoes: learners             # tomatoes on passages not started: learners | everyone | nobody
    pieces:
      files:docs/sheet-music/example.mxl:
        goldTempos: [60, 80, 100]  # one piece's own speeds
```

Invalid values use these defaults (cleanliness finite, above 0 and at most 1; passes and `after` whole
numbers; `goldHoldOvernight` a boolean). The old flat `silver.cleanliness` and `silver.checkPasses` feed `wide` only, and only while `wide` is
absent; `allowance: null` turns an allowance off. Policy changes never remove earned credit.

Hands-together free grading reads newly pressed keys only. Releases and keys still
down from earlier notes are never wrong. A position across both hands completes when
all its notes, each struck since the cursor arrived, are down at the same moment.

Each saved coaching event stores `learnCoach.summary` in the practice record:
`total`, `silver`, `gold`, `nextPassageId`, `setAside`, `updatedAt` and `passages[]`
with `id`, `start`, `end`, `silver` and `gold`, and `fresh: { due, nextDueDay, units: [{ id, dueDay, level, due }] }`
(every certified unit's freshness, how many are due, and the next day one falls due). Certification values are timestamps,
`legacy`, or null. Logs: `piano.learn.silver-check`, `piano.learn.certified`,
`piano.learn.set-aside`.

### Skipping steps

The generated ladder runs right hand, left hand, together, the Silver check, the
rhythm (score tempo, any key, X noteheads), right hand with the beat and left hand with the beat (cued, at the
first speed only, two-hand passages only: `timed-50-rh`, `timed-50-lh`), then both hands at each speed of the
Gold ladder (`timed-50`, `timed-70`, `timed-85` by default), then score tempo (Gold). The current step
is the first one not yet ready. `sheetmusic.learn.skipping` says which other steps a
child may start:

- `strict`: only the current step. A step already ready can be played again.
- `open-to-silver` (the default): any Silver-track step (each hand, together, the
  Silver check) in any order. The beat and tempo steps are locked until the passage
  has Silver; then any of them may be started.
- `open`: any step, Gold included, from the start.

```yaml
sheetmusic:
  learn:
    skipping:
      default: open-to-silver        # strict | open-to-silver | open
      learners:
        learner-a: open
      pieces:
        "files:docs/sheet-music/carol-of-the-bells.mxl": strict
```

The mode is resolved per child and passage: the piece's entry, then the learner's,
then `default`. A value that is not one of the three modes is ignored and the next
level applies. A passage with an **authored ladder** is `strict` unless the piece
has an entry (a learner entry does not open it). The policy is household-only: it is
read from the household piano config and does not resolve through the category or
piece Learn layers, so the kiosk and the server agree. `resolveSkipMode`,
`stepAccess` and `passageAccess` in `shared/music/learnSkipping.mjs` are used by both.

**Higher passes cover lower steps.** When a step becomes ready, the lower steps it
covers show ready too. This is worked out when progress is projected; no stored
achievement is rewritten.

| Ready step | Also ready |
|---|---|
| Together | Right hand and left hand (`carrySilver`) |
| Silver check | Every note step of the passage (Silver certifies them) |
| A cued tempo (say 85%) | The slower cued steps (`carryGold`) |
| Both hands at a cued tempo | Each hand alone at that tempo and below (`carryGold`); one hand never covers both |
| Score tempo (mastery) | Every Gold step |

Certificates do not change: Silver comes only from the Silver check (or Gold, or
legacy completion), Gold only from score tempo. One hand alone covers nothing above
it. Authored ladders do not carry over.

Recovery drills (slower beat, one hand, focus bars) work as before on whichever step
was chosen.

**The floor: Find the notes.** When a timed drill has no smaller step left (the deepest drill, or one bar in
one hand) and its two misses are missing or wrong notes, the coach hands back the same bars and hands as
*Find the notes*: `mode: 'metronome'`, the click running, the notes judged without the clock (completeness
and cleanliness only, no placement; `reason: 'find-notes'`, `learnCoach.mjs` `findTheNotes`). Two passes
return to the timed drill it came from. Misses on timing alone never drop to it (they go slower, then to the
rhythm). Before 2026-11-29 the coach handed back the same deepest drill, and a child missed it 19 times in a
row at the slowest speed, every miss a missing note.

**The kiosk enforces locks; the server records and reports.** The kiosk never offers a
locked step. `PianoLearnCoachService` still accepts a `selection` or `outcome` for a
step the child's mode locks, applies it as normal, and logs a warn
`piano.learn.coach.locked` (`userId`, `scoreId`, `passageId`, `skill`, `type`,
`mode`), judged on the progress before the event. It does not refuse it, for two
reasons: the server reads `skipping` live while an open kiosk read it when the piece
opened (or a queued take came from an older bundle), so the two can disagree; and the
kiosk's save queue sends takes strictly in order, so one refused item would hold every
later take for that child and piece behind it. A recovery drill is judged by the step
it came from, and a review of a mastered passage is never locked. A task that is no
step of the plan (an old saved tempo) only meets the Silver gate on Gold work. Every
other check (task identity, plan, assessment) still refuses with a 4xx.

**Save-queue quarantine.** When the server refuses a queued item with a 4xx that will
fail the same way on retry, the kiosk outbox (`learnCoachClient.js`) moves it out of
the queue into a `quarantined` list in the same localStorage entry
(`piano.learn.coach.outbox.v1`, last 20 kept), logs a warn
`piano.learn.coach.quarantined` (`learnerId`, `scoreId`, `eventId`, `write`
(`attempt` or `coach`), `status`, `type`, `passageId`, `skill`, `error`) and keeps
draining the takes behind it. Network errors, 5xx, 408, 429 and 401 stay at the head
and retry as before; on the assessment write a 403 (the kiosk's write role) retries
too. Quarantined items show the recovery notice and can be exported like unreadable
queued items.

**Log.** `piano.learn.coach.skip` (info, kiosk) when a child starts a step that is
not the current one and is not already ready: `{ userId, scoreId, passageId, from,
to, mode }`, where `from` and `to` are step skills (`right`, `together`, `timed-75`).

### Passage path and board

Learn is a game played over the whole piece: turn every passage Bronze, join them
until the piece is played through (Silver), then go round again for Gold. The score
stays the main thing on screen. Spec: `ops:docs/superpowers/specs/2026-11-23-piano-learn-rail-path-design.md`.

**The score is pages of whole systems** (see [The page](#the-page-whole-systems-in-every-mode)),
so a staff is never sliced at the path. The score opens on the page that holds the
path's target unit, and turns to the next one when that changes after a drill or
when Learn is entered from another mode.

**The path** (`PassagePath.jsx`, view model `railModel` in `passageRail.js`) is one
100px row under the score (the drill draws its coins only, on the coach rail), read left to right like a board-game
path (108px, `PATH_REM` 6.75rem: room above and below each disc for its selection
ring, and a line of its own for the bars caption):

`Learn A | (A) (B) (C) (D) (E) (F) | ◉ ○ ○ ◇ Bronze · 0 of 6 | [▦ All]`

- **Passages are letters.** Passage index to letter: A, B, C… (AA, AB… after Z,
  `letterOf`). Every token is the same size (56px, the letter about 1.6rem heavy) and
  its state is the disc (`LetterCoin` in `PassageCoin.jsx`): a plain dark disc (not
  started), wearing a small **tomato** at its shoulder for a learner (below), the disc ringed in pink with a flower at
  its shoulder (partway), a **bronze coin** with the letter (Bronze, stored
  `silver`) and a **gold coin** with the letter (Gold). The coins are `CoinIcon`'s
  palettes (bronze through its `color` hatch) drawn as a plain face so the letter
  reads at arm's length. Bar numbers appear only as a small caption (`bars 5–8`)
  under the target and next tokens. Opacity never shows state.
- **Tomatoes on passages not yet started** (owner, 2026-11-24). The tomato sits where a
  partway passage wears its flower (the same shoulder and 17-unit size) on the path and
  the board. Who sees them is `sheetmusic.learn.tomatoes`: `learners` (the default:
  profiles with `schoolLearner: true`, the kids), `everyone` or `nobody`; a grown-up
  (`schoolLearner: false`) or a guest sees plain discs by default. Resolved by
  `passageTomatoesFor` in `pianoConfigModel.js`, read for whoever is playing by
  `usePassageTomatoes` (outside the kiosk's user provider, only `everyone` shows them).
- **Joins appear only on the Silver lap and later** (`projection.lap !== 'bronze'`)
  and only when both halves are certified: both passages Bronze, or for a higher
  join both member joins Silver. Only the **next** available join is shown (the
  coach's recommendation when it is a join, else the first available in play order): a **socket** token ringed in silver, standing on the path between
  its two halves, labelled with letters (`A+B`; a higher join by its span, `A–D`;
  the final join of a piece longer than two passages `All`), with silver links
  either side. There is never a second row.
- **An earned join folds its members** into one silver coin labelled with its span
  (`A–B`, `A–D`; the whole piece `All`). A join around the target or the socket is
  not folded, so the unit being worked on is always visible.
- **After Silver the path opens out for Gold.** Once the piece is played through
  (`piece.pieceSilver`) the passages stand on their own again, the seam of every
  join played through drawn as a thick silver link, and the target is the next Gold
  unit (the coach's `recommended`). A Gold join folds its halves into a gold coin; the
  next Gold join is a gold-ringed socket. A one-passage piece never opens out. While
  a join's Silver lands on the drill screen the host holds the Silver drawing
  (`railModel({ lap: 'silver' })`) so the coin turns where it was earned.
- **The primary action is on the token.** The coach's next unit (recommended
  passage or join, else the next Gold unit) is drawn larger (68px) and lifted. The
  **target** carries a small round practice mark (the Learn icon, `mode-learn`; never a ▶, which
  children read as "play the music", 2026-11-30): the selected unit, else the next.
  Tapping the target or the next token opens it (on the score
  `practiceRailPassage(id)`; on the drill screen `onPassageChange`). Tapping any
  other token selects it: the score turns to the page that holds its bars and boxes
  them (`paging.showMeasures`), and the practice mark moves to it. Selection is a ring
  in the neutral ink, never the "done" green; done is only the coin. Opening Learn
  clears the selection. On the drill screen every token opens its unit.
- **The caption** at the left names the target's task in child words:
  `Learn A`, `Play A and B together` (`Play A–B and C–D together` higher up),
  `Play it all` (the final join), `A in time` (Gold), `Play A again`.
- **The level ladder** at the right end (`LevelLadder.jsx`, model `levelLadder` in
  `passageRail.js`): Bronze → Silver → Gold → Diamond. Earned levels show their
  coin (the Diamond its `GemIcon`, filled from `polish.diamond`), the lap the child
  is on is its outline in its metal, ringed in the neutral ink, with its count under
  the row (`Bronze · 2 of 3`, `Silver · 0 of 2`, `Gold · 0 of 4`, `Diamond · in
  Polish`), and later levels are muted outlines. A piece with no joins has no Silver
  rung. The count comes from `projection.lap` / `lapProgress`.
- **All** (grid icon and the word) opens and closes the board. There is no count
  and no chevron.
- **Listen** (headphones and the word, before All; headphones alone below 900px,
  `aria-label` "Listen to the whole piece") plays the whole piece from the top in Listen
  mode (see Listen). `PassagePath onListen`; the score passes it except on the office screen.
- **Long pieces.** Tokens shrink to a 44px floor (`pathLayout`). When the units
  cannot all fit at that width (at 1280px, beyond about fifteen) the path becomes a
  compact lettered strip of state colours, and a tap on it opens the board at that
  unit's card.
- **Flower.** An uncertified passage becomes a flower by
  `certification.flower.after`: `both-hands` (the default: each hand alone is
  earned, or the hands together; a one-part passage when its notes step is
  earned), `together` (the hands together only) or `first-step` (any note step).
  Invalid values use the default. `projectCoach` computes it (`segment.flower`,
  and `passageProgress().state === 'learning'`), so the home strip, the path, the
  board and the drill agree.

**The board** slides up from the path and covers the whole stage above it, without
moving the music underneath; no staff is left sliced behind it. It mirrors the
path: one **lettered card** per passage (its coin or disc, its bars and, while it is
under way, one mark per Bronze step), a **silver card** for every join played
through (named for its span, in play order after its halves), and the socket card
of the join on offer. The same single practice mark marks the target. Its cards fill
it: they are shared evenly between the rows (`boardColumns`: twelve cards are six
and six), the rows share the height, and each card's coin is half the card. Its
header is the piece's title and the same level ladder as the path. Tapping a card selects that unit as a token tap does and
closes the board. Otherwise it closes with **Close** (or Escape). **Review a
passage** appears in its header when a review is due.

The ladder adds one quiet `earn a gem` under its count, on a Silver, Gold or
Diamond lap (a Bronze lap pays none), and only when a gem is really on offer: the Gem
Board (`GET /api/v1/earnings/gems`, asked when the board first opens) reports
`mode: live`, lists this player as a learner, and carries a `piano-piece` rule that
is not switched off for them. A guest, an unreadable Gem Board or a missing rule
gets the plain ladder.

The ladder's Diamond fills once the **Polish diamond** is earned (one `GemIcon`,
the same colour as the run summary, `POLISH_DIAMOND_COLOR` in `polishAwards.js`; the
retired 50% Polish gem is no longer drawn on the board). It comes from the
practice record read: `GET /api/v1/piano/users/:userId/practice/:scoreKey`
answers `polishAwards: { gem, diamond }` beside any saved record, read from the
piece log (`PianoPolishReward.holdings`, matched on the score key). It is never
stored in the record: `usePracticeRecord` keeps it apart from `record` (as
`polishAwards`) and a PUT carrying it drops it. A Polish run that earns a stone
updates it at once from the run's `polishReward`, so the ladder shows a new diamond
without reopening the score. The score view's board and Learn's board both take
it (`polish` prop), and the path's diamond mark reads it too.

The home strip above the piano menu draws the passage icons and counters: one icon
per passage of the child's piece in progress, with the next passage ringed.

**Celebration.** Bronze, Silver and Gold are celebrated on the drill screen, where
they are earned (see [the drill screen](#the-drill-screen)). The score view shows the
result and celebrates nothing: no banner, no sentence and no second chime. The
chime is synthesized on the player's WebAudio context (`passageChime.js`), best
effort. A token's turn is held until the ceremony's verdict (`flipDelayMs`) and a
finished piece turns its tokens as a wave (`wave`).

Logs (`piano-score-player`, `piano-learn-coach`, `piano-passage-board`):
`piano.learn.rail.select` (`passageId`, `source: rail|board|learn-rail|learn-board`),
`piano.learn.path.open` (`passageId`, and `target: selected|next|gold|again` on the
score or `from` on the drill screen) when a token opens a unit,
`piano.learn.rail.practice` (`passageId`, `target`; the score view, beside
`path.open`), `piano.learn.board.open`, `piano.learn.board.close` (`by: all|close`),
`piano.learn.gem-offer`.
A page turn logs `score.page.turn` (see [The page](#the-page-whole-systems-in-every-mode)).

### Piece log and the piece gems

Finishing a piece pays one gem the first time it is all Silver and one the first
time it is all Gold, through the economy's `milestone` earn rule for the activity
`piano-piece` (see [economy](../economy/economy.md#earn-rules)).

Passage certification is re-derived on every read and has no whole-piece date, so
the coach service appends to a dated log when a piece is finished:

```yaml
# users/{id}/apps/piano/piece-log.yml
schema: piano.piece-log/v1
entries:
  - { at: "2026-11-18T20:00:00.000Z", scoreId: "files:…", level: silver, passages: 12, fingerprint: "…" }
  - { at: "2026-11-20T18:00:00.000Z", scoreId: "files:…", level: polish-gem, passages: null, fingerprint: "…", tempoPercent: 60, score: 96 }
```

Levels are `silver`, `gold`, `polish-gem` and `polish-diamond`. The last two are
written by [Polish rewards](#polish-rewards-the-piece-gem-and-the-diamond), not by
the coach service, and are read only by their own milestones: `piano-piece` pays
for `silver` and `gold` alone.

- It is written only when **one saved take** moves the piece from "not all" to
  "all". Before and after are projected with the same plan and the same legacy
  record, so legacy credit, a plan edit or a policy change never writes an entry.
  A selection, a set-aside, a failed take and a replayed receipt never do either.
- A piece and level are noted once. The achievement key is `{level}:{scoreId}` and
  only its earliest entry ever counts, so a piece earned again after its file
  changed does not pay again.
- It is append-only and best effort: a failed append never fails the take. A lost
  append loses that gem and can never pay twice. Guests have no log.
- A take that earns Gold on the last passage of a piece with no Silver yet notes
  both levels.

Logs: `piano.learn.piece-certified` (`level`, `passages`), `piano.piece-log.appended`,
`piano.piece-log.already-noted`, `piano.piece-log.append-failed`.

The standard path is:

| Skill | Assessment | Recommended tempo |
|---|---|---|
| Find the right-hand notes | Pitch, RH | Unpaced |
| Find the left-hand notes | Pitch, LH | Unpaced |
| Join the hands / Find the notes | Pitch, all playable parts | Unpaced |
| Almost on your own (`nearly`; only before a check whose bar is 1.0: passages and pairs) | Pitch, all playable parts, 95% clean, notes still shown | Unpaced |
| Play it on your own (Silver) | Pitch, all playable parts, no hints | Unpaced |
| Tap the rhythm | Timing only, any key | 100% (stepped down by the slower-beat recovery) |
| Right / left hand with the beat | Pitch and placement, one hand | The first speed (50%) |
| Play with the beat | Pitch and placement | The ladder's speeds below 100 (50%, 70%, 85%) |
| Play at score tempo | Pitch and placement, full passage and every playable part | 100% |

Single-part passages omit separate-hand and coordination tasks. Silver steps need
`stepPasses` clean takes, one by default. Gold-path readiness requires two successful
valid equivalent completed takes among the latest three. Default criteria are completeness 1 and cleanliness at least 0.8;
timed work also requires placement at least 0.8. Below full tempo the timing
window grows with the slowdown (cap `400 ms × 100 / tempoPercent`), and the first
off-beat note in a take earns half placement credit instead of none (see
performance-assessment.md, "Fraction"). An explicitly authored ladder
retains its order, criteria, repetition quota and consecutive-pass requirements.
Authored per-set tempos remain distinct ordered requirements; repeating a slower set cannot finish a faster one. Its terminal achievement is **Practice plan complete** unless the work establishes
the full timed achievement, labeled **Played at score tempo**.

A stronger timed demonstration can establish easier skills without redundant
practice. Equivalent custom takes contribute regardless of their launch source.
Shortened, slower or single-hand work never proves a stronger full-passage skill.
Earned readiness and mastery are permanent. A failed review or easier practice
cannot remove them. A change to the Gold ladder's speeds cannot remove them either:
a cued step is ready when a later, faster step of the same passage is ready, or when
an earned achievement covers the same bars and parts in cued work at an equal or
faster tempo. So a child who earned the old 60% and 80% steps keeps 50% and 70% and
goes on to 85%; one who earned 75% on the 30/50/75 ladder does the same. A rhythm step
earned at the old 50% stays earned. Earned beat (`pulse`) achievements stay in the
record and gate nothing.

**The Gold ladder's speeds** (2026-11-23 late night). `sheetmusic.learn.goldTempos`
(default `[50, 70, 85, 100]`; a piece overrides it under `sheetmusic.learn.pieces.<scoreId>`)
must be ascending, 1–100, ending at 100, or the default is used (`normalizeGoldLadder`).
`sheetmusic.learn.minBpm` (default 60) lifts any rung that would play slower than that
at the score's opening tempo (`goldTemposFor`), and a lifted rung that lands within ten points of the next
rung (`LIFTED_MERGE_POINTS`) merges into it, so the ladder never shows near-duplicate speeds: at 72 bpm, 50%
and 70% both lift to 84% and merge into 85% (85, then score tempo); at 100 bpm, 50% lifts to 60% and stays.
Score tempo is never dropped, and rungs the floor did not lift stay as configured. The coach summary
(`learnCoach.summary.baseBpm`, written with each coaching event) carries the score's opening tempo, so the
home desk applies the same floor and merge without the score.
The plan carries the result (`plan.goldTempos`, `plan.goldLadder`, posted to the server
with the plan) and everything reads it from there: the ladder, the joins' Gold
(`timed-<speed>` at each speed, test out at score tempo first), the slower-beat
recovery (one rung of the plan down at a time; below the first speed the pitch comes
off, *Tap the rhythm*), the step strip's labels and the desk (`GetPianoDesk` reads
the same keys and the summary's `baseBpm`). There is no separate beat step any more: the first timed step of a
passage (`leadIn: true`, the right hand at the first speed on a two-hand passage)
opens on the free-running beat loop until a key arms its count-in. Authored ladders do not carry over this way
(`carryGold` in `shared/music/learnCoach.mjs`). On the Silver track "together"
covers each hand (`carrySilver`; see [Skipping steps](#skipping-steps)). A saved Gold resume from the
old ladder (say `timed-80`) is dropped when no step of the passage's current
ladder has its mode and tempo, so the coach falls through to the next unready
Gold step; recovery drills (they carry a `parent`), explicit reviews and
authored ladders still resume as saved (`offLadderGoldStep`). One mastered passage can be offered for review on a later
household-local day, alongside continuing the unfinished work.

Each deliberate start installs one take in the existing LearnLab/ExerciseRun.
Free practice waits for and counts the first expected note. Timed practice starts
its visible, audible count-in without a sacrificial arming note. During the
count-in, input is excluded from grading.

**The press is beat one (cued Learn passages, 2026-11-24).** A key or pedal press on
the piano that starts a cued take is **beat one** of the count-in: press, 2, 3, 4,
play (it was press, 1, 2, 3, 4, play, after a release wait). `startCountIn` takes
`downbeatAt` (the note-on's own MIDI time, the stamp on `activeNotes`, not the render
that saw it; a stamp from the future or more than 1 s old is not trusted and the press
is then the time the run saw it; a pedal's rising edge): the runtime starts at the press with no pre-roll, the anchored click scheduler
skips the beat already past (the press is not sounded again) and clicks 2, 3, 4 land
on the same grid. The arming key is never graded: while it is still held (it may be
the passage's first pitch) it does not count as note 1 until struck again
(`countdownHeldRef`). A press during the count it started (a second key, the pedal
again) starts nothing new and is not graded. `piano.exercise-armed` (with
`downbeat: true`) records the press and `piano.exercise-countdown-started` carries
`reason` (`arming-key`, `pedal`, `missed-cue`), `downbeat` and `prerollMs`. Starts that
did not come from the piano keep the pre-roll and the full count: the missed-cue
restart (below) and `startOnReady` (no live caller). Other cued callers (exercises,
gates) count in on the arming key the same way.

**Shifted entry (cued Learn passages).** ExerciseRun keeps a raw onset log of the
take (`{ midi, t, phase }`, MIDI timestamps, from the arming key until the result,
count-in onsets included and flagged `armed` / `countdown` / `running` / `after`).
A failed take is tested against the expectation shifted by k ∈ {−2, −1, +1, +2}
clicks (`performance/entryShift.js`): a shift is named when it matches ≥ 75% of
the notes the log could hold at that shift (and at least N − |k|), the unshifted
take matches less than that, the shift does strictly better than no shift, and
the shift explains the **entry**: the first note was played at its shifted target,
with no onset of it on time before that. (On repeated pitches such as Jingle
Bells' E E E, a steady rush or drag from an on-time start would otherwise line up
with a whole-beat shift.)
"One beat" is one count-in click: at a tempo where the count-in coarsens to half
notes, a quarter late is not a whole-beat shift. When the take's first two onsets
already sit a click or two late (onset i against note i), the result waits for the last note (until its
shifted window closes, at most two clicks after the last target); otherwise
timing is unchanged. The card then reads "You started one beat late — start on
the click after the count" or "… early — wait for the click after the count"
("two beats" for |k| = 2) in place of the timing line, and the coached title is
**Start on the click** / **Wait for the click** (`coachFeedback` reasons
`entry-late` / `entry-early`). Pass/fail and every score are unchanged. The result
carries `entryShift: { beats, matched, possible }` into the saved attempt, and a
named shift never triggers the smaller-task recovery: the coach offers the same
step again. `piano.exercise-timing-summary`, `piano.learn.coach.take` and
`piano.learn.terminal` gain `entryShiftBeats`: ±k for a named shift, `0` when the
take was tested and none was named, `null` when it was not tested (a passed take,
or a run outside cued Learn). A tested take's result carries `entryShift`
(`{ beats: 0 }` when none was named); `entryShiftBeats(result)` in
`shared/music/learnCoach.mjs` reads it the same way. The click keeps sounding
while a late entry's last note is awaited, and `piano.exercise-onset-log`
records the test and the onsets as `[midi, ms from the first click, phase]`. Timed assessment receives individual
fresh MIDI attacks with original timestamps; held-set observations remain
limited to the cursor/held contracts. Malformed timed input is an operational
failure, never an extra wrong note.

**A missed cue goes back to the count.** The take is not scored on from a start that was lost.
When the first expected note's window (`timedWindowMs`) plus a 60 ms grace has closed with no
onset of any pitch inside it (nothing played, or the first note a beat or more late), the run
throws the take away (a new runtime, no credit and no failure), shows "You missed the cue — counting
in again.", and starts the count again after 900 ms (`missedCue` in `performance/entryShift.js`;
`MAX_CUE_RESTARTS` = 3 in a row, then the take plays on as before, and `entryShift` above still names a
late entry in that case). It applies to cued Learn takes only. Logs: `piano.exercise-cue-missed`
(`attempt`, `offsetMs`, `windowMs`, `beatMs`), `piano.exercise-cue-restart-capped`; the restart's count
carries `reason: 'missed-cue'` on `piano.exercise-countdown-started`. The `maxCueRestarts` prop of
`ExerciseRun` overrides the cap (tests pass 0).

**Tap the rhythm (a ladder step, and a recovery rung).** The first Gold step, right after the Silver check, is
the rhythm alone (`skill: rhythm`, `rhythm: true`, cued, at score tempo, `RHYTHM_TEMPO` 100): tapping is easier
than playing and the rhythm reads truest at score tempo. Two misses of ANY kind (pitch-free, a tap gone missing is a
rhythm miss too) step it down through the slower-beat recovery (85, 70, 50… the plan's speeds) over the SAME bars and
hands, each speed one level below the step itself (side by side, never nested), so a pass returns to the step it
cleared and the drill depth is left for the bars, which shrink only at the lowest speed. Two passes at a slower speed clear the rhythm step itself (it is
a warm-up: `canProve` accepts a rhythm pass at any tempo), so the lap moves on to the timed steps. Until 2026-11-25 a
missed tap shrank it to one bar at score tempo and a slower pass climbed back up, which kept a child 40 takes on one
passage. Rhythm takes are judged with Learn's wider full-credit share (0.6, `learnPracticeRequirement(…, { rhythm })`)
at every tempo, score tempo included. It must be clear before the timed steps. The score is drawn as rhythm only (`toRhythmMusicXml` in
`Exercises/rhythmOnly.js`, applied by `LearnLab` for any `rhythm` task): every note on its staff's middle line with
an X notehead, no accidentals, a chord as one note; durations, rests, ties and bars unchanged. Its result copy talks
about taps (`A tap went missing`, `Tap with the click`), never notes. A real timed take at an equal or faster tempo
(so, now, score tempo) proves the step (`carryGold`); a rhythm pass proves no timed step, and a ready rhythm step never counts as the faster
proof for the steps above it. The same step is also offered as a recovery rung: When a timed step keeps failing on timing alone and no slower
step is left (the ladder's first speed), the coach offers one more smaller step before it shrinks the bars: the same
passage and tempo with **no pitch asked** (`reason: rhythm`, `rhythm: true`, `Tap the rhythm`). Any key counts:
`ExerciseRun` takes `rhythmOnly` and reads every key as one pitch (`Exercises/rhythmOnly.js`: the expectation is
one note per event on middle C and the keys held are read as that one key, stamped at the first press, so both
hands on a beat are one tap and the child lifts between taps), so the same timed judge, windows and count-in
grade only WHEN they came in. The take shows the timed steps' own live feedback on the X noteheads: the clock
cursor moves with the beat, each head turns green (hit), amber (early/late, at the margins) or grey (missed) the
moment it is judged, and the result keeps the same marks (◂ ▸ ○; a hit is green with no mark). Every tap is on middle C but the heads are drawn
on B4/D3, so `rhythmScoreVerdicts` re-keys each verdict onto every head the tap stands for (`ink` on each kept
event: its source event index and drawn pitches, on every staff, plus any run merged into it) before
`ScorePassage` paints by event and pitch. The keyboard sounds a percussive voice (the device catalog's Woodblock) for as long
as the rung lasts: `useRhythmVoice` sends it as a Patch-finder style audition, never changing the selected voice,
and calls `resync()` on leaving to put the real voice back; a piano with no such voice or no output simply plays
on in its own sound. The rung has its own task key (`coachTaskKey` adds `rhythm`) and `canProve` never mixes it
with real takes: a pitchless pass is no credit for the timed step, and a pass returns the child to that step.
It never nests (a rung failed twice falls to the ordinary smaller steps) and gates nothing. Log:
`piano.learn.rhythm-voice` (`applied`, `voice`, `restored`).

**The rhythm step never walls a child.** Its tempo track also goes down, to the plan's lowest timed rung,
and a pass at any chosen tempo clears it (a warm-up, not a speed rung; it never proves a timed note step).
**Skip rhythm** is offered with the result after any miss (**Skip** in the status line's prompt slot, a normal secondary button; never before a try):
skipping earns nothing, and the coach moves on to the unit's next Gold-lap step and never recommends the
rhythm step for that unit again (a `skip-rhythm` coach event, kept as `skippedRhythm[unitId]` in coach
state, accepted by the server; projection `rhythmSkipped`; log `piano.learn.rhythm.skip`). Ornaments never
ask for untappable taps: the rhythm expectation drops grace notes and merges an event closer than
`RHYTHM_MIN_TAP_MS` (120 ms at the take's tempo) to the last kept one into it, and each kept event carries
`sourceIndex` so the score's cursor and marks still land on the real ink; the X-note score hides grace
notes (`toRhythmExpectation`, `toRhythmMusicXml`).

**The beat loop (the first timed take's lead-in).** The retired *Settle into a beat* step lives on as the
lead-in of a passage's first timed step (`leadIn: true` on the task; `LearnLab` passes `leadInLoop` to
`ExerciseRun`): while that cued take waits for a key, the click runs and the count band above the score shows
one pip per beat of the bar with beat 1 accented, the lit pip stepping round the bar. A key arms the count-in
as for every timed take, and the loop gives way to it. A saved `mode: 'metronome'` task still runs the loop
under its take. The click and the pips read one anchor fixed when the run is ready (`beatLoop.js`), so what is lit
is what is heard. Nothing waits for the child: the first note starts the take whenever they like, and the
cue reads "Play when you feel the beat".
The loop's first click sounds `BEAT_LOOP_LEAD_MS` (1.5 s) after the run is ready, so a new take starts on a
moment of silence rather than seeming to carry on the last take's click. On the status line the loop's pips
share the prompt slot with "Press a key to start"; there its sentence and "or a pedal" are hidden (the loop
keeps its spoken label), so the two never run into each other (`LearnLeadInHeader.journey`).

**No arming in the first 500 ms.** A Learn take ignores a key in the first 500 ms after its run is installed
(`ExerciseRun` `armSettleMs`, passed by `LearnLab`; logged as `piano.exercise-input-ignored` with
`reason: 'settle'`), and `data-armed` appears only once that window is over. The key that dismissed the last
result card is often the song's first note: playing on (Jingle Bells, E E E) armed the next count-in
60–150 ms after the run appeared, and the count was nearly over by the time the child looked up.

Notation, the assessment cursor and verdicts remain dominant in the lab. Wrong
pitches reveal the still-owed keyboard notes until the cursor advances. **Back** is always
there; **Pause** during a take, **Resume** and **Start over** while paused (a lab outside the coached
drill also offers **Change practice** before a take). Pause freezes the
clock, miss windows and click; resume supplies a short count-in. Restart and
setup changes affect the current take, preserving achievements. Save responses
cannot replace the material of an active take or interrupt its verdict hold.

After the final verdict hold, every completed take reaches a result and a choice.
Feedback leads with a musical accomplishment or focus. **Play again** repeats the
same task directly. The primary recommendation names the actual next skill,
focused recovery task or next passage; no take advances automatically. Operational
failures have their own explanation, and metronome results never claim to have
graded timing.

After two equivalent valid failures, offer a smaller task deliberately. Prioritize
missing/extra notes in the bar with the most missed and wrong notes (a count, not a
share: a long run beats a short chord bar with a higher share), breaking ties by the
higher normalized burden, then by earlier score order; a take that stopped early (the stall timer, or the
learner) targets the first bar it did not finish. The drill is that bar **with the
bar before it**, so it practises the way into the hard spot; when that pair is
already the task, the bar alone. Without spans use the first half. Continued
coordination difficulty on one bar narrows to its harder hand. Timing-only difficulty steps down a
named tempo stage (100, 75, 60, 50, 40), with an automatic floor of 40%, then shortens the range. There
are at most three recovery levels (`MAX_DRILL_DEPTH`): for a stall in a passage's
last bar, bars 3–4 of 4, then bar 4, then bar 4 with one hand.

Two successful takes out of the last three on a drill move it on without completing
the parent's quota. A drill that is its parent's closing bars, at the parent's hands
and pace, **back-chains** (`reason: 'back-chain'`): it grows one bar toward the
parent's start (bars 3–4, then 2–4) and returns to the parent only when the next bar
back would be the parent itself. Every take of the chain ends on the bars already
learned, so the hard spot is never met tired. Any other drill (a middle bar, one
hand, a slower tempo) returns to its parent directly. The pass card names a drill
that follows by its bars ("Next: Bars 2–4"). Manual tempo choices under Change
practice remain available at 15, 25, 40, 60, 80 and 100 percent. Preparation shows
the starting effective BPM as well as its percentage of score tempo.

Progress is scoped to profile, score and content fingerprint. Unreadable queued items are retained separately and can be exported for recovery; valid queued work and new practice continue. Each pending take replays against its captured plan, including after configuration changes. Coaching uses a
bounded browser outbox, posting the immutable assessment first and its coaching
event second. Retry and reconnect retain the same event IDs. The server reads the
saved assessment, applies the shared policy in order, and acknowledges a revision
using durable receipts and atomic YAML summaries. Duplicate delivery cannot award
credit twice, including after restart or eviction from recent evidence. A profile
switch disposes the old run; delayed writes retain their captured profile.

Musical success remains visible while saving is pending. **Progress not saved**
offers **Retry saving**. Browser-storage failures ask the learner to keep the page
open until saved. Guests receive session-only coaching and a visible reminder to
choose a name for durable progress, with no guest writes.

The additive `learnCoach` summary preserves existing `learn`, `measures`, and
`polish`. Compatible legacy earned skills are grandfathered with explicit
provenance, including six banked passes under weaker old rubrics. Earlier counts
remain visible separately when score identity changes. Partial legacy counts do
not manufacture current equivalent evidence. Silent takes never count toward readiness or difficulty. Historical version-2 two-part timed
failures without the corrected `onsets-v1` contract never drive adaptation, and
historical attempts are never rewritten as passes. Content versions of coaching
state are archived rather than overwritten.

The coaching API is `GET/POST /api/v1/piano/users/:userId/practice/:scoreKey/coach`.
The shared policy is `shared/music/learnCoach.mjs`. Aggregate events include
`piano.learn.saved`, `piano.learn.save-failed`, `piano.learn.queue-failed`,
`piano.learn.listen`, and existing exercise terminal/timing summaries. Runtime
provider `exercise-runtime-v5-onsets` identifies the corrected attack contract.
Raw note streams are not added to ordinary coaching logs.

Timed and metronome Learn rungs show **Soft**, **Medium**, **Loud**, and **Max**
click controls, with Loud selected initially. Their base gains are 0.08, 0.18,
0.36, and 0.60; the existing downbeat accent scales from that base. The selected
level is stored under `piano.learn.click-level`; unavailable browser storage
still permits a selection for the current lab visit. Changing loudness updates
future scheduled clicks without recreating the scheduler, restarting the take,
or moving its anchored beat grid. Callers outside Learn keep the default gain.

On a **cued Learn passage** the count-in counts **up** with the clicks: a band
across the top of the stage (`CountUpOverlay`, `countUpPresentation`) holds one
box per beat of the count in bar groups (below), the box under the click lit, each
bar's 1 accented (the click accents it too); during the last click it says
**next click: play**, so the cue arrives before the first beat rather than on it. Nothing is shown on the first beat (no PLAY), and the music is
not greyed (`data-count-style="up"`), because the child is about to read the first
notes. The clicks are the plan's (`exerciseCountInPlan`, ≤ 4), whatever the meter.
The band has paper of its own: on a step that shows it (the cued steps and the
metronome's beat loop, `data-count-band`) the stage keeps its top strip clear for
the whole step and fits the engraving below it, so the band never stands on high
first notes, and the music does not move when the clicks start.

**A pickup is counted in whole bars, with its entry drawn in its beat** (2026-11-24).
Cutting the count to end on the beat before a pickup ("1, 2, 3", play on the unsaid 4)
gave a child no target and 1.5 s at ♩=120, and a hand with no pickup counted four, so
the count changed between the steps of one passage. `exerciseCountInPlan` in
`countIn.js` returns `{ clicks, periodMs, leadInMs, pulseBpm, entry, bars,
readyBar, slots }` when asked for the bar-shaped count (`barShaped: true`, which
`ExerciseRun` passes for a cued Learn passage only). Every other cued caller (a bank
exercise, a gate passage through the old `CountInOverlay`) keeps the old count: at most
four clicks ending on the beat before a pickup (`alignCountIn`), `{ clicks, periodMs,
leadInMs, pulseBpm, entry }`, with the grader's origin moved to the first note only for an
`aligned` entry. The bar-shaped count:

- The count ends with the **landing bar**, the bar holding the passage's first note
  (`passageFirstOnsetQuarter`: the earliest onset across both staves, read from the
  passage's XML by `ScorePassage` before the step picks its hand and carried on its
  expectation; `ExerciseRun` reads it from the score's expectation, since the attempt
  recompiles its own without it).
- A **ready bar** comes first unless the landing bar alone gives at least 2.5 s
  (`READY_BAR_MS`) and two audible clicks after the press (the press is beat one and
  not sounded). Never more than two bars. At ♩=120, Santa Claus's one-beat pickup is a
  ready bar then 1 2 3 with the note on 4 (7 clicks, 3.5 s); at ♩=60 the landing bar
  alone is the count.
- **The count belongs to the passage, not the hand**: a left hand that enters on the
  downbeat hears the same count and sees a **rest** box where the pickup is; a hand
  whose own pulse the pickup does not land on (whole notes under a one-beat pickup)
  counts in quarters. A hand that first plays in a later bar than the landing bar
  counts its own entry instead (its wait would run the count past two bars).
- The click accents the 1 of each bar of the count (`clicksPerBar`, passed to the
  click as `beatsPerBar`; none for a bar the clicks do not divide).
- `slots` lay the count out beat by beat (`{ bar, beat, kind: 'count'|'rest'|'note',
  half? }`); the overlay draws them in bar groups, the step's entry as a **note box**
  (♩, ✕ on the rhythm step) in its own beat from the moment the take is armed ("play on
  this beat", not "after the count"); an eighth-note pickup lands on a half slot. Nothing
  is lit on the entry beat.
- **A downbeat passage keeps exactly four clicks**, as before.
- A **missed-cue restart always has the ready bar** (`forceReadyBar`) and says "You
  missed the cue — come in on the ♩" (✕ on the rhythm step).

`entry` is `downbeat`, `aligned` (the entry on a click), `offbeat` (between clicks)
or `unaligned` (a bar the clicks do not divide, which keeps the plain count);
`piano.exercise-countdown-started` carries it with `readyBar`. Polish does the same for a run from the
top of the piece (`score.countin.start` carries `entry`), keeping at least 1.5 s of
count by adding whole bars.
Everything below about the countdown describes every other timed run.

The timed run counts at most four pulses on the ask's selected musical grid,
then displays a brief **PLAY** cue at the first graded beat. The stage-bounded
countdown descends **4, 3, 2, 1** for a four-pulse plan, with a bar draining over
the whole lead-in; a shorter plan starts at its actual pulse count. Gray music,
hidden cursors, and excluded held keys preserve the count-in's listening phase.
PLAY sits above notation ink. Running beats produce a short, pointer-transparent
stage-edge halo with a stronger measure downbeat; reduced motion replaces it
with a static numbered corner marker and disables the numeral pop. Countdown,
PLAY, cursor, and beat treatment all project the existing run clock, with no
second animation timer. The score and bottom keyboard retain their space throughout.

Bar accents use the engraver's actual measure start and duration, carried in the
compiled assessment's `measureMap`. This preserves 3/4, compound meter, pickups,
rests at bar starts, and changes of measure length. The marker counts quarter
positions within each bar (not compound-meter conducting beats); absent measure
metadata leaves a generic quarter pulse with no claimed downbeat. The existing
count-in pulse and audio scheduler remain on their anchored grid.

`piano.exercise-countdown-started` includes `pulseCount`, `pulseBpm`, `leadInMs`,
`tempoStage`, and `clickLevel`. Actual preference transitions emit
`piano.learn-tempo-stage-changed` (previous/current stage and percentage) and
`piano.learn-click-level-changed` (previous/current level and gain), with score,
passage, and rung ids. Unchanged selections and rerenders do not emit changes.
Legacy ScorePlayer count-ins still announce elapsed `Count in, beat N`; only
the remaining-count API announces `Starting in N`.

Selection lives in `learnPassage` and `learnRung` query parameters. The run
receives the original MusicXML, printed passage boundaries, active parts, the
configured rubric, and the selected coaching task. `ExerciseRun` is therefore the one
assessment and feedback surface rather than a second Learn-only judge.

Learn configuration is deep-merged in order: built-in defaults, category,
piece, user, then user-plus-piece. An explicitly supplied ladder overrides the standard skill policy. Ladder behavior is configurable under
`sheetmusic.learn`; the following is
the shape, not a second source of defaults:

```yaml
sheetmusic:
  learn:
    roadmap: true
    passages: { targetMeasures: 4, minMeasures: 3, maxMeasures: 5 }
    feedback: { successReturnMs: 900 }
    ladder:
      - id: right
        label: Right hand
        parts: [rh]
        mode: free              # free | metronome | cued
        sets: 2
        reps: 3
        availability: sequential # sequential | always
        consecutive: false
        criteria: { completeness: 1, cleanliness: 1 }
        completes: rung          # rung | passage
        completion: standard     # standard | tested-out
        legacySeed: rh           # optional: rh | lh | both
```

`scope: all-parts` is available for together/timed rungs and expands their
effective parts to every playable staff, including staves beyond a grand staff.
`legacySeed` is opt-in migration metadata; custom free rungs are not inferred to
be compatible with old per-measure history. The legacy planner hashes normalized passage sizing and the complete ladder into a plan revision. Each segment also stores a
fingerprint of its boundaries and effective ladder. A harmless label change
retains progress; changing one segment's boundaries or ladder invalidates only
that segment while compatible siblings survive the new plan revision. Invalid
ladder entries fall back to the complete default ladder and emit
`score.learn.config-fallback`.

### Legacy direct score practice (`roadmap: false`)

Setting `sheetmusic.learn.roadmap: false` keeps the older in-score range
workflow as a compatibility escape hatch. It does not use the score-native
segment labs described above.

Opening Learn on a score already lands you somewhere useful: an **auto-range**
heuristic picks a loop range the moment Learn is entered with no range set,
in priority order —

1. **History frontier** — the first ~4-measure window, anchored at the first
   playable measure whose pass count (for the active hands) is under the
   learned threshold.
2. **First rehearsal section**, if the score has any.
3. **First 4-measure window** every measure of which the active hands can
   actually play (skips rest-heavy intros for a one-handed selection).
4. **First four non-empty measures**, or the whole piece if the score is that
   short.

The pick is always loop-on, so Learn opens already inside its gated practice
state — landing directly in guided repetition instead of a blank slate.

**The state matrix.** Learn has exactly three states, and the chrome always
tells you which one you're in:

| State | Play button | Cursor driver | Kiosk audio | Gate / ink |
|---|---|---|---|---|
| **No range** | Enabled | Transport, same as Listen | Performs active hands | No gate; wet ink is neutral, never red |
| **Range + loop ON** | Disabled — "Learn advances as you play" | You (canonical cursor attempt) | Silent | Gate active: wrong notes shake + red ink |
| **Range + loop OFF** | Enabled | Transport, whole piece | Performs active hands | No gate; neutral wet ink |

Play is enabled exactly when the loop is off — the assessment projection and the
machine transport are never driving the cursor at the same time. Moving
between any two matrix states (toggling the loop, setting or clearing a
range) always stops whatever was driving the cursor and silences the kiosk;
it never auto-plays into the new state. Toggling the loop ON snaps the cursor
to the range's in-point; toggling it OFF, or clearing the range, leaves the
cursor exactly where it was.

**The gate only ever waits on notes you are responsible for.** Plenty of
onsets belong entirely to the hand you aren't practicing — a tie held across a
barline vacates one staff while the other re-attacks, and any single-hand
passage does the same. Those steps are on the page and the cursor passes over
them, but they ask nothing of the active hands, so the gate steps straight
over them rather than waiting on a key that is never coming. This applies both
to advancing (the next stop is the next step these hands actually play) and to
arriving — a range whose in-point lands on the other hand's onset, or a hand
toggled off mid-passage, moves the cursor on by itself. A wrap crossed that
way doesn't count as a lap: a practice pass has to be played, not skipped
into. If a range holds nothing at all for the active hands, the cursor stays
put instead of spinning.

**Finishing Learn.** When a clean pass wraps a range that spans the *whole*
piece, that pass is the end of the piece: Learn shows a completion card
offering another pass or the next rung ("Polish it"). A pass over a partial
range is a lap of a passage — it feeds the practice record and nothing more.

**Wrong-note feedback (kid-UX, deliberately light-touch):** a wrong note gets
a shake and a red notehead drawn **at the pitch you actually played** — wet
ink, rendered right beside the note that was expected, spelled from the
score's sounding key so a transposed piece still reads correctly. That's the
whole punishment. The on-screen keyboard doesn't reveal the expected key on
every miss — it arms only after **three consecutive wrong attempts on the
same step**, as stuck-support rather than a correction on every slip.

**Notes the step is still waiting on.** Learn advances only once every
active-staff note of a step has been struck, so a note that is expected but
hasn't arrived yet pulses — between the engraved ink and the struck-note brown,
at full strength. The pulse previews the reward: this is the note, and this is
what it becomes once you play it. It is never drawn hollow (a hollow notehead
means a half or whole note, so outlining a quarter note would state the wrong
duration) and never drawn faint, because faintness is what tells you a note is
*not* the one being asked for.

## The loop group and range handles (Learn only)

The loop cluster — mark-in, mark-out, toggle, clear — lives in the bar's
center zone and only renders in Learn; there's nothing for it to control
anywhere else. Marking is **tap-to-arm**: tapping "mark in" arms the in-point,
and the *next* tap on the score names that measure — anywhere within a
system's vertical band resolves to its nearest measure (no need to land near a
note); a tap in the dead margin outside every system rejects with a shake and
a hint rather than snapping to a wrong measure. Mark-out is symmetric; if the
two ever cross, they swap. Setting either endpoint when no range exists
creates a one-measure range at that measure with the loop off — there is no
half-marked in-between state, so the brackets, handles, and loop toggle always
describe either a complete range or nothing.

The range's two endpoints also live as **draggable handles** directly on the
score (≥48px touch targets, replacing the older bracket-only markers as the
range's visual boundary — the range tint band stays). A press that barely
moves is a tap (arms the edge, same as the bar button); a press that moves is
a drag, tracked sub-measure under the finger and committed to the nearest
whole measure on release. A drag stays on the page it started on (the score does
not scroll); a range that runs past the page is set by turning the page and
tapping the other end. Section starts render as snap markers
while an endpoint is being armed or dragged, and rehearsal sections in the
Loop sheet still offer a one-tap "loop this section" shortcut.

**In Learn, the in/out buttons show their measure numbers** (`m5` / `m8`)
once a range exists.

## Practice history

Progress is tracked per user, per score, and read back to drive the Learn
roadmap/direct-practice frontier and the Polish tier bests:

- A **guest / no selected user** gets full session-local roadmap progress but
  no server reads or writes. Persistent roster users keep the same progress
  across sessions.
- Roadmap progress is keyed by plan revision, stable segment id, a per-segment
  boundary/ladder fingerprint, and rung id. A harmless segment rename retains
  progress. When a plan changes, unchanged segment fingerprints retain their
  progress while changed boundaries or ladder meaning invalidate only the
  incompatible segments. Revision-only records migrate when first written
  against a compatible plan. Each
  rung stores attempts and banked passes; passage completion records the rung
  that completed it. PUTs merge at passage/rung depth so one take cannot erase
  sibling progress.
- Existing per-measure history can seed compatible free rungs when every bar
  in the passage was already learned for that hands bucket. It never seeds a
  timed rung or Test Out.
- **Attempts and passes** are tallied per measure, per hands bucket
  (`both`/`rh`/`lh`; non-grand-staff scores always use `both`). One trip
  through a loop (in → out, with the gate active) is an **attempt** for every
  measure inside it. Any seek, tap, hand-toggle change, range change,
  transpose change, or leaving the mode mid-cycle **voids** that cycle
  entirely — no attempt is recorded. A completed cycle earns a **pass** on a
  measure only if no wrong note occurred within that specific measure during
  the cycle — a single slip on measure 9 of a 12-measure loop costs only
  measure 9 its pass, so broad practice keeps advancing the frontier
  elsewhere. A measure counts as "learned" (and drops out of the auto-range
  frontier) once it has accumulated **two passes** for the relevant hands
  bucket.
- **Polish best scores** are also kept per hands bucket, one best per tempo
  tier (see "Polish" below) — an RH-only run is never compared against a
  both-hands best.
- The record is invalidated wholesale if the score's engraving has changed
  shape since the record was written (a different measure count or file
  size) — a stale per-measure record describing measures that no longer exist
  is discarded rather than silently misapplied.

## Polish: real-time scoring with tempo tiers

Polish always grades the whole piece — never a range — which is what makes
the tier bests below comparable run to run. The metronome is on by default
(persisted) and a count-in leads into the run. Each measure is graded live on
notes-and-timing (the same measure wash used elsewhere) and folded into a
running score; the transport bar's center readout shows the live tally as the
run progresses (e.g. `82% · m 12/24`).

Polish compiles the score through the same canonical expectation as Learn and
closes measure spans on one timed attempt under `polish-canonical-span-v2`.
Measure washes read canonical completeness, cleanliness, placement, part, and
diagnostic evidence. The established Polish combined score remains a local
display projection so existing tempo-tier bests stay comparable. Missed notes
are explicit omissions in the attempt rather than disappearing when playback
crosses a measure boundary. Polish keeps its forgiving timing policy: 80ms
free, falling to zero by 400ms — so polish and beat-relative grading are one
formula with different numbers rather than two implementations.
See [performance-assessment.md](./performance-assessment.md).

Polish and Piano Hero own separate attempts over the same renderer-independent
score expectation contract. Repeated pitches remain separate attacks,
simultaneous pitches accumulate as a chord, early/late drift is retained per
logical note, and unmatched notes reduce cleanliness. Polish projects measure
spans into its existing washes and summaries; Hero projects attempt events into
points and combos.

**Tempo tiers.** A run is bucketed by the tempo it was played at, decided the
instant the run starts: **slow** (under 80%), **medium** (80–99%), **full**
(exactly 100%), **overclocked** (over 100%). Changing the tempo mid-run voids
that run's tier — the summary labels it "mixed tempo" and it competes for no
best, though the live grading still shows. **Overclocked runs earn extra
credit**: the displayed/stored score is the base score scaled up, and can
exceed 100 — that's the reward for playing faster than written.

> The multiplier is under review. The
> rubric design (ops:docs/superpowers/specs/2026-08-12-assessment-rubric-design.md)
> argues speed should be a **gate** against the item's target tempo rather than a
> score multiplier: weighting speed teaches a child to rush, and a multiplier
> makes scores incomparable across runs, which is the one thing tier bests
> depend on. Nothing has changed here yet.

At the end of a run, the summary shows this run's score and tier alongside
the four tier bests **for the current hands bucket**, so a right-hand-only
run compares itself only against other right-hand-only bests. A best only
updates on a completed, non-voided, whole-piece run — an aborted or
mixed-tempo run can't quietly overwrite a real personal best.

**"Whole piece" means started at the top and played through**, at one tempo on
one pair of hands. A run that begins from a tap-seek into the middle, or whose
tempo or hands changed anywhere along the way — including while it was paused
or waiting on a zoom/key re-engrave — reaches the end of the piece but
banks nothing; the summary still shows its score. Pausing itself is fine:
picking the same run back up at the same tempo on the same hands is still one
whole-piece run. Because a best only ever improves, an inflated one would be
permanent, so the gate errs toward withholding — and every withheld bank names
its reason in the log.

### Polish rewards: marks and the diamond

Polish is the whole piece played in time, the final join. It pays once the piece is
**Polish-ready** for the player: every passage and every join below the top join is Gold
(`piece.polishReady` in the coach projection). Before that, Polish plays and scores as always and
earns nothing (`reason: polish-locked`).

| Reward | A qualifying run at | Piece log level |
|---|---|---|
| Mark | 50% tempo or faster, every measure green | `polish-mark-50` |
| Mark | 75% tempo or faster, every measure green | `polish-mark-75` |
| Diamond | score tempo (100%), every measure green | `polish-diamond` (milestone `piano-polish-diamond`) |

The old 50%-tempo piece gem (`piano-polish-gem`) is retired: none is awarded now, and a gem
or a diamond a piece already holds stays held (a diamond earned under the old 90% / 95-point
rule is still a diamond). A run qualifies only when **all** of these hold:

- it is a completed whole-piece run (started at the top, one tempo, one pair of
  hands, not voided: the same rule that lets a run bank a tier best);
- the metronome was on for the whole run: on when it started from the top, and not
  toggled while it played or sat paused (a resume cannot turn it back on);
- every staff was active (a one-hand run never qualifies; a single-staff piece
  has one part, and playing it counts);
- **every graded measure was green** (`allGreen`: no yellow or red measure; "green" is the
  measure wash threshold `scoring.thresholds.green`);
- the player is a real learner, not a guest.

Tempo is the tempo at run start, as a whole percent (`round(tempoMult × 100)`):
49% earns nothing, 50% is marked, 75% is marked again, 100% is the diamond. Each is
paid once per piece, ever.

**How a run reaches the server.** Every completed whole-piece run that is not
voided (banked or `not-better`) is reported with the practice record write,
`PUT /users/:id/practice/:scoreKey`, as `polishRun`:

```json
{ "fingerprint": { "...": "..." },
  "polishRun": { "scoreId": "files:…", "tempoMult": 0.9, "metronome": true,
                 "completed": true, "mixed": false, "parts": [0, 1],
                 "activeParts": [0, 1], "base": 97, "allGreen": true } }
```

**What protects the reward.** The server decides, from run facts the kiosk
reports (base score, tempo at start, metronome, active hands, completed, mixed).
The server's own checks are that Polish is open (`piece.polishReady`), that each reward is paid
once per piece, and the economy's weekly `cap` on the milestone rule. The run
facts themselves are self-reported by the kiosk: they are trusted because the kiosk
is a household device, not a hostile client, and nothing on the server replays the
run to confirm them. The kiosk keeps them honest by voiding a run whose tempo or
hands change, or that did not start from the top, and by clearing the metronome
fact when the click is toggled while a run is in flight or paused; a resume never
turns it back on.

`PianoPolishReward` judges the facts after the record is saved and answers `polishReward:
{gem, diamond, newGem, newDiamond, reason}` in the response (`gem` only reports a gem already
held; `newGem` is always false now); neither field is stored in the practice record.
"Polish-ready" is read from the coach projection of the saved record. When the score has
admin-approved Learn segments for the XML the child practised, the record is projected onto them
instead of the saved summary (the same projection as the [home strip](home-desk.md#data)): a
passage the admin cut differently must be earned again, and so must its joins. What was earned
is appended to the [piece log](#piece-log-and-the-piece-gems) as `polish-mark-50`,
`polish-mark-75` or `polish-diamond`, which is how the economy's milestones date it.
`reason` names the verdict: `qualified`, `guest`, `invalid-run`, `wrong-score`,
`incomplete`, `metronome-off`, `one-hand`, `not-all-green`, `slow-tempo`,
`polish-locked` or `log-unavailable`. The check never fails the write it rides on.

**What the player sees.** The run summary announces **Diamond earned!** and/or
**Gem earned!**, each led by a `GemIcon`, only when the server says it is new.
The passage board (from the practice record read's `polishAwards`) and the home
strip (from the desk endpoint's `polish`) show the stone the piece holds; see
[the passage board](#passage-path-and-board) and [home-desk.md](home-desk.md).

The rewards pay nothing until the household adds the two milestone rules (see
[economy](../economy/economy.md#earn-rules)).

Logs: `piano.polish.reward` (server, info: `userId, scoreId, tier, tempoPercent,
score, reason, gem, diamond, newGem, newDiamond`), `piano.polish.reward-failed`
(warn), `score.polish.reward-shown` (client, info: `tempoPercent, metronome, base,
reason, newGem, newDiamond`), `score.polish.reward-failed` (client, warn: `scoreId,
tempoMult, metronome, status, error`) when the PUT carrying `polishRun` fails; the
run summary then shows no reward line, and the next qualifying run reports again.

## Perform

Nothing on screen but the page and its turner: no transport bar, no cursor, no
keyboard. The pedals turn one whole page: `advancePedalCC` forward and
`backPedalCC` back (config-driven CC numbers, rising-edge detected so a held or
continuous pedal turns once). The page turner's buttons and a swipe work as in
every mode, and a tap on the lower half of the page turns forward, on the upper
half back. Mode-switching still works through the header's mode crumb. Logs:
`score.perform.pageturn` (`dir: fwd|back`, `by: pedal|tap`).

## Key transpose (Listen · Learn · Polish)

The Key sheet's grid cells speak **sounding key names** — each cell's primary
label is the key that offset produces (e.g. "D major"), with the semitone
offset (`+2`, `0`, `−6`, …) as a sub-label; a score with no written key falls
back to offset-only cells. Picking a step sets `osmd.TransposeCalculator` +
`osmd.Sheet.Transpose` and re-engraves on the paint-first path (transpose is
part of the renderer `cacheKey`, so a change re-parses cleanly and re-extracts
pitches — notation **and** playback move to the new key). Returning to 0
restores the written key; transpose resets on a new document. The control is
live in all three practice modes — Learn and Polish transpose the engrave
their advancement and grading read from, and Learn's wrong-note wet ink
spells its pitches from the sounding key too, so practice stays consistent
with what's sounding — and is unavailable only in Perform (no chrome at all).

## Load pipeline (paint-first, non-blocking)

The freeze users saw came from doing OSMD load + render + full geometry extraction
in one main-thread block. The pipeline now decouples paint from extraction:

1. **Prefetch** — `prefetchOsmd()` warms the lazy `opensheetmusicdisplay` chunk
   when the score **grid** mounts, so the engine is loaded before a score opens.
2. **Fetch** the MusicXML (`SheetMusic.jsx`).
3. **`osmdEngrave`** — load + `render()` only → returns dims. The sheet **paints
   here** and Manual mode is immediately usable.
4. **`extractLayoutSliced`** — the geometry walk (cursor → per-notehead boxes,
   plus per-staff bounds for the dim layer), run in **yielded ~256-step
   slices** (`runSliced`/`scheduleYield`) so the main thread stays responsive;
   a determinate `.musicxml-renderer__progress` bar covers it. On completion,
   `onLayout(...)` + `onReady()` arm Follow/Play.
5. **Zoom/resize** takes the cheap path: `osmdRepaint` (paint-only, no extract) +
   one sliced extract — no blocking double-walk.

`extractEvents` (sync) and `extractLayoutSliced` (yielded) share one `processStep`
closure, so their output can't diverge.

### events / steps alignment

`extractEvents` returns both `events` (the cursor track) and `steps` (per-onset,
all-staff notehead geometry). `events` is **derived from `steps`** — one entry per
onset, index-aligned — so a single `step` integer indexes the cursor and the
light-up interchangeably, **including left-hand-only onsets** (which have no
top-staff melody note but must still be cursor stops). `events[i].midi` is the
representative pitch: top-staff highest, else overall highest.

Tie continuations are never steps. They come back separately as `ties`, each with
the onset of the note that struck it (`startOnsetQuarter`) and its engraved head, for
surfaces that judge or paint the held head with its start (see
[The drill screen](#the-drill-screen), tied notes).

## Telemetry (logs-only)

Timed Learn input is dispatched as individual note attacks with the original MIDI
timestamp, including when both hands are selected. Held-key snapshots belong to
the cursor/chord matchers. A malformed timed observation ends as an operational
error (`piano.exercise-input-integrity`), never as a wrong pitch. Corrected
assessment evidence uses provider `exercise-runtime-v5-onsets`.

All timing goes through the logging framework (`component: 'piano-score-player'`;
geometry counts under `osmd-render`), measured with `performance.now()` and
stamped to wall-clock by the framework. Math is in `scoreTelemetry.js`; collection
+ emit in `useScoreTelemetry.js`.

| Event | Level | Fields |
|-------|-------|--------|
| `score.load` | info | `id, fetchMs, openToReadyMs, steps, …` (phase totals) |
| `piano.score-open-failed` | warn | `id, error` — the score's XML fetch failed. Emitted from `SheetMusic.jsx` (`NotationScore`), not this hook: a failed fetch renders `PianoEmpty` and never mounts `ScorePlayer`. It carries `app: 'piano-sheetmusic', sessionLog: true` on its own context so it still lands in the run's session file without creating a second one. |
| `score.playback.stall` | debug | `step, driftMs, gapMs, effectiveBpm, stallMs` (drift past a tempo-scaled budget, or a tick gap that skipped whole ticks) |
| `score.playback.stats` | info | `mode, events, meanDriftMs, p95DriftMs, maxDriftMs, stalls, maxFrameGapMs` (at pause/stop/done/unmount) |
| `score.follow.timing` | sampled | `step, sinceAdvanceMs` (how long the player took to answer the cursor — no pitch and no verdict) |
| `score.follow.stats` | info | `hits, wrongs, count, medianStepMs, p95StepMs` (on leaving Learn) |
| `score.learn.auto-range` | info | `inMeasure, outMeasure, reason` — the landing heuristic's pick and which rule produced it |
| `score.learn.cycle` | info | `in, out` — a canonical range lap completed; its finalized span results feed the practice frontier |
| `score.learn.assessment` | info on saved/skipped; warn on rejected/failed | common terminal evidence summary: identity, matcher/mode, criteria and rubric, part weights, failure reasons and gate evidence, terminal status, score/pass, note-count/response diagnostics, persistence outcome/status/duration; never prompts or raw MIDI |
| `score.learn.stuck-prompt` / `-resolved` / `-dismissed` | info | the 3-wrong reveal-keys assist arming and clearing |
| `score.learn.complete` | info | the wait-for-correct cursor covered the whole piece — the completion card is offered (Learn handing off to Polish) |
| `score.loop.arm` / `score.loop.arm-expire` | info | an endpoint armed for the next tap, or the arm expiring unused |
| `score.loop.set` | info | `edge, measure, via, snapped` — an endpoint committed, by tap or drag |
| `score.loop.on` | info | the loop toggled on/off |
| `score.focus.set` | info | `kind, inMeasure, outMeasure, origin` — a range established (auto-range, section pick, or handle/tap) |
| `score.focus.clear` | info | the range cleared |
| `score.polish.measure` | info | `measure, grade, noteScore, timingScore` (per graded measure) |
| `score.polish.silent-stop` | info | the run auto-stopped after N silent measures |
| `score.polish.summary` | info | `greens, yellows, reds, overall` (at run end) |
| `score.polish.reward-shown` | info | `tempoPercent, metronome, base, reason, newGem, newDiamond` — the server's Polish reward verdict for a reported run (see [Polish rewards](#polish-rewards-the-piece-gem-and-the-diamond)) |
| `score.polish.reward-failed` | warn | `scoreId, tempoMult, metronome, status, error` — the practice PUT carrying a `polishRun` failed, so no verdict came back |
| `score.polish.tier-best` | info | `bucket, tier, score, banked, reason` — the bank decision for a completed run, named either way: `banked`, or withheld as `nothing-graded` / `mixed` (tempo moved mid-run) / `partial` (not a whole-piece run) / `guest` / `not-better` |
| `piano.practice.save` | info | (backend) a practice record PUT was persisted |
| `score.transpose` | info | `semitones` |
| `score.mode` | info | `mode` |
| `notation.geometry` | debug | `total, graphical, fallback` (per-notehead vs cursor-box fallback counts) |
| `session-log.start` | info | `scoreId` — opens the per-session JSONL |

**Reading "on beat":** transport jitter is `driftMs` = actual fire time − scheduled
`t`; single-digit ms = tight, a `score.playback.stall` = a stutter.

**Learn timing is descriptive, not graded.** Learn is SELF-PACED — the cursor waits
for the player and advances only once every active-staff note of the step is struck
— so there is nothing to be late for. `score.follow.timing.sinceAdvanceMs` is simply
how long the player took to answer, and `score.follow.stats` reports the median and
p95 of those intervals. It passes no rush/tight/drag verdict. `classifyFollowHit`
still exists in `scoreTelemetry.js` for Polish, which IS graded at tempo, but the
Learn path no longer calls it.

**`score.playback.stall` is debug-level** — on a bad run it fires per tick, so
the count you want is `stalls` in `score.playback.stats`. Raise the level with
`window.DAYLIGHT_LOG_LEVEL='debug'` only while investigating a specific run.
Its `effectiveBpm` is the tempo the music is actually playing at (written bpm ×
`tempoMult`), so it will NOT match the `bpm` on `score.transport.play`, which
logs the written tempo and `tempoMult` as separate fields.

**Per-session practice log.** The telemetry child logger carries
`app: 'piano-sheetmusic'` + `sessionLog: true`, and `startSession(scoreId)` emits
`session-log.start` on score open. The backend `sessionFile` transport then writes
the whole run — load phases, every `follow.timing`/`polish.measure` with its ms
drift, stalls, and the summary — to one ordered, wall-clock-stamped
`media/logs/piano-sheetmusic/{ts}.jsonl`: the beat-by-beat record of a practice
attempt. Level is dialable via `config/logging.yml` (`loggers: { piano-sheetmusic }`,
gitignored/deployment-managed) or `LOG_LEVEL_*`.

**Full-fidelity input diagnostics are a separate, explicit channel.** The
zero-allocation input recorder keeps a bounded in-memory ring for latency work,
but ships nothing unless `inputTelemetry.enabled` or
`sheetmusic.inputTelemetry.enabled` is set, or an operator explicitly invokes
`window.__INPUT_REC__.start()`. Its `input.header`/`input.batch` records go to
`channel: input`, not the practice session or assessment events. Stop it with
`window.__INPUT_REC__.stop()`. This opt-in diagnostic stream is the only place
raw MIDI input is intentionally retained; ordinary telemetry logs counts,
timings, classifications, and persistence evidence without pitches.

## Metronome click: anchored grid and click lead

`clickScheduler.js` schedules every click on the AudioContext clock ahead of
time, so main-thread jank cannot move it. It has two ways to place beat 0:

- **Free (default, every existing caller).** `start(bpm)` puts the first beat
  80 ms after "now" (or `firstBeatDelayS`) and counts from there. Nothing ties
  it to any other clock.
- **Anchored.** `start(bpm, { anchorEpochMs, leadMs })` puts beat *n* at the
  epoch time `anchorEpochMs + n·period − leadMs`. The anchor is the grading
  clock's beat 0 on the `Date.now()` clock, so the click and the judge share one
  grid. Beats already in the past are skipped but *n* keeps counting, so phase
  and the bar accent stay on the grid; `setBpm` retunes from the next beat as
  before. `useMetronomeClick` exposes this as the optional `anchorMs` / `leadMs`
  props; changing either restarts the grid, and `startDelayMs` is ignored.

**Epoch → audio clock.** Taken once at start (`epochToContextMap`):
`ac.getOutputTimestamp()` when it returns a sane pair (the sample leaving the
speaker, and when) — this already includes the browser's own output latency;
else `ac.currentTime` paired with `Date.now()`, minus `outputLatency +
baseLatency` when the context has `getOutputTimestamp` but has not rendered yet
(so both paths mean "audible, as far as the browser knows"). `start` returns
`{ anchored, mapping, skipped, leadMs, firstBeatContextTime }` for diagnostics.

**Click lead** (`clickLead.js` → `resolveClickLead(pianoConfig, audioContext)`)
is the latency the browser does not know about — on the piano tablet the click
goes out over Bluetooth A2DP (~190–320 ms measured), and the key presses come
back over BLE-MIDI:

| Source | When | leadMs |
|---|---|---|
| `config` | `timing.clickLeadMs` is set (per piano `pianos.{id}.timing.clickLeadMs` over shared `timing.clickLeadMs`; resolved by `resolvePianoConfig`, default `null`) | the configured value (0 counts) |
| `browser` | no config, and the context has **no** `getOutputTimestamp` (the mapping could not fold latency in) | `(outputLatency + baseLatency) × 1000`, when > 0 |
| `none` | otherwise | 0 |

The browser figure is deliberately not added on a context that has
`getOutputTimestamp`: the mapping already applied it, and adding it again would
play the click early by twice the browser latency. A run that anchors its click
calls `logClickAnchored(lead, { anchorMs, ... })`, which emits
`piano.click.anchored` with `leadMs`, `source`, `outputLatencyMs`,
`baseLatencyMs`, `anchorMs`.

**Calibration** (grown-up): Piano maintenance (long-press the sound chip) →
**Click timing**. It plays 24 anchored clicks at 60 BPM with `leadMs: 0`; the
grown-up plays any key on each click they hear. Each note-on timestamp from the
live-note store is matched to its nearest click (presses more than half a
period from every click are dropped; two presses on one click keep the closer).
The screen shows the **median offset** (press − click) and the **spread as the
interquartile range** (Q3 − Q1). Save is offered only with **≥ 16 matched
presses and IQR ≤ 60 ms**; it writes the rounded median to
`timing.clickLeadMs` — under `pianos.{id}` when the file has that piano's
block, else on the shared top level — by editing the raw YAML (comments kept)
and `PUT api/v1/admin/apps/piano/config`, then reloads the kiosk's config.
Because the press timestamps travel the same input path the grader reads, the
measured value covers output latency and input lag together. Math:
`PianoKiosk/clickCalibrationMath.js`; screen: `PianoKiosk/ClickCalibration.jsx`;
write: `PianoKiosk/pianoConfigWrite.js`. Logs:
`piano.click.calibration.start` / `.result` (matched, presses, medianMs,
spreadMs, spreadKind, canSave, reason) / `.save` / `.save-failed`.

```yaml
# data/household/piano/config.yml
pianos:
  {pianoId}:
    timing:
      clickLeadMs: 280   # written by Click timing; null/absent = not measured
```

## Office screen: Learn from the keyboard only

The office piano screen (`PianoVisualizer`, `/screen/office`) has no touch. **Sheet Music** is an
entry on its key launcher (`gameRegistry.js` `'sheet-music'`, `practice: true`, on D5) and runs the
tablet's own Learn there, every choice on a key. Spec:
`ops:docs/superpowers/specs/2026-11-23-piano-office-sheet-music-design.md`.

**Open when games are off.** A `practice` entry is offered whatever the games verdict
(`gameAccess.disabledFor`, school lock): practising is what games are switched off in favour of. With
games off or locked the launcher still draws every key in its place, the games grey under a lock
(`.nl-key.is-locked`) with one line saying why (`note-launcher__notice`); only the Sheet Music key
answers. The full-screen lock panel is shown only when the launcher has nothing to offer.

**The flow** (`PianoKiosk/modes/SheetMusic/office/OfficeSheetMusic.jsx`):

1. **Who is practising.** Practice saves per player, so a launcher pick from an earlier study day
   (`identityStale`), or none, is asked for first on the roster row (C4 upward). Nothing is fetched
   or saved before the answer.
2. **Your pieces** (where Sheet Music opens). `GET /api/v1/piano/activity/desk/:userId`, newest
   first, **six a page** on the white keys C4–A4 (`office/officeKeys.js` `listPage`). A piece key
   always means "the nth piece shown". With no pieces of their own yet, Sheet Music opens on the
   shelves instead, saying so ("No pieces started yet. Pick a shelf."), and the shelves' C3 key
   (which would lead back to an empty list) is not drawn.
3. **All music** (the catalog). The shelves are `sheetmusic.collections`, the tablet's library tabs,
   one per key C4–C5, each with its first cover and how many pieces open here. A shelf lists its
   engraved scores (`GET /api/v1/list/<source>/<folder>`, `.musicxml`/`.mxl` only: page-image
   scores stay on the tablet) six a page. A piece the player has started shows its desk badge and
   passage map there too; the rest say **New**. Shelves load when All music opens and are kept for
   the session.
4. **The piece**, opened on the coach's next step. The real `NotationScore` → `ScorePlayer` runs in
   its own memory router (`office/IsolatedMemoryRouter.jsx`): the office screen already sits under
   the app's router, and React Router refuses a router inside a router, so the inner one is given a
   clean root and Learn's URL state never touches the screen's URL. With the keyboard-only context it
   forces coached Learn, engraves under an opaque cover (the passages come from the engraving) and
   opens the path's target (`piano.learn.office.open`) the moment the coach has loaded. Any key or
   pedal arms the take, as on the tablet. The menu's Pieces returns to the list it came from,
   on the same shelf and page.

**The picker's layout** (`office/OfficePiecePicker.jsx`, from a design critique of 2026-11-24): a
setlist of key rows on the dark case. Up to three on a page stack in one column; more split into two
columns filled down the left first (`pickerGrid`), so the lower keys sit on the left of the screen
as they do under the hands. One or two on a page draw larger. Every card is one anatomy in fixed
columns, so keys, posters and titles line up whatever the art's shape:

| Column | What |
|--------|------|
| Key | the staff card with the note name under it |
| Poster | a fixed 2:3 box, the picture cover-fit from the top (covers print their titles there); no poster: the sheet-music mark on a solid stand-in |
| Text | the title in headline case (`office/shelfTitle.js`: files often print sentence case; it only ever raises a letter), clamped to two lines; under it on one line the desk's level badge and progress |

Progress is one coin per passage (the next one ringed) up to six passages; past six it is the coin
of the level in play and a count, `5 of 12 Bronze` / `1 of 8 Gold`, never rows of tiny coins. A
shelf card shows its first cover, its name and how many pieces open here; eight shelves a page in
two columns of four. Cards are solid dark (`#24242c`), so the staff cards are the one light thing
on the page. The footer is a rule with the browse keys from the left, the page (`2 of 3`) between
Previous and Next, and at its end "Hold the lowest and highest keys for the menu".

**Every key choice shows its note card** (`office/KeyCard.jsx`): the key's note on its staff with its
clef, drawn by the rim renderer (`RimStaffRenderer`) over one `rimStaffExtent` per row, so a row's
cards are one size and the lowest note's ledger lines fit (C2, two ledger lines under the bass staff,
is drawn whole). Piece keys, shelf keys, the browse keys and the menu all use it; nothing is
labelled by a note name alone.

**The browse keys**, under every list, each fixed to its own key in the octave below. A page key with
nothing to do on this page keeps its slot and is not drawn (no grey dead slab):

| Key | Action |
|-----|--------|
| C3 | All music (from your pieces or a shelf) · Your pieces (from the shelves) |
| D3 / E3 | Previous / Next page |

**Staying open: idle never ends thoughtful work.** Reading a score, weighing a chess move or working
a drill can go minutes without a key; that is the activity, not absence. The office screen's `midi`
subscription (`household/screens/office.yml`) has **no `dismiss`**: PianoVisualizer owns its idling,
a 40 s countdown in free play and its own handling of the recorder's `session_end` (sent after 30 s
of silence), and both are switched off while the launcher or a full-screen entry (Sheet Music, any
game) is open. That entry stays until the player leaves it (the menu's Leave). On the tablet,
`PianoApp`'s idle return (`inactivityMinutes`) leaves thoughtful routes where they are
(`PianoKiosk/thoughtfulRoutes.js`: sheetmusic, games, exercises, composer, producer, placement; logs
`piano.inactivity-preserved` with `reason: 'thoughtful'`); passive and free-play routes still return to
the menu. The screen may still sleep; the work is kept.

**The menu: no playable key is ever a command.** In a piece every key is music: there is no row of
command keys under the drill (the old C2–G2 key strip was removed on 2026-11-24, because a first note
in that range could be stolen as a command, or a command graded as a wrong note). Every navigation
choice is in one menu (`office/OfficeMenu.jsx`, choices `office/officeMenu.js`), opened by **holding
the board's lowest and highest keys for 2 s** (`office/useEdgeHold.js`; the edge keys come from the
office keyboard's range, E1 + G7 on the 76-key board), from anywhere in Sheet Music: the picker, a
piece, a result, the "who is practising" row. A hold ring says the hold is counting.

- **While it is open the music is paused and every key is navigation.** A take under way pauses
  through the run's own Pause from the moment the hold starts counting (`KeyboardOnlyContext`
  `menuHolding` / `menuOpen` → `LearnLab`), so the hold's two seconds are not graded: no credit, no
  failure. A hold let go early resumes the same take. Left from the menu while paused, the take is
  logged `piano.learn.take-abandoned` (`reason: 'office-menu'`). The run's line says "Hold the lowest
  and highest keys for the menu" (`ExerciseRun` `exitHint`).
  `OfficeMidiProvider` claims every key and the pedal away from the music (`musicClaim`), and a key
  still held when the menu closes stays out of the music until it is released.
- **An edge key alone is music; the two together are not.** A score may ask for the board's lowest
  or highest note (E1 under a left-hand line), so `musicClaim` claims the edge keys only while BOTH
  are down. The note events go through one shared upstream subscription and `createEdgeGate`:
  - An edge key's note-on waits `EDGE_GRACE_MS` (150 ms; only E1 and G7 pay it; every completed gesture logs `office-sheet-music.edge-gesture` `{ offsetMs }`, the real gap between the two presses, so the window can be tuned). A lone E1 or G7 therefore shows up to 150 ms late (key strip, grading); the sound itself is not delayed. A re-press of one edge while the other is still held after a claimed gesture logs nothing. If the other edge's
    note-on comes inside the window, both are the menu gesture and nothing reaches the take, so the
    hold cannot fail a 100% check. Otherwise the note is delivered with its own timing, or at once if
    the key comes up first. The held-note map hides an edge key the same way until the gate has
    delivered it (`visibleNotes`' `edgeMusic`).
  - An edge landing after the other is already music claims both, and the delivered one gets a
    note-off (`synthetic: 'edge-hold'`): that one press is graded like any other note.
  - Claimed edges stay out of the music until each is released (a finger still on one after the
    other lets go is not a fresh note). A note-off reaches the music only for a key whose note-on did.
  - The gate seeds the edges already held when it is made, and `settle` forgets keys the held map no
    longer has, so a lost note-off cannot wedge it.

  Until 2026-12-02 the edges were claimed always, which left every E1 or G7 in a score unplayable.
- **Closing it gives every key back to the music.** Resume continues the same take; it never starts
  a new one.
- **The hold again closes Sheet Music** (the same as Leave), and the ring says so: `HOLD TO CLOSE
  SHEET MUSIC` (`officeMenu.js` `menuHold`, logged `office-sheet-music.menu-hold-leave`). It used to
  close only the menu, under a ring reading `HOLD TO CLOSE`, so a player trying to get out landed back
  in the same drill each time. Close / Resume stays on C4.
- **In a piece it carries the passage map**: the coach rail's coins at full length, the current
  passage ringed, the picker that Previous and Next move along (they name the passage they open:
  `Previous · E`). Learn draws it into the menu's map row (`KeyboardOnlyContext` `menuMapTarget`, a
  portal from `LearnCoach`); the drill's own rail shows where you are, the menu the way.

Each choice wears its key's staff card and keeps that key whatever else is offered; a choice with
nothing to do now is a plain empty key in its place:

| Key | Choice |
|-----|--------|
| C4 | Resume (over a paused take) · Close |
| D4 | Pieces: back to the list it came from, same shelf and page (a paused take is abandoned, as Back always did) |
| E4 / F4 | Previous / Next unit on the path (`Previous · E`, `Next · B`) |
| G4 | Try again (after a result) |
| A4 | Come back later, or Skip rhythm on the rhythm step |
| B4 | Leave: out of Sheet Music to the launcher's free play |

In the picker only Close and Leave are offered (the picker's own keys browse). The drill's choices are
what Learn's touch controls did, published through `useKeyStrip(source, actions, { active })`
(`LearnCoach`: previous, next, retry, later; `LearnLab`: whether a take is under way).

**Sheet Music owns the hold.** Its registry entry has `ownsEdgeHold: true`; PianoVisualizer passes
`gameOwnsCombo` to `useNoteLauncher`, which then neither opens the launcher over a running Sheet Music
nor quits it on the hold, until it crashes (`gameOwnsEdgeHold(id, { crashed })`: the crash card's only
way out on a keyboard-only screen is the launcher's hold-to-quit). Every other game keeps the launcher's tap-to-open, hold-to-quit gesture.

**The drill on the office** is the tablet's two rails (see "Two rails" under the drill screen): a
56px status line (the poster, the title, the bars and the step, the prompt slot: how to start, the count,
`Play any key to try again`, and the player's avatar and name at the far right), the score, the keyboard row (for every learner: it mirrors the keys
played), the 72px coach rail; the launcher's `SHEET MUSIC` bar is
hidden while a drill is open and comes back in the picker. **What is not drawn:** the result's buttons, Back, the tempo track and click volume (both keep their
defaults), the run's Pause/Listen buttons, the step dots as choices; the coins and ladder are a map,
not controls. The office screen's recorder has **no note
output**, so Listen is not offered and the click is the browser's WebAudio blip plus the run's visual beat
marker and count.

**Leaving:** the menu's Leave (B4). The hold itself no longer leaves Sheet Music.

**Wiring:** `KeyboardOnlyContext` (`office/KeyboardOnlyContext.js`) is the one switch. PianoApp never
provides it, so the tablet is unchanged. `ScorePlayer`, `LearnCoach` and `LearnLab` read it;
`useKeyStrip(source, actions, { active })` publishes what their touch controls did to the host's menu
(handlers read at press time from a ref; only labels, enabled and active are published); `menuOpen`
tells LearnLab to pause a take. The host
provides `ActivePianoProvider` (`resolvePianoConfig` over the office app config, with the office
keyboard's range), a `PianoUserContext` seeded from the launcher, `OfficeMidiProvider` (the
WebSocket note stream, note events and pedal CCs via `useMidiSubscription().subscribeRaw`; sends are
no-ops) and `PianoPlaybackProvider`. The tablet's Learn styles (`PianoApp.scss`) are loaded scoped
under `:where(.office-sheet-music__learn)` (`office/learnSurface.scss`): same specificity as on the
tablet, nothing reaching the rest of the office screen. Canvas 1280×720: the launcher chrome strip and
the body (the strip hidden while a drill is open); the menu is an opaque modal over the body.

**Logs:** `office-sheet-music.mounted` / `.unmounted`, `.player-picked`, `.pieces-loaded` /
`.pieces-failed`, `.browse` (`key`, `level`, `page`), `.shelf-opened`, `.shelf-loaded` / `.shelf-failed`,
`.piece-opened` (`from`), `.menu-opened` / `.menu-closed`, `.menu-choice` (`choice`),
`piano.learn.control` with `by: 'office-menu'` (pause / resume),
`.back-to-pieces` (`reason`), and `piano.learn.office.open`; the drill's own Learn events are unchanged.

**Tests:** `office/officeKeys.test.js`, `office/OfficePiecePicker.test.jsx`, `office/shelfTitle.test.js`,
`office/officeMenu.test.js`, `office/OfficeMenu.test.jsx`, `office/useEdgeHold.test.js`,
`office/OfficeMidiProvider.test.jsx`, `LearnLab.test.jsx` (the menu pause), `useNoteLauncher.test.js`
(a game that owns the hold), `office/IsolatedMemoryRouter.test.jsx`, the server's
`GetPianoDesk.test.mjs` (`forPlayer`), and the real-browser flow driven by simulated MIDI only:
`npx playwright test --config tests/_infrastructure/config/playwright.office-sheet-music.config.mjs`
(mounted under a router as on the screen; launcher → Sheet Music → your pieces, Next/Previous → All
music → a shelf → a catalog piece and back through the menu to the same page → pick a piece → the
menu over the drill → a take paused by the menu and resumed → result → the menu's Try again →
continue → the menu's Pieces → the menu in the picker → Leave; the picker with three, one and no
pieces and still loading; F2 in a take is a wrong note, not a command; the two rails at fixed heights
through ready, a take, the menu's pause, the result and a count-in, with the score at ≥ 75% and no fact
twice; games off; a stale player;
every screen checked for clipping and saved under `.superpowers/office-sheet-music/`). The fixture
has posters of several shapes, printed titles of one to six words, and pieces of 2 to 14 passages.

## Admin: sheet music

Admin → Content → **Sheet music** (`/admin/content/sheet-music`) manages the score
library and the **Learn file** of each score: the segments Learn teaches, cut by a
grown-up instead of generated by the kiosk. Code: `browser/admin/` (pages, editor,
proposals, crops), `server/application/SheetMusicAdminService.mjs`,
`server/application/ProposeLearnSegments.mjs`, `server/api/admin/sheetMusic.mjs`,
`portable/music/sheetMusicLearnFile.mjs`, `portable/music/phraseSegments.mjs` (all
under `__app_modules/learning/piano/`).

### Library

One row per score in the configured collections (`sheetmusic.collections`):
title and composer from the score header, format (MusicXML or MXL), poster
(`scan`, `generated` or `none`), Learn state (`none`, `draft`, `approved`,
`approved + draft`, `stale`), the learners with Silver or Gold on any passage, and a
row error when the file, its cover, its Learn file or a practice record cannot be
read (each part fails on its own). Filters: All, No poster, No segments, Draft
pending, Stale, each with its count. **Generate missing posters** runs from here
(see [Posters](#posters)).

### Upload

**Upload score** takes one `.musicxml` (at most 32 MB) or `.mxl` (at most 16 MB)
into one of the configured library folders: a folder is offered only when a
collection ref names it directly (`files:docs/sheet-music/<folder>`). The file name
is suggested from the score's title and composer; a typed name must be lowercase
letters, digits and hyphens, start with a letter or digit, and keep the uploaded
extension. The bytes are stored as uploaded and never overwrite anything.
Practice records and Learn files are keyed by a slug of the id (at most 120
characters), so an id whose slug matches another score's is refused too.

Refusals (`POST /upload`, `{ error: code }`): `invalid-request` (400; no file, a
bad multipart body, a file under another field name), `bad-folder` and
`bad-filename` (400), `basename-exists` (409; the same stem in either format is
already in the folder) and `slug-collides` (409), `SCORE_TOO_LARGE` (413),
`bad-extension` (415), and 422 for `bad-mxl`, `not-xml`, `timewise` (export it
as partwise), `not-partwise`, `no-notes` and `slug-too-long`.

### The Learn file

`<household>/piano/sheetmusic/<practiceKey>.yml`, one per library score (the key
is `practiceKeyOfScore(id)`, the same slug as the practice records):

```yaml
version: 1
scoreId: files:docs/sheet-music/classical/fur-elise.musicxml
contentSha256: 3f1c…            # the score bytes the approved segments were cut against
segments:                       # approved; what the kiosk plays
  - { id: a, start: 0, end: 3, parts: [rh, lh] }
  - { id: b, start: 4, end: 7, name: Bridge, parts: [rh, lh] }
approved:
  at: 2026-11-20T10:00:00.000Z
  proposal: { scorer: manual, … }   # the draft's proposal, kept with the approval
draft:                          # admin-only; the kiosk never sees it
  segments: [ … ]
  proposal: { … }
```

- `start` and `end` are inclusive **positions in the kiosk's `layout.measures`**
  (`buildMeasures(steps)`), not printed bar numbers. A bar with no onsets (all
  rests) has no position, so positions and printed numbers can differ.
- `parts` are the hands the kiosk computes for those bars (`playableParts`, via
  `fillParts` in `browser/admin/scorePlan.js`), written by the admin on every
  save so the home strip and Polish agree with the kiosk. The page will not save a
  segment with no notes for the kiosk to play.
- A segment may also carry `name` (shown instead of "Segment N") and `ladder`.
- **Precedence**: household `sheetmusic.learn.pieces.<scoreId>.segments` beats an
  approved file (the score page warns when that entry exists), which beats the
  kiosk's generated segments.

`proposal` records how a draft was made; the server keeps only these keys
(`cleanProposal`):

| Key | Meaning |
|---|---|
| `scorer` | `manual` (cut by hand), `heuristic` or `jev` |
| `model`, `at` | Jev's model id (null for the heuristic) and when it was made |
| `edited` | `true` once a scorer's cuts were changed by hand (renames do not count) |
| `boundaries` | `{ k: p }`, the probability a phrase ends after position `k` |
| `featureKeys`, `features` | the barline features as numeric rows, one row per barline (at most `measureCount − 1`, each exactly `featureKeys` long) |
| `beatsPerMeasure` | quarter notes per bar for bars with no score timing |
| `contentSha256` | the score bytes the proposal was computed on |
| `seams` | barlines whose Jev picture was two pieces joined (a system break or jump) |
| `failedCalls`, `failedBarlines` | Jev batches and barlines that got no answer |

Every draft carries `featureKeys`, `features`, `seams` and `contentSha256`,
hand-made ones included, so calibration can re-score them later. Stored
boundaries show on the strip only while `contentSha256` matches the score.

#### Fingerings

Piano fingerings live in the Learn file, beside the segments:

```yaml
fingerings:
  contentSha256: 3f1c…          # the score bytes the numbers were written for
  measures:
    "11": { rh: [3, 4, 1, 2, 3, 4, 3, 4, 5, 4] }
    "12": { rh: [5, 3, 2, 1, 2, 3, 5, 4, 3], lh: [5, 1] }
```

- A `measures` key is a 0-based measure index, the kiosk's `steps[].measure`.
- `rh` pairs with the top staff, `lh` with the one below. Each list gives the
  fingers for that hand's notes in the measure in onset order, and a chord's
  notes from low to high. `null` leaves a note without a number. When the server
  saves fingerings (`validFingerings`), it drops keys that are not integers and
  hands other than `rh` and `lh`, and it turns a finger outside 1 to 5 into `null`.
- The score file is never edited to add them. Its `contentSha256` is the key to
  every child's progress and to the approved segments, so a fingering written
  into the `.mxl` would orphan all of it.
- **The hash rule**: `PUT /api/v1/admin/sheet-music/learn/fingerings?id=…` with
  body `{ measures }` replaces the block and stamps it with the score's current
  sha, from a fresh read. An empty map removes the block. The segments, draft
  and approval are written back as they were. The server logs
  `piano.sheetmusic.fingerings-saved` `{ id, measures }`.
- The kiosk's `GET …/sheet-music/learn` adds `fingerings: <measures>` only while
  the stamp matches the score as it is now (the server hashes the score, cached
  by file mtime and size). A stale stamp sends nothing and logs
  `piano.sheetmusic.fingerings-stale`. A score the server cannot read sends
  nothing and logs `piano.sheetmusic.fingerings-unchecked`. Segments are sent or
  withheld on their own rules, whatever happens to the fingerings.
- `FingeringLayer` draws the numbers in every mode except Perform: one row
  above the right hand's notes and one below the left hand's, placed past the
  tips of the engraved stems so they stay clear of the beams. A hand-measure
  whose note count differs from its list draws nothing and logs
  `piano.score.fingering-mismatch` `{ measure, hand, notes, fingers }` once.
- **In the Learn drill** (2026-12-02), where the child actually practises them: the
  score's `fingerings` ride on the Learn score (`ScorePlayer` `learnScore`) through
  `LearnCoach` and `LearnLab` to `ExerciseRun`, and `ScorePassage` mounts the same
  `FingeringLayer` over the passage's engraving. The passage's steps are mapped back
  to the score's measure indices and staves first, so a passage starting at bar 10
  draws bar 12's numbers over bar 12. The layer takes the engraving's viewBox (the
  stage fits the music with one), the step boxes are re-based onto the SVG's units
  from one engraved note, and the row clears all ink in each note's column up to
  4.5 staff spaces past its staff (the drill engraves tuplet numerals over the
  beams; the score view does not). None on the rhythm step or From memory.
- **The reach rule** for fingerings written for a child: no 1–5 span wider than
  a sixth; the hand moves instead. Within one hand position (the notes between
  two moves), the note under finger 1 and the note under finger 5 are at most a
  sixth apart. Write the move into the numbers so the child can see it: a thumb
  under (or a finger over) on a step, or the same finger twice on a new pitch,
  which reads as "lift and move the hand". The same finger is also how a leap
  wider than a sixth is written: an `E4` with finger 1 followed by `D5` with
  finger 5 looks like one stretch, so write it `5, 5` (or `1, 1` going down)
  instead.

### How the kiosk reads it

`GET /api/v1/piano/sheet-music/learn?id=<score id>` answers
`{ segments, contentSha256 }`, or `{}` when nothing valid is approved, plus
`fingerings` when current (see Fingerings). The draft
and approval metadata stay on the server. Stored segments that do not validate are
logged as `piano.sheetmusic.learn-invalid` and answered `{}`; a read failure is a
500, never `{}`.

The score page fetches this alongside the XML and does not open until both have
settled. Progress is keyed by bar range, so opening on generated segments while
approved ones exist would let a saved take rewrite the child's summary: a failed
fetch gets one retry and then shows the same "Could not load this score. Try
again" screen as an XML failure. The player applies the segments only when
`contentSha256` matches the XML it loaded (`score.learn.sidecar-applied`);
otherwise it logs `score.learn.sidecar-stale` and generates its own. The home
desk strip and the Polish reward follow the approved segments the same way (see
`home-desk.md`).

### Editing, approving, reverting

The score page engraves the score with the kiosk's own renderer and indexing,
overlays the segments on the engraving, and shows a **measure strip**: one cell
per position, the segments as bands below. In edit mode:

- a scissors button in a barline gap splits a segment there;
- a handle between two touching segments moves their shared boundary (drag it, or
  focus it and use the arrow keys); a handle on an edge that borders uncovered
  bars moves that edge;
- each run of uncovered bars gets an **Add segment** button;
- selecting a band opens rename, **Merge with next** and remove.

Errors show live (overlap, out of range, a segment with no notes, an empty draft),
and uncovered bars get a warning. **Save draft** writes `draft` only; the kiosk
keeps playing the approved segments. **Approve** saves first when the draft is
unsaved, or when its stored hands no longer match what the kiosk computes, then
shows the impact: per learner, the passages whose bar range no longer exists
(their Silver and Gold are orphaned, not deleted: restoring the same range brings
them back) and whether an all-Gold piece stops being all Gold. Approval is pinned
to the reviewed draft (`draftRevision`); if another tab changed it, the server
answers `draft-changed` and the page reloads. Approving stamps `contentSha256`
from a fresh read of the score and moves the draft to `segments`, keeping its
proposal under `approved`. When the score file later changes, the library shows
**stale**, the kiosk ignores the file, and the page asks for a new approval.

**Revert to generated** removes the approved segments (the draft stays). Its
dialog shows the impact against the generated plan, which only the browser can
compute (`POST /impact`).

### Proposals

**Propose segments** cuts the piece at phrase ends. It asks before replacing
unsaved edits or a stored draft it would change, and nothing is saved until
**Save draft**. Each barline's p is shown under the strip (below 0.6 is drawn
weak).

**Features** (`barlineFeatures`, one record per barline after position k):
`tailGapQuarters` and `tailGapRatio` (the gap between the last melody onset in k
and the first in k+1, as a fraction of bar k's length from the score's own bar
timing), `sectionStart` (a rehearsal mark starts k+1), `bassMotion` (semitones
from the lowest bass-staff note at k's last bass onset to k+1's first; the bass
is the piece's highest staff id, so voice plus piano reads the piano's left
hand), `densityChange` (notes per beat either side) and `restBar` (k+1 opens with
a rest).

**Heuristic p** (`heuristicBoundaryP`): a section start is 1; otherwise the
logistic of `−1.2 + 2.2·min(tailGapRatio, 1) + 0.8·[bass falls a fifth or rises a
fourth, any octave]·w + 0.4·min(densityChange, 2)`. `w` is 1 minus the share of
the piece's barlines where that bass motion happens, and 0 once that share is
over 40%: a left hand that rises G to C into every bar says nothing about
phrases.

**Partition** (`partitionSegments`): over every way to cut the bars, first the
fewest segments shorter than `minLen` (2), then the highest
`Σ log p (cuts) + Σ log(1 − p) (barlines left whole) − 0.6·Σ |length − targetLen|`,
with p clamped to [0.02, 0.98], p = 1 always cut and no segment over 8 bars.
`targetLen` is the household `sheetmusic.learn.passages.targetMeasures` (default
4). The length term keeps music with no phrase signal at the target length
instead of drifting to 8 bars; a clear phrase end still outweighs it. The result
is exact (a test checks it against exhaustive search) and deterministic.

### Jev and calibration

`sheetmusic.admin.boundaryScorer` in the household piano config:

| Value | What the admin can do |
|---|---|
| `heuristic` (default) | Propose with the heuristic only; `POST /propose` answers 409 `jev-disabled` before reading the body |
| `calibrate` | On a score whose approved segments are current and were cut by hand (`approved.proposal.scorer: manual`), **Compare with Jev** asks Jev and shows Jev's and the heuristic's precision and recall against the approved cuts, overall, within one bar, at system breaks and elsewhere. Nothing is applied. Other scores get `no-reference` (409) |
| `jev` | A Heuristic/Jev switch beside Propose; Jev's cuts are applied as a draft like the heuristic's |

Jev also needs a configured decision gateway; without one the server answers 503
`jev-unavailable` and the page offers nothing (`jevOffered` in `GET /learn`).

For each barline that is not a section start the browser draws a PNG of up to two
bars either side from the engraving on screen, with a red triangle over the
barline (`browser/admin/jevCrops.js`). The bars come only from the barline's own
system and in engraved order; at a system break or a jump the two sides are
separate strips side by side with the marker at the seam, and the question says
so. Crops are scaled and padded to Jev's 280–1568 px per side; a blank crop or a
bar without bounds stops the request in the browser (`crop-failed`). The server
asks one yes/no per barline in batches of 10, two at a time, 30 s per call, with
each picture's measurements alongside it. A rate limit is waited out once when it
is 15 s or less. No batch starts after 60 s or after the admin leaves the page.
A barline without an answer gets p 0.5; more than 20% of them fails the proposal
(502 `proposal-failed`). Section starts are p 1 and never sent.

**Calibration before `jev`.** The heuristic is measured offline:

```bash
node tools/cli/piano-segment-calibrate.cli.mjs [--dir <learn dir>] [--household <id>] [--target 4] [--min 4] [--json]
```

It reads the Learn files, keeps pieces whose approved segments were cut by hand
from scratch and kept their features, re-runs the heuristic from those features,
and prints boundary precision and recall per piece and overall (exact and within
one bar, and split at system breaks when the drafts recorded `seams`). Approved
edits of a scorer's proposal started from that scorer's cuts: they are listed
apart and left out of the totals. With fewer than `--min` pieces it exits 3 and
says so. To build references: on several pieces, open the score page, cut the
segments by hand (no Propose), **Save draft**, then **Approve**. Jev's side comes
from **Compare with Jev** in `calibrate` mode on those pieces, logged as
`piano.sheetmusic.propose.compared`. Switch to `jev` only if Jev beats the
heuristic there.

### Admin API

Mounted at `/api/v1/admin/sheet-music` behind the admin gate. The score is named
by `?id=<URL-encoded content id>`.

| Route | Answer |
|---|---|
| `GET /` | `{ scores, folders, boundaryScorer }` |
| `POST /upload` | 201 `{ id, title, composer, filename }`; multipart `file`, `folder`, optional `filename` |
| `GET /learn` | the Learn file plus `poster`, `currentSha256`, `stale`, `draftRevision`, `boundaryScorer`, `jevOffered` |
| `PUT /learn` | `{ action: 'draft', segments, proposal, measureCount }`, `{ action: 'approve', measureCount, expectedDraftRevision }` (→ `{ file, impact }`), or `{ action: 'revert' }` (→ `{ file, impact: null, changed }`) |
| `GET /learn/draft-impact` | `{ draftRevision, impact }` |
| `POST /impact` | `{ impact }` for `{ segments }` (the revert dialog) |
| `POST /poster` | 201 `{ id, poster, url, bytes }`; body the SVG as `image/svg+xml` |
| `POST /propose` | `{ segments, proposal, mode, comparison? }`; multipart `features` (JSON `{ features, measureCount, targetLen, seams }`) and `crop_<k>` PNGs (1 MB each; body at most 64 MB with a Content-Length) |

Codes beyond upload's: 400 `invalid-request`, `NOT_LIBRARY_SCORE`; 404
`SCORE_NOT_FOUND`; 409 `no-draft`, `draft-changed` (with `draftRevision`),
`has-scan`, `poster-exists`, `jev-disabled`, `no-reference`; 413 `too-large`;
422 `invalid-segments` (with `errors`), `SCORE_UNREADABLE`, `bad-crop` and the
poster checker's codes; 502 `proposal-failed`; 503 `jev-unavailable`. Anything
else is a 500 without its message.

### Logs

Server (`context.app: piano`): `piano.sheetmusic.learn-saved` (status draft,
approved or reverted, with orphaned counts on approval), `.upload`,
`.upload-rejected`, `.upload-failed`, `.row-unreadable`, `.learn-invalid`,
`.poster-saved`, `.poster-rejected`, `.propose.start|done|failed|aborted`,
`.propose.rate-limited`, `.propose.call-failed`, `.propose.compared` (Jev and
heuristic precision and recall, overall, within a bar, at seams and elsewhere);
router `admin.sheetmusic.request-rejected` / `.request-failed`. Admin browser:
`admin.sheetmusic.score-mounted`, `.engraved`, `.edit-started`, `.draft-saved`,
`.save-failed`, `.approved`, `.reverted`, `.propose` (scorer, segments, ms,
replacedEdits), `.propose-compared`, `.propose-failed`, `.upload-start|done|failed`,
`.poster-generated`, `.poster-failed`, `.posters-start|done|cancelled`. Kiosk:
`score.learn.sidecar-applied`, `score.learn.sidecar-stale`.

## Config (`piano.yml` → `sheetmusic:`)

Resolved (with defaults) by `sheetMusicConfig.resolveSheetMusicConfig`:
```yaml
sheetmusic:
  defaultMode: listen   # optional; naming it turns off "open in Learn" (see Modes)
  perform: { advancePedalCC: 67, backPedalCC: 66 }
  scoring:
    silentMeasuresToStop: 4     # Polish auto-stop
    timingToleranceMs: 80       # inside this = on-beat
    thresholds: { green: 0.9, yellow: 0.6 }   # combined note+timing score
  learn:
    defaultHands: both          # both|rh|lh — household default; per-user overrides in preferences
    passages: { targetMeasures: 4, minMeasures: 3, maxMeasures: 5 }   # generated segments; targetMeasures also sets Propose's target
  admin:
    boundaryScorer: heuristic   # heuristic|calibrate|jev — see Admin: sheet music → Jev and calibration
```

The hand preference resolves user → household → `both`; if the preferred
hand's staff has no notes anywhere in the piece, the resolver falls back to
whichever hand(s) actually have content rather than landing the player on a
silent, undeadlockable staff.

### Practice Bronze / Practice Silver (manual door) and the ladder's swipe

A unit that already holds its first certificate (a passage's Bronze, a join's Silver; stored `certification.silver`)
hands over Gold, or its held clean check (`reason: 'silver-bar'`) while it waits on today's bar. Neither forces the
child on (owner, 2026-12-02: "they should be able to go back and do the stuff that they've already done"). From either,
the drill offers the unit's earlier practice: **Practice Bronze** on a passage, **Practice Silver** on a join (touch:
beside Later; office: menu key C5, after Leave so no other choice moves). It starts the hands-together step
(`silverReplayStart`: never the check, never a step the skipping policy locks) and holds that lap for the unit until the
way forward: **Back to Gold** from Gold work, **Back to the check** while the unit waits on its bar. Picking another
early step keeps the replay. It is practice: the unit is already certified, so a replay never re-celebrates. Logged as
`piano.learn.coach.silver-again` (`on: true|false`; the event name is unchanged). Leaving the passage resets it to the
coach's choice. A warm-up (R4's, R5's hands warm-up) offers neither.

**The ladder goes back too.** On the tablet the same two moves are on the coach rail's level ladder:

- **A sideways swipe** (`desk/useCardSwipe.js`, the home strip's gesture: 12px before it counts, mostly sideways, 40px
  commits, the click after a swipe is swallowed). Finger right = back to the earlier practice; finger left = forward to
  the coach's task. At either end nothing moves. Ignored during a take, on the result card, in a ceremony, and on a unit
  without its first certificate.
- **The unit's coins.** The rungs are read by *this unit's* certificates, not by the piece ladder's state (the piece may
  still be on its Bronze lap, so the passage's Bronze rung is the ringed one). At the coach's task the unit's first coin
  (Bronze for a passage, Silver for a join) is a button that goes back; while replaying, that coin and every rung above
  it go forward. Each has an `aria-label` (`Practice Bronze`, `Back to the check`, …) and a 44px hit area.
- **A tap anywhere else** on the ladder (another rung, the word) opens the passage board, as before.
- While replaying, the ladder's word reads the replayed level (`Bronze` / `Silver`) with a small chevron at its right
  pointing forward; at the coach's task a chevron at its left points back. Chevrons only where a swipe goes somewhere,
  solid `--piano-muted` ink.
- **Said once:** on the coach's task's first ready in the sitting the prompt slot's second line reads
  `or tap Bronze to practise it again` (`… Silver …` on a join). It counts as said once it has been on screen for
  `READY_HINT_SEEN_MS` (800 ms; `LearnLab` `onReadyHintShown`), not when a take begins: a key that ends the coach's
  Listen starts the take before the ready prompt is ever up, and the hint is then offered at the step's next ready.
  Not once said, not while replaying, not on the office screen. No banner.

Every move is logged `piano.learn.ladder.swipe` (info) `{ scoreId, passageId, direction: 'back'|'forward',
via: 'swipe'|'tap', from, to, atEnd }`: `from`/`to` are task skills, `to` is null and `atEnd` true at either end.

This is the child's own door into the Silver lane, a neighbour of the no-beat step R1 enters automatically (see
[Regression (R1) and the loop guard (R3)](#regression-r1-and-the-loop-guard-r3)). The two are not the same
step: the manual door plays the Silver-lap steps (hands separate, then together), while R1 plays free
no-beat play of the failed Gold step's own bars and hands. Only R1's step is called "Without the beat", and the
manual door is hidden while the result card offers it. Unifying them is a later decision.

### Trouble-spot badges

At the end of a **Bronze or Silver run** (a coached free step on a score, including the Silver check; never a
timed or metronome take) the staff shows where the take took wrong keys. Every wrong key pressed while a note is
owed adds one to *that* note (the matcher's wrong event carries the owed note's id; a held key counts once per
key-down). A note with none is green; a note with one or more is red, the owed-note red, with a small circled
count above its notehead (`1` to `9`, then `9+`). Chords get one badge per onset, over the chord's top note, placed
above the higher of the staff's top line and the note's own ledger or stem. It says **where and how many, never
which pitches were played**. The live wrong-note ghost (per-learner `wrongNoteGhosts`) is separate and unchanged.
It applies to every learner; it is not gated by `sheetmusic.learners`.

- **Passed take with a flagged note.** The pass is **recorded first**: `ExerciseRun` reports it (`onPassed(result,
  { held: true })`) the moment it resolves, so nothing that happens during the hold can lose it. The finished staff
  then holds with the badges and the caption "Circled notes took extra tries" in the status line until any piano key
  or `TROUBLE_HOLD_MS` (6 s), and only then tells the host (`onHoldEnd`) to start the next take. Any tap during the
  hold (Listen, Later, a step) is safe: the result is already saved, and a new take that begins under the hold ends
  it. The key that ends the hold is already down when the next take is installed, so it is never one of its notes.
  A pass that arrives as the drill closes is still recorded once (by `assessmentId`). Only a host that handles the
  hold (it passes `onHoldEnd`; the coached lab does) gets the pass first; an uncoached lab keeps the old order (hold,
  then report). When the coach's answer differs from the run's (a "close" Silver take the run passed), the coach's
  words replace the circled-notes line during the hold and the next take of the same step follows it. A held pass's
  rep card appears when the hold ends. A clean pass keeps the
  ordinary 700 ms resolve hold, reports after it, and shows no badges.
- **Failed take.** The docked result card already keeps the staff up; the flagged notes carry the same red badges
  (the notes the child never reached are not painted green).
- Marks belong to that take only and are gone when the next one begins.
- R1's no-beat step is free play, so it shows the badges too (by design). On a grand staff the badge sits over the
  chord's top note, whichever staff it is on.
- Code: `Exercises/scoreTroubleSpots.js` (tally and split), `ExerciseRun.jsx` (tally from the run's events, the
  hold), `ScorePassage.jsx` (`troubleSpots` prop, `troubleBadge`).
- Logs: `piano.learn.trouble-spots` `{ passageId, notes, flagged, worst }` once per judged free Learn take, and
  `piano.learn.trouble-spots.hold` `{ flagged, endedBy: 'key' | 'timer' }` when a hold ends.
- Journey: `SheetMusic/TroubleSpots.journey.test.jsx` (kiosk 1280x800 and office 1280x720).

### Regression (R1) and the loop guard (R3)

A timed take that misses on **notes**, not timing, is not helped by more timed takes. The rule lives in
`shared/music/learnCoach.mjs` (`noBeat`, `recovery`).

**R1, the step back.** After two misses of a cued Gold take whose completeness is under `NO_BEAT_COMPLETENESS`
(0.6), the coach hands over free play of the same bars and hands, with no beat, judged on the notes alone
(`reason: 'no-beat'`, `skill: 'no-beat'`, labelled "Without the beat"; the result card's button reads "Play it
without the beat"). It lives in the `goldResume` slot because its parent is Gold work, it proves nothing (no
Silver or Gold achievement, no counts, at any depth below it: its own key carries a `no-beat` tag), and two
passes return to the timed step it came from. Timing-only misses (every note found, just late) keep the
slower-beat path. A rhythm take, a no-beat take itself and a take already at the deepest drill never step back
this way, so the old floor (`find-notes`) is still reachable.

**Hint fade.** The child just lost the notes, so the first take of a no-beat step today lights the next key before
any mistake (`keyboardHintPolicyFor(assist, { regression: 'first' })` answers `always`); once a take of that step is in
today's evidence, later takes ease back to the default `after-wrong` (`regression: 'later'`). `LearnCoach` works it out
from the coach state (evidence of the task's key on the household day, `useLearnCoach`'s `dayKey`) and passes it to
`LearnLab` on the assist (`assist.regression`). A learner's own `keyboardHints` in `sheetmusic.learners` still wins, and
the Silver check stays dark. Tests: `learnerAssist.test.js`, `LearnCoach.test.jsx` (hint fade).

**Ordering.** A join whose misses sit in one half keeps its smaller-join step first (`smallerStep` is asked
first and wins when it names a half); R1 then applies to that half's own take. Otherwise `noBeat` comes before
the smaller steps and `findTheNotes`.

**Same-day escalation guard.** After a *passed* no-beat child of a parent today, a further miss of that parent
does not step back to no-beat again; it falls through to the smaller steps. (A no-beat take that itself fails never
steps back to another no-beat; it shrinks like any free take.) A new day starts clean.

**R3, "come back later".** Each new step-back is counted per unit per day in the saved state
(`state.regressions[unitId] = { dayKey, count }`; additive, so it persists across reloads). On the second
step-back of a unit in one day, `canSetAside` is true even when the unit already has Silver, so the child gets
"Come back later". A set-aside clears both the Silver `resume` and the `goldResume` slots of that unit and its
counter, and records `setAside[unit]` for the day. The count is per unit, so it climbs across different Gold
steps of one unit (once a no-beat child of a step has passed today, that step does not step back again). Nothing is
counted when the day is unknown. The durable record of a set-aside is the server event `piano.learn.set-aside`; the
Gold lap also moves on past a unit set aside today.

**What to watch in the log store.** `piano.learn.coach.step` carries `skill: 'no-beat'` and `reason: 'no-beat'`
for the step back; `piano.learn.coach.take` carries `skill: 'no-beat'` and `taskReason: 'no-beat'` (its own
`reason` is the take's feedback word). `piano.learn.coach.set-aside` is the kiosk's click and `piano.learn.set-aside`
(server) is the durable record.

```bash
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=context.app:piano AND "piano.learn.coach.step" AND data.reason:no-beat AND _time:24h' -d 'limit=50'
```

The child's own door into the Silver lane is [Practice Bronze / Practice Silver](#practice-bronze--practice-silver-manual-door-and-the-ladders-swipe).
Tests: `shared/music/learnCoach.regression.test.mjs`; the browser journey in `LearnCoach.journey.test.jsx`.

### Consolidation: Gold the day after piece Silver, and the warm-up (R4)

**A setting, off by default.** The hold applies only when `sheetmusic.learn.certification.goldHoldOvernight` is `true`
(it resolves through the same layers as the rest of `certification`: household, category, piece, user; the home desk
reads household, piece and learner, `GetPianoDesk`). The default is `false` (owner, 2026-12-01): on the evening a piece
earns Silver the Gold lap is recommended at once, so a held unit goes clean check, **Gold is open**, then its first
timed step with the metronome; `goldOpensOn` stays null and nothing says "Gold opens tomorrow". Everything below
describes the hold when it is on. The warm-up (R4) and `goldOnChoice` apply either way. Rule: `normalizeCertification`
and `projectCoach` (`goldHeld`) in `shared/music/learnCoach.mjs`.

Timed play on notes learned the same day loads two new demands at once; the next day the notes have settled. So, with
the hold on, on the household day the piece got Silver (the final join's check, or the one passage of a one-passage piece; the day
is that achievement's `dayKey`, and an achievement without one is not held), the Gold lap's **Gold steps are not recommended**: `projection.gold[unit]` is null
for every unit and no Gold step becomes `projection.recommended` or `piece.nextPassageId`. What stays recommended
that day is everything that is not Gold work: a held unit's clean Silver check (`reason: 'silver-bar'`) and a join's
next Silver step. `projection.goldOpensOn` is the next day (`YYYY-MM-DD`) while the hold applies, else null. Only
the recommendation waits: a child who picks a Gold step plays it and it records as usual. A piece that got Silver on
an earlier day is unaffected. Rule: `projectCoach` (`goldHeld`) in `shared/music/learnCoach.mjs`; tests:
`shared/music/learnCoach.consolidation.test.mjs`.

**On the screen.** With `goldOpensOn` set and nothing else recommended, the rail's target is `kind: 'rest'` on the
first passage, no token is drawn as next, and the caption reads **Gold opens tomorrow** (`railModel`,
`GOLD_OPENS_TOMORROW` in `passageRail.js`). A unit the child picks is still the target, with its own caption. The
home strip says the same words in its what-to-do line (`GetPianoDesk` sends `piece.goldOpensOn`; `nextSkill` in
`desk/deskModel.js`). Opening a certified unit that day starts its Silver practice (where "Practice Silver" starts,
`silverReplayStart`), not a Gold step: the toggle (and the office menu's `silver` key) reads **Back to Gold**, and
choosing it, or picking a Gold set, plays the Gold step the child chose (`LearnCoach.jsx` `goldHeldToday`). The coach's
own recommended non-Gold step on the unit comes before that Silver practice: a held unit (Silver under an older bar)
opens on its clean check, not on a hands-together replay.

**Choosing Gold on the held day (`goldOnChoice`).** `projectCoach` also returns `goldOnChoice[unit]`: the unit's Gold
step with the hold set aside, under the same rules as `gold` (the warm-up first if the unit was not played today; a
rhythm step the child skipped is left out). When nothing is held it is identical to `gold`. The hold still governs
what is *recommended* (the rail's "Gold opens tomorrow"); `goldOnChoice` is what the kiosk plays once the child is in
the Gold lane: after **Back to Gold**, and after a clean check that answers **Gold is open** (`reason: 'gold-open'`),
which puts the child in the Gold lane. A later take never drops the lane back to Silver practice; only the child's own
choice of a Silver step does. So a held unit on the Silver evening goes check, check, "Gold is open", then its first
Gold step (for a skipped rhythm step, the first both-hands timed step), with no free note steps in between. Tests:
`shared/music/learnCoach.consolidation.test.mjs` (`goldOnChoice`) and `LearnCoach.silver.test.jsx` (the evening a
piece earns Silver).

**The day moves on its own.** The kiosk's projection is made for the household day in `useLearnCoach.js` (`today`),
refreshed at the next household midnight (a timer) and whenever the page comes back into view (`visibilitychange`),
so `goldOpensOn` and the warm-up change at midnight without waiting for a take.

**R4, the warm-up before the day's first Gold step.** On a unit that has its Silver (a passage's Bronze), the first
Gold step of a household day is preceded by ONE free play-through of the whole unit, both hands, no beat: `reason`
and `skill` `'warm-up'`, labelled "Warm up", depth 0, drawn as its own one-take set leading the Gold lap's strip
(`passageDrill`). It is produced where the Gold
step is (`projection.gold[unit]`, so also the Gold lap's stop and `recommended`); a held unit's clean check and a
join's Silver step never get one. It is skipped when the unit was already played that day: a passing free take, any
Gold take (a child who picks a Gold step directly has warmed up), or the warm-up itself. ANY judged take of it,
passed or missed, clears it and records `state.warmups[unitId] = dayKey` (additive state, read with `?.`); a take
with no notes received does not. It proves nothing: no evidence, no counts, no achievement, its own key tag
(`['warm-up']`) so it can never be counted as the free Silver steps it resembles, and it never steps back, sets aside
or counts toward R3. The kiosk treats any warm-up take as passed (`LearnCoach.jsx` `finish`: no "try again" card;
its pass card reads "Warmed up"), and the next take is the Gold step. The warm-up comes before a Gold resume too (a
drill or step left from another day on a unit that is not the lap's stop). Choosing a warm-up writes no `selection`
(it is no step to resume and never overwrites `state.resume`). Trouble-spot badges still show on it (it is free play). In the log store a
warm-up is `piano.learn.coach.step` / `piano.learn.coach.take` with `reason` / `taskReason` `warm-up`. Tests:
`shared/music/learnCoach.consolidation.test.mjs` (including the day-two journey: piece Silver on day one holds Gold;
on day two the first stop is the warm-up, then the Gold step) and `LearnCoach.silver.test.jsx`.

**R5, the hands warm-up before rejoining the hands on a later day** (2026-12-02). A passage that learned each hand
on an earlier household day and comes back to join them plays each hand once first. It applies when the passage's
next Bronze-lap step (`nextStep`) is a both-hands step (`together`, or a later both-hands step such as `nearly` or the
check while `together` has no achievement), every hand step (`right`, `left`) has an achievement from an EARLIER household day, and no take of
either hand on that passage was judged today. The recommendation is then a hands warm-up: `reason` and `skill`
`'hands-warm-up'`, labelled "Warm up: right hand" (`parts ['rh']`), then "Warm up: left hand" (`parts ['lh']`), free,
`track 'silver'`, depth 0, the whole passage's bars. The step itself follows. It is produced where the Bronze lap
picks its step (`recommended`) and per unit in `projection.handsWarmUp[unit]` (null when none is due), which the
kiosk falls back to on a passage opened off the recommendation. A Silver recovery drill saved on an earlier household day
(two missed both-hands takes leave one) waits behind it and resumes once both hands are warmed up; a drill started
today (any take on the passage today) is never preceded. ANY judged take of it, passed or missed, clears that
hand for the day: `state.handWarmups[unitId] = { dayKey, parts }` (additive state, read with `?.`); a take with no
notes received does not. Like R4 it proves nothing: no evidence, no counts, no achievement, its own key tag
(`['hands-warm-up', part]`), no recovery step-back, no set-aside, never R3; choosing one writes no `selection`. It
does not apply to a passage that already has Silver (R4 covers it), to joins, to authored ladders, or when either
hand was played on the passage today. The kiosk treats it like R4's (`isWarmUp` in `LearnCoach.jsx`: any take
passes, the pass card reads "Warmed up", it is drawn as a one-take set leading the Silver lap's strip), but it is not
Gold lane. Logs: `reason` / `taskReason` `hands-warm-up`. Tests: `shared/music/learnCoach.handsWarmup.test.mjs` and
`LearnCoach.silver.test.jsx`.

### Freshness: a due unit's coin is drawn dull

A certified unit comes due to be played again on an expanding schedule. A due unit's coin is drawn dull, and the
unit joins the review queue (**Review** below); freshness gates nothing and pays nothing. It never removes a
coin and never changes a coin's state, shape or words (`STATE_WORDS` is untouched; nothing says "expired").

**The schedule.** Intervals are **1, 3, 7, 16 and 35 days** (`FRESH_INTERVALS` in `shared/music/learnFreshness.mjs`).
A unit's freshness is read from its newest coin: Gold if it has one, else Silver (a passage's Bronze). With no saved
entry it is level 0, due the household day after that coin was earned (the achievement's `dayKey`). A passing proof
on or after the due day moves it up one level and due again after that level's interval (the top level stays at 35
days). A missed review take on a due unit (a task flagged `review`) puts it back to level 0, due tomorrow, and counts a
lapse; the coin stays. A review missed on a unit that is not due (early, or before the rollout day) changes nothing. A
lapse is that day's one write for the unit, so the unit stays at level 0 for the rest of that household day, even if a
later take passes. Once a unit has a saved entry its schedule runs from that entry: a Gold certificate earned after it does
not restart the schedule (the entry keeps its level and due day). Saved per unit in additive state:
`state.retention[unitId] = { level, lapses, lastDay, dueDay }` (read with `?.`; no `COACH_VERSION` change). The
projection carries `projection.freshness[unitId] = { level, lapses, dueDay, due }`, or null for a unit with no coin.

**What refreshes a unit** (`freshnessUpdate` in `learnCoach.mjs`): only a unit already certified before the take, only
when it is due, and at most one write per unit per household day (`lastDay`). It takes either a hints-off check
(`assist: 'none'`) that counted under the unit's current Silver bar (`silverBarTake` counted it `clean` or `allowed`;
a `close` take does not), or a passing score-tempo mastery take. Never: the note steps, drills (any task with a
parent), step-downs to a join's half, the no-beat step, the R4 warm-up, or a take at a chosen tempo below score tempo.
A pass before the due day changes nothing. Any proof take on a due unit counts toward the day's two reviews, whether
it was played as the queued review or not (a **Practice Silver** check that counts, a passing mastery take): it writes the
unit's `lastDay`, which is what the cap counts.

**What the dull coin means.** The unit is due to be played again. On the score's path, the drill's coach rail (also
the office keyboard-only screen's menu map, which draws the same rail) and the passage board, a due unit's token
carries `dull: true` (`railModel`, from `projection.freshness`) and its lettered coin is drawn with class `is-dull`:
the same coin and letter, its metal about 35% less saturated and 12% of the way toward a mid grey, so dark rims come out a
little lighter and light metals a little darker (`dulled` /
`DULL_SATURATION` / `DULL_DARKEN` in `PassageCoin.jsx`), its light sheen ring drawn in the face colour so it reads
matte, and no shine animation. Silver is nearly achromatic, so the darkening and the missing sheen are what show on a
joined coin. All of it is mixed into the coin's own fills, since state is never carried by opacity or a CSS filter. The
home strip and the office piece picker draw letterless coins from the desk's passages, which carry `due`
(`GetPianoDesk`, from `projection.freshness`); `PassageCoin` with `dull` passes the same dulled metal to `CoinIcon` as its
`palette`, with class `is-dull`, so the rail and the desk agree ([home-desk.md](home-desk.md#due-reviews)).

**Rollout seeding.** A coin earned before freshness existed would otherwise all come due on day one. Any certificate
whose natural first due day falls before the rollout day (or that has no date, such as a legacy one) is spread over
the seven days from the rollout day, by a stable hash of the unit id, so its due day never moves: an undated
certificate (legacy, or a coin with no achievement behind it) comes due somewhere from the rollout day to six days
after it. The rollout day is household config only (`sheetmusic.learn.freshness`; a category, piece or learner layer
is ignored, because it seeds every piece's old coins), normalised like the certification policy (`normalizeFreshness`,
which also reads a YAML date or a full timestamp as its day) and carried on the coach plan, so the kiosk, the posted
plan the server rebuilds and the home desk agree:

```yaml
sheetmusic:
  learn:
    freshness:
      rolloutDay: '2026-12-08'   # YYYY-MM-DD, quoted; anything invalid falls back to this default
```

**Logs.** `piano.learn.freshness` (sampled), once per passage open as soon as the unit has a coin:
`{ scoreId, passageId, level, lapses, dueDay, due }`; and `piano.learn.freshness.piece` (sampled), once per piece open
once the learner's state has loaded, with every certified unit: `{ scoreId, units: { <unitId>: { dueDay, level, lapses } } }`. Read the spread of seeded due days in the log store after the rollout day. Tests: `shared/music/learnFreshness.test.mjs`, `shared/music/learnCoach.freshness.test.mjs`,
`passageRail.test.js`, `PassagePath.test.jsx`, `LearnCoach.test.jsx` and the real-Chromium journey in
`LearnCoach.journey.test.jsx` (a coin earned yesterday is dull, one earned today is bright, both `data-state="silver"`).

### Review: due units first, at most two a day

A certified unit whose freshness is due is reviewed: played once more as its proof, recommended before new work and
never forced. Reviews pay nothing and never change a certification.

**The queue** (`projection.dueReviews` in `shared/music/learnCoach.mjs`): every unit whose freshness is `due`, oldest
`dueDay` first, ties in the Gold lap's walk order (`goldLapOrder`; units off the walk last, in plan order), so the first
review is the next Gold stop. Left out: a unit held on its Silver bar (`silverGated`; its clean check is already
the recommendation), a unit skipped today (`state.reviewSkipped[unitId] === dayKey`) and a unit set aside today. At most
**two** a household day (`REVIEWS_PER_SITTING`), counting the reviews already played that day (a refresh or a lapse
writes `state.retention[unitId].lastDay`, counted by `reviewsPlayedOn`). The two are **one cap across the learner's
pieces**: `projectCoach({ reviewedElsewhere })` subtracts the reviews played today in their other pieces. The kiosk gets
that count with the coach state it loads (`GET …/practice/:scoreKey/coach` answers `reviewsToday: { dayKey, elsewhere }`,
from every other practice record; `reviewedElsewhereOn` counts it only while the household day still matches, and null,
when the server has no timezone or cannot list the records, means a per-piece cap); the home desk counts it from every
record itself. So a third review is never recommended after two in other pieces. The kiosk loads the count again
whenever the page comes back into view (`useLearnCoach`, `visibilitychange`), so reviews played on another screen
meanwhile count. Known limits: a take still waiting in the kiosk's offline outbox has not reached the server, so other
screens (and this one after a reload) do not count it until it is saved, and with the server unreachable the cap is per
piece. Each coach `GET` reads every practice record of the learner once to count (`#reviewsToday`), a cost that grows
with the number of pieces the learner has opened. With the rollout spread of old coins
over seven days, no sitting gets more.
Each entry is the unit's proof task flagged `review: true, reason: 'freshness'`, with the same key as the step:

| Unit | Its review |
|------|------------|
| Gold | its score-tempo `mastery` step (else its fastest both-hands timed step) |
| Silver only (a passage's Bronze, a join's Silver, the final join) | its hints-off check (`assist: 'none'`) |

**Where it is offered.** `recommended` is a live recovery drill first, then the first queued review, then the lap's
own step (the Gold lap's stop included). `piece.nextPassageId` stays the lap's next unit. The board's **Review a passage**
button opens `projection.review`: the first queued review, else a mastery review of a Gold unit. In the kiosk
(`LearnCoach.jsx`) a unit with a due review opens on it. On a review of a unit whose Gold lap is open, **Go for Gold**
goes to that lap instead and the review stays queued (logged `piano.learn.review.to-gold`). On any other unit of the
piece, while a review is queued, one line in the status slot says **Quick check first: bars 5–8** with a **Play it**
button that opens that unit (`piano.learn.review.open`); the office keyboard-only screen draws the line without the
button, and its passage picker opens the unit.

**Skip.** Skippable after one try: only the result card of a take of the review (or of a drill under it) that received
notes (not a `no-input` take) offers
**Skip** (on the office screen, **Skip check** in the menu). It sends `review-skip` (`useLearnCoach.skipReview`), which
sets `state.reviewSkipped[unitId] = dayKey`: the unit leaves the queue until tomorrow, and a saved review or recovery
drill on it is no longer resumed (Skip drops the recovery drill too). Nothing is earned, lapsed or refreshed. After a
missed review the unit has already left the queue for the day: the miss lapsed it, which is that day's write, so a
Skip there only drops the drill. The coaching service accepts and persists
it and logs `piano.learn.review.skip`; the kiosk logs the same event with the take's depth.

**A pass** refreshes the unit (`freshnessUpdate`: up one level) and the result card says **Still sharp!** A review check
is judged on the unit's Silver bar, the same test the refresh uses (`coachFeedback` with `bar`): a take the bar counts,
under the allowance included, is a pass; one it does not count is not. **Try again** (and the office retry, and the
board's Review on the current unit) plays the review again, never Silver practice, though it shares the step's key.
**Go for Gold** keeps the Gold lane through the day's warm-up: the step after the warm-up is the Gold step, not the
review. On the day a piece got Silver, a due unit still opens on its review, ahead of the Silver practice that day
otherwise opens on; only a Silver replay the child chose comes first.
(`coachFeedback` reason `still-sharp`), with no coin, no ceremony and no chime. A review check played whole but not clean
enough for the bar says **Almost: one more clean run keeps it sharp** (`review-close`), never the Silver check's words.

**A miss** lapses a due unit (level 0, due tomorrow, one more lapse; the coin stays) and the normal recovery follows
on the second miss: a Gold unit's score-tempo review steps back to **Without the beat** (R1, a notes miss) or the slower
beat, a Silver unit's check to the usual smaller drills. A lapse is that day's write for the unit, so it does not
refresh again that day.

**Pays nothing.** A review's key is its step's, and a review take never writes an achievement (`applyCoachEventToState`
skips the write for a `review` task, so a unit certified only by legacy progress earns no step by being reviewed); it cannot
change a certification, so the piece log (`piano-piece`) and the household economy see nothing. Tests:
`shared/music/learnCoach.freshness.test.mjs` (Stage 4), `learnCoach.joins.test.mjs`, `PianoLearnCoachService.test.mjs`
(a review take pays nothing; `review-skip` persists), `learnCoachClient.test.js`, `LearnCoach.test.jsx` (due reviews) and
the journeys in `LearnCoach.journey.test.jsx` (a passage opened the day after its Silver opens on its review).

### From memory (optional, after Gold)

The "remove the helpers" rung (Stage 6). A unit with its score-tempo Gold may be played once more with the notation
hidden and no lit keys, wrong-note ghosts or key labels, whatever the learner's assist settings; the count-in and the
click still play. It is judged as the mastery step is (its criteria, the placement bar kept: no in-window waiver).

- **The task** (`memoryStep` in `shared/music/learnCoach.mjs`): `{ skill: 'memory', track: 'gold', mode: 'cued',
  tempoPercent: 100, hideNotation: true, optional: true }`, on every unit with a mastery step (`segment.memory`; the final
  join has none). It has its own key (tagged `memory`) and is **no plan step**: not in `segment.tasks` or `plan.tasks`,
  so no ladder pill, Gold lap stop, certificate, test-out or payout sees it, and every existing key is unchanged. A
  mastery take never credits it; it never credits mastery. `projection.memory[unitId]` is the task while the unit has
  Gold, else null; it is offered, never recommended.
- **A pass** writes `state.memory[unitId] = { at, dayKey }` (additive; no `COACH_VERSION` change) and nothing else that
  pays: no achievement, count, evidence or resume slot. When the unit's freshness is due it is that unit's proof: one
  refresh per household day (`retention[unitId].lastDay`) and only while the reviews played today in this piece are under
  `REVIEWS_PER_SITTING` (the coach event has no count of other pieces). The card says **From memory!** with no coin.
- **A miss** writes nothing: no evidence, no step-back (R1), no R3 count, no lapse. The result card says **Not from memory
  yet** and offers only **Back** (any key takes it), which returns to the coach's own step. Choosing the step (a
  `selection`) writes nothing either, so it is never resumed.
- **The kiosk** (`LearnCoach.jsx`): a **From memory** button on a Gold unit's drill, beside Practice Silver and Later.
  `LearnLab` hands `hideNotation` to `ExerciseRun`, which passes it to `ScorePassage`: the passage is still engraved
  (the take's expectation comes from the engraving) but drawn out of sight under a "From memory" panel
  (`data-hide-notation`, `Exercises.scss`). The bank exercises' `stage === 'recall'` path could not be reused: there the
  ask comes from a bank instance, here from the engraved score. No tempo track is drawn (score tempo only), and the
  next-rung offer never applies. **Touch only:** the office keyboard-only menu has no free key (`office/officeMenu.js`
  is full, C4 to C5), so the office screen does not draw it.
- **Logs:** `piano.learn.coach.memory.open` on the tap, `piano.learn.coach.memory` `{ passed, completeness, cleanliness,
  placement }` per take, `piano.learn.coach.memory.back` on Back.

Tests: `shared/music/learnCoach.memory.test.mjs`, `LearnCoach.test.jsx` (From memory), `LearnLab.test.jsx`,
`ScorePassage.test.jsx`.

### Per-learner assist (`sheetmusic.learners`)

For a child who is just starting and does not yet know where a printed note lives on the
keys. Read raw from `config.sheetmusic.learners` (`learnerAssist.js`), keyed by user id:

```yaml
sheetmusic:
  learners:
    <user id>:
      collection: files:docs/sheet-music/<folder>  # their track: the score grid opens on this tab
      piece: files:docs/sheet-music/<folder>/<file> # their piece: the home strip's card (home-desk.md)
      keyboardHints: always                         # always | after-wrong | never
      wrongNoteGhosts: false                        # default: on for free note steps
      testOutFirst: false                           # a new passage opens on the hands, not the check (Test out first)
```

Each entry is that one learner's; a key off the roster (or a catch-all like `*`) is refused.
`piece` and `collection` also decide the home strip's piece card, and a track keeps other
children's tries out of their cards: see [Which piece](home-desk.md#which-piece).

- **`keyboardHints`** sets how the drill keyboard (drawn for every learner) lights. **`always`** lights the next key
  before any mistake, on every step including the Silver check, and at full strength
  (`ExerciseRun fullKeyboardHints`, so the keyboard drops its readers' `target-dim` half shade);
  **`after-wrong`** (the default) lights it after a wrong note, at full strength and pulsing, and
  keeps it lit until it is played ([Wrong-note hint](#wrong-note-hint)), nothing on the check; **`never`**
  keeps the keyboard off. The pitch-free rhythm step stays dark. Without a setting, the first take of a no-beat
  step-back today lights the key before any mistake, and later takes ease back to `after-wrong` (Hint fade, under R1).
- **`wrongNoteGhosts`** (the played-note ghost) draws a wrong key on the staff as a see-through red copy of the
  owed notehead at the pitch played (`Exercises/scoreWrongGhost.js`, painted by
  `ScorePassage`): moved by letter steps from the owed note, beside it when a second or a
  unison away, with its ledger lines and a hand-drawn sharp or flat. It sits beside the red
  owed note, so the page says both "you played this" and "this is the one to find". It is
  cleared by the next correct note. Drawn in judged (verdict-marked) takes too, from the live
  wrong pitch. **On by default on free note steps** (Bronze and Silver practice, hands alone and
  together, and Custom practice); **off** on the Silver check (`assist: 'none'`: it is the test), on
  the rhythm step and on timed (cued) steps. `wrongNoteGhosts: false` turns it off for that learner;
  `true` keeps it on every pitched step, the check and cued steps included (the rhythm step stays
  dark). `resolveLearnerAssist` answers `true | false | null` (null: the step decides) and
  `wrongNoteGhostsFor(assist, { mode, rhythm, check })` makes the call.
- **`collection`** opens that tab of the score grid for the learner, over the remembered tab
  and again when they are picked.

Applies in the coached drill (`LearnLab`) and Custom practice (`CustomLearnSession`).
Verified in real Chromium by `LearnerAssist.journey.test.jsx`.

### Wrong-note hint

The rule (owner, 2026-12-01): **once a wrong key reveals the answer, it stays revealed until the
answer is played.** Hands moving do not take it away: lifting the wrong key, holding part of a
chord, putting a hand back, or a wrong chord still held down. Drawing only: scoring, criteria,
verdicts and saved data are unchanged.

- **When it clears** (`ExerciseRun nextLastWrong`): the owed onset completes (`onset_complete`, a
  timed `offbeat` claim), a span or the take ends (`span_complete`, `attempt_complete`, `ignored`
  `complete` / `terminated`), a cued take's clock passes the note (`miss`), or any event names a
  different owed event (the cursor left it). A plain `hit` (part of a chord) keeps it. Another
  wrong key replaces it. A new take starts with none.
- **The keyboard** (`keyboardHintSets`, footer `PianoKeyboard`): after a wrong key the owed keys
  still missing are lit at **full strength** and pulse (no `target-dim` half shade): a saturated
  blue fill (`.target-pulse .piano-key.target`, `#1f8fff`, as strong as the green correct key)
  breathing between 75% and 100% opacity, never the pale reading tint; before any
  wrong key `always` keeps its half shade unless the learner has `keyboardHints: always`. Owed keys
  that are held are drawn **green** (`correctNotes`, `.piano-key.correct`) and drop out of the lit
  set, so a chord shows what is still missing. A key a correct press answered is also green while
  it stays down. The wrong key is **red only while it is held**; a note carried over from the last
  event is held and not owed, and is not drawn red. `KeysAsk` (tiers 0-1) gets the same held-only
  red.
- **The staff** keeps its owed-note red on `lastWrong` ("find this one") until the note is played,
  and the played-note ghost (`wrongNoteGhosts`, on by default on free note steps, see above)
  stays beside it until the next correct note.
- **Stuck labels**: from three wrong keys on one note (the stuck ladder's `recue` rung,
  `stuckLadder.js`; the status-line sentence still waits for `reveal`, six) each lit key carries
  its letter, spelled as the status line spells it, and the finger number when the event's note carries one
  (`finger`, as bank drills author it; compiled MusicXML passages carry none today, so Learn shows
  the letter only). `huntKeyLabels` → `PianoKeyboard keyLabels` → `.piano-key__hint`. Nothing
  unlit is labelled.
- **The Silver check** (`assist: 'none'`, keyboard policy `never`) draws no lit key, no green, no
  ghost and no label at any wrong count; the stuck ladder is not armed. Its feedback is the
  trouble-spot badges afterwards. (A learner set to `keyboardHints: always` or
  `wrongNoteGhosts: true` keeps those on the check, as documented above.)

Tests: `ExerciseRun.test.js` (the rule, the field replay, the drawing sets, the labels),
`ExerciseRun.score.test.jsx` (the run), and in real Chromium `WrongNoteHint.journey.test.jsx`
(a "Join the hands" step: a wrong key while holding a right one, lift it, lift all, put the right
hand back, complete the chord; and the Silver check).

The household's First Notes set (`media/docs/sheet-music/first-notes/`) is written for this: ten
single-note pieces in C position, right hand, finger numbers on every note, 60 bpm, from whole
notes on middle C to quarter notes from C to G.

## Practice record (`users/{id}/apps/piano/practice/`)

`GET`/`PUT` (merge-on-write, same pattern as preferences) at
`api/v1/piano/users/{user}/practice/{scoreKey}`, one YAML file per user per
score:

```yaml
fingerprint:                                # invalidation: content mismatch → discard record
  version: 2
  measureCount: 24
  xmlBytes: 48213
  contentSha256: "…"                       # SHA-256 of the exact MusicXML
measures:            # keys are measure INDICES (0-based) — never XML numbers
  "4": { rh: {attempts: 3, passes: 2}, lh: {attempts: 1, passes: 0}, both: {attempts: 0, passes: 0} }
polish:               # tier bests keyed by hands bucket — an RH-only run never overwrites a both-hands best
  both: { slow: 78, medium: 84, full: 61, overclocked: null }
  rh: { slow: null, medium: null, full: 95, overclocked: null }
  lh: { slow: null, medium: null, full: null, overclocked: null }
updatedAt: …
```

A guest or walk-up with no selected user never reads or writes this endpoint —
the frontend gate skips the call entirely, and the backend rejects a
non-roster user with 400 if it were ever called anyway.

## Note geometry fallback

Per-notehead boxes come from `osmd.EngravingRules.GNote(note).getSVGGElement()`
measured relative to the cursor's `offsetParent` (same coordinate space as the
cursor). If that's unavailable for a note it falls back to the cursor-band box
(coarser, per-step). `notation.geometry` logs the hit/fallback split — if
`graphical` is ~0, per-notehead precision isn't working and the light-up is
running on the per-step fallback (keyboard stays note-precise regardless).

## Key files

Piano Hero is a separate MusicXML consumer under
`frontend/src/modules/Piano/PianoHeroGame/`. Its score picker reuses the
configured `sheetmusic.collections` tabs without repeating the route-level
title. The selected collection is the single game-owned URL segment after
`/piano/games/hero`; changing tabs replaces that segment rather than appending
another game id. During play, completed targets burst and vanish; expired targets pulse
bright red before fading so success and failure cannot be confused at a
glance. Reduced-motion clients keep the same semantic distinction with a
short dissolve and a persistent red miss state. An audio-clock metronome is on
by default during Hero play and can be toggled in the HUD; its beat grid is
phase-aligned to the score lead-in and uses the MusicXML time signature to
accent each measure's downbeat. A household may default it off with
`games.hero.metronomeDefault: false`. The HUD BPM opens the shared Producer
`TempoSheet` between runs; choosing a BPM rescales Hero target onsets and note
durations while preserving the fixed lead-in. Tempo is intentionally locked
during an active run so the judge and falling highway cannot jump timelines.

| File | Role |
|------|------|
| `SheetMusic.jsx` | routing (grid ↔ viewer), MusicXML fetch + load timing |
| `Piano/performance/assessmentSession.js` | Public canonical expectation, immutable attempt lifecycle, runtime, criteria, verdict, part, and span API |
| `Piano/performance/assessmentAttempt.js` | Pure cursor/timed/held implementation used by Learn and Polish |
| `Piano/performance/assessmentRuntime.js` | MIDI/clock external-store binding; never renders or persists |
| `Piano/performance/attemptEvidence.js` | Shared evidence builder, attempt client, and persistence telemetry projection used by Learn, Exercises, and Gaming |
| [performance-assessment.md](./performance-assessment.md) | Overview of the shared performance service (grading, matching, spans) |
| `ScoreGrid.jsx` / `scoreGroups.js` | score browser grid + `sheetmusic.collections` → tab strip |
| `scoreTitle.js` | filename → title fallback shared by the grid and the player |
| `ScorePlayer.jsx` | orchestrator: modes, the Learn state matrix, transport, overlays, telemetry wiring |
| `ScoreTransportBar.jsx` | pinned bottom bar (presentational, three-zone grid) |
| `ModeSheet.jsx` | header mode crumb's Listen/Learn/Polish/Perform picker |
| `HandsControl.jsx` | icon-only left/right-hand toggle, one semantic in every mode (grand-staff scores) |
| `StaffDimLayer.jsx` | fades deselected staves by classing the engraving's own per-staff group |
| `learnRange.js` | pure auto-range heuristic for the Learn landing (frontier → section → density → fallback) |
| `passageRail.js` | pure rules for the passage path and board: letters, tokens (folded joins, the one socket), the target and next, the caption, the level ladder (`levelLadder`), `pathLayout`, board cards, the gem offer |
| `PassagePath.jsx` / `PassageBoard.jsx` / `PassagePath.scss` | the path under the score and the drill, and the board that slides over it |
| `PassageCoin.jsx` / `PassageCoin.scss` | a passage's mark: tomato, flower, bronze/silver/gold coin; `LetterCoin` (the path's lettered coins and discs); the turn animation |
| `passageChime.js` | the chime for a passage or a whole piece turning Silver or Gold, played by the drill's ceremony |
| `usePieceGemOffer.js` | asks the Gem Board whether a piece gem is on offer |
| `server/application/PianoPieceLog.mjs` | dated whole-piece Silver and Gold, and the Polish gem and diamond, read by the `piano-piece`, `piano-polish-gem` and `piano-polish-diamond` milestones |
| `server/application/PianoPolishReward.mjs` | judges a reported Polish run for the piece gem and diamond and notes them in the piece log |
| `usePracticeRecord.js` / `practiceKey.js` | per-user practice-history hook + score-key/hands-bucket helpers |
| `assessmentProjections.js` | Sheet-only Polish tally and worst-range display projections |
| `LearnInkLayer.jsx` | wrong-note wet ink drawn at the played pitch, on the score |
| `LiveInputLayer.jsx` | the notes being held right now, drawn in the cursor column |
| `inputKind.js` | whether a held pitch reads as a match, a ghost, or nothing |
| `measureAtPoint.js` | armed-tap → nearest-measure hit-testing |
| `polishTiers.js` | pure tempo-tier math: bucket, run score, overclocked extra credit |
| `RangeHandleLayer.jsx` | draggable in/out range handles on the score (tap-to-arm or drag) |
| `../../transport/LoopGroup.jsx` | shared mark-in/mark-out/toggle/clear loop cluster (also used by the video chrome) |
| `../../transport/ToggleSwitch.jsx` | shared switch primitive (View sheet's keyboard row) |
| `ViewSheet.jsx` | size/keyboard-visibility sheet (controls only, no metadata) |
| `systemPaging.js` / `useSystemPaging.js` / `ScorePager.jsx` | the score as pages of whole systems: the cuts, the page that follows the cursor, and the turner |
| `../../transport/` | shared transport primitives: the button, sheet shell, direct-pick step ladder, and the Key/Tempo/Volume sheets themselves |
| `../../icons/Icon.jsx` | shared inline-SVG icon set for all chrome buttons |
| `nearestEvent.js` | tap→note mapping used for cursor seek |
| `scoreSettings.js` | per-score localStorage persistence |
| `NoteHighlightLayer.jsx` / `MeasureGradeLayer.jsx` | per-notehead chips / per-measure R/Y/G washes |
| `FocusRangeLayer.jsx` | loop range's per-system tint band |
| `countIn.js` / `useCountIn.js` | count-in beats before a run |
| `CountUpOverlay.jsx` | Learn passage count-in band: pips 1..N, "next click: play" on the last click, armed form |
| `clickScheduler.js` | look-ahead scheduling for the metronome click; anchored grid (`anchorEpochMs`/`leadMs`) + `epochToContextMap` |
| `clickLead.js` | `resolveClickLead` (config › browser › none) and the `piano.click.anchored` log helper |
| `RunSummary.jsx` | Polish end-of-run summary, extended with run score/tier + tier-best strip |
| `activeParts.js` / `focusRange.js` | staff-responsibility model / practice-range math, including the next step the active hands actually play |
| `useLearnAssessmentProjection.js` | Binds Learn MIDI to the canonical runtime and projects classified events into range-aware cursor movement; owns no matcher state |
| `useScoreEvaluator.js` | Polish timed-attempt lifecycle and canonical measure-span closure |
| `assessmentProjections.js` | Sheet-only Polish tally and worst-range projections |
| `useMetronomeClick.js` / `click.js` | click scheduler hook (optional `anchorMs`/`leadMs`) / WebAudio blip |
| `pedalEdge.js` | Perform pedal rising-edge |
| `sheetMusicConfig.js` | `sheetmusic:` config resolver (modes, pedals, scoring, hand preference) |
| `useScoreTransport.js` | rAF playback engine (+ `onFire` jitter) |
| `useScoreTelemetry.js` / `scoreTelemetry.js` | logs-only telemetry + session log / math |
| `playParts.js` | Listen's active-hands performance timeline |
| `../../MusicNotation/parseMusicXml.js` | parser + `extractSections` (rehearsal marks) |
| `../../MusicNotation/model/spellMidi.js` | key-aware MIDI → notated-pitch spelling, used by the wet-ink layer |
| `../../MusicNotation/renderers/osmdRender.js` | OSMD adapter: engrave, sliced extract, per-staff geometry, transpose, measure model |
| `../../MusicNotation/renderers/MusicXmlRenderer.jsx` | React wrapper: paint-first + progress + transpose |

Design/history: `ops:docs/superpowers/plans/2026-07-03-sheet-music-overhaul.md` (infra),
`ops:docs/superpowers/specs/2026-07-03-sheet-music-modes-design.md` + `-modes.md` (four modes,
original design), `ops:docs/superpowers/specs/2026-07-29-sheetmusic-wave3-design.md`
(wave-3: hands model, Learn state matrix, practice history, wet ink, loop
handles, Polish tiers, Perform cleanup).

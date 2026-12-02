# Piano home progress strip

The kiosk home screen keeps its two-row tile menu. Above it, in the space the old
activity strip used, a progress strip shows **up to two cards per child**: the piece they are learning and
their video course.

## Cards

The strip is for the child choosing what to play: each card says what is next and
resumes it in one tap. Each child gets one panel, headed by their avatar (32px) and
name, over **one card** (`stripGroups`); children are ordered by their latest activity.
A child has a piece when one is theirs by the rule in [Which piece](#which-piece), and
a course when they have one.

A child with both switches between them with a **sideways swipe on the card**: left
shows the next card, right the one before, wrapping like a carousel (`swipeTarget`;
works for any number of cards, two today). The swipe uses pointer events
(`useCardSwipe.js`): a drag counts once it is mostly sideways (horizontal travel over
1.5 times the vertical) and past 12px; while it drags the card follows the finger at
half its travel, at most 32px (`--piano-desk-drag` on the `.piano-desk__deck` wrapper,
`touch-action: pan-y` so vertical moves still scroll), and springs back on release. A
release 40px or more sideways switches the card, which slides in from that side
(`data-enter`). A swipe, or a sideways drag of 20px or more, swallows the click the
browser may send after it, so a swipe never also opens the card; the next pointerdown
disarms that (the Android WebView sends no click after a drag), so a tap straight after
a swipe opens. Vertical gestures and wobbles under 12px are ignored, so a jittery tap
still opens. Only the first finger counts: a second pointer, or a new one during a
gesture, is ignored, and the deck losing its pointer capture ends the drag like a cancel
(the card losing touch's implicit capture to the deck does not). The follow
offset is written straight to the CSS variable, so a drag does not re-render the card. A swipe logs `piano.desk.swipe` (debug,
`{ userId, from, to }`). With `prefers-reduced-motion` the card neither follows nor
slides; it swaps in place. Closed (curfew, a pending lesson) there is no swiping.

The header keeps two tabs at its right as indicators: ♪ **Sheet music** (the piece) and
▶ **Video lesson** (the course), 32px round buttons with an 18px icon (their hit area
reaches a few px past the circle), labelled with the child's name (`Ada: Video lesson`), with `aria-pressed`. They are
light: no ring, the shown one a soft accent tint. Tapping one still swaps the card and
never opens anything (logs `piano.desk.tab`, debug, `{ userId, kind }`). The card shown
is the most recent of the two (piece `practicedAt`, course `lastPlayedAt`; a tie keeps
the piece) until the child swipes or taps (`shownCard`). The choice is kept per child
while the strip is mounted (component state, no storage). A child with only one of the
two has no tabs and no swipe. One card per child keeps the row to four wide cards for
today's four children (two preschoolers only have a course) rather than six narrow ones
(owner, 2026-11-19).

Both kinds put the poster the card's **full height** on the left, in a 2:3 frame (88x132,
or about 103x154 on a tall card), with a small play disc in its corner; the right column
(176px wide at four children) holds the rest, with the progress pinned to its bottom
(owner, 2026-11-20). The poster is the picture cropped to fit only when its own shape
differs. With no picture, or one that fails to load, a tinted stand-in shows a ♪ and
the title. Titles wrap to two lines, then end in an ellipsis.
Pictures are asked for at about 1.5 times their drawn size for the tablet's screen
(`?w=180&h=270` for posters, `?w=192&h=108` for episode stills), and cannot be dragged
or long-pressed out of the card.

- **Piece:** top to bottom beside the score's `cover` (the same-name picture beside the
  score: a raster scan, else a generated `.svg` poster, see
  [Posters](sheet-music-player.md#posters)): the badge, the printed title, the next step (the next passage's bars, `Bars
  6–9`, or **Whole piece** once Polish is open, `piecePolishing`), then what to do
  in them: the coach's next skill, `piece.next.label` ("Settle into a beat"; `nextSkill`),
  left out when the desk gives none and while polishing. With the overnight Gold hold on
  (`sheetmusic.learn.certification.goldHoldOvernight: true`, off by default), on the day the piece got Silver the coach
  recommends no Gold step (`piece.next` is null) and the desk sends `piece.goldOpensOn`; the line then
  reads **Gold opens tomorrow**, the same words as the Learn rail. The badge is **Bronze next** while
  any passage lacks Bronze, **Join next** once every passage has it, **Gold next** once the
  piece is played through (`pieceSilver`), then the Polish goal once Polish is open
  (`polishReady`: every passage and every join below the top is Gold): **Polish next** (gold),
  **Diamond next** only for a piece that already holds an old gem, and **Diamond** once the
  diamond is earned (`cardBadge`). Pinned at the bottom of the column: the passage map in score
  order (a tomato, a flower, a bronze coin or a gold coin; the next passage ringed, the ring
  drawn inside its cell with the coin a little smaller, so no card edge cuts it) with
  the Bronze count (and the Gold count once there is one, `PieceCount`). The coins'
  arrangement (`coinLayout`): one row with the count stacked beside it (at least 40px),
  filling the 128px left, up to 36px (1–5 passages: 2–3 get 36px, 4 get 30px); one row
  under the count line across the whole 176px column, up to 24px (6–8 passages); two
  rows under the count, up to 22px (9–24 passages); or three rows, up to 14px (25 and
  more). Among one-row arrangements the biggest coin wins; more rows win only when their
  coin is at least 3px bigger, since they make every card tall. A coin is never bigger
  than a piece with one passage fewer gets, so a longer piece never gets bigger coins
  (nine passages on two rows keep eight's 20px). Three rows keep coins at 12px or more up
  to 36 passages; a longer piece shrinks them further rather than hiding passages behind
  a "+N" (no piece in the library comes close, and every passage stays visible and
  counted). A narrower card shrinks the coins further.
  A tomato nobody has started sits back at
  30% opacity; a started tomato and the one up next are full colour (`passageFaded`).
  A piece holding its Polish gem ends the coin row with
  a coin-sized gem (`#f2c94c`); once the diamond is earned, the diamond (`#cfe8f7`)
  takes its place (`polishStone` in `modes/SheetMusic/polishAwards.js`). The stone
  takes one more column of the row, so the coins size for it (`coinSize(count, 1)`)
  and the card never grows; on a two-row map it stands centred beside both rows. The
  card's accessible name adds ", Polish gem" or ", Polish diamond" (`pieceLabel`).
  Tapping opens that child's next passage in Learn; an all-Gold piece opens in Polish
  instead (`?mode=polish`: the mode is chosen, nothing starts), with no passage ringed
  (log `piano.desk.open-polish`).
- **Course:** the child's enrolled course leads (School's `piano-course` assignment: the
  first unfinished course in its sequence, marked `enrolled`); otherwise the unfinished
  course furthest along. The poster is the course art. At the top of the column is the
  next episode's own still (`course.next.thumbnail`, 16:9, 96px wide), so the child knows
  the lesson by its picture; with none, or one that fails to load, a tinted frame with a
  play icon. Beside it, "LESSON" over the number: the number printed in a "Lesson 51 |"
  prefix, else the lesson's `position`, else lessons done plus one (`lessonNumber`). Under
  them the lesson's title without that prefix (`lessonTitle`), and at the bottom a thin
  bar with the percent of lessons done. There is no badge: the still says which lesson
  is next. Tapping plays that lesson.

### Due reviews

A passage whose freshness review is due ([sheet-music-player.md](sheet-music-player.md#freshness-a-due-units-coin-is-drawn-dull))
draws its coin **dull** on the passage map, the same dulled metal as the Learn rail (`passage.due` from the desk,
`PassageCoin` `dull`; no filter or opacity). The office piece picker's coins do the same.

A child's due reviews are one line across their pieces (`players[].reviews`): each piece's queue oldest due day first,
the pieces in order of their oldest due day, taken one from each in turn (round robin, `reviewLine` in
`GetPianoDesk.mjs`), at most the household day's **two in total**, less the reviews already played today in any piece.
Only the pieces the child's strip may show feed it: a piece inside another learner's track (`sheetmusic.learners.<id>.collection`)
is theirs and never reaches this child's line, the same rule as the card (`shownTo`).

When the first one is in a piece other than the card's, it is a **Quick check card of its own** (`players[].reviewPiece`,
the piece with its `review`; `kind: 'review'` in `deskModel.js`), **beside** the child's piece card, which is unchanged (an
assigned **Start here** piece included). It leads the child's cards with the latest card's time, so it is the one shown
until the child picks another; the piece card is one tab (a tick icon heads the Quick check's tab) or one swipe away. It
draws like a piece card: badge **Quick check**, the review's own bars (from `review.start`/`end`, so a join's span is named
even though the desk's passages are passages only), the review's step words (`Play it on your own`), named
`<name>: Quick check: <title>` for a screen reader. A tap opens that piece on the **reviewed unit itself**
(`review.passageId`, a join included; Learn opens a unit with a due review on its review), logged `piano.desk.open-review`
(info, `{ userId, scoreId, passageId }`). The map rings the reviewed passage, or for a join the passage it starts on.

When the first review is in the card's own piece the piece card carries it: its `next` is the review, marked
`next.review: true`, so the badge says **Quick check**, the bars are the review's, and a tap opens that unit. Once the
review is played or skipped the line moves on, and with none left the Quick check card goes.

The desk counts the day's reviews from the practice records it already reads for the cards (no extra reads). The
kiosk's own count, and its offline limit, are in [sheet-music-player.md](sheet-music-player.md#review-due-units-first-at-most-two-a-day).

Tapping a card also makes that child the current player (owner-requested 2026-07-28).
Choosing a player otherwise stays in the "Who's playing" modal. A child with neither
a piece nor a course has no card.

## Which piece

A child's piece card is, in order (`GetPianoDesk#card`, `application/deskAssignment.mjs`):

1. **Their assigned piece**, `sheetmusic.learners.<id>.piece` in piano.yml (a library
   score id), with its progress, however recently anything else was played. The
   household sets it per child; it stays until the config changes.
2. Else **their newest piece in their own track**, `sheetmusic.learners.<id>.collection`
   (the folder the score grid opens on for them); with nothing started there yet, the
   track's first score (by file name, so zero-padded names teach in order).
3. Else their **newest piece in progress** (at least one step earned; pieces only opened
   or tried do not count), leaving out any piece inside **another learner's track**.

An assigned piece, or a track's first score, that the child has not practised yet comes
**fresh**: `fresh: true`, no passages, `total: 0`, `practicedAt: null`. Its card reads
**Start here** with no coins or count, and a tap opens the score. An assigned piece not in
the library is ignored (`piano.desk.assigned-piece-missing`, warn) and the rule goes on.

`sheetmusic.learners` entries are **one learner's each** and never apply to anyone else.
A key that is not on the piano roster, including a catch-all (`*`, `all`, `default`,
`everyone`), is refused and logged once per process (`piano.desk.learner-refused`, warn,
`{ key, reason }`); so is a `piece` that is not a `files:` library id. No config can put
one piece or one track on every child's card.

Why: on 2026-11-24 a toddler was given the First Notes track, the older children tried
its first scores, and the newest-piece rule then showed Middle C on every child's card,
reading as if all of them had been enrolled. The track rule (3) and per-child
assignments (1) are what stop that. Pinned by `GetPianoDesk.test.mjs` ("Desk
assignments") and `deskAssignment.test.mjs`.

```yaml
sheetmusic:
  learners:
    <child id>:
      piece: files:docs/sheet-music/christmas/<score>.mxl   # their card
    <youngest id>:
      collection: files:docs/sheet-music/first-notes          # their track
```

## Data

`GET /api/v1/piano/activity/desk/:userId` is the same projection for one player, every piece with
real progress instead of the newest one, newest first (`{ userId, name, pieces }`; 404 off the roster;
a score two records name is offered once, the newer). The strip's card leads the list (a fresh one
included), the rest follow newest first. The office screen's Sheet Music piece picker
reads it (`sheet-music-player.md`, Office screen); its first piece is always the strip's card.

`GET /api/v1/piano/activity/desk` returns each roster child's card piece ([Which piece](#which-piece)), with its `cover` when the library has one, and
`reviews` and `reviewPiece` ([Due reviews](#due-reviews); each passage carries `due`), and
`polish: { gem, diamond }`: the piece's Polish awards, read from the piece log
(`polish-gem` / `polish-diamond` entries; an unreadable log answers both false and
logs `piano.desk.polish_unreadable`). Each piece is
projected through `shared/music/learnCoach.mjs`, so the strip and Learn agree. Its
passages are the segments the kiosk teaches: a household
`sheetmusic.learn.pieces[scoreId].segments` override first (as in the kiosk, no sha
check; one that does not validate logs `piano.sheetmusic.override-invalid` and falls
through to the saved passages), then the score's admin-approved Learn segments (the
per-score Learn file, matched on the content sha the child practised, so a file cut
against different XML is ignored); otherwise the passages saved in the record's
`learnCoach.summary`. Progress is keyed by bar range, so after an admin re-cuts a
piece the strip shows it straight away: unchanged ranges keep their Silver and
Gold, changed ones start over, without waiting for the child's next take. An
A segment's hands are the `parts` the admin set on it; else those of the saved
passage on the same range; else the hands every saved passage agrees on (a
one-hand piece stays one-hand); else both. An unreadable Learn file, or one whose
segments do not validate, falls back to the saved passages and logs
`piano.sheetmusic.learn-read-failed` or `piano.sheetmusic.learn-invalid` (warn,
once per score per process). The Polish reward reads the same projection
(`application/coachRecordProjection.mjs`). Courses
come from `GET /api/v1/piano/activity/recent`; each course's `next` is its first
unwatched lesson (`id`, `title`, `thumbnail`, and `position`, its 1-based place among
the graded lessons, reference units left out). The desk list is rechecked every time the
home screen opens.

A passage link is `{basePath}/sheetmusic/view/{scoreId}?learnPassage={id}`; the
`learnPassage` parameter opens the score in Learn.

## Layout and locks

The strip keeps one fixed height whether or not it has cards, so the tiles never move.
Nothing on the home screen changes height after load: the strip sits 16px under the
header in every state and draws only once both its lists have arrived; the tile wall (or
the owed lesson) is centred in the rest; the pending and curfew captions float; and the
connection banner floats at the foot of the screen, over the on-screen keyboard.
It is 208px tall: the 32px header, a 6px gap and a card. A card is 150px: 2px of
border, 16px of padding and 132px of content (the poster, and the right column: badge,
two title lines, bars, skill, and one row of coins with the count beside it). When any child's piece
needs two or three coin rows, every card grows to 170px together (`data-tall`; the
posters grow with it at 2:3) so the row stays even. A piece behind a child's other card
counts too, so switching a card never changes the row's height. `PianoHomeDesk.layout.test.jsx` renders the strip in Chromium at
1280x800 (two and four children, short and long titles (two-line piece titles with a skill line at 150px), 2, 3, 4, 7 and 20 passages, a missing
episode still, a 10/10 count, closed), checks that nothing spills out of a card, swipes a
card with a real mouse and with real touch (CDP touch events: a tap straight after a
swipe opens, a vertical pan is ignored), and saves screenshots (to `DESK_SHOTS`, else the OS temp folder). The children's
panels share the row (`flex: 1 1 0`, at most 300px each, 16px apart): four children in
the 1216px row get about 292px each. A crowded row shrinks its cards rather than
scrolling or cutting one off.
Curfew applies only on the piano's own tablet (the client whose kiosk device id matches
`screensaver.deviceId`); an ordinary browser stays usable. Curfew and a pending lesson
check disable every card and tab. Under curfew an owed lesson is shown alone, without the
strip or the Sheet Music column (see [README.md](./README.md), Curfew). An owed video lesson replaces the tiles, but not the strip, with that lesson and a 224px column beside it: the child's latest piece (`LatestPieceCard`: poster, play disc, Silver count, title; one tap opens it at its next passage) over the Sheet Music tile (browse every score): sheet music is the one mode an owed lesson leaves open (owner, 2026-11-19), through that tile or a piece card on the strip. A PianoChallenge still takes the whole screen. The lesson is one card that is one button: the course poster on the left, then the lesson title over the lesson's still, which fills its area (cropping slightly rather than leaving a band), with a small play disc on it. There is no separate Start button, and no description, course or unit line.

Logs: `piano.desk.view` (the cards shown), `piano.desk.tab`, `piano.desk.swipe`, `piano.desk.open-passage`, `piano.desk.open-polish`, `piano.desk.open-review`, `piano.desk.open-course`, server
`piano.desk.record_skipped`, `piano.desk.player_skipped`, `piano.sheetmusic.learn-read-failed`, `piano.sheetmusic.learn-invalid`.

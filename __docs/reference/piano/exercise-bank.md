# Exercise Bank

The canonical repository of performable items, at `data/content/music/`. It is
the producer counterpart to the
[performance service](performance-assessment.md), which judges a performance and
authors nothing.

The frontend adapter boundary is
`PianoKiosk/modes/Exercises/assessment.js::prepareExerciseAssessment`. It
converts authored values to quarter offsets once and selects the matcher:
`cued` is timed, untimed `ordering: any` is held, and untimed strict material is
cursor-based. Unknown note values are rejected in cued mode rather than being
silently replaced with synthetic spacing. Adaptive rhythm challenges default
to cued mode and carry an exact generated requirement and starting BPM.

Prepared game challenges expose three authoritative structures:

```yaml
prompt:
  expected_events: [...]       # canonical authored onset events
assessment:
  mode: cued
  tempo_bpm: 72
  lead_in_ms: 2000
requirement:
  rubric:
    id: exercise-pass-v2
    version: '2'
    criteria: { completeness: 1, cleanliness: 1, placement: 0.8 }
  gates: { pace: { target_bpm: 72 } }
```

The prompt may still contain deprecated flat projections for older clients,
but current Exercises, Battle Stadium, and the verification CLI consume
`expected_events`, `assessment`, and `requirement`. Authored durations and onset
offsets are never replaced with synthetic one-beat spacing.

Taxonomy and rationale: exercise taxonomy design (ops:docs/superpowers/specs/2026-08-11-exercise-taxonomy-design.md).

## Two rules

**Only seeds are stored.** A file is a seed; what a player performs is an
*instance*, computed from the seed and never written to disk. One triad seed
yields 288 instances. Five simple-family seeds yield over 1,600. Materialising
those as files would be the same content pasted hundreds of times, and every
correction would have to be pasted again.

**Folders are taxonomy: what a thing is.** The tree is for a person browsing on
disk, so it is organised the way a musician would organise it — notes,
intervals, chords, arpeggios, scales, runs, drills, progressions. Categories nest
to any depth, so a method book is a category under the family it belongs to
(`drills/hanon`) rather than a peer of every musical form.

Provenance does not disappear; it lives in the file, where it always did
(`provenance.source`, `provenance.inspired_by`, `provenance.tradition`). The cost
of this choice is worth stating: `form` is *derived*, so if a recomputation ever
disagrees with the folder, the folder is the stale thing and the file has to
move. That is a real maintenance edge, accepted because browsing by what
something is beats browsing by where it came from.

The categories are exclusive by how many notes sound at once — one (`notes`), two
(`intervals`), three or more (`chords`) — and then by what the material is.
Triads and sevenths are two *seeds* inside `chords/`, not two categories: they
differ only in their quality list, which is an axis. They stay separate seeds
because their inversion axes differ, since rotating a three-note chord three
times returns root position an octave up rather than a third inversion.

```
data/content/music/
  index.yml                     # manifest, with seed and instance totals
  notes/single.yml              #  1 seed  ->   72   one note
  intervals/all.yml             #  1 seed  ->  288   two notes
  chords/                       #  2 seeds ->  768   three or more
    triads.yml                  #              288
    sevenths.yml                #              480
  arpeggios/all.yml             #  1 seed  ->  288   chord tones in sequence
  scales/modes.yml              #  1 seed  ->  720   10 modes, incl. pentatonic and blues
  runs/                         # 12 seeds ->  144   blues, jazz and rock vocabulary
  drills/
    hanon/001.yml … 030.yml     # 30 seeds ->  360   the method book, CC0
    five-finger/                #  7 seeds ->   84   first patterns, one hand
  progressions/                 #  3 seeds ->   36   I-V-vi-IV, three voicings
```

58 seeds declare 2,760 axis combinations; 2,757 currently materialize inside
the 88-key MIDI range. The assessment compatibility sweep prepares 7,143
supported-mode runs across those performable instances.

The bank lives in the Dropbox-synced data directory, not in the git repository
(`data/` is gitignored). This document is the tracked artefact; the content it
describes is synced content.

## Anatomy of a seed

```yaml
schema_version: 1
id: hanon/001                # stable; `collection/id`, matches the path
title: Hanon Exercise No. 1

key: C
meter: 2/4
staff: grand                 # treble | bass | grand
tempo: { unit: quarter, start_bpm: 60, target_bpm: 108 }

events: [...]                # the note material — see below
supports: [free, metronome, cued]
ordering: strict             # strict | any

expansion: { axes: {...} }   # how one seed becomes many — see below

provenance:
  tradition: pedagogy
  collection: hanon
  source: { file: hanon-condensed-exercises-1-to-30.mxl, license: CC0-1.0 }
tags: [five-finger, weak-fingers]

derived: {...}               # machine-owned — see below
```

### `events` — one shape for everything

An event is **one onset** holding a set of notes. That single shape covers a
lone note, a struck triad, a two-handed chord, and a long sequence, so nothing
downstream has to branch on what kind of item it is.

```yaml
events:
  - value: 16th              # note value; omit for untimed material
    notes:
      - { midi: 48, hand: left,  finger: 5 }
      - { midi: 72, hand: right, finger: 1 }
```

`hand` and `finger` are optional. A single held chord is one event with several
notes; a scale is many events of one note each. This is a superset of the
per-hand arrays in the current Hanon lesson files, so conversion is mechanical.

### `staff` — how it is read

`treble`, `bass`, or `grand`. Distinct from `hand`: a left hand can read treble,
and reading an unfamiliar clef is a real difficulty that shows up as pitch
errors. Single-hand material can therefore be expanded across both clefs and be
genuinely two different exercises.

Staff is **notational only and never moves a pitch**. The same notes read in
another clef are the same notes. Moving register is what the `octave` axis is
for, and keeping them separate stops a note's pitch depending on the clef it
happens to be written in.

### `expansion.axes` — the cross product

Each axis is an enumerable list. An instance is one point in the product of all
axes. Axes are transformations, not labels, and each has defined semantics:

| Axis | Values | Transformation |
|---|---|---|
| `root` | pitch classes, or `all` | transpose every pitch by (target − prototype root) |
| `quality` | chord or interval qualities | rebuild the event from the named quality |
| `inversion` | `root`, `1st`, `2nd`, `3rd` | rotate the chord, lowest note up an octave, n times |
| `octave` | integers | shift every pitch by 12n |
| `staff` | `treble`, `bass` | re-notate only — the pitches do not move |
| `direction` | `up`, `down`, `up-then-down` | order melodic material |
| `span_octaves` | integers | repeat across n octaves; a join note shared by two blocks is struck once |
| `mode` | mode names | respell against the named mode |

```yaml
# chords/triads.yml — 288 instances from this one file
expansion:
  axes:
    root:      { values: all }                       # 12
    quality:   { values: [major, minor, diminished, augmented] }
    inversion: { values: [root, 1st, 2nd] }
    staff:     { values: [treble, bass] }
```

Declare only the axes that vary. A named repertoire passage declares none and
yields exactly itself.

### Instance identity

Instances need stable ids so attempts and progress can reference them. The id is
deterministic from the seed id and the axis values, in the order the axes are
declared:

```
chords/triads@root=D,quality=minor,inversion=1st,staff=bass
hanon/001@root=C,direction=up-then-down
```

Nothing generates a random id, so the same instance is the same string forever
and history stays attributable across regenerations.

### `derived` — machine-owned

Everything computed lives under one key, so regeneration replaces that subtree
wholesale and can never clobber authored intent.

```yaml
derived:
  shape: { events: 16, notes: 16, max_simultaneity: 2, hands: both,
           span_semitones: 9, position_shifts: 0, accidentals: 0 }
  form: figure                        # derived and checkable
  level: { free: 1, metronome: 2, cued: 3 }
  instances: 24                       # size of the cross product
```

`level` is per mode, because level is `(asset × mode)`. It is a prior that
observed outcomes correct. An authored `level` at the top of the file overrides
the derived one where the formula is wrong.

Note that level for an *instance* differs from the seed: F-sharp major in second
inversion is not C major in root position. Instance level derives from the
instance's own shape.

## The simple families

The families that motivated seeding, and what one file each yields:

| Seed | Axes | Instances |
|---|---|---|
| `notes/single.yml` | pitch (36) × staff (2) | 72 |
| `intervals/all.yml` | root (12) × quality (12) × staff (2) | 288 |
| `chords/triads.yml` | root (12) × quality (4) × inversion (3) × staff (2) | 288 |
| `chords/sevenths.yml` | root (12) × quality (5) × inversion (4) × staff (2) | 480 |
| `arpeggios/all.yml` | root (12) × quality (4) × direction (3) × staff (2) | 288 |
| `scales/modes.yml` | root (12) × mode (10) × direction (3) × octaves (2) | 720 |

For these, `ordering` is `any` on chord material — the notes are struck
together, so order is not a claim the assessment can make — and `strict` on
scales and drills.

## Provenance for course-derived material

Some seeds take their *curriculum* from a commercial course while their note
content is common-practice theory. A five-finger pattern and a I-V-vi-IV
progression are facts about music, not authored expression; the lesson sequence
that arranges them is somebody's work and is credited as such.

```yaml
provenance:
  tradition: pedagogy
  collection: progressions
  inspired_by: { course: 'My Music Workshop', note: 'lesson sequence; note content is common-practice theory' }
  source: { file: null, license: null }
```

`inspired_by` credits without claiming, and `source.license: null` states plainly
that no licence is held — better than asserting one that is not ours.

## Collection index

Each collection carries an `index.yml` for metadata that belongs to the set
rather than to any one item.

```yaml
title: Hanon — The Virtuoso Pianist
subtitle: Finger-technique drills (exercises 1–30)
ordered: true              # sequence within the book is meaningful
provenance:
  tradition: pedagogy
  source: { file: hanon-condensed-exercises-1-to-30.mxl, license: CC0-1.0 }
```

`ordered: true` means the collection's own sequence is a real claim (Hanon 1–30
is a course). Ordering within a book and difficulty across the bank are
different things, and both are kept.

## Learning programs and the Exercises workspace

The bank is content; a learning program is policy over stable bank-instance
ids. `shared/music/learningPrograms.mjs` currently projects the authored Hanon
collection into a 30-step program without copying its notes. Each step names the
canonical two-octave, up-and-down C instance and a versioned pass requirement:
complete and clean, at the declared starting tempo, with at least 0.8 placement.
Passing a step unlocks the next; faster clean passes are retained as mastery
milestones rather than extra steps.

`/piano/exercises` is the learner-facing home for both jobs:

- **Continue** resumes the first unfinished teacher-required program, learner
  enrollment, or video-lesson checkpoint.
- **My programs** shows ordered progress and makes the Hanon sequence an
  explicit opt-in instead of hiding it in the catalog.
- **Browse** exposes the complete authored catalog with URL-addressable filters
  for collection, form, level, mode, hands, and the selected learner's progress.
- **Practice** is wait-for-correct and can never open a gate. **Pass challenge**
  uses the requirement's tempo/rubric and writes portable assessment evidence.

A guest may practice, with persistence reported as `skipped-guest`, but may not
start a Pass challenge. The UI asks for a persistent piano profile instead of
silently downgrading challenge intent to practice; that preserves the requested
purpose and prevents identity-free curricular evidence.

`ExerciseRun.jsx` selects the common assessment matcher from the authored
material and run intent: cursor for self-paced strict sequences, held-set for
order-free chords, and timed for paced challenges. All three finish through the
same rubric/gate evaluator in `performance/assessmentSession.js`; only the
notation cursor, feedback text, and practice/challenge navigation remain local
to the Exercises workspace.

Exercise notation uses the original sequence cursor from commit `39cf60b81`:
a rounded yellow overlay behind the current note (30% fill, 50% border).

**The lane is measured and drawn in the SVG ROOT'S USER SPACE.** The rect is
portalled into a group at the root, so its `x`/`y` are user units that the
viewBox scales — and `AbcRenderer`'s `fitContent` rewrites the viewBox to hug
the engraving, so that scale is never 1. `element.getCTM()` is therefore the
WRONG matrix: it maps to the *viewport* and includes the viewBox, inflating
every lane coordinate by that factor. Between 2026-09-07 and 2026-09-18 this
put the single-staff lane entirely off the page (4.1x on a one-hand eighth-note
scale) and both grand-staff lanes onto the wrong stave or past the bottom edge
(2.1x) — a timed run asking a child to follow a cursor that was not on screen.
The correct mapping, which `ScorePassage` already used, composes
`svg.getScreenCTM().inverse()` with the element's own screen matrix: the
viewBox cancels and only the transforms *between* element and root survive.

Geometry this specific cannot be asserted in jsdom, and is not asserted by a
cursor that merely EXISTS and moves rightward — an SVG child reports its
bounding box whether or not it lies inside the viewBox. The browser test must
assert the lane is inside the engraving and encloses the notehead it points at,
on material shaped like the bank's own output (`value: '8th'`, which beams, and
`staff: 'grand'`, which draws two lanes).

**Past is brown, the music is black.** A note already played recedes into the
instrument's banked brown; everything from the cursor forward — *including the
note under the cursor* — carries the page's strongest ink, because the note you
are being asked to play is the note you read. One direction, on every staff the
kiosk draws.

While an attempt is under way at the cursor, correct targets are green and
missed targets are red, and an unexpected pitch pressed there appears as a
semi-transparent ghost at its actual staff position — on the one staff whose
register holds it, never on both staves of a grand staff at once.

**An attempt needs a key played AT the cursor.** A key still held from an
earlier entry is a *sustain*: logged, never drawn, and it arms no verdict. This
is what keeps legato playing — which is how a scale is played — from turning a
correctly-played note into an accusation one entry later. The rule is
`attemptUnderWay` / `classifyHeldPitch` in `MusicNotation/model/heldPitch.js`,
shared by both the sequence staff and the engraved (abc) staff. The engraved
renderer follows the same contract, without blue.

**Note values.** Every generator in `MusicNotation/renderers/abc.js` writes
`L:1/4`, so material the bank declares no `value` for engraves as plain quarter
noteheads — no flag, no beam, no rhythm claimed — identically on the single
staff and the grand staff. Declared eighths and shorter are beamed four to a
group (`abcNoteLine`) rather than carrying a flag each.

### Timed exercise contract

Cued runs use the compiled expectation's tempo map and elapsed musical time for
their visual cursor. A 50 ms display clock runs even in silence; matching,
misses, early notes, and held notes cannot change its position. A scored result
that arrives before the musical duration ends waits for that duration before
the host advances. The metronome continues with this display and follows tempo
changes. Free and metronome practice retain their player-driven cursor.

**The click follows the ask's grid.** The count-in starts from the ASK'S OWN
uniform onset spacing: an eighth-note scale at quarter=60 begins with a
120-pulse-per-minute grid. `countInPlan` may coarsen very fast pulses to a
countable subdivision; `exerciseCountInPlan` caps the resulting lead-in at
four pulses, with `leadInMs = clicks × periodMs`. It does not lower the graded
tempo or pad the lead-in with extra counted bars. An ask with no single spacing
(one note, or a dotted rhythm) keeps the quarter. `askPulseQuarters` is the
spacing rule, and the running metronome carries the selected pulse through
the first graded beat. The ready sentence describes the notes per click when
coarsening changes that relationship. Legacy ScorePlayer callers retain their
existing `countInPlan` behavior.

During the count-in, the staff remains visible in gray, the cursor is hidden,
and played notes reach neither assessment nor visual feedback. Notes held
through the boundary stay excluded until released and pressed again. Whether a
note belongs to the count-in is decided by the note's OWN time: one stamped
before the first beat's hit window opens is a gesture (logged as
`piano.exercise-input-ignored`, reason `countdown`); one inside that window is
the first note even if the count-in is still on screen.

The overlay is bounded to the music stage and pointer-transparent. For a
four-pulse plan it descends **4, 3, 2, 1**, while a bar drains over the complete
lead-in; shorter plans start at their actual pulse count. **PLAY** appears
above notation ink at the first graded beat and leaves on the next beat. The
running display adds a 350 ms stage-edge halo per musical beat, with a stronger
measure downbeat. Bar positions come from the compiled measure map: authored
meter (including its denominator) for bank exercises, and engraved measure
boundaries for score passages. Unknown meter produces no downbeat claim.
Reduced motion disables the countdown pop and substitutes
a static numbered corner marker for the halo; downbeats have a stronger
marker border. These visual states use the existing 50 ms musical clock,
without a second timer, and reserve the score, rep/set progress, and keyboard
areas. Beat visuals stop at the end of the musical timeline.

Learn Lab timed rungs select **Very slow**, **Slow**, **Steady**, **Nearly
there**, or **Full speed** through a modal sheet, at 25%, 40%, 60%, 80%, or
100% of the score tempo map. Bounds filter those choices; Mastery and Test Out
remain locked to Full speed. Timed and metronome Learn rungs also offer **Soft**,
**Medium**, **Loud** (default), and **Max** click levels at gains 0.08, 0.18,
0.36, and 0.60, persisted per browser under `piano.learn.click-level`. A level
change updates scheduled audio gain without shifting its beat grid or
restarting the take. Non-Learn callers retain their existing default gain.

**One judge; the staff paints the record.** Every exercise timed run (cued
exercise or cued score passage, practice or challenge) is judged on the
gap-relative window policy — `windowFraction: 0.4, windowMinMs: 80,
windowMaxMs: 400` in `ExerciseRun`'s `DEFAULT_POLICY`, overridable by a
requirement's `policy` (see performance-assessment.md, "Timed judge and window
policies"). Each onset is observed at its MIDI timestamp from `activeNotes`,
not at render time. `ExerciseRun` projects the attempt with
`timedVerdicts(snapshot)` and hands the map as `verdicts` to
`SvgSequenceStaff`, `ExerciseNotation`, `KeysAsk` (its staff) and
`ScorePassage`. With `verdicts` present a renderer judges nothing and ignores
held keys for colour:

| Recorded state | Drawn as |
|---|---|
| `hit` | green |
| `early` / `late` | amber, with a ◂ / ▸ tick at the notehead |
| `lapsed` / `miss` | grey |
| `wrong` | red ghost at the played pitch beside its event (score passage: the owed note takes `piano-note-wrong`) |
| no entry yet | unplayed black ink |

The map is keyed by expectation event index, which is the index into
`instance.events` (and into the `notes` handed to `SvgSequenceStaff` — an
entry with no pitch draws no column but keeps its index). A stage showing a
window of a deck re-keys it with `windowOfVerdicts`. Without `verdicts` (free,
metronome and held runs) every renderer behaves as described above.

This replaced the staff's own judging, which painted green whenever the held
key matched the clock cursor's note. The cursor sits on a note from its onset
to the next one, so a child up to one beat late saw green while the grader
charged the note to the next beat (2026-09-22: every note ~450 ms late, green
on screen, scored 0).

The cursor lane is lit while the current event's window is open
(`timedWindowOpen`) and dimmed between windows (`is-window-open` /
`is-window-closed`).

A timed run that fails on timing says so: `timedRunSummary` kind `timing` gives
"Every note was right, but 6 of 8 came late — about 0.4 s behind the click."
("ahead of the click" when early, "off the beat" when mixed). A run failing
on notes keeps the missing-notes copy.

`piano.exercise-visual-cursor` records phase, BPM, musical elapsed milliseconds,
countdown remaining, count-in beat, musical beat, expected cursor, displayed
cursor, matcher cursor, held notes, and attempt identity. It emits on cursor,
phase, beat, or held-note changes. `piano.exercise-input-ignored` records
countdown note-on events and their reason; the arming key is recorded on
`piano.exercise-countdown-started`. `piano.exercise-observation` carries the
judge's `driftMs`, `side` (early/late) and `noteIds` for hits, off-beat claims
and lapses, and `piano.exercise-timing-summary` closes every timed run with
`kind`, `late`, `early`, `offbeat`, `medianDriftMs`, the first event's
`windowMs` (as judged, so widened on a slowed score run), the result's
`placement` (3 decimals) and the run's `tempoPercent` (100 unless a slowed
score run). Cursor telemetry describes the presentation
state; browser geometry tests separately verify the visible yellow overlay.

### Run chrome

The run is four rows: **title, stage, rail, keyboard**.

Inside a multi-set drill the **placard is the title** — the set's key and hand
(`A major · both hands`), at the top, and the only standing text on the screen.
`DrillProgress` owns the projection it comes from, so it reports the name up
through `onPlacard` and the run draws it; the rail below the staff is then pills
and nothing else. A run with **no** drill behind it keeps the host's framing
sentence over the exercise's own title, having nothing else to say why it is
there.

Nothing in the chrome names the key: the staff stands its own signature and, on
a drill, the placard already says it.

#### Rep completion hold

A drill shows one rep at a time (`deckWindow`, picked by `floor(cursor / unit)`).
When the last note of a rep was judged, the cursor moved into the next rep in the
same render, so the staff swapped to rep k+1 before rep k's last column was ever
painted done. The child got no sign that the note was right.

`useRepCompletionHold` holds the **display only**. When the cursor steps from a
rep's last note into the next rep, the finished rep stays on screen for
`REP_HOLD_MS` (600 ms) with every note done and nothing current, and `KeysAsk`
shows it `completed`. The judge is untouched: a note played during the beat
counts toward the next rep, and that progress ends the hold at once, so a correct
note never vanishes unseen. There is no rep hold at the end of the run; the
existing `RESOLVE_HOLD_MS` owns that. Timed runs, single-note units and stages
other than keys never hold.

During the resolve hold the confirmed notes swell once (`scale(1.18)`, then
settle). The swell moves a **whole note**: on the sequence staff it targets the
column group (`.action-staff__note-group[data-stem-state='hit']` — head, stem,
ledgers, accidental), never the notehead ellipse, which owns its own
`rotate(-12, cx, cy)`; a CSS transform on the head replaces that attribute and
swung green heads off their stems. On the ABC stage the class sits on
`g.abcjs-note` (head + stem); a beamed note (`exercise-note-beamed`) keeps its
colour but does not swell, because its beam is a separate element. Pinned by
`ExerciseNotation.swell.test.jsx`.

Logs: `piano.exercise-rep-completed {repIndex, unit, holdMs}` and
`piano.exercise-rep-hold-released {repIndex, endedBy: timer | next-input | reset}`.

Exercise runs have no touch controls. Hold the physical keyboard's lowest and
highest keys together for two seconds to exit. After a failure, release all
keys and press any key to retry. A lone outer key waits 300 ms so adding its
partner can select exit instead of accidentally retrying.

Learner enrollments and pending video checkpoints live under
`users/<id>/apps/piano/learning.yml`. Teacher assignments live under the
household piano app with an append-only assignment history and use the School
teacher gate (a grown-up listed in `teachers:`). Progress itself is not duplicated there: it is projected from
the attempt ledger, so a qualifying performance in Exercises or a game counts
against the same requirement.

### Video exit checkpoints

An episode in the Plex curriculum index may declare `piano.checkpoint` using the
same requirement shape as a program step:

```yaml
checkpoint:
  exercise_id: drills/hanon/001@root=C,direction=up-then-down,span_octaves=2
  mode: cued
  rubric:
    id: lesson-exit-v1
    version: '1'
    criteria: { completeness: 1, cleanliness: 1, placement: 0.8 }
  gates: { pace: { target_bpm: 60 } }
  required_passes: 1
```

The lesson counts as complete only after it is watched and that requirement has
qualifying evidence. At natural video end the kiosk opens the exact exercise as
a Pass challenge, remembers it on the learner's Exercises dashboard, and
returns to the next lesson (or course) after a pass. Sequential course gates use
the combined watched-plus-checkpoint result.

## Serving

Mounted read-only on the piano router (`YamlExerciseBank` reads seeds;
`shared/music/exerciseBank.mjs` expands them). Instances are computed per
request and never stored.

| Route | Returns |
|---|---|
| `GET /api/v1/piano/bank` | collections and totals |
| `GET /api/v1/piano/bank/catalog` | authored seed cards, facets, default instance ids, and valid variant counts |
| `GET /api/v1/piano/bank/search?…` | filtered instances plus facet counts |
| `GET /api/v1/piano/bank/<path>` | a category index, or a seed — categories nest to any depth |
| `GET /api/v1/piano/bank/<seed>/instances` | instance ids; `?expand=true` materializes, `?limit=` caps |
| `GET /api/v1/piano/bank/<seed>/instance?<axes>` | one instance, built from axis values |
| `GET /api/v1/piano/programs` | available learning programs projected over bank ids |
| `GET /api/v1/piano/users/<user>/learning` | per-user programs, next action, catalog progress, and pending checkpoints |
| `PUT/DELETE /api/v1/piano/users/<user>/enrollments/<program>` | learner opt-in/opt-out; required programs cannot be removed |
| `GET/PUT /api/v1/piano/users/<user>/program-assignments` | teacher-controlled ordered requirements |

Listing returns ids by default because a 504-instance seed is cheap to name and
expensive to build. Expansion is opt-in and capped.

An absent bank answers `503`, not an empty `200` — "no content installed" and
"this collection is empty" are different facts and a surface should not have to
guess which it received.

```
GET /api/v1/piano/bank/chords/triads/instance?root=D&quality=minor&inversion=1st&staff=bass
{ "id": "chords/triads@root=D,quality=minor,inversion=1st,staff=bass",
  "events": [{ "notes": [{ "midi": 65 }, { "midi": 69 }, { "midi": 74 }] }],
  "staff": "bass", "ordering": "any", "supports": ["free", "cued"] }
```

## What this does not do

- **No rendering.** Notation is a surface concern; the bank ships pitches,
  values, fingering, and staff.
- **No progression policy.** The bank says what exists and how hard it is.
  Choosing what a player sees next is the matching layer's job.
- **No audio.** Recordings, if any, are media and live under `media/`.

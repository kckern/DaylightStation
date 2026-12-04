# Performance Assessment

Piano performance assessment compares authored musical material with player
input. The pure compiler and state machine live in
`frontend/src/modules/Piano/performance/assessmentAttempt.js`; first-party
consumers import their supported API from `assessmentSession.js`.

The service owns expectation compilation, matching, criteria, span/part
evidence, and terminal results. It does not own rendering, game scores,
curriculum progression, MIDI device decoding, or persistence authorization.
`assessmentRuntime.js` binds the pure lifecycle to MIDI subscriptions and clock
ticks. `attemptEvidence.js` builds portable records and provides the standard
browser HTTP client.

## Canonical expectation

All assessed material compiles to this immutable version-1 shape:

```js
{
  version: 1,
  source: { kind: 'score', id: 'bach-invention-1', revision: null },
  events: [{
    id: 'event-12',
    onsetQuarter: 8,
    durationQuarters: 1,
    spanId: 'measure:3',
    notes: [
      { id: 'event-12-rh-60', midi: 60, part: 'rh' },
      { id: 'event-12-lh-48', midi: 48, part: 'lh' },
    ],
  }],
  tempoMap: [{ onsetQuarter: 0, bpm: 90 }],
}
```

`source.kind` is `score`, `exercise`, or `chart`. Event and note ids must be
non-empty and globally unique; MIDI values are integer notes from 0 through
127. Onsets and durations are non-negative quarter-note values. Invalid
material is rejected during compilation instead of being silently repaired.

Score staff 0 maps to `rh`, staff 1 to `lh`, and later staves to `staff-N`.
The score compiler preserves onset grouping, rests, spans, authored durations,
tempo changes, and tied attacks. Exercise `hand: right|left` maps to `rh|lh`;
clef does not imply hand, and notes without authored hand data remain
`unassigned`. Active parts are filtered before an attempt is created.

`prepareExerciseAssessment` is the shared exercise boundary:

- `cued` selects `timed` for both sequences and chords.
- free or metronome plus `ordering: any` selects `held`.
- free or metronome plus strict ordering selects `cursor`.
- Authored `onsetQuarter`, `durationQuarters`, and recognized note values
  determine rhythm. An unknown value is rejected in cued mode.
- Generated cued requirements require completeness 1, cleanliness 1,
  placement 0.8, and the instance's starting BPM. Legacy single-onset bank
  material without an authored tempo uses the bank policy's 90 BPM compatibility
  default. Untimed requirements cannot include placement or a pace gate.

## Immutable lifecycle

The public transitions are:

```text
compileAssessmentExpectation / compileScoreExpectation / prepareExerciseAssessment
createAssessmentAttempt
startAssessmentAttempt
observeAssessment / advanceAssessment / closeAssessmentSpan
finalizeAssessmentAttempt
assessmentProgress
```

`cursor` is wait-for-correct: events are sequential, notes within one onset are
order-free, and empty/rest events skip. `held` compares the physical held MIDI
set with the current authored onset and latches one wrong result per gesture.
`timed` matches each attack to the nearest pending logical note inside the
configured window, accumulates chords, and records drift. One physical attack
may satisfy same-pitch logical notes in multiple parts at one onset.

### Timed judge and window policies

Every timed onset is decided by `judgeTimedOnset` in `performance/timedJudge.js`;
the attempt only records its verdict. The policy picks one of two behaviours:

- **Fixed** (no `policy.windowFraction`; Sheet Music, Piano Hero, Space
  Invaders): a same-pitch pending note within ±`matchWindowMs` is a hit
  (closest wins). Anything else is `wrong`, charged to the nearest pending
  note's event. Pending notes miss at target + `missWindowMs`. Placement uses
  `timingToleranceMs` / `timingWindowMs`.
- **Fraction** (`windowFraction`, `windowMinMs`, `windowMaxMs`; exercises
  default to 0.4 / 80 / 400): each event's window is
  `clamp(windowFraction × gap)`, where gap is the distance to the nearest
  non-empty neighbouring onset (a single-event ask uses `windowMaxMs`). Its
  reach is the gap (never below the window). When the policy carries a
  `tempoPercent` below 100 (a score passage played slowed, as Learn's Gold
  steps and timing recoveries are), the cap becomes
  `windowMaxMs × 100 / tempoPercent`: 400 ms at full tempo, about 667 ms at
  60%, 1000 ms at 40%. The gap already grows as the tempo slows; without this
  the cap held a slowed run to the full-tempo window. `ExerciseRun`'s
  `runAttemptPolicy` sets `tempoPercent` only for a score run below 100%; bank
  exercises and every other surface carry none and keep the plain cap.
  - `hit`: right pitch inside the window.
  - `early` / `late`: right pitch outside the window but inside reach. It is
    stored on its own event as `hits[noteId] = { time, driftMs, windowMs,
    offbeat }`, counts toward completeness, earns 0 placement (the first
    one in a take earns 0.5, see below), and emits
    `{ type: 'offbeat', eventId, noteIds, driftMs, side }`. A steady lag
    therefore never cascades onto the next beat.
  - `wrong`: anything else, charged to the nearest non-empty event by time.
  - `advanceAssessment` adds a note to `attempt.lapsed` (emits `lapse`) once
    its window closes unclaimed; it can still be claimed late. It is finally
    missed at target + reach. The attempt completes only when every note is
    claimed or finally missed.
  - Placement per claimed note: 1 within ±share × window, linear to 0 at the
    window edge, 0 for off-beat claims. The share is 0.4 unless the policy
    sets `placementFullCreditShare` (0 < share < 1); Sheet Music Learn uses
    0.6 on any cued step below score tempo (the 50/60/75% steps, slower-beat
    recoveries, authored slower stages), judged by the tempo the take is
    played at. The take's first off-beat claim in
    score order is forgiven to 0.5 (one stumble in an otherwise steady take
    should not fail it on timing alone); every later one earns 0. A span
    slice forgives the same note the whole take does. Result diagnostics add
    `offbeat_notes`, `early_notes`, `late_notes`, and `median_drift_ms`
    (signed median over claimed notes). `response_median_ms` includes
    off-beat claims, so it reflects real lateness.

`performance/timedVerdicts.js` projects a timed attempt for renderers:
`timedVerdicts(attempt)` returns `Map<eventIndex, Map<midi, verdict>>` with
states `hit | early | late | lapsed | miss | wrong` (a claim beats a miss,
which beats lapsed; a wrong pitch never overwrites an expected note at the same
midi). `timedRunSummary(result, attempt)` returns `{ kind, offbeat, late,
early, medianDriftMs }`; `kind` is `timing` when a failed run claimed every
note with the right pitch, cleanliness did not fail, and placement failed or
some notes were off the beat. Any other failure is `notes`.

**Entry shift.** `performance/entryShift.js` names a whole-beat shifted entry
on a failed cued take without grading anything. From the attempt (target times
via `timedTarget`, windows via `timedWindowMs`) and a raw onset log kept by the
run outside the engine (`{ midi, t }` on the attempt clock, count-in onsets
included), `detectEntryShift` greedily matches each expected note, shifted by
k × beat for k ∈ {−2, −1, +1, +2}, to the nearest unused onset of its pitch
inside its normal window. A shift is named when it matches ≥ 75%
(`ENTRY_SHIFT_SHARE`) of the notes the log could hold at that shift (shifted
target inside the logged span, and at least N − |k| notes), the unshifted take
matches below 75%, the shift does strictly better than no shift, and the shift
explains the entry (the first note has an onset at its shifted target and no
onset of it on time before that, so a rush or drag from an on-time start on
repeated pitches is never named); ties go to the smaller |k|. `lateEntryWaitUntil` says how long a finished take should wait
for a late entry's last note: only when the first two onsets after the first
window match the first and second expected notes at +1 or +2 beats and not at 0, until that last
note's shifted window closes (at most `ENTRY_SHIFT_MAX_LATE` = 2 beats after the
last target), and not at all once it is in the log. ExerciseRun uses it on cued
Learn passages only, with the count-in click period as the beat; the result
carries `entryShift: { beats, matched, possible }` (an extra field the record
validation passes through) and pass/fail, score and criteria are unchanged.
`shared/music/learnCoach.mjs` reads it (`entryShiftBeats`) to name the start in
its feedback and to skip the smaller-task recovery.

Free and metronome attempts are untimed and never produce placement. Cued mode
requires a tempo map and timed matching. Metronome sound is presentation; it
does not turn a wait-for-correct attempt into a timed one.

Attempts begin as `prepared`. A completed finalization is valid only after
start; `aborted`, `timeout`, and `error` may close a prepared or running attempt.
Terminal transitions are idempotent. Input before start, after termination, or
after runtime disposal is ignored. When an attempt declares a named clock,
every observation must explicitly carry the same clock name; missing and
foreign clock claims are ignored. Timed observations also require numeric time.

The runtime owns subscription, tick, reset, abort, timeout, and disposal. It
batches ordinary state changes into low-frequency React snapshots (50 ms by
default), while start, reset, and terminal snapshots publish immediately. Pure
transition callbacks still receive every live event. The runtime never renders
or persists.

## Result contract

A completed result contains aggregate, per-part, and per-span evidence:

```js
{
  status: 'completed',
  score: 0.91,
  criteria: { completeness: 1, cleanliness: 0.91 },
  parts: {
    rh: {
      criteria: { completeness: 1, cleanliness: 0.95 },
      diagnostics: {
        expected_notes: 24, matched_notes: 24,
        wrong_notes: 1, missed_notes: 0,
      },
    },
  },
  spans: {
    'measure:3': { criteria: {}, parts: {}, diagnostics: {} },
  },
  diagnostics: {
    expected_notes: 32, matched_notes: 32,
    wrong_notes: 2, missed_notes: 0,
    response_median_ms: 780,
  },
  rubric: {
    id: 'sheet-learn-practice-v2',
    version: '2',
    weights: { completeness: 1, cleanliness: 1 },
    part_weights: { rh: 0.5, lh: 0.5 },
  },
  verdict: {
    score: 0.91,
    passed: true,
    failed_criteria: [],
    failed_gates: [],
  },
}
```

Active parts have equal weight by default, independent of note density.
Requirement or attempt grading may override part weights; unspecified active
parts receive raw weight 1, and persisted weights are normalized. Aggregate
completeness and placement are part-weighted means. Placement exists only for
timed attempts.

An unexpected note is attributed to the current expected part with nearest
pitch. Equal-distance ties are absent from per-part wrong-note diagnostics and
are divided fractionally by normalized part weights for aggregate cleanliness.
Criterion weights are persisted, and `score` is their normalized projection.
The record validator checks count arithmetic, part totals, applicable weighted
criteria, and scalar/verdict agreement while continuing to accept legacy scalar
records.

A cued pace gate records the configured effective run tempo as `actual` and the
required tempo as `target`; it is not an estimate of achieved performer tempo.
Interrupted results contain status and numeric diagnostics only—no score,
criteria, parts, spans, gates, rubric, or verdict. Surfaces persist an
interrupted attempt only after musical input occurred.

## Persistence and authorization

`buildPianoAttemptEvidence` adds attempt identity, stable activity or challenge
identity, purpose, surface, and provider/grading versions. Learn uses an
activity identity. Exercise practice uses an activity identity. Curricular and
game challenges use a challenge identity. Practice evidence may contain an
honest musical verdict, but `purpose: practice` remains ineligible for
curriculum advancement; the learning service re-evaluates only qualifying
challenge evidence against the current requirement.

`POST /api/v1/piano/users/:userId/attempts` validates the record and enforces
write authority:

- a trusted household piano kiosk/writer may write the selected known learner;
- an authenticated participant may write only its matching user id;
- practice requires `activity_id`, and challenge requires `challenge_id`;
- guest persistence is limited to an authorized `piano-challenge` challenge;
- unknown or unauthorized callers are rejected.

Attempt ids are idempotency keys per user across UTC day directories. Repeating
the same payload returns the stored record. Reusing an id with changed evidence
returns HTTP 409. The store adds `user_id` and `created_at`; clients cannot use
those storage fields to change the idempotency comparison.

Every listing reads a learner's whole history: one YAML file per attempt,
hundreds per learner. `YamlPianoAttemptStore` keeps each parsed record in
memory, keyed by the file's mtime and size, and parses again only when the
file changes (`save` and `void` both rewrite it). It hands out clones.
Records are parsed with js-yaml's YAML 1.2 core schema (written with the
`yaml` package's `stringify`): the same values as `YAML.parse`, about ten
times faster. The cache is empty after every start, so the first listing
parses the whole history; with the `yaml` package that was ~5 s of blocked
event loop for the household's ~4,700 records (2026-12-01).

Before this cache, every kiosk poll that reached `requirementStatuses` (via
`GetPlayableUnits`) parsed every file again. On 2026-09-25 a CPU profile showed
that holding the backend's event loop for 2–6 s about once a minute. That was
the steady ~1.2 s `system.event-loop.lag` floor, and it stalled every other
request in the house.

Learn and ordinary Exercise practice skip non-persistent guest contexts. The
game challenge provider may use the explicit guest exception above. Native
arcade/control input does not create attempt evidence.

## First-party consumers

| Surface | Assessment boundary | Persistence |
|---|---|---|
| Sheet Music Learn roadmap | `ExerciseRun` compiles the selected score passage, filters active parts, and applies the rung's explicit practice requirement; free/metronome are untimed, cued uses the score tempo | revisioned passage/rung reps; guest progress is session-local |
| Sheet Music Learn direct practice | silent cursor attempt per whole-piece pass or loop lap; optional metronome remains untimed | legacy per-measure practice ledger and frontier |
| Sheet Music Polish | timed score expectation and span closure | existing per-score Polish record and tier-best projection |
| Exercises | shared exercise adapter and runtime | practice or challenge attempt as authorized |
| Battle Stadium | shared exercise adapter/runtime; pass-gated failure consumes the move with no effect | challenge attempt |
| Piano Hero | timed canonical chart; surface owns bars, points, and combo | memory by default |
| Flashcards | held attempt only when a musical result is needed; neutral recognition for theory | memory by default |
| Space Invaders | native mode uses visible-object pitch collision; Hero mode uses timed assessment | native mode has no assessment result |
| Tetris, Side Scroller, staff commands | neutral recognition | no criteria, verdict, or evidence |

Seek, range, active-hand, transpose, or mode changes abort the current Learn lap
and prepare a new one. A Learn measure advances the frontier only when its span
has completeness 1 and cleanliness 1. Metronome-assisted Learn writes no
placement.

Roadmap passage runs use the same `ExerciseRun` lifecycle as exercise-bank
material. `practiceRequirement` makes practice explicitly gradable without
changing legacy practice callers that omit it. `score.activeParts` filters the
canonical expectation before the attempt is created; inactive engraving stays
visible but recessed. A successful take banks one configured rep. Consecutive
rungs reset their own pass count on failure, and a completing rung marks its
passage complete. Cued/Test Out runs use the MusicXML tempo map and timed judge.

The wireless drawing tablet/canvas is a separate Gaming input and checkpoint
interface. Its strokes are not MIDI observations and do not pass through this
assessment service.

## Boundaries and current limitations

Assessment is attack-based. It does not score sustain pedal, performed note
duration, articulation, dynamics, fingering, ornaments, chord-roll spread,
stalls, substitutions, transposition errors, or achieved BPM. Authored duration
and tie structure are retained for timing and future criteria. Part attribution
is only as reliable as authored staff/hand data.

**A surface may not issue a verdict the engine cannot.** Only onsets are
observed; no note-off reaches a matcher, so releases, durations and overlap are
not merely unscored but unrepresentable in attempt state. A renderer reading the
live HELD set is therefore reading onsets *minus releases* — a signal with no
standing — and any judgement it draws from one is its own invention. The staff
renderers once treated every held pitch that was not a current target as a wrong
note, which on a scale fires on every note, because a scale is played legato and
the previous key has not been lifted yet. `MusicNotation/model/heldPitch.js` is
the single rule that keeps the drawn verdict and the graded verdict the same
one: a ghost requires an onset at the current entry, and anything still held
from before it draws nothing. `staff.ghost` and `staff.sustain` carry the key
press, cursor arrival and draw times independently, so which of the two a mark
was can be settled from the log store rather than from a screen recording.

If articulation is ever to be graded, it arrives as an explicit criterion with
releases fed to a matcher — never as a side effect of what a renderer has in
scope.

Game points, combo, damage, block, focus, health, and tier display scores are
surface projections, not rubric criteria. Progression and next-exercise choice
belong to consumers such as `BankChallengePolicy`, not to the assessment
service. No `worstSpan` or automatic contiguous-trouble selector is part of the
public result.

Theory recognition and MIDI commands import the neutral
`input/recognition.js` helper. Piano Chess addresses, note-launcher selection,
and Producer chord detection likewise remain outside assessment.

## Module map

| File | Role |
|---|---|
| `assessmentSession.js` | Supported first-party façade. |
| `assessmentAttempt.js` | Pure compiler, matchers, lifecycle, and result builder. |
| `assessmentRuntime.js` | MIDI/timer external-store binding; no rendering or persistence. |
| `attemptEvidence.js` | Portable evidence builder, browser client, and safe telemetry projection. |
| `entryShift.js` | Names a whole-beat shifted entry from a raw onset log; never grades. |
| `input/recognition.js` | Neutral held-set recognition with no assessment evidence. |
| `shared/music/assessmentRecord.mjs` | Backend/frontend portable record validation and re-projection. |

## Observability

The surfaces emit `score.learn.assessment`, `piano.exercise-assessment`, or
`piano.challenge-assessment`. The endpoint emits `piano.attempt.saved`,
`piano.attempt.rejected`, or `piano.attempt.failed`. Logs include surface,
matcher, mode, activity/challenge/attempt ids, purpose, terminal status,
criteria, part weights, failure names, numeric note counts, rubric/provider
versions, and persistence outcome/latency. They exclude raw MIDI, held sets,
prompts, and expected/per-note event streams. (The run's own traces are separate:
ExerciseRun's `piano.exercise-midi-state` and, for a failed cued Learn take,
`piano.exercise-onset-log` carry the onsets.)

Retries must reuse the original attempt id. A sustained persistence failure or
rejection burst is operationally actionable; a learner failing a musical gate
is a product outcome, not an infrastructure alert.

## Verification

Use each suite's actual runner:

```bash
npm run test:file -- \
  frontend/src/modules/Piano/performance/assessmentAttempt.test.js \
  frontend/src/modules/Piano/performance/assessmentRuntime.test.js \
  frontend/src/modules/Piano/performance/attemptEvidence.test.js

node --test shared/music/assessmentRecord.test.mjs

npm run test:file -- \
  __backend/src/1_adapters/persistence/yaml/piano/YamlPianoAttemptStore.test.mjs \
  __backend/src/4_api/v1/routers/piano.attempts.test.mjs

node tools/cli/gaming-artifacts.cli.mjs verify card-game \
  --data-dir /path/to/daylight-data --json
```

The release gate also includes the affected Learn, Polish, Exercises, challenge
provider, Battle reducers, Hero, Flashcards, Space Invaders, and neutral-command
suites; frontend lint/build; backend Piano/Gaming suites; exercise-bank
validation; the layer-import audit; and the card-game artifact verifier. The
shared record test is a Node test and must not be passed to Vitest.

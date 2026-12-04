# School programs

[Gratitude](./gratitude.md) is a daily voice-or-typed reflection on the
Scripture & Gospel shelf, reusing Debrief infrastructure with its own Jev
assessment, seven-day topic spacing, and persistent 30-minute retry delay
for clear nonsense or repetition.

A program unit delegates evidence and progress to a registered
`IProgramLauncher`; School still owns assignment, agenda obligation, launch
authority, and rewards. Program status is keyed structurally by program id and
instance, so one corpus cannot answer for another.

Assignment writes validate every program record before persistence, reject
unknown/duplicate policies, and normalize known legacy ids. A launcher failure
faults only that program entry and makes completion indeterminate when the
program was required.

Program status may expose `obligationProgress: { completed, total }` for a
single daily obligation. This is structured UI state, separate from the human
`progressLabel`, longitudinal course `progress`, and optional `score`. The agenda
copies it onto that program's selected `next` item and onto its row in the
section's `pendingPrograms` (the other programs a shelf still owes today; see
`agenda-and-completion.md`); clients must not parse the label or reuse course
progress to guess whether today's obligation has begun.

A section's `progressLabel` and `progressRows` speak for ONE program. When
`next` is a program they are that program's own (null when it has none, never a
neighbour's); otherwise the program done today leads. Before 2026-11-13 a shelf
with piano done and a maze next printed piano's "Done today — Lesson 43" on the
maze card, because the first program status with a label won.

Any program enrollment may carry an optional `icon:` naming a School icon
(`browser/home/icons/`) for its disc on the status board. It must be a
non-empty string; an unknown name falls back to the shelf icon on the board.
`piano-course` defaults to `music` when the enrollment names none.

Sentence Ladder is the first code-registered program. Its canonical id is
`sentence-ladder`; `language` is a deprecated read/write compatibility alias.

## Language Reels evidence

Language Reel writes derive learner and reel identity exclusively from the launch
grant. The server grades cloze and comprehension answers against authored items,
and each assessed stage requires persisted correct attempts for every item before
advancing in sequence. The browser waits for an acknowledged answer, retains a
failed submission for retry, and offers an exit when recording is unavailable.
Listening, watching, and speaking remain participation steps; speaking may be
skipped and does not certify pronunciation mastery. Reels uses the shared guarded
take recorder; exiting releases late microphone permission, pauses preview and
replacement audio, and revokes the recorded preview URL.

## Every launcher must report `servedWork` — the rule, and why

`AgendaStatusBoard` draws one disc per assignment from PLAN ∪ EVIDENCE. A
program is in **neither** set once it is finished: the agenda stops offering it
(the section's `next` goes `null`) the moment its launcher reports `doneToday`,
and `BuildAgenda` deliberately opens no work session for a program entry, so
there is no session evidence either. A launcher that reports no completed work
therefore does not turn its disc green when a child finishes — **the disc leaves
the board**, which is what a child saw after a finished Sentence Ladder day
(2026-09-11).

So a launcher's `status()` returns `servedWork: [{ unitId, title }]` for work
completed today and `[]` otherwise. Rules:

- **The identity is durable and belongs to the COURSE, not the day** —
  `story-time:daily`, `sentence-ladder:<corpusId>`, `printed-activity:<corpusId>`, `flashcards:<deckId>`,
  `language-reels:<reelId>`, `rubiks-cube:<courseId>`, `book-log:shelf`,
  `<surfaceProgramId>:daily`. The disc keeps the same identity tomorrow.
  Language reels is the one whose served id deliberately **differs** from its
  plan entry id: the entry is day-scoped (`language-reel-<day>-<reelId>`, minted
  fresh each study day by `LanguageReelService.dailyEntry`), so the served row
  names the reel and lets the agenda do the day-scoped anchoring.
- **One row per assignment's daily obligation, not per item of work.** Several
  rows against one assignment fill its disc once and become a `+N` badge (the
  piano course is the one program that legitimately reports several lessons).
- **Never set `assignmentUnitId` yourself.** `planDailyAgenda` stamps it on
  every row from the program entry that owns the launcher; a launcher cannot
  see the assignment and must not guess at it.
- **`title` is child-facing, but not on the board.** A disc's spoken name is its
  SUBJECT shelf (`agendaStatusModel.js` sets `label: nameFor(subject)`, and the
  board renders only that), so `title` never appears there. It reaches people
  through the printed agenda's finished-work line (`documents/receipts.mjs`) and
  the teacher's day view (`School/teacher/learnerDay.js`) — both read by a
  household, so it is the household-facing name of the work, never a deck id or
  a program id. A `SurfaceProgramLauncher` authored with no `label:` falls back
  to its program id, which is exactly the raw id this rule asks authors to keep
  off the paper: author the label.
- Reporting work does not grant credit and does not grade: the Sentence Ladder
  still returns `score: null` because accuracy is recorded, never gating.

`programLaunchers.servedWork.test.mjs` enforces this by walking the launcher
classes `schoolLifecycle.mjs` registers and calling each one's `status()`, so an
uncovered launcher fails the suite until it is covered by name.

### The exception: a day that was EXCUSED, not performed

`PianoCourseProgramLauncher` returns `doneToday: true` from two branches where
nobody played anything — an active parent day-bypass, and a co-progress lock
that leaves the child nothing they can do. Both report `servedWork: []`, and
that empty array is a decision, not an oversight this rule forgot.

`servedWork` asserts that WORK WAS PERFORMED: the board paints such a row
`passed` (green), the printed agenda lists it under what the child finished, and
the teacher's day view reports it as served. A row for an excused day would tell
a household, on screen and on paper, that a child practised when a parent had
excused them. A confidently wrong green disc is worse than a missing one —
nothing about it invites a second look.

The cost is real, and it is why this is an exception rather than a solution:
with no served work and no `next`, an excused piano day's disc leaves the board
exactly as the Sentence Ladder's did. The fix for that is a board state these
four do not contain — `passed`, `needs-retry`, `in-progress` and `pending` have
no way to say *resolved, but not performed* — plus a decision about whether an
excused day counts toward "3 of 4 done". Until `agendaStatusModel`/
`AgendaStatusBoard` grow one, this stays a known, named gap; **not** a licence
to paint the disc green.

## Piano course — a program backed by another app's evidence

`piano-course` is the program for "one Hoffman Academy lesson a day at the
piano". It is a `PianoCourseProgramLauncher`
(`3_applications/school/PianoCourseProgramLauncher.mjs`), deliberately NOT a
config-driven `SurfaceProgramLauncher`, because the piano REPORTS BACK: the
kiosk already stamps `completedAt` when a lesson crosses the household
completion threshold and the child actually played along. Settling the day on
dispatch would throw that evidence away and credit a kiosk opened and walked
away from, so `doneToday` reads the evidence instead.

It reaches that evidence through Piano's own `GetPlayableUnits` use case,
injected (Decision D1). Enrollment lives in `assignment.programs[]` as
`{ programId: 'piano-course', courseId: 'plex:<ratingKey>' }`, with an optional
`icon:` (default `music`, the status-board disc picture).

`status()` settles a day in this order, and the order is the contract:

| Order | Condition | Result |
|---|---|---|
| 1 | A crediting lesson completed inside today's study day | `doneToday`, ceremony fires |
| 2 | An active parent day-bypass (below) | `doneToday, excused, bypassed` — no ceremony |
| 3 | Co-progress lock blocks the next lesson, unexempted | `doneToday, excused` — no ceremony |
| 4 | Otherwise | owed, with `nextLesson` naming the playable lesson |

Evidence always outranks a bypass, so a child who does the lesson anyway gets
a real completion and the chime. Reference/practice units give no credit here
for the same reason they give none in the kiosk: the two must agree, or a
child "finishes" school by replaying a warm-up.

### Course sequences — what comes after this course

An enrollment may name the courses that follow it:

```yaml
- programId: piano-course
  courseId: plex:695598      # the head — the enrollment's identity, never changes
  then: [plex:694771]        # explicit follow-ons, in order
```

The ACTIVE course is derived, never stored. On every `status()` and launch,
the launcher walks `[courseId, ...then]` and judges the day against the first
course **not finished on a study day before it**: every crediting lesson
watched, each `completedAt` earlier than the day being judged.
`completedAt` is stamped once and a re-watch never moves it, so the rule holds
for any past day, and the term grid re-scores history by itself.

- **The finishing day keeps its course.** Its last lesson credits that day, and
  the successor is owed from the next study day.
- **Backdated.** Work done in the successor after the finish counts on the day
  it was done, even if the sequence was added to the plan later.
- **A successor already partly done** resumes at its first unwatched lesson.
- **After the last course,** the answer is the old "course complete".
- `status()` carries `activeCourseId` and `sequence {position, total, courseIds}`.
  The agenda row's `unitId` / `programInstance` stay the head, so day bypasses
  and sessions keep one identity across an advance. The ceremony bridge
  announces, hooks and records evidence under `activeCourseId`.
- An advance logs `school.piano-course.sequence-active` once per learner+course
  per process. A successor Plex cannot read is `error: true`, never "complete";
  the `status-failed` / `status-rejected` line names the course that failed and
  the enrolled head (`enrolledCourseId`).
- The list is validated twice with ONE rule (`validateCourseSequence`): at
  SetAssignments, and again on every read, because the documented way to set it
  is a hand edit of the learner's plan file (re-read per call, no restart). A
  list that is not clean — a scalar instead of a list, an id without `plex:`,
  the head repeated, a duplicate — judges the head alone and logs
  `school.piano-course.sequence-invalid` with the errors (sampled). A plan file
  that is corrupt mid-edit reads as no assignment at all (the store logs
  `school.assignments.file-corrupt`), so it too judges the head; only a store
  that THROWS logs `school.piano-course.sequence-read-failed`.
- A PianoChallenge is looked up against the ACTIVE course, so a challenge
  authored on a successor applies once the sequence reaches it.
- Piano's co-progress exemption ("pacing never outranks an assignment",
  `GetPlayableUnits`) treats a course named in `then:` as enrolled too, so a
  paired course reached through a sequence keeps its assigned lesson launchable.
- The ceremony bridge's `reconcile()` backfills every course the sequence has
  passed through (each read alone with `status({ followSequence: false })`),
  not only the active one. It therefore also records a successor's lessons the
  child did before the sequence reached it — real work, recorded as evidence.
- The agenda row's title is the enrollment's `title`, so a sequenced
  enrollment should carry a course-neutral one ("Piano lesson"), not the head's
  name. The live lesson title still comes from the active course.

Why it exists: on 2026-09-28 a learner finished Reading Music (53/53). His
enrollment had nothing after it, so from the next day the program owed a
lesson that did not exist, and the Piano-season lessons he moved on to by
himself earned nothing.

### The kiosk menu gate

`GetPianoLessonGate` (`3_applications/school/usecases/GetPianoLessonGate.mjs`)
turns `status()` into the piano kiosk's menu answer, served at
**`GET /api/v1/school/lifecycle/learners/:learnerId/piano-lesson-gate`** —
the second read seam for the kiosk beside `/completion` (which gates Games).
School serves it because School owns the rule; the kiosk only renders it.

While `gated` is true the kiosk replaces its whole tile grid with that one
lesson: one card that is itself the button, with the course poster
(`course.thumbnail`) on the left and the lesson title over its still
(`lesson.thumbnail`) on the right, with a small play disc on the still. There
is no separate Start button. Both pictures are optional and are only ever
rooted proxy paths. So the read **fails open**: no assignment file, an unreachable Plex, a
launcher error, or an unwired lifecycle all return `gated: false`. A wrong
`true` would lock a child out of every mode over a transient fault; a wrong
`false` merely fails to nag. (`GetPlayableUnits`'s co-progress exemption fails
CLOSED — opposite stakes, deliberately opposite posture.)

Fails open is not the same as *open while we wait*. On the client
(`usePianoLessonGate`) an unanswered read is **pending**, not permission: the
menu greys out — every tile and the recent-courses strip — with one caption,
and only opens once a verdict lands or the 20s loading ceiling gives up on the
read. A read that *fails* is equally unanswered, so a network error or a 5xx
also holds the learner pending and lets the next poll retry; only a definite
refusal opens the menu at once, which is what the 404 of a School-less install
is. The hook exposes one `pending` flag for this so that no screen re-derives
the rule — the menu and the Videos course grid both read it. On 2026-09-01 a learner picked his name and left through the
recent-courses strip 3.5s later, because the cold read took 11.1s and `gated`
was false for all of it. A learner whose verdict has already landed never
returns to pending, so a slow poll can never reopen a gate that read as owed.

The verdict is also **memoised per learner** for `MEMO_TTL_MS` (60s), so a
child tapping their own name three times pays for one read rather than three.
Freshness comes from invalidation, not the TTL: the use case subscribes to
`onCompletionInputChanged` — completions, passed challenges, assignment edits
and bypass grants all arrive there — and drops that learner's entry. The TTL
is only the backstop for what no event announces (a dropped bus message, a
plan file edited on disk, an episode added to the Plex course, the 4am
study-day rollover), and it bounds every one of those to a minute. Two things
the memo deliberately does not do: it never caches the `unavailable` verdict,
because that is the fail-open answer for a broken read and holding it would
extend a one-second Plex blip into a minute of open gate; and it does nothing
for the **cold** read. Sixty seconds is also deliberately shorter than the
5-minute structure cache one layer down, so this memo can never extend
structure staleness — the worst it can do is re-serve an answer that cache was
going to give anyway.

On the cold read: the 11.1s is best explained as a cold miss in
`FitnessPlayableService`'s structure cache (5-minute TTL, watch-state
enrichment deliberately excluded), since the 0.35s warm figure includes that
live enrichment and so cannot be where the ten seconds went. That is an
**inference from the two timings, not a measurement** — nobody instrumented
which layer spent the time. Either way the memo cannot help here: the first
caller after a restart pays in full. That is what the client's pending state
is for.

The piano itself is never gated: auto-enter-Studio arms on the menu ROUTE, and
the gate is a render branch of that same route.

#### What the gate actually gates

Two surfaces read it, and the coverage is deliberately partial:

- **The kiosk menu** — `gated` replaces the whole tile grid with `TodaysLessonGate`,
  the one launcher a gated learner has. The card is the lesson's picture, its title
  and Start, all one button; the lesson's description is not shown.
- **The Videos course grid** (`CourseGridRoute`) — a gated named learner is sent
  back to the menu with `<Navigate replace>` and the redirect is logged as
  `piano.videos.grid-redirected`. `replace` so the grid leaves no history entry to
  bounce off; the menu never sends a gated learner to `/videos`, so it cannot loop.
  This exists because the mode crumb in PianoChrome points straight at
  `${basePath}/videos`: without it, "you may only do Reading Music" hands the child
  a door into a room where Reading Music is one tile among ten.

### The daily video cap

An enrollment may carry an optional **`videosLockedAfter: <n>`**. Once the
learner has finished `n` lessons for that program in the current study day, the
piano kiosk's **Videos mode** is locked until the 4am rollover. It exists to
stop a video course being farmed all day under the banner of schoolwork.

It rides on the same payload as `gated` but is a **separate field**, `videos:
{ locked, reason, completedToday, cap }`, and that separation is forced rather
than tidy. `gated` means *you still owe today's lesson* and funnels the kiosk
INTO a lesson video; the cap means *you have had enough*. Collapsing them would
have the menu launching a lesson at the learner it is trying to stop. A capped
learner is by definition **not** gated — they have done today's work.

**The counter is `completedLessonsToday`**, which is the same array the launcher
maps into `servedWork`. The agenda attaches those rows to the assigned program
entry: the first distinct completion fills its subject circle and further
distinct completions appear as a `+N` badge on that same circle. The assigned
day therefore stays one piano item while the full credited count remains
visible and agrees with the cap. Counting watch events, sessions or launches
instead would let the board and the cap disagree about one day.

Optional and off by default: only a positive whole `videosLockedAfter` caps
anything. A zero, a negative, a fraction or a string is ignored rather than
guessed at — a mistyped cap silently becoming `0` would lock a child out of
video permanently, the worst reading of an ambiguous config. It **fails open**
at every unknown, like everything else in this gate: an unavailable launcher
read, a payload with no `videos` block, and a guest all leave video open.
`SetAssignments` applies the same positive-integer rule while normalizing the
enrollment and preserves a valid value, so a later Teacher Console save cannot
silently remove the cap.

Unlike `gated`, the cap is enforced at **all three Videos routes** — grid,
course, and lecture. For `gated` the deep-link routes below are residual escapes
whose cost is starting the wrong lesson; for the cap they are the main road,
because the exercise checkpoint's Continue replays a stored
`/videos/<course>/<lecture>` link as an ordinary daily path. A cap enforced only
at the grid would never fire for the child it exists for. The menu tile is
disabled alongside, captioned with the count — `2 of 2 lessons today` — because
a live tile that bounced a child back to the menu reads as a broken kiosk.

**`CourseDetailRoute` and `LecturePlayerRoute` do NOT read the gate.** They take
`:courseId` from the URL, so a non-assigned course reached *without passing the
grid* still plays — a verdict that flips to `gated` while a course is already on
screen, history back/forward or a reload onto a stale URL, a DoNow push, and
(first-order and in-app) the exercise checkpoint's `return` param, which
`LecturePlayerRoute` persists as `returnTo` and `Exercises` navigates to on a pass.
Closing those needs an **owed-set** comparison, because the gate response names one
course while `status()` is gated on *any* owed enrollment; comparing against the
single shown course would evict a learner legitimately working a second owed one.
That is an API change, not a route guard. Vectors and reasoning:
`ops:docs/_wip/bugs/2026-09-01-piano-lesson-gate-escapes-via-course-grid.md`.

A completion that belongs to no enrolled course is correctly ignored — a Hot Cross
Buns lesson must not discharge a Reading Music obligation — but it is no longer
ignored *silently*: `PianoLessonCeremonyBridge` emits
`school.piano-ceremony.ignored` at **info** with the plex id, the title and the
courses that could have been discharged. Info, not warn: nothing is wrong, but it
must be visible without turning debug on mid-incident. The cheaper "no piano
enrollment at all" exit above it stays silent, so a grown-up noodling never
reaches this line.

### Parent bypass — excusing one day

A grown-up can excuse one learner's obligation for one study day from the
Teacher Console (Student → Operations). `ManageProgramDayBypass` writes an
append-only ledger (`school/records/program-day-bypasses.yml`) keyed by
learner + program + `studyDate`, with a required reason and a named actor;
retraction is another append, never a delete.

Study-day keyed rather than TTL'd: tomorrow's `status()` computes a different
key and the record simply stops matching, and a grant issued at 2am correctly
files under the study day the child is still living in. Grants are idempotent
per key, so two grown-ups excusing the same day is one excusal.

It is consumed inside `status()` (step 2 above) rather than by each surface,
which is what makes the kiosk gate, the agenda card and the ceremony agree
without any of them knowing the bypass exists. Grants and retractions
broadcast `program-day-bypass-changed` on the `school` topic — the same topic
`PianoLessonCeremonyBridge` uses — so a bypass granted on a laptop clears the
kiosk within a beat instead of waiting out its 15s poll.

**Any program, not only piano.** The ledger always accepted any enrolled
`programId`, but until 2026-09-24 only the piano launcher read it, so a bypass
for a card-ladder day was filed and changed nothing. `collectProgramStatuses`
now reads it for every program (`withDayBypass`), given the store through
`PlanProjection`'s `dayBypasses`. The same order holds: a day the launcher
already reports done keeps its own status, a program reporting `error` stays
faulted, and otherwise the day reads `doneToday: true, excused: true,
bypassed: true` with the label `Credited today by <actor> · <launcher label>`.
A replayed day with a bypass on file reads credited rather than unknowable,
since the ledger is itself a record of that day. Piano still checks inside its
own `status()` too, which is what its kiosk gate relies on.

## Story time — a program with no course at all

`story-time` is the first program whose obligation is a plain daily COUNT:
"finish N stories today". There is no curriculum behind it — no units, no
sequence, no gate, no grade — so it is the clearest example of what the program
lane is for. An entry in `assignment.programs[]` with `courseId: null` is
projected by `appendAssignedProgramEntries` into a `cadence: 'daily'` agenda
entry, and `StoryTimeProgramLauncher` owns the evidence. The generic agenda and
board pipeline reads its `doneToday`, `obligationProgress`, and `servedWork`
without a story-time-specific branch.

```yaml
programs:
  - programId: story-time
    corpusId: null
    target: 2          # per learner — a four-year-old's count is not a sibling's
    subject: english
    title: Story time
    schedule:
      daysOfWeek: [1, 2, 3, 4, 5]
```

Every program enrollment accepts the same strict school-day `schedule` block
as a course enrollment. `SetAssignments` validates and normalizes that calendar,
and `appendAssignedProgramEntries` carries it into the agenda entry where the
ordinary obligation policy can excuse the program on non-school days. Unlike a
course enrollment, a program takes its schedule directly from the assignment;
there is no syllabus snapshot between them.

**An `except` span dates a program enrollment.** On a day a program's own
`except` covers, the agenda treats that enrollment as absent from its subject:
it is not offered, not owed, and cannot fault the section (`agenda.mjs`,
`programExceptedOn`). That is how a learner switches programs mid-term without
losing the old one's history — keep both entries, retire the old one from the
switchover on and start the new one there:

```yaml
- programId: sentence-ladder
  corpusId: glossika-korean
  subject: language
  schedule:
    daysOfWeek: [1, 2, 3, 4, 5]
    except: [{ from: '2026-09-24', to: '2099-12-31' }]   # retired; earlier days keep their credit
- programId: flashcards
  deckId: language/korean/week-01-classroom
  policy: { mode: card-ladder }
  subject: language
  schedule:
    daysOfWeek: [1, 2, 3, 4, 5]
    except: [{ from: '2026-01-01', to: '2026-09-23' }]   # starts at the switchover
```

`UnenrollLearner` is the wrong tool for this: removing the entry erases the
old program from every replayed past day. Two limits: a weekday the program
does not meet is NOT absence (weekend work may still be offered), and when
every entry in a subject is excepted (a vacation written into each enrollment)
the section keeps them all and is excused as `not_a_school_day`. Until
2026-09-24 the agenda read `except` only for that excuse, so a retired sentence
ladder kept winning the Language slot and kept being owed.

**The target lives on the enrollment, never in `school.yml`.** How many stories
a child owes is a per-learner teaching decision; a household-wide default would
force two children onto one number. `validateStoryTimeEnrollment`
(`#domains/school/storyTime.mjs`) applies a default of 2, and refuses anything
outside 1–20 — an unmeetable target is a config typo that would otherwise leave
a tile permanently red with no error anywhere.

The program is **never terminal**: tomorrow it asks again. That is what
separates it from a `cadence: 'once'` program, which leaves the agenda when its
launcher reports terminal. Reading past the target is never a penalty — a third
story reads `3 of 2 stories` and stays done.

The board's daily obligation remains one stable disc: 0/2 is gray, 1/2 is amber
and announced as "in progress," and 2/2 is green and increments the completed
assignment count. The launcher clamps structured `completed` to `target`, so
3/2 remains complete, while the human label may still say `3 of 2 stories`.
Once complete it returns `story-time:daily` in `servedWork`, keeping the green
disc visible after there is no longer a `next` offer. Errors and non-enrollment
return `obligationProgress: null` rather than inventing progress.

`corpusId: null` makes `SetAssignments`' dedupe key `story-time\0`, so a second
story-time enrollment for the same learner is refused.

**A target the launcher cannot read is an error, never a guessed default.**
`YamlAssignmentStore.get()` never throws — a missing plan file and unparseable
YAML both answer `null` — so falling back to the default on "no enrollment
found" would set every learner's target to 2 off one corrupt file. That asks
the child whose target is 1 for a second book, and calls the child whose target
is 5 DONE at two. A false done is worse than a false zero and fails silently, so
the launcher answers `error: true` with `target: null` and logs
`school.story-time.target-unknown`. Only an ABSENT target takes the default; a
target that is present but not a positive integer (`target: '5'` in a
hand-edited plan) is refused for the same reason.

**`noRepeatDays` — no repeats while story time is owed.** Optional, beside
`target`/`schedule` on the enrollment: an integer 0-60 (validated at write
time), default 4, `0` turns it off. While the learner still owes stories, a
book they finished within the last `noRepeatDays` study days (today included)
is refused on the TV; browsing mode is unrestricted. A stored value that is
present but unusable disables the rule rather than refusing books. Behaviour
and window: `reading-sessions.md` D13.

Both error branches answer the same shape as the success branch —
`count`/`target`/`reads` are always present, `count: null` when unknown — so a
caller reading `status().count` gets "unknown" rather than `undefined`.

### The evidence log shards by STUDY DAY, not by UTC date

`YamlReadingLogStore` writes
`household/school/records/reading/{learnerId}/{studyDay}.yml`, where `studyDay`
is the household's own 4am→4am key — stamped by `RecordStoryRead` at the moment
the story finishes, not derived at read time.

**One place computes that key.** `RecordStoryRead` takes a `studyDay()`
function, not a timezone, and callers pass the story-time launcher's own. Two
independently-injected timezones is a silent failure: a caller that omitted the
timezone would default to UTC while the launcher stayed local, so a 10pm PT
finish files under tomorrow, the launcher reads today, the count never rises and
nothing errors. The parameter is required rather than defaulted so the mistake
cannot be made quietly.

This is a deliberate departure from `SurfaceProgramLauncher`, which reads
DoNow's dispatch log — a log it does not own, sharded by UTC date — and
therefore has to read TWO shards and filter them with `isSameStudyDay`: a
5:01pm PDT event is already tomorrow in UTC and lands in tomorrow's shard.
Owning this store means the shard key IS the key the agenda asks about, so
`doneToday` is a single file read with no timezone reconciliation. Never
compute the key with `toISOString().slice(0,10)`.

It lives under `records/`, not `runtime/`: a finished story is durable evidence
a report card is reconstructed from, and is never pruned by a cooldown or a
session close.

`listForDay` fails open — a missing OR corrupt file both answer `[]`. An
unreadable log is a different thing: the launcher returns `error: true` rather
than a false zero, so the agenda reports the program unavailable and the day
indeterminate. Showing a child who read three books as owing three books would
be worse than admitting the log could not be read.

#### A corrupt shard is preserved, never overwritten — `*.yml.corrupt-*`

Failing open is right for a READER and wrong for a WRITER, because `append` is
a read-modify-write. A corrupt shard reading as `[]` used to mean the next
finished book overwrote every read that day held, silently. So the two paths
now diverge:

- **`listForDay`** still answers `[]` and logs at `warn`. It has **no side
  effects** — it leaves the bad file exactly where it is.
- **`append`** copies the original bytes to
  `{studyDay}.yml.corrupt-{ISO-instant}` (e.g.
  `2026-08-26.yml.corrupt-2026-08-26T18-04-00-000Z`) **before** writing
  anything, logs at `error` with `learnerId`, `studyDay` and `preservedAt`,
  then starts a fresh shard and carries on.
- If the file exists but cannot be read at all (permissions, a directory in
  its place, bad device), the bytes cannot be rescued, so `append` **throws**
  rather than replace it.
- A zero-byte shard has nothing to preserve, so it is replaced rather than
  side-filed — but it logs `school.reading-log.empty`, because a file that is
  zero-byte *because* it was truncated has already lost its rows.

Side-filing rather than throwing on corruption is deliberate: throwing would
mean a child could log no reads at all for the rest of the day over one stray
byte, trading silent data loss for loud data loss. The evidence stays
recoverable by hand and the day still works.

A `reads:` entry that is not shaped like a read — a bare title where a map
belongs, which is exactly what a hurried hand-merge produces — is **not**
treated as corruption. It does not cost you the shard. It is carried through
every rewrite **verbatim**, `listForDay` skips it when counting, and each read
or append logs `school.reading-log.unrecognised-entries` with how many there
are. So a typo in the repair below costs you a warn and an undercount, never a
row: fix the line whenever you next look. Nothing in this store deletes an
entry it cannot parse.

**If you find a `.corrupt-*` file, it is yours to inspect — nothing will ever
touch it again.** It holds the reads that were on record when corruption was
detected; the live shard has only what was logged afterwards. Merge the salvaged
`reads:` entries back into `{studyDay}.yml` by hand (or re-record them with
`school ops read --apply`), then delete the side file. Grep the logs for
`school.reading-log.corrupt-side-filed` to see when and for whom it happened.
The shard itself is written with `saveYamlToPathAtomic`, so a torn write — one
of the ways a shard goes bad — should not be the cause.

### `pickId` — one finish, one row

A caller mints a `pickId` when playback starts and sends it back when Player
reports semantic natural completion. `doneToday` is `rows.length >= target`, so
a duplicate row is a duplicate BOOK: a retried request or a remounted player
credits the child twice.
`IReadingLogStore.append` is therefore specified as idempotent on `pickId` —
return the existing row rather than appending a second — and a `null` pickId is
not a key, so two hand-recorded reads of the same book stay two reads.

### One finish is one row — `pickId`

`append` is **idempotent on `pickId`**, scoped to the study day. The caller
mints one id per finish (the living-room screen mints it when playback starts
and sends it back from Player's natural-end callback) and may send it more than
once — a retried POST or duplicate terminal notification. Because `doneToday`
is `rows.length >= target`, a duplicate row is a duplicate **book**: the same
child credited twice for one story.

So a repeat returns the row **already on disk** — not the one handed in — and
writes nothing at all. Two consequences worth knowing:

- **A `null` pickId is not a key and never dedupes.** Two hand-recorded reads
  of the same book are two reads; `school ops read` sends no pickId, so it can
  always record a genuine second reading.
- **The scope is the shard.** The same pickId tomorrow is a new row, because
  the same story finished tomorrow is a new obligation.

The scan runs over recognised rows only, so an unrecognised entry can neither
match a key nor be disturbed by a repeat.

### Recording a read by hand

Evidence normally arrives when the audiobook FINISHES (a story abandoned two
minutes in is not a story read). `school ops read` is the manual-correction
path — a book read on a lap, a mis-scanned sticker:

```bash
node tools/cli/school.mjs ops read user_5 --title="The Jungle Book" --content=plex:620681
node tools/cli/school.mjs ops read user_5 --title="The Jungle Book" --content=plex:620681 --apply
```

The learner id is resolved against `school.yml` `students:` and an unknown one
is refused — a typo is a well-formed id, and appending under it would print
success while counting the read against nobody. `--pick ID` sets the `pickId`.
After an `--apply` the command reads the count back through the launcher, so
what it prints cannot disagree with the board.

Unlike every other `ops` command it writes to the reading log directly rather
than through the API, so it works with no server running — which is when a
parent is most likely to need it. Because there is no event bus, it records the
read without the on-screen ceremony a real living-room finish gets.

## School debrief — a daily account of an outside school

`school-debrief` is the second plain-daily program after story time, for a
learner who attends a school outside the household system. One obligation a day:
tell what you did and learned (typed or spoken), answer two to four frozen
AI-written follow-ups, finish. Enrollment:

```yaml
- programId: school-debrief
  corpusId: null
  subject: writing
  title: After-school debrief
  schedule:
    daysOfWeek: [1, 2, 3, 4, 5]
    except:
      - { from: '<yyyy-mm-dd>', to: '<yyyy-mm-dd>', label: <label> }
```

`SchoolDebriefProgramLauncher` reports `doneToday`, `obligationProgress` and
`servedWork` like every launcher, and mints a learner-and-day-bound
`debriefGrant` for its writes. Coins are preview only; kid surfaces show "Coins
start soon". Full reference: [School debrief](./school-debrief.md).

## Printed activities — a page done on paper

`printed-activity` prints one page from a worksheet platform (today the
household's self-hosted Beeloo: mazes, sudoku, tracing…), the child does it on
paper, and a grown-up scans the QR the platform already prints on the page.
That scan is the evidence; there is no work session and no grade. A learner
holds one entry per corpus, each on its own subject shelf:

```yaml
- programId: printed-activity
  corpusId: beeloo:maze
  subject: arts
  title: Maze
  target: 1
  activity: { platform: beeloo, kind: maze, level: 3, paper: letter }
  schedule: { daysOfWeek: [1, 2, 3, 4, 5] }
- programId: printed-activity
  corpusId: beeloo:sudoku
  subject: math
  title: Sudoku
  target: 1
  activity: { platform: beeloo, kind: sudoku, level: 3, paper: letter }
  schedule: { daysOfWeek: [1, 2, 3, 4, 5] }
- programId: printed-activity
  corpusId: beeloo:coloring
  subject: arts
  title: Coloring
  # icon: <name>       # optional: the disc's picture, a file in browser/home/icons/svg/;
                       # no default, so the shelf icon (arts: palette) otherwise
  activity: { platform: beeloo, kind: coloring, level: 1, paper: letter }
```

`corpusId` is the instance key (SetAssignments dedupes on programId+corpusId),
`target` is sheets per study day (1–5), `level` is the platform's own
difficulty step. Raising a child a level is an edit to the entry.

**Tracing character rotation.** Opt in on the enrollment to use every configured
character once per learner before another cycle begins. Case variants count as
one letter; different worksheet titles or themes do not bypass the rotation.
Existing issued sheets are identified from the platform's computed metadata.
Open sheets and replaced printed sheets count; failed unprinted reservations do
not. Ordinary lost-sheet reprints still use the held sheet.

```yaml
activity:
  platform: beeloo
  kind: tracing
  level: 4                  # upper/lowercase letter format
  paper: letter
  rotation:
    characters: ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789
    digitLevel: 3           # digit worksheets use the single-character format
    # supplementalIds: [...]  # explicitly include pages hidden by the source listing
```

The adapter loads and caches the complete catalogue with character metadata,
rather than a random sample. Missing metadata or an unavailable next character
stops issuance instead of silently repeating another letter. Page IDs remain
unique across the household because their printed QR identifies the page, not
the physical copy. A later cycle therefore needs another unused page for every
character; exhausted variants require new source content.

**Printing on a card tap.** An entry with `printOnCardTap: true` prints when
the learner taps their card, with no code and no ticket. The tap prints every
marked entry that meets today by its own schedule and is not yet done, in plan
order, *instead of* the agenda; once they are all done the tap prints the
agenda again. It is for a child who cannot read an agenda and does one sheet a
day. The answers reuse the card statuses: `activity_printed` when any sheet
came out, `agenda_suppressed` when every sheet printed moments ago (the reprint
cooldown below), `print_failed` otherwise. Each sheet logs
`school.card.sheet-tap` (`learnerId`, `corpusId`, `decision`, `code`).

```yaml
- programId: printed-activity
  corpusId: beeloo:coloring
  subject: arts
  title: Coloring page
  target: 1
  printOnCardTap: true
  activity: { platform: beeloo, kind: coloring, level: 3, paper: letter }
```

**Printing.** The agenda offers each entry as its subject's ticket
(`assignedProgramPlan.mjs`, unit `printed-activity:<corpusId>`). Scanning the
ticket calls `PrintedActivityProgramLauncher.launch`, which:

1. reprints the sheet this child already holds open in that corpus, if any (the
   lost-sheet path; nothing new is reserved);
2. otherwise picks a page uniformly from the platform's pages at that kind and
   level, excluding every page ever issued in the household on that platform
   (voided reservations excepted). Beeloo answers a random sample of at most
   250 pages, so when every page in the sample is excluded the launcher asks
   once more for a fresh sample before answering "No new pages left";
3. **reserves, then prints.** The issuance is written first; a printer error, or
   a print the adapter reports as unconfirmed, voids it (`voidedAt`,
   `voidReason`; the row is kept as evidence and is neither open nor history).

The store enforces two rules inside its write chain: a page is open for at most
one child (`PAGE_ALREADY_OPEN`), and a child holds at most one open sheet per
corpus (`CORPUS_ALREADY_OPEN`). So a double scan of the ticket reprints the
sheet already reserved, and a sibling racing for the same page gets a
different one.

**Reprint cooldown.** Every confirmed print records `lastPrintedAt` on the
issuance (`markPrinted`). A reprint inside the cooldown, which is
`printing.printCooldownMinutes` in `school.yml` (default 10 minutes, the same key
that debounces a session ticket), is refused with "That sheet just printed.
Check the printer tray." and logs `reprint-cooldown`. That includes the loser
of a double scan, whose sheet came out a moment ago. The launcher prints with
`printPdf` directly, so the household page quota in PrintService never sees
these jobs; the cooldown is the brake on a repeated ticket. Rows written before
`lastPrintedAt` existed read `issuedAt` instead.

A page is never re-issued in the household because the QR names
the page, not the copy: an old sheet in a drawer must not credit whoever holds
that page next.

**Counting.** The barcode config's `url_rules` claims the platform's QR URL for
the `worksheet` scan namespace (see
[Barcode scanning](../barcode-scanning/README.md)). School's handler
(`RecordPrintedActivityScan`) finds the open issuance for that page, completes
it on the **study day of the scan** (4am→4am household day; an open sheet never
expires), and prints a slip. Any scan on the household scanner counts, the
same trust posture as the agenda's bulk-print ticket: the grown-up holding the
paper is the authorization.

| Scan of… | Slip | Credit |
|---|---|---|
| an open sheet | "<Name>'s maze counted" | yes |
| a sheet already counted | none: logged as `scan-duplicate` only | no (idempotent) |
| a sheet whose reservation was voided | "Not counted" (`scan-voided`) | no |
| a platform page School never issued | "Not a School sheet" | no |

If the child's entry was removed before the scan, the credit still stands (the
sheet was valid when printed) and `school.printed-activity.scan-orphaned` is
logged.

A counted sheet is also announced on the `school` WebSocket topic as
`printed-activity-complete` (`learnerId`, `corpusId`, `kind`, `title`,
`studyDay`, `at`, `unitId`: the plan's `printed-activity:<corpusId>`). The status board steps that disc at once and re-reads the learner, the Portal
plays the **Sheet done!** ceremony (the child who cannot read the slip still
sees it counted), and the completion bridge re-checks the day, so a sheet that
finishes it turns the day green and opens what the day unlocks. A repeat scan
announces nothing. A failed announcement logs
`school.printed-activity.broadcast-failed`; the credit stands.

**Evidence** lives at `household/school/records/printed-activities/<learnerId>.yml`
(one file per learner, `issuances: [...]`). A corrupt file is side-filed to
`<learnerId>.yml.corrupt-<stamp>` before it is replaced, never overwritten in
place; household-wide lookups skip it and log
`school.printed-activity.lookup-partial`. The learner's own day status does not
skip it: a corrupt or unreadable log answers "Printed activity unavailable"
(`log-unreadable`), never a false "0 of 1".

**Wiring.** The platform's base URL is the `beeloo` key in `system/services.yml`;
without it School logs `school.worksheets.unwired`, the agenda shows the entry
as "Worksheets unavailable" (its standard unavailable state), and a ticket scan
answers "Worksheets are unavailable". The platform sits behind
`IWorksheetPlatform` (`3_applications/common/ports`); the Beeloo adapter
(`1_adapters/worksheets`) is the only code that knows Beeloo's field names.

**Main log events** (`school.printed-activity.*`, not exhaustive): `issued`, `unconfirmed`,
`reprint-cooldown`, `pool-exhausted`, `page-race`, `multiple-open`, `print-failed`,
`void-failed`, `mark-printed-failed`, `platform-failed`, `record-failed`,
`log-unreadable`, `scanned`, `scan-duplicate`, `scan-voided`, `scan-unmatched`,
`scan-refused`, `scan-orphaned`, `scan-failed`, `lookup-partial`,
`store-corrupt`.

**In the weekly review.** A counted page appears in the
[Weekly Review](../life/weekly-review.md#school-work) as an `activity` work
item, pictured by its own page. `GetLearnerWorkImage` (ref `activity:<issuanceId>`)
renders page 1 of the platform's **solution** PDF to a PNG (800 px wide), or
of the **printable** PDF when the page has nothing to solve (tracing,
coloring), and caches it on the media mount at
`school/beeloo-pages/<platform>-<externalId>.png`, so each page renders once.
The solution is the answer key, so only a completed, non-voided issuance is
served: an open sheet, a voided reservation, an unwired platform or a failed
render answers nothing (404) and the card shows a title card instead. Platform
and page ids that are not plain `[A-Za-z0-9_-]` names are refused before they
reach a file path. Events: `school.printed-activity.page-render` (`cached`,
`source`), `page-not-finished`, `page-unsafe-key`, `page-no-printable`,
`page-render-failed`, `page-cache-read-failed`, `page-cache-write-failed`.

**Known limit.** If a double scan's winner then fails to print and voids its
reservation, the loser (told "That sheet just printed") has no sheet coming.
Scan the ticket again for a fresh one. With the cooldown set to 0 the loser
reprints instead, and that copy has no open row, so its scan says "Not
counted".

## Operations CLI

The complete operational contract is in [School operations](./operations.md).
The examples below are the program-facing subset.

`node tools/cli/school.mjs ops` supports testing and household operations:

```bash
# Read only
node tools/cli/school.mjs ops status learner3
node tools/cli/school.mjs ops monitor learner3 learner4 --watch

# Prints the request; does not write
node tools/cli/school.mjs ops enroll learner3 \
  --syllabus come-follow-me-ot-2026-lower --teacher kckern

# Explicit mutation
node tools/cli/school.mjs ops rematerialize learner3 \
  --syllabus come-follow-me-ot-2026-lower --teacher kckern --apply
```

Mutations are dry-run by default, fetch current assignment revision for the
stale-write guard, and require `--apply`. Available writes
are `assign`, `enroll`, `rematerialize`, and `abandon`. Existing `school sim`
commands remain the deterministic simulation surface; `ops status/monitor`
cover live diagnosis. There is deliberately no generic “force complete” or
reward bypass.

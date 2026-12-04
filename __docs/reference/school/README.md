# School — reference index

[Portal design system and runtime contracts](./portal-design-system.md) describe the shared surface, layouts, controls, activity registry, resource lifecycles and integration boundaries.

> **Repository status:** the learner surface, curriculum/session lifecycle,
> assignments and whole-course enrollment, timed planning, agenda printing,
> quizzes and OMR, teacher console, feedback, repair, reporting, program
> integration, and Sentence Ladder are implemented on `main`.
>
> **Deployment status is separate.** A commit or push does not prove that a
> particular host is running it. Household content rollout and learner
> enrollment are also separate from runtime support. Check those explicitly in
> operations rather than inferring them from this page.
>
> **Not built:** syllabus-authoring UI, module-subset enrollment, per-learner
> pass bars, per-enrollment report-card rows, writing/composition delivery, and
> typing tutor, general PDF/EPUB reading.
>
> **Requirements (the whole programme):** `ops:docs/superpowers/specs/2026-07-21-portal-homeschool-requirements.md`
>
> **Roadmap (candidate future work, categorized):** `ops:docs/superpowers/specs/2026-07-21-school-module-roadmap.md`
>
> **Pen Pal — conversational language learning (proposed, not built):**
> `ops:docs/superpowers/specs/2026-09-11-conversational-language-program-design.md`
> — glossed agent chat over a shared lexicon service. Only its last phase is
> School-specific; the chat, gloss and dictionary layers are app-wide.
>
> **Enrollment and syllabi (whole-course path built):**
> [`enrollment.md`](./enrollment.md) — `school.course-enrollment/v2` exists and
> the planner and issue path honor it fully. `EnrollLearner`/`UnenrollLearner`
> now materialize/remove enrollments from a saved *syllabus* — a reusable set
> of arguments to `createCourseEnrollment` — through the whole-school matrix
> and its drawer, behind `teacherGate`. There is still no console UI for
> *authoring* a syllabus (`putSyllabus`/`archiveSyllabus` exist in the client
> with no caller), so a syllabus must be written by hand or via API before the
> drawer has anything to enroll from. Scope subsetting and the per-learner pass
> bar remain designed, not built.

> **Time-sensitive planning (runtime core built):**
> [`timing-and-priority.md`](./timing-and-priority.md) — household-owned event
> anchors, materialized enrollment timing, automatic deadline urgency, and
> temporary cross-subject focus days. Anchor/template editing remains
> hand-authored/API-driven. It deliberately separates availability, targets,
> scheduling priority, and durable learning evidence.
>
> **Cross-surface educational-technology audit:** [`edtech-research-audit.md`](./edtech-research-audit.md)
>
> **Formative learner/three-calculator pilot:** [`school-learning-pilot-protocol.md`](./school-learning-pilot-protocol.md)
>
## Start here

| Question | Canonical reference |
| --- | --- |
| What belongs in a learner's plan? | [Planning](./planning.md) |
| How do syllabi and frozen enrollments work? | [Enrollment](./enrollment.md) |
| How do dates, urgency, and catch-up work? | [Timing and priority](./timing-and-priority.md) |
| What does a holiday or a day at home still ask for (tiers, holiday activities, weekend scripture)? | [Day-off tiers](./day-off-tiers.md) |
| Missed work made up later in the week (`makeup:` config, the makeup sheet, grid and coin credit) | [Makeup work](./makeup-work.md) |
| How does today's paper and completion gate work? | [Agenda and completion](./agenda-and-completion.md) |
| How do children add books, finish, reread, and correct a finish? | [Reading shelf](./reading-shelf.md) |
| How are attempts graded and notes delivered? | [Assessment and feedback](./assessment-and-feedback.md) |
| What do progress, course grade, and status mean? | [Progress and reporting](./progress-and-reporting.md) |
| What can a grown-up actually do, and from which state? | [Teacher — every flow](./teacher.md) |
| Why is the board fast, what caches what, and what must a new write do to stay visible? | [Read performance](./read-performance.md) |
| How do I inspect or repair live state? | [Operations](./operations.md) |
| Something is broken right now — day-to-day troubleshooting, logs, hardware | [Day-to-day operations runbook](../../runbooks/school/README.md) |
| How do external programs plug in? | [Programs](./programs.md) |
| How can a School course execute in Fitness and return evidence? | [School-owned Fitness courses](../fitness/school-course-contract.md) |
| How does the sentence sequence work? | [Sentence Ladder](./sentence-ladder.md) |
| What happens when content or a collaborator is missing? | [Failure policy](./failure-policy.md) |
| What happens when a preschooler taps their card on the living-room reader? | [Reading sessions](./reading-sessions.md) |
| How does the after-school debrief work (outside-school learner: day account, AI follow-ups, preview silver)? | [School debrief](./school-debrief.md) |
| How does a child log a physical book they read off-screen, and how does a grown-up correct it? | [Reading log](./reading-log.md) |

The remainder of this file is the detailed subsystem inventory. The focused
pages above are authoritative for lifecycle vocabulary and current behavior;
historical wave narratives below are retained only when they explain an
existing constraint.

---

## Household data taxonomy

`data/content/school/` is the authored curriculum. Household-specific School
data has a separate, mutually exclusive layout under `data/household/school/`:

| Root | Holds | Does not hold |
|---|---|---|
| `school.yml` | Household policy, roster, levels, and device policy | Per-learner work or generated data |
| `plans/` | Reusable syllabi, academic periods, milestones, pass overrides, and each learner’s active course enrollments or standalone work | Today’s agenda or a worksheet |
| `runtime/` | Revocable tokens, pending queues, live review work, and resumable remediation | Issued work or long-term evidence |
| `records/` | Plan revisions, work sessions, issued worksheets, assessment scans, print events, attestations, notes, enrichment, and reassignments | Active/revocable runtime state |
| `artifacts/` | Generated documents, physical-card records, form maps, captures, and calculator files | Authored curriculum |

A course enrollment is one record inside a learner plan. An agenda is derived
from that plan; choosing an agenda item opens a work session; issuing paper
creates a worksheet record and a print artifact. Those are distinct records,
not successive names for an “assignment.”

### Worksheet read-along

An issued worksheet can include a second, six-digit **Read Along** panel code
in its lesson card. It opens a generic ordered read-along playlist, so the
same interaction can support scripture, audiobooks, or other narrated
material. Handler-owned state lives in `records/companions/`, separately from the
immutable worksheet and its OMR result. Each offering owns its participation
policy.

**`optional`** — the original behaviour, unchanged. Opened, position and
completed parts are recorded for information. It never affects the score, the
pass threshold, retry, or completion.

**`required`** — the worksheet grows a **gate row**, and a sheet whose gate row
is blank or wrong **does not pass, however well it scored**. The score itself is
still untouched: a ten-question sheet is still marked out of ten, and the gate
can only ever block, never subtract. Finishing the media releases a **finish
code** (a set of letters A–E) that the child writes into that row.

The two codes travel together and are not the same thing: the six-digit
**access code** OPENS the companion, the **finish code** is what finishing it
RELEASES. See [Print documents §8a](./print-documents.md) for the gate row, the
scoping rule that lets siblings share one code, and the naming trap.

The offering-level shape is deliberately small:

```yaml
companion:
  enabled: true
  participation: optional # optional | required
  handler: readalong # e.g. readalong, singalong, player, program, surface
  label: Read along # printed/action wording for this companion
  requireParts: all # how many parts must be completed; a positive integer, or `all`
```

Handlers own the action: they may mount a local renderer, open a player, print,
dispatch to a surface, or emit an application event. Progress is optional and
implemented only by handlers that have meaningful progress to record.

**`required` narrows both of those, and unit validation enforces it.** A gate
row has to be printable and its code has to be releasable, so a required
companion must sit on a unit with a `bank` or a `document`, and on a handler
that reports completion — today that is **`readalong` alone**. Every other
handler mounts a renderer and reports nothing, which would leave a child holding
a gate with no lock; publishing one is refused, naming the handler. An
`optional` companion has no gate and may use any handler.

**A gate row rides on a solo bank worksheet, and only there.** A lesson with a
required companion refuses to print through the composed-worksheet path (several
sessions on one sheet — it has to be printed on its own), and through the
tracked-quiz and legacy-document paths, which have no gate row to give. A card
carries exactly one gate.

Time-sensitive work follows the same boundary: a syllabus may offer defaults,
but an enrollment or standalone-work plan owns the resolved household dates and
priority. See [Time-sensitive School planning](./timing-and-priority.md).

A dated course, such as Come Follow Me, follows the calendar rather than a
learner's oldest unfinished lesson. This week's module comes first; missed
weeks remain available as catch-up (newest first) and never block a future
week. Future modules cannot be opened early.

---

## 1. What School is

The Portal — a repurposed Facebook Portal panel, touch-only, running FullyKiosk
— **is** the school device, the way the living-room screen is the TV. Its
screen renders the School app as its whole surface rather than a menu
containing a School entry.

A child claims a profile, works through material, and that work is recorded
against them. The household **is** the school: the roster is the full household
membership from `data/users/{id}/profile.yml`, not a separate list.

---

## 2. Implemented subsystem inventory

### Identity

A **soft, self-declared tap** — no PIN, no authentication. A child taps their
face to claim the device; identity is visible in the chrome and lapses after 10
minutes idle. Guest is session-only and never persisted.

Deliberately soft because mis-attribution is **repairable** rather than
prevented: a parent can reallocate credit later. That is also why every record
below is an individually attributable event, not a rollup — a rolled-up counter
cannot be split or reassigned after the fact.

Shared identity elements live in `frontend/src/lib/identity/`, extracted out of
the Piano Kiosk. **A module is not an export surface for other modules:** School
never imports from `__app_modules/Piano/`; both import from the shared home.

### Quizzes and flashcards

One canonical question-bank format. Banks live INSIDE their work:
`data/content/school/{subject}/{work}/quizzes/…​.yml`, and a bank id is the
path with the `quizzes/` container elided (`history/us-capitals/us-state-capitals`)
— see [authoring/content-layout.md](authoring/content-layout.md). `type`
describes how an item is **graded**; mode describes how it is **presented** —
so one bank serves both a quiz and a flashcard drill without duplicating
content.

Four item types: `multiple_choice`, `short_answer`, `cloze`, `matching`.

`school.question-bank/v2` is the authored-pool format for printable mastery
worksheets. A multiple-choice item stores one correct `answer`; a multi-select
item stores two or more correct `answers`. Both store incorrect options under
`decoys`, with 5–10 total answers and decoys per pool. A v2 item never authors
`choices`. At issuance the domain combines the fields, assigns bank-revision-scoped
option IDs, retains every correct option, and stores the exact visible subset,
order, A–E mapping, prompt, and source locator in an immutable issued snapshot.
Reprints reuse that snapshot; remediation may issue only missed item IDs with a
new subset/order. Grading therefore resolves against the issued snapshot, not
against mutable bank YAML. Existing v1 banks retain their original schema and
answer-key behavior.

For original parallel-practice courses, `reviewReference: {title, pages,
section}` names physical-book material that can reteach the assessed skill. It
is not a provenance claim. It is frozen into the issued item but omitted from
the question body; only a missed-question receipt reveals it. The enclosing
unit's `studyReferences` supplies the lesson-card version, with one `primary`
reference first and at most two `alternate` references.

A unit whose course runs on a weekly rhythm names its day in `weekday:` —
one of `monday`…`sunday`, case-folded, optional. It is metadata, never
ordering: `sequence` orders a module, and a course not built around named days
omits the field entirely. A lesson `title` is therefore what the lesson is
about (`Psalms 49, 50, 51, 61`), not where it falls in the week.

An item may add profile wording when the assessed fact and option pool are the
same but the learner needs different scaffolding. The base `prompt` remains the
required default. The author may use any compatible combination of:

- `prompt_by_profile` for a complete replacement;
- `prompt_prefix_by_profile` for a clue before the shared prompt; and
- `prompt_suffix_by_profile` for a clue after it.

At issuance, the worksheet combines them as prefix + replacement (or base
prompt) + suffix for `lower`, `upper`, `lower-3`, `upper-5`, or `upper-6`. The resolved
wording is stored in the immutable issued snapshot, so reprints and grading
remain faithful even if the author changes the bank later. This is the right
place for a lower prefix such as “Look on p. 132.” while the upper profile asks
the same question directly.

- **Grading is server-side**, for single-source logic rather than secrecy.
  Banks ship with their answers because flashcards must reveal them; this is
  explicitly not a security boundary.
- **A quiz is one pass** — each item asked once, then a score. Resurfacing
  would converge every score to 100% and destroy the completion signal courses
  depend on. A multiple-choice answer takes two taps on the same tile: the
  first arms it and says "tap again"; the second submits. Choosing another
  tile moves the arm, so an accidental kiosk tap is never irreversible.
- **A flashcard drill resurfaces** missed cards until they are got. Drilling
  and assessment are different jobs. Its third lane, **Show me again
  (doesn't count)**, rotates the card to the back without recording an answer
  or changing first-try/cards-seen totals.
- Short-answer matching is deliberately conservative: trim, collapse
  whitespace, casefold, nothing more. "St. Paul" vs "St Paul" is an explicit
  `accept` entry's job, not a clever matcher's.
- **Matching is all-or-nothing**, checked as a true bijection — unique lefts
  covering exactly the item's lefts. (An earlier count-based check let one
  correct pair repeated N times grade as fully correct.)

### The attempt log

`data/users/{userId}/apps/school/attempts/{YYYY-MM-DD}.yml` — append-only,
date-sharded, mirroring the economy ledger. Every answer is one event carrying
`attributedTo`.

Rollups are **derived, never stored**. The log is the source of truth, so a
later reassignment moves the evidence and the statistics together. The term
grid's per-day verdicts follow the same rule — a disposable, versioned cache
over an honest replay of each day; see [term-grid.md](term-grid.md).

#### In-memory parse caches (read speed, not stored state)

Several stores keep the **parsed** contents of their YAML files in memory and
parse a file again only when its signature (mtime, size, inode) changes. Every
write, by this process or any other, changes the signature, so a read is never
staler than the disk. Nothing derived is written, so the files on the volume are
unchanged. Callers get copies, so editing a returned object cannot corrupt
the cache.

| Store | Why |
|-------|-----|
| `YamlWorkSessionDatastore` (`records/sessions/`) | A learner's listing has no index (the learner is inside each file), so every `listForLearner` / `listOpenForLearner` read and reduced **every** session in the household. Now a listing is one stat per file plus the cached reduced row, and listings that start while a household scan is running share it (a board re-read lists one learner five times at once). A listing never joins a scan that started before an append through the store. Inside one cold read scope the scan is done once and shared by every listing in it (see [read-performance.md](read-performance.md#2-share-work-already-in-flight)); outside a scope every listing scans. |
| `YamlCurriculumDatastore` (`content/school/`) | `CurriculumAccess` rebuilds its snapshot every 15 s; each rebuild parsed all ~430 curriculum files twice (one pass synchronous). Edits are still seen on the next rebuild. |
| `YamlReviewQueue` (`runtime/review/`) | `listPending` (teacher day) read every live queue file synchronously on each call. |
| `YamlPianoAttemptStore` (piano, used by School's piano course) | Already cached, but cloned the whole history per call. `list`/`listRecent` take `shared: true` to get the cached records, deep-frozen, without cloning. `PianoLearningService.requirementStatus(es)` and the teacher day's piano activity use it; only the matching attempts are copied out. Pruning entries for deleted files walks only that user's cached files (it walked every user's on each listing). A listing still stats every file, but keeps each day folder's file list until the folder changes and reuses the sorted listing while every file resolves to the record it held (a ~1,900-file history went from ~45 to ~26 ms per listing). Records are parsed with js-yaml's YAML 1.2 core schema, not the `yaml` package: the same values, about ten times faster, which is what the first listing after a start pays for the whole history (2026-12-01). |
| `YamlLexiconRepository` (card-ladder word lexicons, media mount) | Every card-ladder deck read expands its lexicon, several times per agenda projection, and each expansion re-parsed and re-validated the whole word list (about 11% of a board refresh). The validated lexicon is kept; callers get copies, except deck expansion, which only reads it (`getLexicon(ref, { shared: true })`). |
| School's other YAML stores, through `adapters/persistence/yamlParseCache.mjs` | One shared, bounded cache (4,096 files, least recently used out) for files a board re-read used to parse again and again: a learner's assignment file (about sixteen reads per re-read), card-ladder status/day/tuning files, the language-study log and progress, learning-evidence days, the book log shelf, program-day files, the printed-activity issuance log (each status call parsed it again, synchronously; since 2026-12-01) and the term-verdict file. A read or parse failure is never kept; the stores that report corrupt or unreadable files fall back to their own uncached read on any failure, so those answers are unchanged. |
| `YamlLearningContentRepository` (decks, banks, documents, actions) | A lookup by id parses every file on its shelf to find the id. Each file's parse is kept; matches are still handed out as copies. |
| `YamlTokenRegistry` (`runtime/tokens/`, walk only) | `liveAccessCodes` walks every token record on each agenda build and preview (several hundred files). The walk keeps each record's parse; `get()` still reads the file. The records are stat'ed (and, when changed, read) 32 at a time and then handled in directory order: one at a time, the walk was ~150 ms of waiting per preview. |

Two more of the same kind, outside the stores: `offsetMinutesFor` (study-day
arithmetic) keeps each timezone's offset per UTC minute (every transition since
1970 falls on a whole minute), and the teacher day reads a learner's session
events side by side rather than one file round trip after another.

Measured 2026-11-30 against a copy of the household's own files (warm reads):
a learner's session listing went from 0.5 to 1.8 s down to about 20 ms, the
curriculum unit list from about 0.9 s to 70 ms, and a piano history scan from
about 260 ms (synchronous) to 42 ms. The status board refreshes each learner's
term, teacher day and agenda preview, and every one of them runs several plan
projections. Those were the reads that made `/teacher/day` and
`/lifecycle/learners/:id/{term,agenda/preview}` take 3 to 35 s and stalled the
event loop.

**One "is today done" computation per learner and day at a time.**
`GetLearnerDayCompletion.execute` shares a projection that is already running
for the same learner and study day, so the board's teacher day, term grid and
agenda reads, which arrive together, compute it once. Each caller gets its own
copy. Nothing is kept after the computation settles, so an answer is never older than a
computation that was already running when the read arrived. New completion
evidence for the learner (the term grid's `invalidate`, driven by
`onCompletionInputChanged` and calendar edits) stops a later read from joining
one that started before the evidence landed.

#### The day-read index (status board and teacher console)

The patterns, measurements and known limits across all these layers are on
[read-performance.md](read-performance.md).

`SchoolDayReadIndex` keeps the per-learner day answers the Portal status board
and the teacher console read, until new evidence for that learner arrives:

| Read | What is kept | Key |
|------|--------------|-----|
| `GET /teacher/day` (v2) | Each learner's evidence row: sessions, scans processed today, holds (`attention`), reflections, score totals, pending-review count and the day verdict (`dayCompletion`). The three activity reads (`readingActivity`, `pianoActivity`, `fitnessActivity`) stay live: game minutes and workouts announce nothing. | study day, and whether it was named (read as of that day) or live |
| `GET /lifecycle/learners/:id/agenda/preview?format=json` | The dry-run agenda as data (`previewData`: sections, day off, plan entries and errors, makeup) | study day (a dayless read is kept under the live study day), named or live |
| `GET /lifecycle/learners/:id/agenda/preview` (PNG) and the dry-run `GET .../agenda` | The rendered PNG bytes and filename (`previewPng`), never the document (it holds loaded images) | as above, plus the economy line and the printed name |

**What drops an answer.** Everything is driven by the learner's evidence:

- every School fact on the bus, through `onDayReadInputChanged`
  (`EventBusSchoolRealtimeAdapter`): the board's own `school` refresh events
  (all name their learner; a `record-changed` naming nobody drops everyone),
  `omr` `scan-*` outcomes, the `school.day-complete` gate turning, and every
  completion input (session outcomes, card-ladder and sentence-ladder days,
  piano lessons and challenges, assignment changes, fitness school attempts).
  `economy.coins-changed` drops only answers keyed with the economy line. The
  bus runs internal subscribers before the WebSocket broadcast, so a board that
  re-reads on an event always finds that learner's answers already gone;
- every successful non-GET request through the School router
  (`api/dayReadWriteObserver.mjs`), once the response finishes: the learner its
  path names (`/learners/:id/...`, `/users/:id/...`, `/gratitude|debrief/:id/day/...`),
  or everyone. The term grid's live rows are dropped by the same writes.
  Teacher writes that announce nothing (a note, an attestation, a
  reassignment) are covered this way. Story playback heartbeats
  (`/reading/progress`, `/reading/playing`, `/reading/session/ack`) and
  per-answer writes (card-ladder sitting items, flashcard heartbeat / review /
  preview, quiz answers, a lesson's `/position`, learning probes, mount acks)
  are skipped: they arrive every few seconds while a child works, and dropping
  everyone on each one left the cache empty all through study time
  (2026-12-01). The write that finishes the work (a sitting's close, a
  session's outcome) still drops, and announces itself;
- age: 30 minutes, the backstop for what nothing announces (a file edited on
  disk by another process, an episode added to a Plex course).

**Warm after a start.** A minute after boot, `WarmSchoolDayReads` reads each
learner's teacher day, JSON preview (the live study day, as the board names
it) and PNG preview once, one read at a time with an event-loop turn between
reads, so the first board refresh after a deploy reads kept answers instead of
every learner's cold projection at once (5-9 s on 2026-11-30). A failed read is
logged (`school.day-read.warm-failed`) and skipped; the run ends with
`school.day-read.warmed`. `DAYLIGHT_SCHOOL_WARM_READS=off` turns it off.

**Ready before the board asks.** The index tells listeners which answers an
invalidation dropped and whether anyone had read each one
(`onInvalidate`). `SchoolDayReadPrefetch` (wired in `lifecycle-runtime.mjs`)
recomputes that learner's live-day board answers on the next turn: the
teacher-day evidence row (`GetTeacherToday.prepare`, which skips the live
activity reads) and the JSON preview, named for the live day and live. The bus
runs this before the WebSocket broadcast leaves, so the board's re-read joins a
computation already under way or finds the answer kept. Only answers someone
read are refilled, so with nobody watching the chain stops after one
recompute; past days, PNGs and economy-keyed answers are left for their next
reader. Learners are prefetched one at a time; evidence that lands mid-round
queues one more round (the running answer is not kept). A failed read logs
`school.day-read.prefetch-failed` (warn); each round logs
`school.day-read.prefetched` (debug, with `durationMs`).
`DAYLIGHT_SCHOOL_DAY_READ_PREFETCH=off` turns it off. The index keys live in
one place (`dayReadKeys`), shared by the readers and the prefetcher.

**The backstop is refreshed, not waited on** (2026-12-01). The 30-minute age
used to drop an answer on the next read, which then paid the whole cold
recompute (0.5-0.9 s per learner on the loaded host). Every minute the
prefetcher asks the index for watched answers (settled and read since they
were computed) within 5 minutes of the backstop, or past it
(`dueForRefresh`), and refreshes the live-day keys it owns at low priority:
only when no evidence round is waiting, one learner per round, an event-loop
turn between rounds. A refresh marks its keys (`expectRefresh`) so its own read
computes a replacement while every other reader keeps the kept answer; the
replacement takes over when it lands, unless evidence dropped the answer
meanwhile (then it is never kept). A reader that finds the kept answer already
expired joins a refresh under way. A failed refresh keeps the kept answer until
its backstop. A replacement nobody reads is not refreshed again, so an unwatched
board stops after one refresh. Each refresh round logs
`school.day-read.backstop-refreshed` (debug), each replacement
`school.day-read.refreshed` (debug); `stats()` counts `refreshes`.
`DAYLIGHT_SCHOOL_DAY_READ_REFRESH=off` turns the refresh off (the prefetch
switch above turns off both).

A computation that was running when its learner's evidence arrived reaches the
readers that joined it but is never kept. Failures are not kept. Readers get
copies. The index serves display reads only: the day-complete and piano lesson
gates, the printed agenda, scans and the term grid compute their own answers,
so no credit or gate answer can come from it.

Measured 2026-11-30 on a copy of the household's files (all four learners,
every launcher wired, Plex structure served from memory): a learner's teacher
day went from 30-160 ms to 6-26 ms and an agenda preview from 110-470 ms to
1-11 ms once kept; a board refresh (4 learners x both reads, run together)
from 0.8-1.0 s to about 90 ms. A board re-read after one learner's event recomputes that
learner only. The answers were identical, field for field, cold, kept and
recomputed, for the live day and five named days.

The event re-read itself (one learner's teacher-day row plus the JSON preview
for the live day, after a `school` event drops them) was then cut by the parse
caches, the parallel token walk and session-event reads, the shared session
scan, the piano listing and the prefetch above. Measured 2026-11-30 on the same
copy, base and change run alternately on a heavily loaded host (load average
35-55): median 1.39 s wall / 0.95 s main-thread CPU before, 0.59 s / 0.48 s
after; at a load average near 9 the before figures were 0.1-0.46 s per learner
and the after figures 0.05-0.22 s. The prefetch adds the head start between the
bus and the Portal's request on top. Every teacher-day row, preview, day
verdict, piano lesson gate, session listing, token set and piano listing was
byte-identical before and after (451 answers: four learners, live and eight
named days, cold, kept and recomputed).

Quiz and flashcard tallies are **never merged**: one is server-graded evidence,
the other a self-report.

A guest grades normally and records nothing.

### Mid-quiz resume (sittings)

A signed-in quiz survives a dropped tab or a server restart:
`data/users/{userId}/apps/school/sittings.yml` holds one entry per bank —
mode, start time, bank content-rev, and the answers banked so far. Opening the
same quiz again resumes where it left off (the runner shows a "picked up where
you left off" chip; re-answering an already-banked item is refused), and the
sitting is deleted the moment the last item is answered. A deliberate restart
("Try again") opens with `fresh: true`, which wipes the sitting first; the
timed-out-session card's "Start again" deliberately does NOT, so its "your
finished answers are saved" promise actually resumes the run.

### Failed-quiz adaptive tutor handoff

A failed Catalog quiz with authored `remediation:` policy and concept-tagged
bank items can immediately offer **Get tutor help**. `POST
/api/v1/school/sessions/:sessionId/remediation-offer` accepts only the learner
and session identities. The server owns the rest: it verifies session
ownership and completion, reads durable answers, uses the immutable bank
snapshot, re-resolves the exact Catalog lesson/module, refuses content-revision
drift, evaluates the authored trigger, and mints or reuses the durable adaptive
remediation session. Neither answers nor answer keys round-trip through the
browser. The School shell opens `AdaptiveTutorPanel` with the returned session
id; modules without remediation policy retain **Review this lesson** as the
honest fallback.

A sitting is a **convenience, not evidence** — the attempt log stays the sole
record. That asymmetry sets every edge rule: sittings are quiz-mode,
signed-in, screen-transport only (paper grading and calculator imports never
touch them); one older than 24h or from an edited bank (content-rev mismatch)
is ignored and replaced; so is one that isn't an ordered **prefix** of the
bank's items — `answers[i].itemId` must equal `bank.items[i].id` for every
`i`, or a gap left by a failed mid-run write would otherwise land the
index-based resume on an already-answered item and loop on the 400 refusal
until the 24h TTL finally clears it; a corrupt file reads as "no sittings" and
refuses writes until cleared; and every sitting write is best-effort — a store
failure warns (`school.sitting.write-failed`) and never fails the answer.

### Where it lives

| Layer | Path |
|---|---|
| Domain (pure) | `__backend/src/2_domains/school/` — bank validation, grading, attempt factory |
| Persistence | `__backend/src/1_adapters/persistence/yaml/YamlSchoolDatastore.mjs` |
| Persistence (sittings) | `__backend/src/1_adapters/persistence/yaml/YamlSittingStore.mjs` |
| Application | `__backend/src/3_applications/school/SchoolService.mjs` — sessions, guest rule, mode contract, results fold, sitting resume |
| API | `__backend/src/4_api/v1/routers/school.mjs` → `/api/v1/school` |
| Frontend | `frontend/src/modules/School/` |
| Shared identity | `frontend/src/lib/identity/` |
| Screen | `data/household/screens/portal.yml` → `widget: school` |
| Config | `data/household/school/school.yml` |

Any screen's config YAML may carry an optional top-level `surfaceProfile: <surfaceId>` key naming which certified surface profile that screen presents as, resolved via `GET /api/v1/school/surfaces/profile?screen=<screenId>` (a bare `browser`/absent screen resolves the fixed `screen-browser` profile instead).

Sessions are **in memory by design**. A restart costs the rest of one sitting,
never a recorded attempt — those are already on disk.

**Design spec:** `2026-07-21-school-identity-quiz-design.md` (ops:docs/superpowers/specs/2026-07-21-school-identity-quiz-design.md)

### The home shell

School's landing surface is the **subject wall**: nine fixed paired subjects —
English & Literature, Writing & Typing, Language & Culture, Math & Money,
Science & Nature, Life & Skills, History & Geography, Scripture & Gospel,
Arts & Culture — in a 3×3 grid on the left two-thirds, each tile carrying an
inline-SVG shelf icon (`home/icons/`, household SVG Repo set), and a
meta rail on the right third holding the **student panel** (identity, up-next
action, latest score, done-for-today flip; tap = the full progress board), the
**Library**, and **Print** (worksheets, see Printing below). One home serves
claimed and unclaimed visitors alike — the student panel is itself the claim
affordance; when nobody is claimed it shows the household's **kid faces**
(roster filtered to under-18) as one-tap claim targets rather than a picker
button.

Subjects are the top level; the second level inside each subject is instances
of **reusable content frameworks** — a custom sentence-ladder program, Plex
materials with quiz gates, quiz/flashcard banks — and one framework class can
appear under any subject. Shelving is config-driven via a `subject:` field on
materials sources (`school.yml`) and bank YAMLs (distinct from banks'
free-form `topics` tags); language courses shelve under Language
automatically. A source may carry `subject_overrides` (a `material-id →
subject` map) for a mixed-subject Plex collection — one root holding a money
show and a science show — so each show lands on its own shelf. Untagged and
`reference` content lands in the Library, whose Practice group holds untagged
banks. An empty shelf renders greyed, not hidden. A tile never points at an
absent endpoint.

On a subject page, app and deck shelves sit in a 320px column beside posters. In
a band with no posters they take the full width, cards side by side
(`planBands` `fill`).

**Deep links.** Under `/school` (or `/app/school`) the URL tracks the
navigation level: `…/subject/<id>`, `…/subject/<id>/material/<materialId>`,
`…/library`, `…/library/material/<materialId>`, `…/progress`, `…/practice`,
`…/lang/<courseId>`. Opening a material URL lands straight on its unit
browser; browser back/forward re-parse the URL. Mounted as the Portal screen
widget there is no `/school` URL, so deep-linking is inert (home is the root).

**Video course browser.** A material's units render FitnessShow-style —
poster + context on the left, a thumbnail unit grid on the right — not a flat
list. Units carry a proxied episode `thumb`; completed units show a check,
locked ones a lock overlay, in-progress ones a resume bar.

**Quizzes on demand.** A `course` unit with no authored quiz bank does NOT
auto-satisfy its gate: the child can watch it, but the next unit stays locked
("… is waiting for its quiz — request one to move on"). The current unit's
info panel then offers **Request a quiz** — a signed-in child taps once to add
the unit to the authoring backlog (`POST /quiz-requests`; household list at
`data/apps/school/quiz-requests.yml`). Guests see the explanation but cannot
request. Authoring a bank bound to that unit (`unit: plex:<key>`) restores the
normal watch-then-quiz gate immediately.

Back steps one navigation level: runner → shelf → home → exit. The exit
control only exists when School is mounted as an app; on the Portal, where
School is the screen, home is the root and no exit affordance renders.

**Design specs:** `2026-07-22-school-nine-subjects-design.md` (ops:docs/superpowers/specs/2026-07-22-school-nine-subjects-design.md), `2026-07-22-school-home-topics-redesign-design.md` (ops:docs/superpowers/specs/2026-07-22-school-home-topics-redesign-design.md), `2026-07-22-school-materials-framework-design.md` (ops:docs/superpowers/specs/2026-07-22-school-materials-framework-design.md) §8

### The materials framework

Plex-backed material — video courses, audio plays, freestyle audiobooks — is
normalised into one model: a **material** with ordered **units**. Where content
lives is a *source* (`media-series` for collection→show→season→episode, `media-album`
for artist→album→track); how it behaves is a *category* (`course` sequenced,
quiz-gated, credited; `reference` free browse; `listening` records "finished",
earns nothing). Categories are a **closed set in code**; config only selects one
per source, and an unknown name fails closed to `reference` with a loud warning.

A quiz bank gains an optional `unit:` backlink to the Plex item it gates. Within
a sequential material, every unit after the first incomplete one is locked, and
a locked unit always names what to do (`Pass the quiz for “…” first`). A unit
with no bank has no gate — the escape hatch that lets quizzes be authored
incrementally. Completion is comprehension-based: `played` (≥ the configured
percent) AND the gate, derived fresh on every read from the progress store and
the attempt log — never stored as a flag, so reassignment keeps working.

Per-child playhead/percent lives at
`data/users/{id}/apps/school/material-progress.yml` via the shared progress
store (parameterised, Piano untouched); School reads raw playhead/percent only
and computes its own completion. The home grid grows one section per category
present in config; grid → detail → player, with the player wrapping the shared
Player from the consumer side and handing off to the quiz only through its
semantic `onPlaybackCompleted` callback. Explicit clear, dismissal, and playback
failure never start a gate quiz. Progress still flushes on exit, and a late
quiz-bank response is discarded after leaving the unit.

**Explicitly not built** (named deferrals, not gaps): the video forward-clamp
(the quiz gate is the enforcement; clamp is anti-skip UX), the readalong source
and readalong gate-step UI (banks may carry `readalong:` — validated and
preserved — but no configured content uses it; a gate runner meeting one treats
it as unsatisfied and warns), and coin/curriculum *consumption* of completion
(sub-projects 4 and 6 read what this framework records).

**Config:** `data/household/school/school.yml` `materials:` block — sources
(label, source, root, medium, category) plus `completion_threshold_percent` and
`quiz_pass_percent`. Boot-cached; config edits need a container restart.

### The program report interface

Every program answers the same four questions about a learner — **who has been
studying, how far along, how they are doing, what is next** — so the parent app
can build one board across all of them without knowing what any of them does.

A program implements `IProgramReporter`
(`3_applications/school/ports/IProgramReporter.mjs`): an `id`, a `label`, and
`summarize({ userId })` returning zero or more reports. It returns an ARRAY
because one program may run several courses for the same learner.

Metric kinds are a **closed set in code** (`2_domains/school/reporting.mjs`),
the same posture as `categories.mjs`: config selects from it, nothing invents a
new one. A program cannot emit a shape the parent has no renderer for, because
the shape does not exist. Adding a seventh kind is a code change in one file
plus one branch in `MetricTile` — deliberately not config.

| kind | payload | answers |
|---|---|---|
| `progress` | `value, total, unit` | how far along |
| `count` | `value, unit` | what you've done |
| `score` | `value` (0–1 ratio) | how well |
| `streak` | `value, unit` | consistency |
| `trend` | `points[{at,value}]` | direction |
| `duration` | `ms` | time spent |

A program emits whichever apply. A language course has a streak; a writing
assignment has a word count; **neither is obliged to pretend it has the other,
and `metrics: []` with `next: null` is a valid report.** Quizzes emit no `next`
precisely because nothing there assigns work — inventing one would put a
suggestion on the board indistinguishable from a real assignment.

Rules the contract holds to, each inherited from a decision School already made:

- **Derived on every read, never stored** — so a reassignment moves the
  evidence and the statistics together.
- **A blocked `next` always names the remedy.** A blocked step that omits one
  is surfaced *and* logged rather than dropped, because a silent lock is the
  real trap. This is the materials framework's quiz gate, generalised.
- **One failing program never blanks the board.** Each reporter is called in
  its own try; a malformed metric is dropped while its siblings survive.
- **A guest produces no report at all.**

Ordering answers "who needs attention" top-down: blocked, then active, then
idle, then not-started, then complete; most recently touched first within each.

| Layer | Path |
|---|---|
| Contract (pure) | `__backend/src/2_domains/school/reporting.mjs` |
| Port | `__backend/src/3_applications/school/ports/IProgramReporter.mjs` |
| Aggregate use case | `__backend/src/3_applications/school/GetSchoolReport.mjs` |
| API | `GET /api/v1/school/report[?userId=]` |
| Frontend | `frontend/src/modules/School/report/` |

Registering a program means adding it to the `reporters` array in the
composition root. `GetSchoolReport` gains no branch.

### Cross-surface learning progress and curriculum history

The program report above summarizes heterogeneous programs. The complementary
learning-progress model derives auditable facts from append-only evidence
across every surface. Its curriculum vocabulary is structural and follows the
School nomenclature: **Catalog → Subject → Course → Unit → Lesson → Module**.
Math, geography, chemistry, finance, and other subject names remain data.

`aggregateLearningProgress` returns totals, facets, requested flat breakdowns,
recent scores, follow-up actions, and `curriculumHistory`. The latter is a
nested overview/detail read model. Each node has a stable path key, structural
kind and ID, direct evidence count, descendant roll-up, latest activity, and
children. Nodes are ordered by latest recorded activity and then stable ID.
Evidence with no curriculum path is retained in an explicit `unscoped`
summary, never dropped.

A score is named for the child, never by its id: lesson, then unit, then course
(`browser/progress/scoreLabel.js`). Week, day and page codes are dropped, so
`cfm-w47-d3-hosea-10-11` reads "Hosea 10–11", and a printed worksheet's
`ws-ses-…` session id is never shown.

### Calculator-family progress is a projection, not a second School model

SchoolCalc is one optional surface of this same learning-progress capability.
The School application projects the selected calculator's eligible learners
into a bounded `SCG1` record; its TI-86 adapter renders the selected learner's
Catalog/Subject/Course/Unit/Lesson/Module evidence locally. It does not own
grading, progression, time semantics, or a subject-specific branch. QR and
cable arrivals return to the same School result-import/idempotency path.

**No calculator-family or wire-format vocabulary appears in domain or
application production code.** "TI-86", device-family names, and wire concepts
like write ordering belong in the adapter — `Ti86SchoolCalcCodec` and its
siblings — never in `2_domains/school/` or `3_applications/school/`. This is
enforced, not merely encouraged:
`tests/isolated/application/school/schoolcalcArchitecture.test.mjs` fails on any
such leak, alongside its checks that the School domain stays independent of
outer layers and that SchoolCalc use cases depend only on domains, ports, and
pure hashing. Feature work has drifted across this line before — a domain error
message and a wire-ordering concern both had to be moved back out — so treat a
failure of that test as a real boundary violation to relocate, not a test to
relax.

The adapter's 2026-08-03 owned-ROM MAME release gate exercises that projection
alongside Catalog browsing, a reader, local quiz scoring, durable result
queueing, and QR display. This is transport/client conformance evidence only;
it is not evidence of learning efficacy or physical relay readiness. The
reproducible harness is
[`__docs/reference/school/ti86-app/emulator-testing.md`](../../../__docs/reference/school/ti86-app/emulator-testing.md).

This tree is intentionally evidence-backed. Evidence for one lesson does not
prove that every authored lesson in its unit exists in the selected window, so
the tree does not invent parent completion, mastery, coverage, or “not
started.” Those claims require a separately supplied authored curriculum
outline. The application/API expose this same neutral contract to web, kiosk,
classroom/household roll-ups, and device adapters; a calculator codec may only
bound and format it.

| Layer | Path |
|---|---|
| Evidence/history model (pure) | `__backend/src/2_domains/school/progress/learningProgress.mjs` |
| Aggregate use case | `__backend/src/3_applications/school/GetLearningProgress.mjs` |
| API | `GET /api/v1/school/progress` |
| Frontend overview/detail | `frontend/src/modules/School/progress/` |
| TI-86 projection (adapter only) | `__backend/src/1_adapters/schoolcalc/ti86/Ti86SchoolCalcCodec.mjs` |

### Shared authored Catalog

The authored Catalog is a School capability, not a calculator feature. Its
validated hierarchy and hydrated Lesson projection are available when
`schoolcalc.enabled` is false. Web, print, and device products consume the same
`school.learning-lesson/v1`; only the last step into family bytes belongs to a
calculator adapter.

Mounted content is configured under `school.catalog`, independently of the
SchoolCalc transport product:

```yaml
catalog:
  content:
    root: content/school/catalog
    catalog_directories: [...]
    document_directories: [...]
    question_bank_directories: [...]
    action_directories: [...]
  access:
    unassigned: hidden
    guest: none
```

`access` translates the existing per-learner assignment records plus optional
address-prefix include/exclude rules. Empty ancestors are removed from list
results, and direct hydration of a hidden Lesson returns not-found rather than
revealing that it exists. The web client sends its selected learner on both
list and hydration calls; Guest uses the explicit Guest rule.

Tracked Catalog modules do not trust curriculum context supplied by a browser.
`OpenCatalogLearningSession` re-resolves the authorized Lesson, module, bank,
and required mode and derives Catalog/Subject/Course/Unit/Lesson/Module,
concept, area, classification, and tag evidence from the publication. It then
opens grading against the validated mounted bank snapshot. A forged client
context, bank ID, or mode therefore cannot misfile progress.

| Layer | Path |
|---|---|
| Catalog/module invariants | `__backend/src/2_domains/school/catalog/` |
| Neutral ports/hydration/session use cases | `__backend/src/3_applications/school/ports/`, `catalog/`, `GetLearningCatalog.mjs`, `OpenCatalogLearningSession.mjs` |
| YAML and assignment-policy adapters | `__backend/src/1_adapters/school/catalog/`, `__backend/src/1_adapters/school/config/` |
| Generated catalog sources + composites | `__backend/src/3_applications/school/sources/` |
| Independent wiring | `__backend/src/5_composition/modules/schoolCatalog.mjs` |
| API | `GET /api/v1/school/catalogs`, `GET /api/v1/school/catalogs/:address`, `POST /api/v1/school/sessions` |
| Web | `frontend/src/modules/School/catalog/` |

#### Generated catalogs (the anatomy shelf)

`GetLearningCatalog` and `BuildLearningLesson` each take ONE catalog repository
and ONE content repository, not a registry. Additional sources therefore join
the authored YAML ones behind `CompositeLearningCatalogRepository` /
`CompositeLearningContentRepository`
(`__backend/src/3_applications/school/sources/`), which merge several sources into
the same two port shapes. Precedence is **first-wins in the order given, authored
YAML first** — so a hand-authored catalog or document always overrides a
generated one of the same id, and the projection can be corrected without a code
change. A source that throws is logged and skipped, never allowed to blank the
authored curriculum.

`ExerciseLibraryCatalogSource` is the first such source. It projects the shared
exercise-reference corpus (see `__docs/reference/fitness/`) into an anatomy shelf:

| Corpus | Catalog |
|---|---|
| muscle group (12) | unit |
| muscle (38) | lesson |
| muscle `fullDescription` | a `lecture_notes` document, one `prose` block per paragraph |
| exercises targeting the muscle | an `examples` module (prompt + instruction steps) |
| equipment (29) | one `equipment` course holding a single guide lesson |

```yaml
catalog:
  exercise_library:
    enabled: true
    catalog_id: anatomy
    max_examples_per_muscle: 6   # the corpus has up to 197 for biceps
```

Two constraints shape the projection:

- **Block types are chosen for what the reader renders.**
  `LearningContentReader` handles `table`, `worked_example` and `formula`, and
  falls through to `<p>{block.text}</p>` for everything else — so `definition`
  and `asset` blocks validate but render **blank**. The projection emits `prose`
  and `heading` only, and omits exercise demo images rather than shipping
  invisible `asset` blocks. (`assetId` is a `REFERENCE_ID`, which cannot express
  the corpus's mixed-case, parenthesised, percent-encoded media paths anyway.)
- **An invalid catalog is worse than no catalog.** `GetLearningCatalog` throws on
  any invalid catalog, which would blank `/catalogs` for *every* catalog. The
  source therefore validates its own projection with `validateLearningCatalog`
  before publishing, and publishes nothing — logging
  `school.catalog.exercise-library.empty|invalid|failed` — when the corpus is
  missing, empty, or unreadable. Groups with no muscles are dropped for the same
  reason (`validateUniqueList` rejects empty lists).

Generated lessons are subject to the same `access` rules as authored ones, and
the defaults (`guest: none`, `unassigned: hidden`) hide them. Reference shelves
must be granted explicitly — see `catalog.access` in the household `school.yml`.

### Cross-surface calculator continuation codes

An authored Catalog module may declare `continuationCode`: a unique six-digit
module route in the range `000000`–`249999`. A School surface can ask the
application for a learner-scoped, six-digit **Continue on calculator** code;
the TI-86 enters it through its Home `CODE` action and opens the installed
target directly. The route is a convenience deep link, never authentication or
authorization: possession of the number grants no server access and does not
alter progress by itself.

The pure School contract reserves four explicitly configured, stable learner
slots. It combines the slot and authored route into the complete decimal
space, then applies a reversible affine permutation. This keeps all six-digit
codes usable and evenly distributed without a server lookup or arithmetic that
the TI-86 must reproduce. The Calculator adapter receives a compact installed
index (`SCCO` / `DSCODE`) of only currently available routes. It verifies the
current Catalog generation before resolving a code, so a stale, uninstalled,
or wrong-device route safely reports **NOT INSTALLED — SYNC** rather than
opening an arbitrary lesson.

This is shared School behavior, not a TI-86 curriculum branch: web and kiosk
surfaces request the same application use case and may present the code beside
any eligible module. The device adapter only formats its fixed codebook and
maps its resolved hierarchy back into the generic Catalog runtime.

| Layer | Path |
|---|---|
| Pure six-digit encoding | `__backend/src/2_domains/school/continuationCode.mjs` |
| Learner-slot application use case | `__backend/src/3_applications/school/IssueSchoolContinuationCode.mjs` |
| HTTP route | `GET /api/v1/school/continuation-code?learnerId=&moduleCode=` |
| TI-86 offline codebook adapter | `__backend/src/1_adapters/schoolcalc/ti86/Ti86ContinuationCodebook.mjs` |
| TI-86 `CODE` interface | `_extensions/ti86-app/src/schoolcalc.asm` |

### Sentence Ladder

A revival of KC's 2016–2017 `korean.kckern.info` drill app, rebuilt as a School
program. Each sentence climbs a **four-rung ladder, one rung per day**:
`repetition` (shadow it) → `dictation` (type the target) → `recording` (say it)
→ `interpretation` (type the meaning). A day's work is *N brand-new sentences*
plus *everything that cleared rung k yesterday and not yet rung k+1*.

Deliberately **not** SM-2: no ease factors, no intervals, nothing grades. A
sentence is seen four times, in four cognitive modes, on four days. The only
pacing knob is new-sentences-per-day.

- **The queue is derived from the attempt log on every read, never stored.**
  This is the fix for the failure that killed the original: the queue lived in
  a `user_queue` table, a server migration lost the writes, and a real user's
  progress silently froze for weeks. Derived state cannot desynchronise from
  its own evidence.
- **A study day runs 4am→4am**, not midnight→midnight, so a session past
  midnight is the same day. Opening the ladder after the boundary rolls a
  finished day forward by itself. A learner who has finished can always start
  the next set, even the same day, but never while the credit queue still has
  work in it. See `sentence-ladder.md` §Rollover.
- **Transcription accuracy is recorded but gates nothing.** A wrong dictation
  still graduates; the diff is for the learner's review. Consistent with "No
  second gate anywhere".
- **Rungs are defined over roles, not languages.** `source` is the language the
  learner has, `target` the one being acquired; the corpus binds them
  (`source: EN, target: KR`) and sentence text is keyed by language code. A
  Spanish course, or a reversed course, is a corpus file plus an adapter — no
  domain change.
- **Agenda status is scoped to the program instance.** The planner preserves
  each unit's `programInstance`, status maps key `program + instance`, and the
  language launcher reads only that corpus. Progress or an outage in one
  language therefore cannot masquerade as the status of another.
- **Capability filtering, per language.** `textInput` is a list of language
  codes rather than a boolean, because `dictation` needs a target-script IME
  while `interpretation` needs only the source script; a US keyboard satisfies
  one and not the other. A rung the device cannot perform is removed from the
  chain and sentences **graduate across the gap** — it is never rendered as a
  dead input. Script availability cannot be detected by any web API, so it is
  declared per device and defaults to assuming nothing.
- **Legacy import from the recovered database.** The 2016–2020 MySQL dump
  survived (`dbbackup/2020-12-01/glossika.gz`) and carries the whole history:
  **5,348 events across all four rungs**, real day numbers (KC 1–59, parent-two
  1–119), and **2,655 typed answers**, all scored on import so the Review diff
  has something to compare against. `import-db` supersedes the earlier
  mtime-based reconstruction, which could only recover 519 undated recordings.
  Because the queue is derived, both learners resume at their exact 2019/2020
  positions.
- **Two sources, one corpus.** Seq 1–3000 are the commercial course read by
  native speakers; 3001–4143 came from a later wordbook import whose audio was
  **TTS**. Each sentence records its `origin`. They share one corpus because
  the 2016 app drove both up a single ladder with one sequence and one day
  counter — splitting them would invent a division the history never had.
- **A sentence with no audio is history, not work.** 818 have no recording;
  every rung's prompt is audio, so `buildDayQueue` takes a `playable` set and
  never queues them — while still counting them as studied, so they are not
  re-admitted as new material either.
- **Re-run ownership is `source`.** An event carrying a source marker is
  imported evidence and may be replaced by a later import; an event with no
  source is live study and is always preserved.

**Glossika is a vendor, not domain vocabulary** — the 2016 app already drove
Naver Wordbook sentences up the same ladder. The pedagogy is the domain; the
supplier is an adapter.

| Layer | Path |
|---|---|
| Domain (pure) | `__backend/src/2_domains/school/language/` |
| Persistence | `__backend/src/1_adapters/persistence/yaml/YamlLanguageStudyDatastore.mjs` |
| Application | `__backend/src/3_applications/school/SentenceLadderService.mjs` (legacy module remains an import alias) |
| API | `__backend/src/4_api/v1/routers/sentenceLadder.mjs` → `/api/v1/school/sentence-ladder` (`/language` is deprecated) |
| Frontend (sentence-ladder pedagogy) | `frontend/src/modules/School/Programs/SentenceLadder/` |
| Legacy dump reader | `__backend/src/1_adapters/glossika/LegacyDumpReader.mjs` |
| Ingest CLI | `tools/cli/glossika.cli.mjs` (`import-db` is authoritative) |
| Corpus | `data/content/school/language/{corpusId}.yml` |
| Per-user | `data/users/{id}/apps/school/language/{corpusId}/` (progress + append-only log) |
| Media | `media/school/language/{corpusId}/` (audio + per-user recordings) |

**Design spec:** `2026-07-21-glossika-program-design.md` (ops:docs/superpowers/specs/2026-07-21-glossika-program-design.md)

### Geography / interactive quizzes

Two item types extend the quiz engine beyond text answers: **click a region of
an image** and **pick among images**. Both are built asset-agnostic — nothing
map-specific lives in the engine, only in the content that configures it.

- `region_click` — click a region of a **clickable asset**: any SVG whose
  regions carry a stable region id. A US states map is the shipped instance;
  the renderer imposes no map-specific code, so a different clickable SVG (a
  diagram, a keyboard) is a new asset, not new engine work.
- `asset_choice` — pick among choices that each carry a label, an image, or
  both. World flags are the shipped instance (an image prompt, text choices);
  the reverse shape (text prompt, image choices) is the same item type.

Both grade by **strict `===`** against the item's `answer` — no
normalization, unlike short-answer/cloze, because the value is a
machine-generated id (a region code, an ISO code), never free text a child
might mistype.

**The content pipeline is generation, not per-question authoring.** A mounted,
hand-maintained **dataset** is the source of truth. A generic **bank recipe**
declares the bank ID/title, entity dataset, item type, prompt/image templates,
answer field, distractor field, collections, topics, and subject metadata. A
pure subject-neutral generator turns one recipe plus entity rows into a full
question bank with stable item IDs and seeded distractors. A filesystem adapter
loads recipes/datasets from the configured content mount, synthesizes a bank on
first read, and caches it. Subject names, collection names, ID namespaces, and
entity fields are data; the domain/application contains no geography branch.

`SchoolService` tries injected generic bank sources before its ordinary bank
lookup and lists their summaries by a caller-supplied collection. The outer
Geography API/UI selects the `geography` collection and maps `summaryId` to its
presentation's `deckId`; that specialized surface does not leak inward.

**`drill` is a third session mode**, alongside `quiz` and `flashcard`: it
grades server-side immediately like `quiz` (each answer returns
correct/expected) but **resurfaces missed items** like a flashcard drill, and
records into its **own reporting lane** — never the `quiz` lane. This
matters because quiz completion gates course progression; a drill that
converges every score toward 100% by resurfacing would corrupt that signal if
it landed in the same lane as one-pass quizzes. Drill attempts count toward
"sets attempted" headline stats but are excluded from a student's
latest-score summary — drill is practice, not an assessment.

### Chess

**Chess is an app tile on the Arts & Culture shelf**, registered the same way
Typing and Geography are (`SUBJECT_PROGRAMS` in `home/SubjectPage.jsx`, opening
a top-level section at `/school/chess`). It is a curriculum, not a game surface:
eight units from naming a square to beating an opponent, thirty lessons,
each with a live board.

The honest state is visible in the interface. Every lesson carries a
`status` derived from whether its teaching steps are written, and an unwritten
one renders with an **Outline** flag and says so on opening — the board is live
and explorable, but nothing pretends a lesson exists that does not. That is the
same discipline as a greyed empty shelf: the shape of the course is a real
claim, the content is not yet.

Lessons come in three kinds — *watch* (play through a line), *try* (find the
move), and *play* (a full game against the bundled opponent, at three
difficulties). The board and the rules are shared with the piano kiosk's Piano
Chess rather than reimplemented: `frontend/src/modules/Chess/ChessBoard.jsx`
renders both, and the rules come from `shared/gaming/rulesets/chess/`. School passes
algebraic coordinates; the kiosk passes chord names for the same squares.

| What | Where |
|---|---|
| Curriculum (units, lessons, kinds) | `frontend/src/modules/School/chess/chessCurriculum.js` |
| Course shell | `frontend/src/modules/School/chess/ChessLessons.jsx` |
| Board (shared with the kiosk) | `frontend/src/modules/Chess/ChessBoard.jsx` |
| Rules and opponent | `shared/gaming/rulesets/chess/` |

## Teacher check-in workspace

The teacher workspace uses the work session's persisted `studyDay`, not the
time a card happened to be scanned. `GET /api/v1/school/teacher/day?studyDay=YYYY-MM-DD`
returns `school.teacher-day/v2`; late scans and grade corrections are listed
once under `processedToday` while scores remain on the original study day.
`/teacher/today` remains the compatibility array endpoint.

Teacher session reads (`school.teacher-session/v2`) join the immutable
worksheet, original and effective scores, review/OMR evidence, answer-card
capacity, generated result images, curriculum taxonomy, progress, and reward
reconciliation. Result PNGs are deterministic rendered artifacts—not photos
of a scanned card. Course, lesson, and learner-course context routes back the
canonical teacher URLs under `/school/teacher/curriculum/` and
`/school/teacher/students/`.

The learner timeline (`school.learner-timeline/v1`) and the `/review/learner`
feed join the curriculum catalog at read time, so History rows and feedback
entries carry lesson/course titles and posters; session records store only
ids. The feedback lane rolls consecutive same-session verdicts into one
expandable summary; machine grading is never attributed as if it were a
person.

**Where artwork comes from.** A course id is resolved to a poster in one of
three ways, and the vocabulary is shared by the launch card, the agenda and
the teacher day view: a plain curriculum id is served from the course's own
package (`media/school/<subject>/<work>/poster.jpg`, declared by `poster:` in
the course config); `plex:<ratingKey>` resolves through the household image
proxy; and `program:<programId>` is served from
`media/school/programs/<programId>/poster.jpg`.

The third exists because a program is not a course. The reading shelf has
artwork but no units, no sequence and no course enrollment, and minting a
course to carry a picture would put a unit-less entity in front of the catalog
gate, the gradebook and enrollment. A program therefore keeps its own identity
and names itself with the `program:` scheme — the same move `piano-course`
already makes with `plex:`.

The `program:` scheme takes a second, longer form —
`program:<programId>:<instanceId>` — served one level down from
`media/school/programs/<programId>/<instanceId>/poster.jpg`. It exists for a
program whose picture belongs to what a learner is enrolled in rather than to
the program itself: the sentence ladder is one program with one corpus per
language, and a single picture on the program would put a Korean cover on a
Spanish card. Both segments are validated by the same curriculum-id rule,
because an instance id is a path segment like any other. A program with one
face (the reading shelf) keeps the short form.

A missing poster is a 404 in every one of the three, never a generated
substitute, and every surface draws its own calm placeholder instead.

Console information architecture: the Curriculum page is a course-card
catalog; lessons and pass bars (including a bulk course-level set, written
through the per-unit override store) live on the per-course drill-in page.
"The whole school" enrollment matrix renders once, on the catalog page,
transposed — courses as rows, students as columns — with a legend and an
unassigned-course count. The dashboard is the Today digest plus a compact
backlog-count strip; the Action queue owns the item-level review/print/quiz
lists. Every learner's roster card carries a one-tap link to that day's printed
agenda — the child's paper is what a parent reaches for before deciding whether
to open anything else, so it sits on the card, not behind the disclosure.
Expanding a learner shows the whole day as a grid of
lesson cards — done work with its score as green-check/red-cross
marks plus a percentage, planned-but-unstarted offers, deferred/blocked
subjects, and unplanned extras — built by joining the digest row with the
learner's agenda preview (one lazy, non-recording read per expand) through the
same day-join the day record uses. The grid waits for that read rather than
growing rows under a teacher mid-scan, and every card slot — the 2:3 poster
frame above all — is reserved at full size before its content exists, so
nothing on the grid moves or resizes once art loads or fails. Each graded card
carries small worksheet (PDF) and result-receipt icons whose links ride the
digest itself: the digest derives artifact URLs from session state at read
time, so the dashboard never pays a per-session document fetch to show them.
There is exactly one destination behind each icon, so there is no interstitial:
the icon IS the artifact. The drill-in also offers one link into the full day
record. Destructive flows are two-tap arm→confirm everywhere (enrollment
changes included), the curriculum-exceptions form starts neutral, and the
period-close control lives with the closed periods below the live report
card.

Published `school.course/v2` packages require `poster: poster.jpg`. The asset
must be a contained JPEG; runtime never reads the source PDF/EPUB. Use
`node tools/scripts/school/build-course-posters.mjs` to normalize the published
catalog to 1200×1800 sRGB artwork.

The poster BYTES live in the media tree, at
`<mediaDir>/school/{subject}/{work}/poster.jpg` — the same shelf/work path as
the content tree, beside the work's source PDF. `poster: poster.jpg` in the
course index names the file, not its tree. The split is deliberate: the content
tree holds what an author writes and reviews, and a megabyte of cover scan is
neither, so keeping it out leaves a course's authored YAML diffable.

Curriculum exceptions are append-only `school.curriculum-exception/v1`
records. `excused` and `replaced` satisfy a learner's planner gate without a
grade or mastery; `deferred` stays outstanding. Global `paused` is restricted
to defective, garbled, missing, broken, or inappropriate content and blocks
new agendas, sessions, printing, remediation, retries, and reprints while
leaving already printed work scannable and auditable. Retraction resumes the
content without deleting its history.

**The Geography topic grid** is an app tile on the **History & Geography**
subject shelf — the same mechanism the Typing tile uses to sit on Writing &
Typing — not a fixed top-level subject of its own. Opening it fetches the
deck list from a decks endpoint and renders one tile per deck; a deck with no
shipped content yet renders greyed and unclickable rather than being hidden
(same "an empty shelf renders greyed, not hidden" rule as the subject wall).
Launching a deck goes through the same identity-claim gate as the rest of
School — an unclaimed child is prompted to pick a profile first, so a drill
is never recorded against nobody.

The drill itself runs in a graded, resurfacing runner: each answer grades
immediately; a miss flashes the correct answer (the map highlights the right
region; the flag choice highlights the true match) and requeues the item; a
correct answer drops it. The session ends with a mastery summary. An
unrecorded answer (a transient save failure) is never silently dropped or
counted as mastered — it requeues as not-yet-mastered and a banner surfaces
the failure, the same "failures are never silent" rule the rest of School
holds to.

**Adding a new geography deck is content, not engine work:** add a row to the
dataset (or reuse an existing one) and one recipe line — deck id, title,
entity source, item type, prompt template, answer/distractor fields. No code
change.

**Reusing the framework for a non-geography interactive quiz is the same
shape.** For a region-click quiz: a new clickable SVG asset (each region
tagged with a stable region id) plus a small dataset naming each region and
its answer. For a choice-among-images quiz: new images plus a dataset naming
each choice's value and label. Neither touches grading, validation, the
runner, session plumbing, or reporting — only the shipped geography *decks*
are geography-specific; the item types, the clickable-asset renderer, and the
choice renderer are not.

| Layer | Path |
|---|---|
| Domain (pure) | `__backend/src/2_domains/school/grading.mjs`, `questionBankValidation.mjs` — `region_click`/`asset_choice` grade + validate |
| Domain (pure) | `__backend/src/2_domains/school/generatedBanks/` — subject-neutral recipe projection and seeded distractor sampler |
| Adapter | `__backend/src/1_adapters/school/generated-content/GeneratedBankSource.mjs` — mounted-data load, synth-on-read, memoized per bank |
| Content | configured `data/content/school/generated-banks/` mount — `recipes.yml` plus referenced datasets |
| API | `GET /api/v1/school/geography/decks` (`__backend/src/4_api/v1/routers/school.mjs`) |
| Frontend renderers | `frontend/src/modules/School/quiz/clickable/ClickableAsset.jsx` (+ `assets/`), `frontend/src/modules/School/quiz/items/RegionClickItem.jsx`, `AssetChoiceItem.jsx` |
| Frontend flag assets | `frontend/src/modules/School/geography/flags.js` (+ `flags/`) |
| Frontend geography module | `frontend/src/modules/School/geography/` — `GeographyGrid.jsx` (topic grid), `GeoQuizRunner.jsx` (graded, resurfacing runner), `useGradedSession.js` (shared session plumbing, `GeoQuizRunner`-only) |

Asset licenses are recorded next to the assets themselves (the clickable
US-states SVG and the flag set each carry a source + license note in their own
folder).

**Design spec:** `2026-07-23-interactive-geography-quizzes-design.md` (ops:docs/superpowers/specs/2026-07-23-interactive-geography-quizzes-design.md)

### Printing (worksheets on the kitchen laser printer)

A child finds a worksheet in School and prints it themselves on the household
laser printer. The whole feature exists to make that self-service *without*
becoming a way to print a ream of paper unattended — so a **rolling page quota
with grown-up approval** is the spine, not an afterthought.

**The quota decides three ways** (`evaluatePrintQuota`, pure domain). Over a
rolling window (default **5 pages / 60 min**), a request is:

- **allowed** — within budget: prints immediately and logs the pages;
- **needs approval** — would exceed the budget: prints *nothing*, files a
  pending request for a grown-up;
- **denied** — a single job over the per-job hard cap (default 20 pages):
  refused outright, because approval is for "a bit much", not "the whole book".

The window is a strict rolling sum of the child's own recent jobs; a job
exactly `windowMinutes` old has aged out. `remaining` is budget-minus-used
*before* the request, which is what the on-screen banner shows.

**A printable resolves to a PDF two ways** (config-declared in `school.yml`
`printables:`):

- `type: bank` — an existing quiz bank rendered as a **worksheet PDF**
  (`WorksheetRenderer`, pdfkit). The same bank that drives an on-screen quiz
  becomes paper: numbered questions, lettered multiple-choice options, ruled
  lines for short-answer/cloze, two columns for matching. **Answers are never
  printed** — it is the worksheet, not the key (the on-screen quiz is still
  where grading happens).
- `type: pdf` — a file from `data/household/content/worksheets/`.

Page count is resolved per printable (rendered for a bank, sniffed from the PDF
for a file) so the picker can show it and the quota can price it.

**Approval is adult-only and never self-served.** An over-budget request
becomes a pending entry; a **grown-up** (roster member ≥ 18 by `birthyear`)
approves or denies it. Approve re-renders and prints the job and logs it with
`approvedBy`; deny drops it, printing nothing. A child cannot approve their own
print — the check is in the service, and the frontend only shows the approvals
panel to an adult. The pending queue is one household list; a future Telegram
hook can approve from the same API without a frontend.

**A guest cannot print** — no identity, no attribution, nothing to meter. The
button tells them to sign in and the service also rejects a guest request.

**Transport: raw JetDirect (port 9100), not IPP.** The kitchen Brother
HL-L2460DW's IPP does **not** accept a PDF — it advertises only `image/urf` +
`image/pwg-raster` + generic `application/octet-stream`, rejects
`application/pdf` (IPP status `0x040a`) and hangs on an octet-stream PDF (its
auto-detect can't parse PDF). Its built-in **PDF Direct Print on port 9100**
renders the PDF as-is. So `LaserPrinterAdapter.printPdf` streams over 9100 and
resolves on *flush* (JetDirect is fire-and-forget and often leaves its half of
the socket open after receiving a job — waiting on socket `close` hangs until
the idle timeout even though the job printed). IPP (port 631) is retained for
`getStatus`/`ping` only, where its structured Get-Printer-Attributes is clean.
No CUPS, no client-side rasterization, no npm printing dependency.

The adapter is **dumb transport** — it pushes bytes and reports state. Every
policy decision (quota, approval, who-may-print) lives in `PrintService`, per
the layer rules. The printer host defaults to the `kitchen-printer` entry in
`devices.yml`; `school.yml` `printing:` need only opt in and can override
limits.

#### Duplex: supplied by the printer, not by the job

**Double-sided output comes from the printer's own `sides-default`, not from
anything the job carries.** The adapter deliberately sends no `sides` attribute
at all, and the document arrives duplexed because the device is configured to
duplex everything.

That is not a design preference — it is what this firmware permits. The
HL-L2460DW advertises a complete, spec-shaped `sides-supported:
["one-sided","two-sided-long-edge","two-sided-short-edge"]`, and then rejects a
Print-Job with `0x0505 server-error-temporary-error` the instant a `sides`
attribute is **present at any value — including its own `sides-default`**.
Measured against the physical device with Validate-Job (no paper produced):

| job attributes | result |
|---|---|
| no `sides` attribute | accepted, `0x0` |
| `sides=one-sided` | rejected, `0x505` |
| `sides=two-sided-long-edge` | rejected, `0x505` |

That is why `sides` is first in `negotiate.mjs`'s `JOB_ATTRIBUTE_TRIM_ORDER`:
the Validate-Job negotiation drops it before anything physically consequential,
so the job is accepted at all. See Transport above for how that negotiation
works and why it exists.

**Setting it.** Duplex is a device setting, changed at the printer — its web UI
(2-sided Print → Long Edge) or front panel (Settings → Printer → 2-sided). It
is not in `school.yml` and cannot be set from this codebase. Read the live value
over IPP without printing anything:

```
GET_PRINTER_ATTRIBUTES → decoded `.attrs`   (note: `.attrs`, not `.attributes`)
  sides-default   = ["two-sided-long-edge"]   ← duplex is on
  sides-supported = ["one-sided","two-sided-long-edge","two-sided-short-edge"]
```

**The layout already assumes it.** `DocumentPdfRenderer` alternates the binding
gutter by page parity for duplex archetypes independently of any printer
setting — so a worksheet is laid out for double-sided binding whether or not
the device is currently duplexing. A printer left on `one-sided` therefore
produces pages whose gutters alternate for no reason; that is the visible
symptom of the device default having drifted.

**`duplex` still travels with the job, but only drives reporting.**
`printPdf({ duplex: true })` never changes the wire format. It makes the
adapter read the printer's real `sides-default` and log which of two truths
applies:

| log event | meaning |
|---|---|
| `laser-printer.duplex-via-printer-default` | duplex requested, and the device default satisfies it (carries `sidesDefault`) |
| `laser-printer.duplex-requested-not-applied` | duplex requested, device default is not two-sided — pages will print single-sided (carries `sidesDefault`, `sidesSupported`, and the remedy) |

The lookup is isolated: if reading printer attributes fails, it degrades the
*duplex report*, never the print. A failed read logs
`laser-printer.sides-default-lookup-failed` and the job proceeds.

**Copies are an IPP job attribute** (`printJobAttrs` in `ipp.mjs`) — `copies: 3`
sends the document once and asks the firmware for three, rather than
concatenating three PDFs. Concatenation would hand the raster personality one
contiguous stream and plausibly print one copy while the quota charged three.

**`binding` is vestigial.** `schoolLifecycle.mjs` still threads
`binding: cfg.printing?.binding || 'LONGEDGE'` into the adapter, and
`tests/isolated/composition/schoolLifecyclePrinterOptions.test.mjs` still pins
that wiring, but `LaserPrinterAdapter` no longer reads it — long-edge vs
short-edge is whatever the device is set to. Treat a `printing.binding` entry
in `school.yml` as having no effect.

`VirtualLaserPrinterAdapter` records `duplex`/`binding` in its job sidecar and
applies neither — it has no printer, so its captures stay plain readable PDFs.

#### Duplex follows the document, not the adapter default

A print job's duplex setting is **not** simply the adapter default: the
print-document pipeline overrides it per job with the geometry the renderer
actually drew.

`RenderPrintDocument` reserves a 3-hole-punch gutter, and *where* it reserves it
depends on the archetype:

| Archetype | Gutter | Printed |
|---|---|---|
| `worksheet` | alternates side by page parity (mirror margins) | double-sided |
| everything else (`quiz`, `infopage`, …) | fixed to the **left of every page** | single-sided |
| v1 legacy documents | no gutter drawn at all | adapter default |

Print a fixed-gutter document double-sided and page 2's reserved punch margin
sits on the opposite physical edge from page 1's while the two share one sheet.
**That is a comfort loss, not lost content.** These documents are loose-leaf;
punching is archival, not primary. And the 54pt `page.marginPt` is applied to
*both* edges independently of the 18pt gutter, so on the gutter-less side
content still starts 54pt in — clear of a standard ¼″ hole centred ½″ from the
edge, whose outer rim reaches only ~45pt. The gutter buys room from the binder
rings, not hole clearance. The **Printed** column above describes what the
render *asks* for; what actually comes out is the device's `sides-default`
(see Duplex below), and that asymmetry is tolerable for exactly this reason.

The render still reports its own decision (`duplex` on the `execute()` result:
`true`, `false`, or `null` for v1), and `IssueDocument` /
`ReplaceLostAnswerSheet` pass it straight to `printPdf({ duplex })`, where it
now drives reporting rather than the wire format.

`PrintService`'s quota path (`/print/request`, bank worksheets and `type: pdf`
files) has no such per-document decision and stays on the adapter default.

Adding an archetype to `DUPLEX_ARCHETYPES` changes page *layout*, not just a
printer setting — it needs its own visual check.

The **quota is unaffected**: it meters *pages*, not sheets, so duplex halves
the paper a child burns without changing what any request costs them.

> ⚠️ **UNVERIFIED against the physical Brother HL-L2460DW.** PJL duplex is a
> well-documented de facto standard (HP's PJL Technical Reference, broadly
> implemented by Brother firmware) and the wire format above is what we now
> send — but as of **2026-08-15** nobody has held a sheet of paper from this
> printer to confirm it. Two things a physical test should check: (1) the sheet
> actually comes out double-sided, and (2) `@PJL ENTER LANGUAGE=PDF` is
> accepted — PDF is a vendor personality, not one of the PJL spec's named
> languages, so if the firmware balks, the first thing to try is dropping that
> one line and letting PDF Direct Print auto-detect, as it did before this
> change. **Whoever runs that print: replace this block with "confirmed working
> as of `<date>`" or "confirmed NOT supported, fell back to `<X>`".**

| Layer | Path |
|---|---|
| Domain (pure) | `__backend/src/2_domains/school/printing.mjs` — the quota policy |
| Rendering | `__backend/src/1_rendering/school/WorksheetRenderer.mjs` — bank → worksheet PDF |
| Adapter | `__backend/src/1_adapters/hardware/laser-printer/` — `LaserPrinterAdapter` (raw 9100) + `ipp.mjs` (status codec) |
| Application | `__backend/src/3_applications/school/PrintService.mjs` — resolve → quota → print/pend, approve/deny |
| Persistence | `YamlSchoolDatastore` — `readPrintLog`/`appendPrintLog`, `readPrintPending`/`savePrintPending` |
| API | `__backend/src/4_api/v1/routers/school.mjs` → `/api/v1/school/print/*` |
| Frontend | `frontend/src/modules/School/print/PrintCenter.jsx` (rail tile + `…/print` deep link) |
| Print log | `data/household/school/records/print/jobs.yml` (append-only; feeds the quota) |
| Pending queue | `data/household/school/runtime/queues/print.yml` |
| Worksheet files | `data/household/content/worksheets/*.pdf` (for `type: pdf`) |
| Device | `data/household/config/devices.yml` → `kitchen-printer` (Brother HL-L2460DW) |
| Config | `data/household/school/school.yml` → `printing:` + `printables:` |

**API:** `GET /print/printables` (with resolved page counts), `GET
/print/quota?userId=`, `POST /print/request` `{userId, printableId, copies}` →
`{decision: printed|approval|deny, …}`, `GET /print/pending`, `POST
/print/:requestId/approve` `{approver}`, `POST /print/:requestId/deny`.

**Config** (`school.yml`):

```yaml
printing:              # optional; omitting host defaults to the kitchen-printer device
  windowMinutes: 60
  pagesPerWindow: 5    # pages a child may print unattended per window
  maxPagesPerJob: 20   # hard ceiling on one job (approval cannot bypass it)
  duplex: true         # optional; default true. ACCEPTED BUT NOT APPLIED on the
                       # HL-L2460DW — it rejects the IPP `sides` attribute at
                       # any value, so the adapter logs the request and prints
                       # one-sided. See negotiate.mjs's trim order.
  binding: LONGEDGE    # optional; default LONGEDGE. LONGEDGE | SHORTEDGE
  printCooldownMinutes: 10 # IssueDocument's own debounce (see below) — a
                        # DIFFERENT axis: total pages across the household vs.
                        # repeat prints of one physical console session
printables:
  - id: state-capitals
    label: US State Capitals
    type: bank
    bankId: history/us-capitals/us-state-capitals   # a full path-form bank id
    subject: history
```

Boot-cached like the rest of `school.yml`; edits need a container restart.

**Explicitly not built** (named deferrals): paper-size selection (Letter only),
a print history surface for parents (the log exists; nothing renders it), and
Telegram approval (the pending API is ready for it, no bot hook is wired).
Duplex *was* on this list; it now ships on by default — see Duplex above,
including the standing caveat that it is not yet hardware-confirmed.

### Print documents — worksheets, quizzes, and OMR grading

> **Full reference:** [`print-documents.md`](./print-documents.md)

The richer sibling of the quota printing above: authored YAML sources publish
into answer-free revisioned documents, render on demand as per-student
worksheet/quiz PDFs (modern workbook aesthetic, teacher answer keys as a
`teacher=1` render mode, per-child shuffle variants and retakes), and grade
through physical Chatsworth OMR bubble cards. The card is the sheet's
identity: random 7-digit ids, shared across documents via row offsets,
tracked in an allocation store with a full lifecycle
(`live → satisfied | released | superseded`), and a card-backed sheet prints
**no on-page bubbles** — answers ride the card.

A card scan resolves rows to their newest claimant, grades at the record's
pinned revision/variant against the derived bank, files paper-transport
attempts into the same per-learner log the on-screen engine writes, and
advances the issuing work session `issued → submitted → graded` — holding at
`submitted` whenever a person must look first (ambiguous marks, essays,
short answers land in the parent review queue as pending; machine marks land
as resolved engine verdicts on the same sheet). Mis-bubbled card ids, retired
cards, and refused records all surface at `warn` with actionable detail —
a child's work never vanishes silently. When a Home Assistant gateway is
configured for the household AND `school.yml` sets `grading_hook.script`,
one HA script fires per **fully-resolved** terminal scan outcome — `graded`,
`review` (awaiting-review), `unresolved`, and `refused` — never on
`unknownCard`, `deadCard`, a card with no live allocation at all, or any
other `recorded:false` outcome, none of which fire anything (see
[`print-documents.md` §8, "The grading hook"](./print-documents.md#8-scan-back-grading-and-the-lifecycle)).

`GET /api/v1/school/print/<taxonomy-id>` (variety defaults to `omr`;
`variety=hand` for on-page bubbles) is the surface — and
`GET /print/<7-digit card id>` alone reproduces the sheet that card was
printed for;
`tools/cli/school.mjs docs` covers validate/publish/render/release-card.
Sources live at `data/content/school/catalog/documents/` under hierarchical
taxonomy ids (`subject/course/slug`) — the authored document *class*, on the
same catalog shelf as the `school.learning-document/v1` files;
`data/content/school/print-documents/` holds only the artifacts minted from
them (`published/`, `derived-banks/`, `allocations/`). Curriculum units
reference a printed quiz as `document: print/<id>@<rev>`.

### The physical learning console

> **Status (2026-07-29): LIVE in production.** Enabled via `school.yml` →
> `lifecycle.enabled: true`, and the tap-to-agenda path is verified on real
> hardware — see [NFC personal cards](#nfc-personal-cards--tap-to-agenda) below.
> Architecture: `2026-07-27-school-physical-console-architecture.md` (ops:docs/superpowers/specs/2026-07-27-school-physical-console-architecture.md).
>
> An earlier revision of this section said "built on a feature branch
> `feature/school-document-system`, not yet merged or deployed". That branch
> exists **nowhere** — not locally, not on origin, not on the homeserver — because
> the work is already on `main`. Don't go looking for it.

School is becoming a paper-first system with the touchscreen as one surface
among several. A child scans a personal card, a thermal agenda prints, they scan
a choice, a worksheet prints or media plays, the work is graded through the
*same* engine as the on-screen quiz, and a result receipt prints with the next
action on it. Four new pieces carry that.

**A re-scan of an already-issued sheet is a REPRINT, and a re-scan inside the
print debounce window is a SILENT no-op.** `IssueDocument` deliberately reuses
the original artifact id, worksheet instance, and OMR card/start-row on every
reprint — a lost or forgotten sheet is a real, expected event, and the same
piece of paper (same Student No., same bubble geometry) has to come back out,
not a second copy of a first attempt. Two identical scans within
`school.yml` `printing.printCooldownMinutes` (default 10) of the last
*successful* print, though, are collapsed into one job — the second is silent:
no second worksheet, no thermal slip explaining why. That is a deliberate,
narrow exception to the console's own rule that a scan never succeeds
silently (see `tokens.mjs`'s module doc), made once, for this one case, and
commented at the check site so it reads as an authorised exception rather than
a bug. The window is timed from the *print*, not the *scan* — a print that
failed (printer offline) never counts against the window, so the very next
scan retries immediately.

**The curriculum catalog** — a published, reviewed set of units at
`data/content/school/curriculum/{units,documents,manifests}/`. A unit composes
references (bank, document, media manifest, review rubric) and carries the
educational and administrative facts; it never inlines them. Validation is pure
and cross-referential: `validateUnit(raw, {bankIds, documentIds, manifestIds})`
resolves every reference at publish time, so runtime never discovers a dangling
one. **The promotion boundary is "valid YAML in the published directory with
`reviewState: approved`"** — runtime is ignorant of how a draft was authored,
which is what keeps the AI ingestion pipeline out of the runtime contract.

Two rules that exist because of specific traps:
- **External locators are not identities.** A manifest holds `plex:<key>` as a
  *current* locator plus durable metadata (title, series, aliases). A manifest
  whose only identity is its locator is rejected — otherwise a Plex library
  rebuild orphans the curriculum with nothing to rebind from.
- **A declared `id` must match its filename.** References resolve by filename,
  so a mismatch is dead metadata that makes every referrer report "not found"
  against a file plainly on disk.

**The learning-document system** — typed blocks (`rich_text`, `math`, `plot`,
`geometry`, `asset`, `question`, `answer_space`, `omr_response`,
`media_action`, `scan_action`) rendered to Letter PDF and thermal receipt from
one source. The block set is closed in code, the same posture as
`categories.mjs` and `reporting.mjs`.

- **Documents cannot carry answers.** Validation walks the whole tree and
  rejects any `answer`/`answers` key anywhere, including inside a renderer-owned
  `plot` spec. Learner copies and keys render from the document plus the bank;
  a document that *could* hold an answer is one that can print it on the
  learner's sheet.
- **Layout is measured, not streamed.** A measure pass sizes every block, then a
  place pass applies keep-together (a question and its answer space never split),
  widow/orphan minima, a spacing-class table (inter-block space is a decision,
  not a residue), and answer-space distribution into leftover page space. An
  atomic fragment taller than a page is a publish-time error, not a print-time
  surprise.
- **An `omr_response`'s `itemId` must equal its enclosing question's.** The
  bubble row and the question must grade the same bank item, or the sheet marks
  up one item and the grader scores another.
- Rendering is pure-JS in-process (pdfkit + MathJax→SVG + svg-to-pdfkit); no
  typesetting binary in the container. **Three svg-to-pdfkit normalizations are
  mandatory** and a fourth MathJax rule besides — see
  the spike results (ops:docs/superpowers/plans/2026-07-27-school-math-rendering-spike-results.md).
  Skipping any one produces silently wrong output, not an error.
- **What was recorded is checked against what was printed.** The renderer writes
  each bubble's geometry into the form map and the grader reads that same
  record, so the two agree by construction and a drift between the record and
  the ink is invisible to both. `tests/isolated/rendering/school/optical.test.mjs`
  closes that: it rasterizes the real fixture at 300dpi, finds the bubbles by
  detecting the holes ink encloses and fitting a circle to each rim at sub-pixel
  resolution, and asserts every recorded centre and radius against the measured
  one. The printed QR is decoded the same way — located by its finder patterns
  and read module by module by a decoder that did not draw it
  (`#testlib/school/qrDecode.mjs`), because `codeMap` is written by the draw
  loop and cannot testify about itself. Both checks are proved able to fail by
  named mutations in the sabotage suite.
- **Golden pages carry two tolerances.** Prose gets a whole-page budget loose
  enough to absorb antialiasing; bubble rows and code boxes get a budget five
  times tighter applied to their own small boxes. One number could not do both:
  adding the QR symbol at all moved 0.33% of a page and failed nothing.

**Work sessions** — the durable record School lacked: append-only events per
session under `data/household/school/records/sessions/{YYYY-MM}/{sessionId}.yml`, with
state derived on every read (the language-ladder pattern). It supplies the
context the attempt log intentionally lacks — why work was selected, what paper
was issued, what comes next.
- `failed` and `reassigned` are **annotations, not states**: they record a fact
  and leave the lifecycle where it was, so a failed print leaves the token valid
  and the next scan retries. `failed` is legal at any non-terminal state;
  `reassigned` is legal at every state including the terminal ones, because it
  changes attribution rather than lifecycle position and the wrong child's name
  is usually found on work that has already settled.
- **Every non-terminal state yields a non-null next action**, asserted as a
  property across all reachable states. A state without one is a wedged session.
- The outcome carries a deterministic id (`out:{sessionId}`) used as the
  economy `ref`. **School checks its own `rewardTxn` before calling
  `EconomyService.earn()`**, because that guard only scans the current UTC day's
  ledger shard and would pay the same ref again tomorrow.

**Opaque action tokens** — printed as `sch:<opaque>` and resolved server-side.
They encode nothing: no learner id, no unit id, no policy. `identify` (the
personal card) never expires; selection/media/remediation tokens are renewable
and return a friendly "already done" once the session has advanced past them —
a child holding a piece of paper is never shown an error. Token records live
one-per-file in the data volume and are **pruned on a grace period**: a record
whose expiry is more than a week past is deleted (at boot, and opportunistically
after mints), so the registry never grows without bound. Inside the grace
window an expired ticket still resolves to the "out of date" slip; after
pruning it resolves like any unknown ticket. Unexpiring records are never
pruned.

SchoolCalc adds one closed token class, `learning_action`, for persistent
calculator lesson QR codes. Its subject is only calculator device, lesson
address, action ID, and explicit token version. A dedicated HMAC adapter derives
the 16-character body and atomically claims that meaning; the downloaded
artifact contains no learner, printable/media target, provider, command, or
policy. These tokens intentionally do not expire, but remain revocable, and
version rotation makes old scans stale. The shared scan resolver re-reads the
enrolled calculator/default learner and current mounted action on every scan,
then uses the existing print approval/quota or media trigger/debounce service.

**Virtual hardware** — every physical endpoint has a double implementing the
*same* surface as the real adapter (laser printer, thermal printer, scanner,
playback target, OMR reader), with fault injection. Production code never
branches on test mode; composition picks the double. The OMR double synthesizes
bubble marks from the **real form map the PDF renderer emits**, which is what
makes the paper-grading path testable years before the reader hardware exists.
Gated behind `school.yml` → `virtualDevices: true`, default false — a
production deployment must never expose a "make the printer fail" endpoint.

---

### Self-service panel codes (six digits, typed at the school-room Portal)

Scanning a `sch:` token needs the barcode scanner, and the scanner is
parent-controlled — so a child who finished one thing had to find a grown-up to
start the next. Panel codes close that loop without handing children a scanner.

`BuildAgenda` mints one six-digit code per subject alongside the `subject_next`
token it already mints, and `agendaDocument` prints it on the lesson card as
**`PANEL CODE 481920`**. A child types it into the school-room Portal, which
answers with an identified, contextual **launch card**: the learner's avatar
and name, subject/course/module/lesson trail, course poster, available course
and unit progress, one primary action for that lesson, and a consistent way
out. The keypad remains anonymous; identity appears only after a valid code has
resolved, so the card also confirms whose paper and progress are about to be
changed.

The wire format is additive `school.self-service-card/v2`. The domain builds
semantic context (including `{kind:'learner'}` avatar and
`{kind:'course-poster'}` artwork references) without URLs or I/O. The
application layer joins roster, curriculum, enrollment, and session facts; the
frontend resolves those references through existing avatar infrastructure and
the learner-safe
`GET /api/v1/school/self-service/curriculum/:courseId/poster.jpg` route. That
route serves published poster bytes and nothing else—never course answers,
assignment data, or history.

**Artwork is real or absent; it is never invented.** A course id is either a
curriculum shelf id, whose `poster.jpg` ships inside the published package and
is served by that route, or a `plex:<ratingKey>` id for a course whose cover
only exists in Plex—which the panel resolves through `/api/v1/proxy/plex`, the
same image proxy the materials grid and the Player draw Plex artwork through,
sized to the box via `sizedPlexImage`. When neither yields a cover the route
404s and the card draws its own blank placeholder. No generated substitute
exists on either the learner or the teacher route: one used to answer a missing
cover with a hue-derived gradient captioned with the raw course id, at HTTP
200, so the panel's `onError` never fired and a child was shown a fabricated
poster in place of their lesson's own. Missing metadata degrades to stable IDs
and placeholders rather than removing the context shell.

**Three six-digit codes now exist, two of them on the same sheet of paper.**

| Code | Typed into | Nature |
|---|---|---|
| `continuationCode.mjs` | a calculator | reversible affine encoding of `learnerSlot × moduleCode`; permanent, enumerable, "not authentication" by its own header |
| SchoolCalc **study code** | a calculator | random, printed beside the lesson with "Enter on calculator." |
| **panel access code** | the **Portal keypad** | random, study-day scoped, printed as `PANEL CODE …` |

The printed treatment is what keeps them apart, and it is asserted by tests: the
panel code is labelled and unspaced, the calculator code is bare and grouped in
threes, and each names a different device. Schoolcalc entries mint `token: null`
and are therefore **not** keypad-reachable — intended, not an oversight.

**Two clocks and a counter.** `subject_next` tokens carry a 7-day TTL so the
printed QR outlives the day. A code riding that clock would still be typable a
week later and would open whatever the subject offers *that* day, contradicting
the paper in the child's hand. So the record carries its own
`accessCodeExpiresAt`, set to the next 4am study-day boundary, and a code that
would outlive its token is refused at mint time. Codes are legal on
`subject_next`, `worksheet_companion`, `agenda_print` and `makeup_print`. The
makeup sheet's own `subject_next` codes are the exception to the 4am rule: they
stay typable until the makeup deadline's study day ends, because the sheet is
for the rest of the week ([Makeup work](./makeup-work.md)).

The clocks bound how *long* a code is typable. A **use cap** bounds how many
times it opens something: a lesson code is spent after three opens, and the
fourth is refused with a sentence naming the way forward rather than "Try
again." — retyping is exactly what cannot help. The count is taken when a button
actually opens something, never on a lookup: the panel resolves a code twice per
interaction (once to draw the card, once when the button is pressed), and a
child may look at their card as often as they like. Leaving, and an action that
failed, are both free.

A spent code stays *live*. It resolves and is refused in words rather than
vanishing, and it stays in the minter's collision set so its six digits cannot
be handed to another child while its paper is still in a hand.

**The reading code is uncapped**, deliberately — see "The reading log" below.

**An old sheet says which day it is from.** A code still dies at the 4am
rollover — it re-plans live per subject, so yesterday's digits would open
today's next thing rather than what the paper says. What it no longer does is
die as a typo. The registry keeps a code's index entry until its token is
pruned, a week later, and `lookupAccessCode(code, {now})` hands back
`{record, live}` instead of applying the verdict: an expired, unrevoked record
comes back with `live: false`, while a revoked, unknown or malformed code comes
back with no record. `ResolveAccessCode` turns the expired case into
`reason: 'expired'` with the sentence *"That sheet is from Sunday. Tap your card
for today's."*, the weekday being the study day the code belonged to (the instant
before its `accessCodeExpiresAt`, in the household timezone). A sheet six days
old or more says "last Monday", so a weekday can never read as today. The panel
keeps the NONONO animation and prints that sentence under the slots until the
first digit of the next code, which clears it for good (backspacing to an empty
pad does not bring it back);
a plain wrong code still gets the animation alone. An expired code spends **no**
throttle allowance — the child is reading paper, not guessing — though it still
counts as kiosk friction. `getByAccessCode` is unchanged and is still the only
lookup that opens anything.

Every refusal logs `school.selfservice.code.rejected` with a `reason`
(`expired`, `no-live-record`, `unscoped-record`, `used_up`) and `learnerId` when
the record names one; an expired code also carries `issuedAt` and `ageHours`.
The digits themselves are never logged.

**Wrong codes are throttled, per device.** Only a *rejected* code spends
allowance, so a child working through several of their own codes is never
slowed; a device producing nothing but misses is asked to pause, and a `warn` is
emitted so a burst is visible without archaeology. The bucket is keyed on the
panel's own id and never on the request IP — every screen in the house reaches
the backend through one reverse proxy, so an IP names the proxy and would let
one screen throttle another.

**A re-entered code asks whose paper it is.** Typing a code claims the learner it
names, so a card being opened for the second or third time asks "Is this you?"
*before* that claim, with the learner's face and name already on screen. The
first open of a fresh code each day asks nothing. It is a speed bump rather than
a lock — identity here is a soft, self-declared tap and anyone can tap yes — but
a child who walks away, times out, or says no has claimed nobody.

A card whose only action is Gratitude, the after-school Debrief or the reading
shelf (`IDENTITY_NAMING_PROGRAMS` in `contextualLaunchCard.mjs`: `gratitude`,
`school-debrief`, `book-log`) never asks (since 2026-11-19): the code is already
learner-scoped, the card opens the program directly
(`presentation.openImmediately`), and each of those programs shows the child's
avatar and name in its own header instead. Every other program (flashcards, the
card ladder, the sentence ladder, language reels, the cube) still asks on a
re-entered code. Asking had turned a preschooler's re-entry after
a break into three screens: the code, "Is this you?", then a Start/Exit card.

None of this makes a code authentication. What is bounded is how much a single
leaked code is worth, not who is holding it.

**`/resolve` does not write.** `ResolveSubjectNext.execute` calls `ensureSession`,
which appends a `created` event when an entry has no session — so resolving a
code that way would let a child typing a *sibling's* code write sessions into
that sibling's history. `ResolveAccessCode` computes `nextMove` against a
synthetic `created` state instead and hands `/act` a `SYNTHETIC_SESSION_ID` that
must never reach a use case. `/act` is where a real session is opened, because by
then the child has pressed a button.

#### Print my next sheet (no code)

The piano kiosk's lock screen prints a child's next worksheet without a code, through `IssueSubjectNext`
(`application/usecases/IssueSubjectNext.mjs`):

These routes are on the self-service router, the locked panel's sanctioned
surface, so the locked panel still never calls `/lifecycle`. They mount only
when `selfService.enabled` is true.

- `POST /api/v1/school/self-service/learners/:learnerId/print-next {subject?, deviceId?}`
  prints. The body is read for `subject` and `deviceId` and nothing else; a
  learner off the roster is a `404`, a subject that is not one of that learner's
  sections today is a `400`. Everything else, printer failures included, is a
  `200` carrying `{status, outcome, sentence, subject, unit: {unitId, title,
  subject}, sessionId}`. Surfaces show `sentence`.
- `GET /api/v1/school/self-service/learners/:learnerId/next?subject=` is the dry
  run for the button's label: `{subject, unit, printable, reward}`. It opens no
  session. `reward` (`{silver, gems}` or null) comes from the optional
  `rewardFor({learnerId, unit})` port that `createSchoolLifecycle` accepts. The
  app wires it to the economy (`economyApi.rewardFor`, late-bound because the
  earnings runtime is built after School): an amount only while the economy is
  `live` and one earn rule prices this sheet, such as a `section-day` rule for
  the subject that today's section has not earned yet. The amount is what the
  sheet adds if passed, at the learner's own rate. Dry-run and off answer
  null, as does anything the economy cannot price with certainty (see the
  economy reference, "Integration points", "School: what a sheet is worth (`rewardFor`)"). It is also
  null when the port is not wired, returns nothing or throws.

**It can only print the learner's own next sheet.** With no subject named, the
candidates come from `GetLearnerDayCompletion`: obligated sections first, then
electives (excused and not yet served), in plan order. Each candidate is looked
at with `ResolveSubjectNext.peek`, the same resolution as `execute` with no
session opened (a sessionless entry is judged against a synthetic `created`
state). The first whose self-service card (`offeredActions`) offers paper wins,
so a program or a video at the top of the plan does not take the button.
Paper is `print`, or a paper `retry` ("Print a fresh sheet" after a failed
attempt). The completion view is narrower than the resolver's projection (no
attested passes or exceptions), so the two can disagree at the edges; the
resolver has the last word and nothing prints from the completion view alone.

**A tap that will not print opens no session.** When the peek is not paper,
the answer comes from the peek. Served, locked and empty answer with the card's
sentence. A program or another non-paper move answers with the card's button
label as a sentence ("Open Math Facts.", "Play the video."). Only a paper peek
goes on to `ResolveSubjectNext.execute`, which ensures the session; the card is
judged again there, and the sheet prints. A retry opens the remediation session
through `OpenRemediation` and prints that one ("Printing a fresh sheet to try
again."); a refused remediation, such as the retry cap, answers with
`OpenRemediation`'s own sentence, prints nothing, and names no session.

**The print step is shared with the keypad.** `printSessionSheet.mjs` holds
`PRINT_RESULTS`, the `IssueDocument` call that `RunSelfServiceAction`'s
`print` button uses, and `printFreshSheet`, the open-remediation-then-print step
behind its `retry` button. Both surfaces say the same thing about the same
printer ("The printer did not answer. Try that again in a minute."). Rows can be
reworded per surface: the Portal and the kiosk have no code to type, so their
`already_done` reads "That one is finished. Tap again to see what is next."

**A 20-second debounce per learner and subject** (`learnerId:subject`), armed
after validation, so a foreign subject is always a `400` and Math then Reading
a moment apart both print. It is separate from `IssueDocument`'s per-session
`printCooldownMinutes` and catches one child tapping one button twice for the
same sheet.

- A tap that lands while a print for that key is running awaits it. It answers
  "It's already on its way — give it a minute." only if that print went out,
  and otherwise returns the same failure.
- A tap within 20 seconds of a print that went out is debounced. A failed or
  refused tap stamps nothing, so a failed print can be retried straight away.
  A clock that steps backwards counts as expired.
- Both live in process memory, so a backend restart clears them;
  `IssueDocument`'s session cooldown is the durable backstop.

Events: `school.subject-next.printed`, `.debounced`, `.failed` (warn) and
`.refused`, each with `{learnerId, subject, unitId, status, deviceId}`. A use
case that threw logs `school.subject-next.threw`.

#### The reading log

**The shelf is open to every learner, every day.** An enrollment carries the
*obligation* — how much reading is owed, and therefore whether a row appears on
the agenda and counts toward the day — and nothing else. It does not grant
access. A learner with no reading enrollment has no reading row, no target and
no score, and can still look a book up, log pages and finish it.

Every learner's agenda therefore carries a **`READING LOG` code** of its own,
minted whether or not they are enrolled and printed as its own card, separate
from the `PANEL CODE` on a lesson. It is minted independently of the day's
sections, so it is still there on a day when English is already finished —
which is exactly the day a child wants to record the book they finished with it.

That code names its program, and it is honoured literally: it opens the shelf,
never the English lesson that happens to share its subject. Opening the wrong
work would be worse than opening nothing, because a child cannot tell it went
wrong.

**It is uncapped**, unlike a lesson code. A log is not a task: "I finished
another one" is something a child may honestly do several times in a day, and a
cap would break the feature. Frequency was never the real question on this
surface — attribution is, and the shelf answers it continuously by carrying the
learner's face and name at the top of it, including while a book is open. A
shelf left open on a shared wall panel is one child's books with another child's
hands on them, and the name at the top is how the second child notices.

**What the shelf will not accept.** A finish may be dated in the past — "I
finished it on the trip last week" is an honest entry — but not more than a
fortnight back, so an entry cannot rewrite a period that has already been
reported on. A page past the end of a book is kept as evidence rather than
refused, because mispaginated metadata, omnibus editions and other printings are
all real; only a page implausible for any edition is turned away. A book whose
length is unknown has no ceiling at all, which is the ordinary case rather than
the edge one. The day picker offers only days the log will accept.

---

**One action per card, never a composite.** A one-tap print-and-play is forbidden
by the session event schema in both directions (`issued` has no media edge;
`media_dispatched` is not in `IssueDocument`'s `ISSUABLE`). A video with a
worksheet offers `play`; after it completes, the recomputed card offers `print`.
`offeredActions` owns every button's wording and semantics — the panel renders
`action.label` verbatim and sends `action.kind` back, while `role`, `operation`,
and `followUp` keep primary/secondary styling and post-action transitions
independent of wording. In particular, a stable `retry` can print, play, mount a
bank, or dispatch a launch according to the fresh remediation session instead
of every retry pretending to be a print. `/act` returns the authoritative
`transition` (`confirm-print`, `mount`, `message`, or `close`).

The card shell persists through printing confirmation and the final outcome:
identity, poster, breadcrumb-style trail, and progress do not disappear while
the learner answers **Did it print?** or reads a refusal. All action states use
the same two-column grid and 72-pixel minimum target; a single action spans the
grid, and narrow screens stack the same controls in the same order.

**Never a dead end.** An unknown code, an expired one, a backend that is down —
every path returns HTTP 200 with a sentence a child can act on. `ok:false`
distinguishes a refusal from a real card that simply has no buttons (`served`,
`locked`), and a `reason` discriminator separates a bad code from an outage so
rewording the copy cannot remove the retry button.

#### Configuration — two independent switches

```yaml
# data/household/school/school.yml   (colocated School policy; the retired config tree is not consulted)
selfService:
  enabled: true                  # mint and print codes
  mediaSurface:
    id: livingroom-tv            # must be a real dispatch target
    label: living room           # bare room name -> "Play in the living room"

# data/household/screens/portal.yml
school:
  mode: locked                   # THIS panel shows the keypad
  idleTimeoutSeconds: 120
  screenOffTimeoutSeconds: 600   # optional; 0/absent disables automatic display sleep
```

`idleTimeoutSeconds` and `screenOffTimeoutSeconds` are intentionally separate.
The first returns an abandoned launch card to the keypad. The second turns off
the display only while the keypad is idle; activity resets it, and cards,
runners, scans, and in-flight requests suppress it. The keypad always provides
a two-tap **Turn off screen** control. Screen-off first uses Fully Kiosk's local
JavaScript control bridge. When that bridge is absent (as on the Facebook
Portal), it falls back to the registered screen device's backend FKB REST
adapter. The panel stays on and shows a visible failure only when both paths
fail; standalone browser School never sends a physical-device command.

The locked resting screen is a stable two-pane wall: the keypad takes a third
of the panel and a read-only per-learner status board the other two thirds.
The board is informational only—no teacher controls or links—and its delayed
refresh never changes the keypad's size or position. The keypad column is
anchored at the top, not centred, and the code boxes sit directly on the keys;
an outage message and its retry button appear under the keys, so they push
only **Turn off screen** down and the keys never move. Every 90 seconds the panes trade sides
to spread static-screen wear without remounting a code a child is entering.

Minting and locking are independent so the rollout can be staged: print codes
first, confirm one resolves, lock the panel last. **Both off is exactly the
behaviour before this feature existed**, pinned by a characterisation test.

The locked panel's resting state is a split home: the keypad in one pane
and the read-only **AgendaStatusBoard** in the other — every student with
one circle per assigned item, a done count, and Not started / In progress /
Done for the day. Separate assignments in the same subject keep separate
circles; extra completed work owned by one assignment appears as a `+N` badge
on that circle and does not enlarge the day's denominator. The board accepts
no taps (codes and printed agendas stay the only entry path), never blocks the
keypad (a failed status fetch just hides the board), does not count as keypad
activity for screen-off, and the two panes swap sides every 90 seconds for
burn-in without losing a half-typed code. The board component lives at
`frontend/src/modules/School/status/AgendaStatusBoard.jsx` and reads the
same agenda-preview + teacher-day models the teacher console uses.

**Personal rewards.** Each child has an identical large chest filling its
board partition, with no visible label or balance. Mouse/touch-down starts
opening immediately, with keyboard support and no duplicate release action.
School preloads reward snapshots into memory and refreshes them by minute
polling, relevant events and visibility. Opening a modal performs no fetch:
no loaders, late number insertion or layout change. Its prepared snapshot
stays fixed until closed; failed background reads retain good memory.

The header includes the child's avatar. Empty gem slots and labels are hidden;
only earned/held gems and visible partial progress remain.
The one-view overview reuses the existing Gem Board's large whole stones and
circumferential progress segments, with compact labels, silver, gold and weekly
fitness rings. Coin, ring and gem illustrations share a responsive square size;
the grid may shrink them further to fit. The close button completes on click so
a touch cannot fall through to a control behind the dialog. Every category and
control fits without scrolling. **Bank log**
opens the existing checked bank History view for itemization. Close, Escape,
backdrop, idle or navigation returns to the board. There is no family Gems
entry or automatic public reward-total ceremony. See
[rewards and bank details](./agenda-and-completion.md#the-status-board-card).

- **Two silvers, two names.** Overview silver is what the week earned; the
  bank's silver is its ledger balance after spending. Gold uses the wallet's
  gold field, and rings use the active weekly fitness gate. Unknown is never
  manufactured as zero.
- **Memory freshness.** `coins-changed` and other relevant School events,
  weekly-ring/day-completion gate changes and visibility refresh the roster
  cache. Events coalesce; the visible-page poll is once per minute. A new
  opening uses the latest prepared memory; an open view remains stable.
- **Below 820 px** the existing board pane remains hidden, along with its
  chest buttons. The overview itself fits narrow screens when mounted.

**The bank screen** (`browser/bank/BankScreen.jsx`, economy slice 1, C3) is one
kid's bank, full screen over the locked panel.

- **The door** (`browser/bank/BankDoor.jsx`) mirrors the shelf's panel door. The
  personal rewards modal's Bank log button names the child, so it sends
  the request directly and closes the modal. There is no header button or strip.
  It posts `POST /api/v1/school/bank/open {screenId, learnerId}`
  (`OpenBankAtPanel`): the learner must be on the current roster and a School
  panel must be configured (`resolveBookScanTarget`), or it refuses with 400 /
  403 / 503 and a kid-readable `error` (any other failure reads "Could not open
  the bank. Try again."). It answers
  `{ launchTarget: { kind: 'program', program: 'economy-bank', learnerId } }`.
  A refusal is shown on "Whose bank?" (the shelf's own face grid,
  `LearnerChoice`), drawn by the panel outside the board pane. It takes focus
  on its Back button, returns focus when its original trigger is still mounted, closes
  itself after the
  panel's idle time, and is closed by `goHome` and whenever the panel leaves
  its resting keypad-and-board view, so a refusal never waits for the next
  child. Logs: `school.bank.panel-opened {screenId, learnerId}` on the server;
  `economy.bank.door-opened {learnerId, via}` / `economy.bank.door-open-failed`
  under component `school-bank-door` in the browser.
- **No grant, and no lock.** The door is the roster check plus the face tap.
  The bank data comes from `GET /api/v1/economy/users/:id/bank`, which is
  unauthenticated in slice 1 (decided): anyone at the panel could read any
  kid's bank. The door makes the ordinary path a kid opening their own bank;
  it protects nothing, so it mints nothing that would look like it does.
  SchoolApp mounts the screen for an `economy-bank` target naming one learner
  (refused as `economy-bank-refused` when there is none or it differs from the
  learner launched for) and shows it only while that learner is the current one.
- **Memory only.** `section: 'bank'` has no path, so a reload or the back button
  never reopens a kid's bank. `goHome` clears it, an identity lapse closes it,
  and the panel's idle knob (`lock.idleTimeoutSeconds`) sends it home. The
  screen carries its own Back, so the locked panel's Done overlay stays off it.
- **Balances.** Three `StatCard`s, silver emphasized: silver "becomes gold in N
  days"; gold and gems "yours for good". N is the difference between two dates
  the bank sends, `studyDay` (today) and `weekEndsOn` (the study day the close
  belongs to, computed by `BankService` in the household timezone with its
  4 am boundary), by pure date arithmetic, so a panel whose clock is in another
  zone says the same thing: "tonight" on the close's day, "tomorrow night" the
  day before, "in 7 days" between the close and 4 am. `weekEndsAt` (the
  instant) is read only to say "becoming gold now" once it has passed.
- **Tabs.** History (open by default), How to earn, How to spend: a
  `tablist` with arrow/Home/End keys, a tap or Enter selecting. Esc is bound to
  nothing. A tab change logs `economy.bank.tab-changed {learnerId, tab}`.
- **History** is the primary job, "here is the balance, how did it get here":
  the balances above, then the ledger (`bank/BankLedger.jsx`) as a table
  grouped by the panel's local calendar day (split at local midnight, not the
  4 am study boundary), newest day first, under Today, Yesterday or the date.
  Columns: time (the panel's clock), coin icon (a conversion shows both), signed
  amount, description (`ledgerEntry`'s label, then its `detail`: the day(s) a
  per-day payout paid for, the workout a ring payout paid for; never a raw ref, never an
  "Earned"/"Spent" word the sign already says) and the balance after the entry.
  There is no "not yet paid" panel: payouts are minted as they are earned,
  rings once each workout has finished (see
  Payouts in `__docs/reference/economy/economy.md`), so the board's weekly
  figure would only repeat the ledger.
- **How to spend.** Each privilege the bank quotes for sale, with its price in
  each coin and "can buy at the piano" or "N more silver" (or gold). The
  server's `affordable` decides; the local balance only fills in a row without
  one, and a server "no" over a balance that looks enough reads "not enough
  yet". The item says instead "after school is done" once today's early pass
  is used (`capUsed`, or consumed / refunded), "Your early game is waiting at
  the piano." for an active pass, "Open now: school is done." on a complete
  day, and "Can't check today's pass right now." for `state: 'unknown'` (never
  used, never available). Whether school is done comes from the agenda
  preview's per-section `obligation` (nothing `obligated`; unknown on a
  `faulted` section or plan errors), the same field
  `/lifecycle/learners/:id/completion` folds, so one read serves this and Ways
  to earn. Nothing on sale (every price 0, the shipped config) says "Nothing to
  spend on yet." There is no buy button: buying is at the piano kiosk.
- **How to earn.** The next sheet (`GET /self-service/learners/:id/next`) first,
  then every agenda section still `obligated`, by title. A reward shows only
  when the economy prices it (`reward` is null unless the economy is `live`).
- **Coins start soon.** Before the economy is live (the bank's `mode` is not
  `live`) the screen shows "Coins start soon." in place of the balances,
  history and prices, so no "0 silver" is ever shown. How to earn still shows.
- **Napping.** A failed bank read shows "The bank is napping. Try again soon."
  and no numbers: no balances, history or prices, and no cache or earlier read
  (`economy.bank.unavailable`, warn). How to earn does not come from the bank,
  so it still shows.
- **Refresh:** the `school` topic's events for that kid (including
  `coins-changed`), coalesced as on the board; a read that lands after a newer
  one is dropped. Opening logs
  `economy.bank.opened {learnerId}` under component `school-bank-screen`.
- **Contract test:** `npm run test:coins-ui`
  (`tests/live/flow/school/coin-window-ceremony.runtime.test.mjs`, a Vite dev
  server with every `/api/v1/**` call stubbed and sockets blocked): icon-only
  chests, the individual rewards modal, bank History, back, a napping bank,
  refusal on "Whose bank?", focus return, and absence of public totals/popups.

A locked panel still accepts `school.launch` broadcasts — `portal.yml` is the
only screen in the house that mounts School, so ignoring them would break the
scanner's "answer on the screen" path with nothing to catch it. Keypad-launched
quizzes register their sitting through `SchoolService`, or DoNow's clobber
protection would be blind to them. Lock mode fails *open*: an unreachable screen
config leaves the panel browsable, because "config absent" and "fetch failed" are
indistinguishable from the client.

**Printer locality.** Worksheets print on the kitchen laser (see *Printing*
above). The kitchen adjoins the school room through an open doorway, so a child
at the panel can see and hear the printer and the confirm step can simply ask
"Did it print?". If the laser ever moves out of sight of the panel, that step
needs revisiting — the confirm assumes the child can check.

**"Did it print?" never waits forever, and never asks alone.** The Yes button
carries a visible ~15-second fill and the question resolves itself to **yes**
when it expires, so a child who takes their sheet and walks away does not leave
the panel parked on their worksheet for the next child to answer about. Yes,
not no: the question is only reached after the print action succeeded, and a
"no" on expiry would book a reprint of a sheet already in a child's hand.

While the question is up the panel polls
`GET /api/v1/school/self-service/printer-status`, which reads printer-level IPP
state (`printer-state` / `printer-state-reasons`) through `ReadPrinterHealth`.
Per-*job* confirmation does not exist — the laser is fire-and-forget, and a jam
does not fail the print call — but out-of-paper, jam, cover-open and offline are
all readable at the *printer*, and any of them stops the question and tells the
child what is wrong instead of making them adjudicate it. The bar for declaring
a fault is deliberately high (a `stopped` printer, or a named blocking reason;
`-warning`/`-report` severities and unrecognised reasons are not faults),
because a false fault replaces an answerable question with a dead end.

The poll is an enhancement, never a precondition: a status call that 404s,
errors, hangs or answers without a verdict leaves the plain timer behaviour
exactly as it was. Only an explicit `healthy: false` changes what a child sees.

**The scan ceremony is a fallback, not a receipt.** A graded scan whose result
receipt reached paper shows **nothing** on the panel — the paper in the child's
hand is the feedback, and repeating the score on a wall screen both duplicates
it and reads a grade out loud to whoever is in the room. The banner survives for
the case where the sheet was read but the outcome never printed, and there it
says *"I got your sheet — it's marked, but nothing printed"* without the score:
the child's next move is to fetch a grown-up, not to learn their mark from a
wall. Every other outcome (`scan-review`, `scan-unresolved`, `scan-refused`,
`scan-stale-sheet`, `reader-error`) still shows regardless, because those are
precisely the scans that produced no paper at all. Suppression requires an
explicit `printed: true` on the `scan-graded` broadcast — sourced from
`CloseSessionOutcome`'s `{printed, printReason}`, the same pair
`ReceiptPrinting.print()` returns — so a missing field, an older backend or a
failed settle all still speak. A suppressed scan is still logged, so a silent
screen never becomes indistinguishable from a scan that never arrived.

**A scan never happens silently.** A sheet that reaches the consumer and earns
no ceremony of its own gets `scan-not-recorded` — an `error`-toned banner
reading *"Already done — I read that sheet, but there was nothing new to
mark."* It covers every terminal state that records nothing: a re-fed sheet
whose session is already `rewarded`, rows recorded on an earlier pass
(`duplicate-scan`), a missing session, a partial re-feed. Recording nothing is
often correct; saying nothing about it never is. The flag is tracked per
**sheet**, not per record — a card can carry six allocation records, and six
sounds at a child standing at the scanner is an alarm rather than feedback.
It fires only when a recorder is actually wired: the resolve-and-score-only
composition never attempted to record, so it is in no position to announce
that nothing was recorded.

### NFC personal cards — tap to agenda

> **Verified end to end on hardware 2026-07-29.** A tap produced
> `school.card.agenda-printed` and paper came out of the thermal printer.

> **Long agendas print completely, and do not shift the next job.** The thermal
> adapter waits for its write's flush callback before closing, rather than
> closing on a fixed timer — a timer-closed socket truncated long jobs and left
> residual bytes that offset whatever printed next, so a long agenda could
> corrupt the following receipt. Raster conversion is also linear now.
> Verified on paper 2026-08-22 with a 576×5000 PNG: 360,034 bytes,
> 19,895 ms / 698 MB RSS → 11,080 ms / 124 MB. `thermalPrinter.job.complete`
> logs real byte counts, and only after the flush.

> **A print reports what the printer knows, not what we hope.** The thermal
> adapter answers a claim tier — `{dispatched, verified, printerState}` — and
> asks the printer both before and after every job. The pre-flight rides the
> job's own socket (this printer refuses concurrent connections) and refuses
> before a byte goes out when the reply says no paper, cover open, or an error;
> the post-job read runs on a fresh connection *after* the job's socket is
> closed, and is how a roll that ran out halfway down a receipt is caught.
> `ReceiptPrinting.print()` maps `verified` to `printed: true` and reports the
> in-between case as `reason: 'unverified'` — the bytes went, the printer would
> not confirm it — so a permanent `issued` fact is never written on a hope.
>
> `verified` means *"the printer reports it can print, and reports no fault
> after the job"* and nothing more: this hardware answers all four `DLE EOT`
> queries but supports neither `GS r` nor `ESC v`, so there is no end-of-job
> barrier that could mean "this raster rendered". Cover state comes from
> `DLE EOT 2` alone — bit 2 of `DLE EOT 1` is the cash-drawer pin, and the live
> printer sets it while perfectly healthy. A status read that fails is an
> absence of knowledge, never a fault: it drops `verified` and never blocks a
> job, because a broken probe must not stop a household from printing.
>
> **A printer that answers late is refused (`link_slow`).** When none of the
> pre-flight's replies arrive inside the normal ~600 ms window, the adapter
> keeps listening up to 3 s more. Replies that turn up late prove the printer is
> there and its link is too degraded to carry a raster, so the job is refused
> before a byte goes out and the child gets the retryable `print_failed`. This
> came from 2026-10-10, when an agenda went out over a link swinging 16–1455 ms
> RTT: the pre-flight answered nothing, the 225 KB job took 132 s rather than the
> usual 6–11 s, and metres of raster came out printed as text.
>
> Total silence through that grace is "unknown" and prints, but only for a
> printer that has never answered. Once a printer (by host:port) has answered
> any status read since the backend started, pre-flight or post-job, a
> pre-flight that stays silent through the grace is refused as `link_slow` too
> (`reason: 'silent-after-answering'`). This is in memory only, so the first
> job after a restart behaves as before. A refused job is never dispatched, so a
> printer with `fallback:` hands it to the next printer in its route
> (`thermalPrinter.route.failover`). This came from 2026-12-02, when a printer
> that had verified a job minutes earlier went silent on a ~800 ms RTT link and
> a 66 KB receipt came out garbled.

The personal card is NFC, not a printed barcode. A child taps it on the reader in
the school room and a **sectioned daily agenda** prints — one block per assigned
subject, at most one scannable ticket per subject per study day (see
[An assigned course, not a catalog, is what prints](#an-assigned-course-not-a-catalog-is-what-prints)
for what a section holds and how scanning it resolves). The card is the recovery
path for every other failure in the system, which is why it never expires and has
no preconditions.

```text
NFC tap (omr-relay)                        emits {type:'nfc', uid} on the `omr` bus topic
  -> nfcTapIngress                         TRANSPORT ONLY: canonicalize, reader id -> location
  -> TriggerDispatchService                the same pipeline every other reader uses
  -> NfcResolver                           bindings/nfc/cards.yml: uid -> school_learner
                                           reader's `learner_action` -> the op
  -> learnerActions['print-agenda']        registered at composition (learnerCardActions.mjs)
  -> ResolvePersonalCard                   -> BuildAgenda -> thermal receipt
```

**The card names the child; the READER decides what happens to them.** `school_learner`
is an actionable field in `NfcResolver`, and the reader location's `learner_action`
turns it into an op — `print-agenda` in the study, `reading-session` in the living
room, the same physical card either way. See
[Learner cards](../trigger/schema.md#learner-cards) for the resolution table.

`reading-session` is the second op, and it does something quite different with
the same card: it opens a **living-room reading session** — a screen scoped to
that child, on which they pick a book by tapping a sticker, and finishing it
counts toward the day's story-time target. Its whole state machine, every event
on `reading:<location>`, and the three HTTP routes the screen calls are in
[Reading sessions](./reading-sessions.md). Four rules from it are worth knowing
before touching anything in this area:

- **A reading session never seizes the TV.** A card tapped while unrelated
  content plays is refused, visibly, and nothing touches the TV (D2).
- **Attribution is decided at pick time** and travels with the pick. A sibling
  wandering past mid-story swaps the context and does not inherit the read (D4).
- **The session suppresses the reader location's `end: tv-off` while it is
  open** and owns teardown itself — otherwise the TV powers off the instant a
  story ends, before the ceremony can render (D8).
- **An idle session tears itself down** after ~2 minutes at the prompt, which is
  the only thing that ever turns that TV off again (D6).

This replaced a fork inside `nfcTapIngress` that decided card-vs-book at the bus,
which is why a learner card used to work at exactly **one** reader in the house —
the only one whose taps arrive over that bus. It also silently diverged from the
HTTP door in two ways: it read `tag.global.school_learner` only, ignoring a
per-reader override, and it passed the raw YAML value where the resolver coerces
and validates it. An op with no registered handler is a **named refusal**
(`no_handler`), never a fallback to whichever learner action happens to be wired.

**The tag registry, not School, owns the uid → learner mapping.** One registry
answers *what a tag is* for the whole house; the owning domain decides what
happens. A book sticker resolves to a Plex id because for books the meaning IS
the action; a personal card resolves to a learner because what happens next is
the planner's decision. This is the rule the roadmap already states for barcode —
the relay stays transport-only and School is a resolver namespace downstream:

| File | Holds |
|---|---|
| `config/triggers/bindings/nfc/cards.yml` | personal cards: `school_learner: <household user id>` |
| `config/triggers/bindings/nfc/books.yml` | audiobook/content tags (`plex:`, `action:`) |
| `config/triggers/bindings/nfc/unsorted.yml` | where a newly-seen tag is filed when named at runtime |

Four traps worth knowing before editing any of that:

- **Tag fields must be SCALARS.** `parseNfcTags` reads any object-valued key as a
  per-reader override block and throws on an unknown reader id, so a nested
  `school: {learner: x}` fails at boot. Hence the flat `school_learner`.
- **UIDs are canonical: lowercase, separators stripped.** Readers disagree — the
  audiobook readers write `04_f0_00_00_00_00_05`, the omr-relay's ST25R3916
  reports `04F00000000005`. Before canonicalization those were two identities and
  a registered card could read as unknown.
- **Keys must stay QUOTED in YAML.** A separator-free hex uid can be valid
  scientific notation: `838e6806` and `0410e500000002` both parse as float
  `Infinity`, so an unquoted dump collapses two distinct tags into one duplicated
  mapping key and the file stops parsing. js-yaml quotes them correctly; a
  hand-rolled migration script did not. Locked down in
  `tests/isolated/domain/trigger/nfcUid.test.mjs`.
- **One layout only.** NFC bindings live either as `bindings/nfc.yml` or as
  `bindings/nfc/*.yml`, never both — both present is a deliberate hard boot error,
  because this household already lost time to two plausible tag files diverging
  (62 entries in a stale path, 58 in the live one) with nothing to say which was
  authoritative.

An **unregistered** tag reaches the trigger pipeline like every other tag, because
that is where the unknown-tag notify fires and that notify is how a new card gets
enrolled. A card that IS enrolled while the school lifecycle is off gets the same
named refusal any unhandled op gets — `no_handler`, logged with the op and the
reader — rather than silence: a child tapping their own card and getting nothing
is the failure the spec calls worse than having no card at all.

`lifecycle.nfcReaderLocations` maps each relay reader id to a trigger location
(`{ 'study-omr': 'study' }` is the built-in fallback, and the only reader on the
bus today). It replaced the single `lifecycle.nfcLocation`, which assumed every
reader on that bus was in one room. The location it names must be registered in
`triggers/sources.yml` with a target and an action — and, for a learner card to do
anything there, a `learner_action`. A reader missing from the map answers
`unmapped_reader` and logs the reader ids that would have fixed it.

### An assigned course, not a catalog, is what prints

> An assignment entry may carry a `profile` and a
> `school.course-enrollment/v2` snapshot: effective progression, module
> membership/order, optional modules, frozen lesson order, and—when dated—its
> module schedule. `EnrollLearner` materializes it from a stored syllabus;
> re-materialization and unenrollment are explicit teacher-gated operations.
> See [enrollment and syllabi](./enrollment.md).

A valid curriculum catalog offers **nothing** on its own. `BuildAgenda` builds
strictly from what a grown-up has assigned — courses, standalone units, and
program units alike — so an unassigned catalog prints a correct but empty
agenda (`offers: 0`). That is the design, not a bug: the catalog is what
*exists*, the assignment is what *this child* is doing.

```bash
curl -X PUT .../api/v1/school/lifecycle/assignments/<learner>   -H 'Content-Type: application/json'   -d '{"courses":["math-fractions"],"units":["language-daily"],"assignedBy":"<grown-up roster id>"}'
```

`assignedBy` must pass `GrownUpGate`. Assigning one course yields the gating the
curriculum declares — with `math-fractions` assigned: 4 assigned, unit `.01`
available, `.02`–`.04` **locked** behind it, `next: math-fractions.01`. Passing a
unit releases the next; only sequential courses gate. A standalone unit named
under `units` (curriculum or program) carries no such gate.

The catalog lives inside each work at
`data/content/school/{subject}/{work}/{units,documents,manifests}/` (curriculum
ids stay flat basenames; see [authoring/content-layout.md](authoring/content-layout.md)),
and question banks at `…/{work}/quizzes/` — a bank id is the subject/work path
with `quizzes/` elided. A unit whose bank is missing is **rejected at load**
with `school.curriculum.invalid-units` rather than failing when a child opens it.

**Learner-day completion is a four-state read model**, derived from this same
agenda plan rather than persisted separately. Consumers read
`GET /api/v1/school/lifecycle/learners/:learnerId/completion`, which returns
`incomplete`, `complete`, `no_work_today`, or `indeterminate`, plus excused
reasons and faults. A broken plan or unavailable required program is
`indeterminate`; it never masquerades as a no-work day.
The endpoint is side-effect free and `Cache-Control: no-store`; it never opens
a session or mints a ticket. Consumers must choose their own policy for
`no_work_today`: the piano Games gate treats it as unlocked, while an economy
reward must require actual `complete` work. Guest and failed reads remain
locked.

**The printed agenda is sectioned by subject, not listed by unit.** It opens
with the standard header — the learner's display name (resolved from the
household roster) knocked out of a full-width black band; thermal has no ink
concerns. Every assigned entry — across every course and every standalone
unit — is grouped by its `subject` (the nine-subject wall order, then
`other`); only a subject with at least one assigned entry gets a block, and
each block offers **at most one** scannable action, drawn with its subject's
shelf icon — the same nine SVGs the School home grid renders
(`frontend/src/modules/School/home/icons/`), shared rather than copied. A
subject already served today gets no header at all: every finished subject is
collected into a single **Done today** strip printed once at the foot of the
sheet, below the work still open — a tally of what is already behind the child
never outranks what is in front of them. The strip is an outline, one row per
subject: the subject's own shelf icon and name, the grade on the right, and the
lesson that was actually done indented beneath. Naming the work is the point —
a tally that can only say "scripture happened" is half a tally. A horizontal
rule closes the sheet above the printed time, which is the paper's own metadata
rather than the last line of the child's day. Otherwise the subject prints one
line naming the next thing to do (or, if everything assigned in that subject is
locked, the lock's own remedy) with a QR beside it. "Served today" comes from
either a **passing** curriculum outcome recorded this study day, or a program
unit's own `doneToday` — a *failed* attempt never serves the subject, because
the section is the retry's only way back in.

**The first line under the name is the silver in the bank.** When the economy
is wired and its mode is `live`, the tape opens with one centred line: `In the
bank: 7 silver · Next: Math`, with ` +2` appended when the next item's reward pays silver. The silver
is the *unspent* silver in the bank, not the week's mints: the figure the
Portal bank screen shows and the week close converts on Sunday. It is read with
`EconomyService.peekBalance(id).silver`, a pure ledger fold that writes no
wallet and reaps no session, at print time, so a morning tape shows the bank
before that day's payouts. "Next" is the title `IssueSubjectNext.preview`
answers for `GET /self-service/learners/:id/next`. Its `reward` is null unless
the economy is `live` and prices that sheet; a null reward prints no `+N`. The line is capped
at 50 code points, which keeps Latin text on one row of the tape's 530px
content width; only the title is shortened, at a word where it can be, with an
ellipsis, and never through the middle of an emoji. The rules:

- No next item: `In the bank: 7 silver`.
- The economy mode is not `live` (read per print through the `economyMode`
  reader `createSchoolLifecycle` is handed; none means not live): no line, and
  the balance is not read. Before coins are live every bank reads 0, and a
  "0 silver" on the tape would tell a child the work was worth nothing.
- Silver must be a whole number of 0 or more, or there is no line at all, even
  when there is a next item. The tape never prints a 0 it did not read. A
  negative is refused too: the ledger fold floors at 0, so a negative means
  something upstream is wrong.
- A learner the economy does not know (`hasUser` false) gets no line, logged
  once per learner per process at info (`school.agenda.economy-unknown-user`).
- A failed preview still prints the silver, and logs
  `school.agenda.economy-next-failed` at warn.
- The bank gets 2 s (`economyTimeoutMs`, enforced by the injected scheduler's
  `withDeadline`; the use case holds no timers). A throw or a timeout logs
  `school.agenda.economy-failed` at warn and the agenda prints without the line.
- No economy wired: the agenda is byte-identical to one printed before the line
  existed (pinned against a fixture captured at the parent commit).

Wiring: `BuildAgenda` takes an optional `economy` port,
`{ bankSummary(learnerId) → { silver, next: { title, reward } | null } | null }`,
and formats the text with the pure `agendaEconomyLine` in `receipts.mjs`;
`agendaDocument({ economyLine })` prints it. `createAgendaEconomyPort`
(`composition/agendaEconomy.mjs`) builds the port from the `economyService`
`createSchoolLifecycle` is already handed (duck-typed, so School imports no
economy code) and its own `issueSubjectNext`. Both the printing agenda and the
agenda preview get it; both reads are side-effect free, so the preview stays
read-only.

**The study day is 4am→4am**, the same boundary the language ladder already
uses — one shared implementation, so the agenda's "today" and the ladder's
"today" can never drift apart across a DST change. Serving a subject locks
nothing: a child who finds an old per-subject ticket in a coat pocket and
scans it after that subject has already been served gets a "done for today,
scan your card tomorrow" slip, never a second credit; the same ticket scanned
*before* the subject is served still resolves to whatever is actually next,
recomputed fresh on that scan, rather than trusted from the moment it printed.

**A program unit delegates an entire subject to a registered program**
instead of composing a bank/document/media reference — named on the unit, with
a daily cadence if it should re-offer every study day rather than terminally
complete. It opens **no work session**; the program's own append-only records
are the evidence, and the program answers exactly three things for the
agenda — done today, how far along, and what "go do this" means for it. A
program that throws degrades its subject to an "unavailable — try the Portal"
line rather than blanking the rest of the agenda. Language study is the first
program: the day queue's own "everything cleared" is what "done today" means
for it.

**Program ids are addresses, not a fixed enum.** A `program:` value resolves
to either a code-registered launcher (`sentence-ladder`; legacy `language`
assignments normalize at the boundary) or a `school.yml`
`programs:` entry backed by the generic `SurfaceProgramLauncher` — config
selecting from DoNow's closed *surface* vocabulary (`garage-fitness`,
`piano-kiosk`, `portal`, ...), the household "start this, there, now" dispatch
facade every program launcher now calls through
(`ops:docs/superpowers/specs/2026-07-30-household-donow-dispatch-design.md`). It
is the surface set that stays closed in code, same posture as
`categories.mjs` — not the program id set; a `programs:` entry whose id
collides with a code-registered launcher is a **boot-time error**, never a
silent override.

**Scanning a subject's ticket that resolves to on-screen work — the quiz
runner, or a program — hands the learner to the Portal.** The console
broadcasts a launch event naming the learner and the runner to open on the
shared WS bus; whichever screen has the School app mounted receives it, claims
the learner (the same soft-claim the touch flow uses), and navigates into that
runner. There is no acknowledgement path back to the scan, so **every** such
scan also prints a slip naming the manual fallback ("Language is starting on
the Portal — or open it there yourself") — the paper is always the truth, the
broadcast is a bonus.

**The printed code is a QR, not a linear barcode.** Every ticket on the
console's tape is a model-2 QR, read by the console's own 2D imager — a
linear-only laser scanner cannot read it. A plain linear barcode remains the
receipt renderer's default everywhere else in the house; the school console is
the one caller that opts into QR.

| Layer | Path |
|---|---|
| Domain | `__backend/src/2_domains/school/studyDay.mjs` — the 4am→4am study-day boundary, shared with the language ladder |
| Domain | `__backend/src/2_domains/school/agenda.mjs` — `planDailyAgenda`: plan entries → subject sections, pure |
| Application | `__backend/src/3_applications/school/usecases/offerSession.mjs` — `ensureSession`/`nextMove`, shared by `BuildAgenda` and `ResolveSubjectNext` |
| Application | `__backend/src/3_applications/school/usecases/ResolveSubjectNext.mjs` — what a `subject_next` ticket means right now, recomputed on every scan |
| Port | `__backend/src/3_applications/school/ports/IProgramLauncher.mjs` — `status()`/`launch()`, the whole surface a program plugs in |
| Application | `__backend/src/3_applications/donow/DoNowService.mjs` — the household dispatch facade every program launcher (and every `launch:` unit) now calls through; composed in `__backend/src/5_composition/modules/donow.mjs`, independent of this lifecycle's own `enabled` gate |
| Application | `__backend/src/3_applications/school/SurfaceProgramLauncher.mjs` — the generic `IProgramLauncher` for a `school.yml` `programs:` entry — one class, config-driven, zero new code per surface program |
| Application | `__backend/src/3_applications/school/DoNowSchoolBridge.mjs` — closes a `launch:` unit's session when a PENDING DoNow dispatch is later approved out of band |
| Application | `__backend/src/3_applications/school/SentenceLadderProgramLauncher.mjs` — the `IProgramLauncher` face of Sentence Ladder, dispatching through the `portal` DoNow surface |
| Frontend | `frontend/src/modules/School/useSchoolLaunch.js` — the Portal-launch subscription hook |
| API | `GET /api/v1/school/lifecycle/learners/:learnerId/agenda/preview` — dry-run twin of the printed agenda (no session/token side effects), PNG with a real scannable QR |

### Gradebook, report cards, and the teacher's day

Everything above this section produces evidence — quiz attempts, card scans,
work-session outcomes, a grown-up's review verdicts. This section is the
rollup: one course grade, one printable report card, one glance at what
happened today, and the notes a grown-up writes finding their way back to the
child who earned them.

**Academic periods are configured, not computed.** A household names its own
terms — `school.yml` → `progress.academicPeriods`, a flat array of
`school.academic-period/v1` records, each a `periodId` + `kind` + `label`
bounded by canonical-ISO `startsAt`/`endsAt` (an optional `parentPeriodId`
records that one period nests inside another; `kind` — term, semester,
season, or whatever a household calls it — is data, not a closed set).
Boot-cached, validated at construction — a malformed period or a duplicate
`periodId` fails at startup, not on first report-card request. `GET /api/v1/school/periods` answers the whole
configured list as a plain array (no envelope), which is the one thing a
child-facing surface needs to work out "the current period" for itself: the
period whose `startsAt <= now < endsAt`.

```yaml
progress:
  academicPeriods:
    - schema: school.academic-period/v1
      periodId: 2026-fall
      kind: semester
      label: Fall 2026
      startsAt: '2026-08-24T00:00:00.000Z'
      endsAt: '2026-12-19T00:00:00.000Z'
```

**Course grades are a pure projection, `best-of-unit-mean-v1`.** A retake must
*improve* a grade, never dilute it into a mean over every attempt: each unit
contributes only its single best graded session, and the course percent is
the mean of `bestPercent` across units that were attempted at all — an
unattempted unit does not drag the average toward zero, it simply doesn't
enter it. The policy name travels with every projection it produces
(`courseGradeFromSessions` → `{courseId, policy, coursePercent, unitGrades}`),
so a report card can print which rule scored it without the reader having to
trust an unlabeled number.

**The report card is a period-scoped snapshot**, not "current state re-read
into a template." `GetReportCard` answers course grades, materials-framework
progress, an evidence aggregate, active-instructional-days, concept mastery,
open remediation arcs, and the review backlog for one learner and one
period — read-only; nothing here writes.

**Assignment history entries carry `recordedAt`, and it is load-bearing.**
Period-window filtering is done on that timestamp, and the admin activity trail
keys its rows on it. An entry read back without `recordedAt` does not fail
loudly — it silently falls outside every window, so a report card quietly loses
courses and the audit feed quietly loses rows. Any read path that maps stored
history into domain records must preserve it: mapping through a projection that
only knows current-state fields drops it, which is precisely how this broke
once. `tests/isolated/adapter/school/lifecycleStores.test.mjs` pins the
round-trip.

Which courses appear is deliberately **not** "what is this learner currently
assigned" — a course assigned in week 2 and dropped in week 6 still happened,
and work done on a course nobody currently assigns is still work. The course
list is the union of (a) every course named in the learner's assignment
*history* at any point during the period, plus whatever was assigned at the
moment the period started, and (b) the course of any unit with a graded
session inside the window regardless of assignment. A learner who predates
the assignment-history feature (empty history) falls back to their plain
current assignment rather than silently reporting zero courses.

**Frozen closes are events, not documents.** A live report card
(`GET /report-card?learnerId=&periodId=`) is generated fresh on every
request and marked **DRAFT**; `POST /report-card/close` (`GrownUpGate` —
only a roster grown-up may close) freezes that exact snapshot into a durable
record under the learner's own data, marked **FROZEN** with `closedBy` /
`closedAt`. A plain re-close of an already-closed period is refused outright;
the only way to replace one is `supersede: true`, which archives the current
freeze to `{periodId}.v<n>.yml` **first** — the prior record is preserved,
never destroyed — before writing the new one.
`GET /report-card/frozen?learnerId=&periodId=` reads one frozen record (or,
with no `periodId`, every frozen record the learner has).

**The report card prints.** `?format=pdf` on either report-card GET renders
the same snapshot as a Letter PDF — courses, materials, active days,
per-unit pass/needs-remediation, concept mastery, remediation arcs, and the
pending-review count — with a DRAFT or FROZEN banner matching the JSON's own
mode, and the file name (`report-card-<learner>-<period>.pdf`) built from
slugified query values so a hostile `learnerId` can never inject a second
`filename=` into the response header.

**The teacher's day digest is one glance at the whole roster.**
`GET /teacher/today` answers, per learner, attempts today, correct-today,
the sessions touched today (whatever their state — finished work shows
alongside in-flight), and how many items are waiting on a grown-up's mark — all
scoped to the same 4am→4am study day the language ladder and the printed
agenda already use, not the plain UTC calendar date, so a session at 11pm
still belongs to "today" until the boundary rolls. Each session row also
carries its paper-record references (`artifacts.worksheet` /
`artifacts.receipt` with original/thumbnail URLs), derived from the already
reduced session state at zero extra I/O — an id only enters the event log when
a capture archived the bytes, so a link in the digest is live by construction. The parent report board
renders it as a **Today strip** above each learner's card; a needs-review
badge on that strip links straight to the Admin review queue
(`/admin/school/review`) — the digest names the backlog, Admin is where it
gets worked.

**A grown-up's written feedback reaches the child, not just the parent's
paper.** Resolving a review item (`ResolveReviewItem`) may carry a free-text
`note`. Notes surface in three places, capped to the most recent three at 120
characters each so a receipt or a printed agenda never drowns in commentary:
the result receipt for the session the note belongs to, the printed agenda's
"Notes for you" section (current or previous study day only — a note from
last week is stale), and `GET /review/learner/:learnerId`, which answers only
a learner's own *resolved* items, newest first — never a pending one still
awaiting a verdict — backing the student panel's Feedback list.

**A child sees where they stand.** The student panel resolves the current
period from `GET /periods` client-side, then reads that period's live report
card and renders every course with a graded session as `courseId: N%`. Three
zero-states — no current period configured, a current period with nothing
graded yet, or the report-card feature simply not wired server-side — all
render as the same quiet empty panel, never error chrome for something that
just hasn't happened yet.

**The concept registry is household-authored and optional.**
`data/content/school/concepts.yml` (`{concepts: [{id, label, parent?}]}`,
kebab ids) supplies a friendly label for concept ids graded evidence already
names — `conceptMastery` counts a concept whether or not it is registered;
the registry only decides whether the report card prints a label or falls
back to the bare id. An absent file degrades to an empty registry (the
feature is opt-in); a file that exists but is malformed — a bad id shape, a
missing label, a duplicate id — fails loud at construction, because that is
authored content and a typo there deserves to be caught at boot. The report
card's `concepts` facet reduces the period's own attempts into
`{mastered, developing}` rows, windowed to the report period itself rather
than the domain's independent rolling default, so "mastery this period"
cannot disagree with the period it is printed on. `school:certify
--strict-concepts` escalates a bank's use of an unregistered concept id from
a warning to a hard failure, certifying nothing until the registry catches
up.

**The authored curriculum feeds the same outline the evidence tree reads
against.** A `CurriculumExpectationSource` derives one expectation per
cataloged unit directly from the curriculum catalog — grouped by course,
ordered by each unit's authored sequence — and merges with any
configuration-authored expectations, which win a same-target collision.
`curriculumHistory` (§ above) annotates an evidence-backed tree node with
`outline` wherever a merged expectation names that same target, and lists an
authored-but-untouched unit under a new `outstanding` field. The honesty rule
holds exactly as before: a bare expectation still never fabricates tree
ancestry evidence didn't produce, and a course never cataloged still
generates no expectation at all — this source can only narrow the "we don't
actually know" gap, never paper over it.

**Every graded attempt carries where it happened, not just that it
happened.** A quiz attempt and a scanned card row alike now record a
`learning: {subjectId, courseId, unitId, conceptIds}` context and a
`workSessionId` in provenance — the session that issued the paper, not the
throwaway per-scan grading session. This fixed a real bug: two attempts
scanned off the same printed card with no work session behind them were
grouping as separate singleton assessments in recent-scores, because grouping
fell straight back to a bare evidence id once `sessionId` was absent.
Evidence now derives an `assessmentId` — the session id, or failing that the
scanned card's own record id — and groups on that first, so a card's rows
land together as one assessment the way an on-screen quiz's answers already
did.

| Layer | Path |
|---|---|
| Domain (pure) | `__backend/src/2_domains/school/progress/courseGrade.mjs` — `courseGradeFromSessions`, `best-of-unit-mean-v1` |
| Domain (pure) | `__backend/src/2_domains/school/progress/conceptMastery.mjs`, `attemptEvidence.mjs` — concept aggregation, attempt → evidence (incl. `assessmentId`) |
| Domain (pure) | `__backend/src/2_domains/school/progress/learningProgress.mjs` — academic-period validation, expectation merge, `curriculumHistory` outline/`outstanding` |
| Application | `__backend/src/3_applications/school/usecases/GetReportCard.mjs` — the period-scoped snapshot |
| Application | `__backend/src/3_applications/school/usecases/CloseAcademicPeriod.mjs` — freeze + supersede-archive, `GrownUpGate` |
| Application | `__backend/src/3_applications/school/usecases/GetTeacherToday.mjs` — the 4am→4am digest |
| Application | `__backend/src/3_applications/school/usecases/ResolveReviewItem.mjs` — the `note` field a verdict may carry |
| Application | `__backend/src/3_applications/school/usecases/BuildAgenda.mjs`, `CloseSessionOutcome.mjs` — "Notes for you" on the agenda and the result receipt (`reviewNoteLines`, cap 3 / 120 chars) |
| Adapter | `__backend/src/1_adapters/school/progress/ConfiguredSchoolLearningDirectory.mjs` — `ConfiguredAcademicPeriodSource` |
| Adapter | `__backend/src/1_adapters/school/progress/YamlConceptRegistry.mjs`, `CurriculumExpectationSource.mjs` |
| Adapter | `__backend/src/1_adapters/persistence/yaml/YamlSchoolDatastore.mjs` — `readAttemptsInRange`, frozen report-card read/write/archive |
| Adapter | `__backend/src/1_adapters/persistence/yaml/YamlAssignmentStore.mjs` — `history()`, append-only alongside current state |
| Adapter | `__backend/src/1_adapters/persistence/yaml/YamlReviewQueue.mjs` — settled sessions (`*.settled.yml`) skip the pending scan |
| Rendering | `__backend/src/1_rendering/school/reportcard/ReportCardRenderer.mjs` — the printable PDF |
| API | `GET /api/v1/school/report-card`, `GET /report-card/frozen`, `POST /report-card/close`, `GET /teacher/today`, `GET /periods`, `GET /review/learner/:learnerId` (`__backend/src/4_api/v1/routers/school.mjs`) |
| Frontend | `frontend/src/modules/School/report/useTeacherToday.js`, `ReportPanel.jsx` (Today strip) |
| Frontend | `frontend/src/modules/School/home/useLearnerFeedback.js`, `useLearnerStanding.js`, `StudentPanel.jsx` |
| CLI | `tools/cli/school.mjs certify` — `--strict-concepts` |
| Content | `data/content/school/concepts.yml` — the concept label registry |
| Config | `data/household/school/school.yml` → `progress.academicPeriods` |

### The teacher console

> **Code map:** [`frontend/src/modules/School/teacher/README.md`](../../../frontend/src/modules/School/teacher/README.md)
> — screen-element → file table, the two API reads behind the Today tab with
> curl examples, and how to tell which tree the running container was built
> from. Read that first when a question starts from something on screen.
>
> **Flow model:** [`teacher.md`](./teacher.md) — every lifecycle, every state,
> and the teacher's move out of each one, as state diagrams. Read that when the
> question starts from a state rather than from a screen.

The grown-up side of the desk is the responsive workspace at
**`/school/teacher`** (`/school/teacher-next`, the rollout alias, now
redirects here rather than 404ing), never a Portal widget and never in kiosk
navigation. Its URL is the complete workspace state: global
dashboard/queue/curriculum/operations views and learner-scoped day, courses,
history, reports, operations, and session inspection can all be deep-linked
and survive refresh/back/forward. The older Today, Planning, Records, and
Repair panels remain reachable inside this workspace while their
server-authoritative functions are consolidated.

**Teachers are config-declared, not age-derived.** `school.yml` `teachers:`
lists roster ids; `GET /api/v1/school/teachers` resolves them against the
live roster per request (shape-only validation at boot; a typo or blank
birthyear costs a picker entry and a warning, never the container) and
answers `{configured, teachers: [{id, name}]}` — profile fields never leave
the server. The console remembers the picked teacher in localStorage until
**Sign out** on the header chip, and every write carries that id; there is no
server-side teacher session. The server checks the id on each write (below),
so high-consequence writes — agenda dispatch, grade correction/retraction,
bulk regrade, period supersession, postview artifact rendering, settling a
session by hand — cost exactly what an ordinary one does.

**Panel isolation, five states.** Every panel fetches independently through
`usePanelFetch` (`loading | error | empty | unavailable | ok`): one failing
endpoint never blanks a tab; a 404 maps per read (lifecycle route absent →
`unavailable`; assignments-for-unassigned-learner → `empty`); `/report-card`'s
unwired `null` maps to `unavailable`, never a quiet zero-state. On a
lifecycle-disabled install each lifecycle panel derives `unavailable` from
its own fetch and ONE banner renders only when all of them do.

**Wave 2 — the daily-loop mutations are live.** Marking work (verdict + a
≤120-char note that reaches the child's agenda and receipts), approving or
denying print requests, and clearing the quiz-request backlog (auto-`fulfilled`
once a bank bound to the unit exists, plus explicit dismiss via
`POST /quiz-requests/dismiss`) all run inline on the Today tab. Every write
goes through **`TeacherGate`** (`3_applications/school/TeacherGate.mjs`) inside
the owning use case — adult on the live roster, listed in `teachers:` when the
key exists (role is authority; absent key falls back to any-adult). A 403
shows the server's sentence on the panel and is not retried; a tap made with
nobody picked opens the picker and is replayed once after a teacher is chosen.
The Admin `ReviewQueue`/`CurriculumPlanner` sign-off draws its adults from the
teachers read (the school roster is learners-only, so an age filter finds
nobody) and sends the chosen adult's id through the same gate.
Along the way a latent transport bug was fixed: the production object-shape
error handler discarded stamped `err.status`, so every lifecycle refusal or
missing-entity surfaced as 500 — explicit status now wins, and the lifecycle
router stamps statuses by name at its boundary.

**Wave 3 — the planning domains are live.** The Planning tab carries no
stubs: assignments and academic periods are editable (periods are promoted
from boot-cached config to `data/household/school/plans/periods.yml` with
append-only history — the stored file wins after the first teacher edit,
config remains the fallback before it); pass-criteria overrides
(`household/school/plans/pass-overrides.yml`) win over a unit's authored
`passing.percent` at the one grading consumption point
(`CloseSessionOutcome`); milestones (`household/school/plans/milestones.yml`,
`2_domains/school/milestones.mjs`) carry derived met/behind/upcoming
statuses joined from passed sessions — due dates are fixed facts, enrichment
excusal is a report-time adjustment (wave 4); and the enrichment log
(`household/school/records/enrichment.yml`, append-only) records out-of-band learning as
its own attributed evidence kind, never merged into graded evidence. Routes:
`PUT /periods`, `GET/PUT /pass-overrides[/:unitId]`, `GET/PUT /milestones`
(learner-scoped write — a one-learner save never touches siblings),
`GET/POST /enrichment` — every write through the same `TeacherGate`.

**Wave 4 — records are live.** The Records tab closes/supersedes periods
from the UI (two-tap confirm, gate-checked); `GET /progress-report`
(`GetProgressReport` + `ProgressReportRenderer`) renders the period-to-date
read model where `paceMilestones` turns a behind-but-enrichment-covered
milestone into **excused — never delinquency** (spec C5), with the period's
enrichment entries as their own credit section; `GET /certificate`
(`CertificateRenderer`) prints a course-completion certificate and refuses a
course with nothing graded — no fabricated diplomas. The certificate is
landscape US Letter, with the ceremony border, centered name, and signature
line. Only the three repair
rows remain in the placeholder registry.

**Wave 5 — repair is live; the placeholder registry is EMPTY.** Attestation
overrides (`household/school/records/attestations.yml`, append-only, reason mandatory)
unlock gates for real — `BuildAgenda`/`ResolveSubjectNext` fold an attested
unit into the planner's history as a synthetic pass, and milestones count it
met — while the report card deliberately never reads them (an override is
its own evidence kind, not an engine grade). Attribution repair moves the
attempt events themselves (`YamlSchoolDatastore.moveAttempts` — destination
shard first, provenance stamped into each moved event, `attributedTo`
rewritten), so every derived rollup follows the evidence; `GET
/attempts-summary` feeds the picker; `POST /reassign` moves a learner's
attempts and its no-attempts twin `POST /reassign-session` re-credits a whole
session that nobody typed answers into. Both are gated writes. Standalone teacher notes (`household/school/records/teacher-notes.yml`) ride the
same delivery surfaces as review notes: merged into `GET /review/learner`
(kind:'note') and the agenda's "Notes for you" window. The **e2e journey
test** (`tests/isolated/e2e/school/teacherJourney.e2e.test.mjs`) drives a
fake student through teacher enrollment → the synthetic *Sample Science*
printed checkpoint → the
virtual OMR reader → grading → and asserts the today digest, report card,
and milestone pacing all tell the truth about it.

Three backend enablers shipped with the skeleton: the teachers read; the
`/print` route-order fix (the `/print/*id` splat had shadowed
`printables`/`quota`/`pending` — all three 404'd in production; fixed routes
now register first, pinned both directions by `school.print.routes.test.mjs`);
and `GET /lifecycle/learners/:id/sessions?window=today`, backed by
`ListLearnerSessions` filtering on `updatedAt` with the `studyDayWindow`
extracted to `2_domains/school/studyDay.mjs` — one copy of the 4am window
math shared with `GetTeacherToday`.

| Layer | Path |
|---|---|
| Domain | `__backend/src/2_domains/school/studyDay.mjs` — `studyDayWindow`, `withinStudyWindow` |
| Application | `__backend/src/3_applications/school/usecases/GetTeachers.mjs`, `ListLearnerSessions.mjs` |
| API | `/api/v1/school/teacher/auth/*`; teacher timeline/session/artifact/agenda-dispatch/grade-adjustment endpoints; existing lifecycle reads and gated writes |
| Frontend | `frontend/src/modules/School/teacher/` — `TeacherConsole`, `WorkspaceViews`, `TeacherProfileContext`, `useTeacherWrite`, legacy `tabs/` and `panels/` |
| Routes | `frontend/src/main.jsx` — `/school/teacher[/*]`; `/school/teacher-next[/*]` redirects here (retired rollout alias, trim wave 5.5) |
| Config | `data/household/school/school.yml` → `teachers:` |

**Design spec:** `2026-08-06-school-teacher-console-design.md` (ops:docs/superpowers/specs/2026-08-06-school-teacher-console-design.md) — includes the full use-case catalog, wave decomposition (mutations, planning domains, renderers, repair), and the placeholder registry future waves work from.

### The teacher workspace's organizing unit: the Learner Day

`/school/teacher/students/:learnerId/day/:studyDay` is the canonical record of
one child on one school day. It joins two side-effect-free reads —
`GET /lifecycle/learners/:id/agenda/preview?format=json&studyDay=…` (the plan)
and `GET /teacher/day?studyDay=…` (the record) — through the pure function
`learnerDay.js#joinLearnerDay`, which classifies each subject as done, in
progress, not started, deferred, blocked, or unassigned. An unassigned subject
does not inflate the unfinished count. Provenance is a flag beside that status
(`unplanned`, `carriedOver`), never a status value — so a row can say both
"unplanned" and "finished". Previewing a day never writes.

- It also carries the **printed-agenda dry run**: the exact thermal-printer PNG
  for the selected day, from the same GET route, on demand. `previewAgenda` is
  `BuildAgenda` with `previewOnly: true`, which emits `token: null,
  tokenClass: 'preview'` and relabels every offer "Preview only — ask a
  grown-up to start this lesson" — so the QR and digit codes on a previewed
  sheet are inert by construction. Nothing is minted, for today or any day.
- The dashboard and the History tab both LINK here; neither re-renders it.
- `/students/:id` is the canonical short form for the day record;
  `/students/:id/overview` is a retired alias the shell redirects there.
- Paper records (worksheet PDF, result receipt) appear as direct row actions
  only when the joined day projection already contains a real artifact URL;
  empty paper-record accordions are not rendered.
- Every launchable row has a teacher **Preview** action. It synchronously opens
  a named popup through the teacher launch-preview route, which redirects to a
  five-minute signed `/school?preview=…` scope. The real launch card is shown
  with inert controls; no session, token, cooldown, or artifact is created.
- Session links preserve their origin. A session opened from this page returns
  to the exact `studyDay`; one opened from History returns to History.
- Repair tooling is indexed in `interventions.js`; each tool has exactly one
  home, and `InterventionsIndex` is the only thing that lists them.
- The plan-to-record match is by **unit id**, not subject: the planner buckets
  non-canonical subjects into `'other'` while the projection keeps the raw
  subject, so a subject-keyed join double-counted one activity as two rows.

### Student advocacy (wave 7)

The kid-facing surfaces hold up their end of the same contract the teacher
console got: **no silent verbs about children.** Every adult action whose
subject is a child produces one child-readable sentence through the notes
channel, and every kid surface tells the truth about waiting, passing, and
what didn't save.

- **The review loop closes itself.** Resolving the LAST pending review item
  of a session grades and closes it in the same act (receipt, coins, unlock)
  — `ResolveReviewItem` takes optional `gradeSubmission`/`closeSessionOutcome`
  finishers and degrades to resolve-only if either fails.
- **The pass bar is stamped, not remembered.** `GradeSubmission` writes the
  effective passing percent into the graded event; `CloseSessionOutcome`
  prefers the stamp, so a later override never moves a bar under an
  already-graded kid. Quiz summaries and paper receipts both state the
  threshold, and a passing-but-unsignedoff receipt prints "Coins: waiting
  for a grown-up's OK."
- **The receipt says "8 of 10", not just "80%".** Both producers of the
  `graded` event — `GradeSubmission` (screen and grown-up-marked work) and
  `RecordCardScanOutcome` (a scanned answer card) — emit `correctCount` and
  `totalCount` alongside `percent`. `reduceSession` projects them as
  `gradedCorrectCount`/`gradedTotalCount`, and `CloseSessionOutcome` passes
  them to the result receipt, where the renderers draw a per-question tick
  row and the "N of M correct" line. Both must be integers or the line is
  dropped, so a producer that omits them prints a receipt with no count at
  all.
- **Kids can talk back.** Kid-safe (ungated) requests: `POST /flags`
  ("Something seem wrong? Tell a grown-up") and quiz requests for a gated unit
  with no bank — both land as rows in the quiz-request backlog with badges on
  the teacher's Today tab. A failed on-screen quiz no longer files a retake ask
  (`POST /retake-requests`): since 2026-10-21 it offers *Try again* and retakes
  until passed, no grown-up needed. The route stays for the `kind:'retake'`
  rows already on file, which are dismiss-only.
  Dismissing ANY backlog row requires a reason, delivered to the child as a
  note. Reassignment, attestation, and attestation-retraction auto-write
  child-readable notes.
- **Runners tell the truth.** Guest runs carry a "won't be saved" banner; a
  failed session open shows a sign (never eternal Loading); unrecorded
  answers say "didn't save — won't count as wrong" in a child's register;
  every summary celebrates in tiers; a wrong multiple-choice keeps the kid's
  own pick marked ("— your pick") with a one-line text verdict. The geo
  drill has a Stop exit and a skip-after-two-misses escape hatch; flashcards'
  Missed is "Not yet."
- **The kid's board is theirs.** `ReportPanel kidMode` (wired by roster age)
  drops the Everyone unfocus, admin links, and the Needs-attention flag;
  the review badge reads "waiting for a grown-up to check." The student
  panel shows banked coins (optional wallet call), humanized standings,
  a note-envelope icon for teacher notes (never a wrong-answer X), 60s
  feedback polling with a New badge, and softens the last-active counter
  past two weeks. The profile picker's auto-dismiss shows a countdown.
- **Outcomes never vanish.** `PrintService.deny` keeps the row as a
  `denied` record (30-day prune); `GET /print/requests?userId=` +
  PrintCenter's "Your asks" show pending/denied outcomes to the child.
  Learner reflections surface on the teacher's roster strip
  (`GetTeacherToday` optional `evidenceRepository` dep).

The plan appendix items once deferred with these records are now shipped:
mid-quiz resumability, tap-to-confirm choices, the no-stakes flashcard lane,
failed-quiz tutor handoff, and the Portal day-plan panel.

### Administration (wave 8)

The recording was always honest; wave 8 makes the system RECONCILE — every
store that can drift from another now has a read, a sweep, or a refusal
that says so.

- **Boot resilience**: a missing/malformed `generated-banks/recipes.yml`
  degrades to an empty source with a warn/error log — never a crash-loop.
  Malformed banks are named at warm (`GET /banks/health`). Cold start is a
  runbook: [`runbooks/school-cold-start.md`](../../runbooks/school-cold-start.md);
  authoring docs live in git under [`authoring/`](authoring/).
- **Drift is named**: report cards surface graded work whose unitId no
  longer resolves (`unresolvedUnits`, warn-logged, rendered on Records);
  the catalog CLI prints history drift and refuses bank↔unit seam breaks
  (duplicate claims, dead backlinks); screen attempts stamp `bankRev` (a
  content hash) so an answer-key fix never silently rewrites history; a
  nightly manifest task (`school:content-manifest`) diffs the content tree.
- **The bird's-eye view**: the Planning tab's SchoolMatrix (learners ×
  courses with dead-reference/zero-enrollment/override/orphan flags) and
  ActiveOverrides (every pass-override and attestation, by whom, since
  when). Planner refusals render on the morning drill-in. `SetAssignments`
  refuses unknown learners/courses BY NAME (degrading when the catalog
  itself is down).
- **Corrections have a full story**: `POST /attempts/regrade` re-runs the
  one grading engine over recorded attempts (dry-run default, gated, reason
  required, corrective rows carry `provenance: {kind: 'regrade'}`);
  superseded freezes are readable (`GET /report-card/frozen/versions`);
  retractions are visible (`?includeRetracted=1`); `GET /audit?since=`
  merges the four history trails; `GET /learner/:id/record` is one child's
  whole communications record.
- **Stale work is noticed**: `abandoned` finally has its writer (gated
  `MarkSessionAbandoned`, reason required) with a Repair-tab list of stuck
  sessions; `school-docs list-cards` finds stranded OMR cards; a daily
  retention sweep archives the print log and drops settled rows (a child's
  retakes/flags are NEVER swept).
- **Identity and format**: `school-rekey-learner` CLI walks both data
  roots (dry-run default, actor keys untouched); periods refuse same-kind
  overlap and frozen-card strandings, boundaries are half-open; banks/units
  accept an optional `schema:` (absent = v1); the Admin planner arms the
  stale-save guard and renders stale assignment ids honestly.

### Production hardening (wave 10)

The stores that record a child's work now refuse to make things worse when
they're already broken, two mutating GETs stopped minting side effects on a
plain read, human sign-off lanes pass the teacher gate, and a chapter-structured
course gates correctly for the first time.

- **Corrupt ≠ missing, everywhere it matters.** The attempt shards
  (`YamlSchoolDatastore`), the assignment store (`YamlAssignmentStore`), and
  sittings (`YamlSittingStore`) all now hold the posture the academic-period
  store set: a missing file is a valid cold state (quiet `[]`/`null`); a file
  that exists but won't parse is a LOUD read (one `warn` log naming the file)
  and a REFUSED write — never a silent clobber down to one fresh row. Every
  write in these three stores is atomic (stage + rename).
- **Two GETs stopped minting.** `GET /learners/:id/agenda` now runs the
  side-effect-free preview (the same dry-run twin `/agenda/preview` already
  used) instead of building a real session; `POST /learners/:id/agenda` is
  the mutating twin for a caller that genuinely needs to print. `GET
  /print/*id` refuses `card=`/`freshCard=` query params with a
  400 naming `POST /print/render`, which takes the same fields in the
  request body instead of the URL; a plain proof GET (no card params) is
  unaffected.
- **The teacher gate on the human sign-off lanes.** `GradeSubmission`'s human-verdict
  branch and `CloseSessionOutcome`'s signed-off-coin-release branch now also
  assert `TeacherGate` — additive on top of the existing grown-up check, not
  a replacement, and only when a gate is wired — so an id that is not a
  listed teacher refuses the verdict/sign-off outright. The self-closing finisher lane (a
  review item's last mark auto-grading and auto-closing its session) supplies
  neither `verdicts` nor `signedOff`, so it never reaches the gate and keeps
  settling unattended.
- **Chapter banks gate their parent unit — ALL must pass.** A course
  material whose chapters (Plex tracks) each carry their own quiz bank used
  to never gate at all — the units fetch only ever matched a bank bound
  directly to the listed unit, and no real chapter content does that. The
  fetch now rolls every chapter bank bound under a unit into one ordered
  gate: `unit.quiz` names the next UNPASSED chapter
  (`{bankId, banksTotal, banksPassed}`), and the unit only completes once
  every chapter bank has a passed session. `MaterialDetail` shows "Quiz N of
  M" whenever a unit has more than one chapter bank. A failed leaf listing
  degrades to the old ungated behavior (`needsQuiz: true`) rather than
  blocking the unit fetch.
- **One identity ceremony, everywhere.** Dismissing the shared
  `ProfilePicker` — the ✕, the backdrop, the auto-timeout — is now always a
  **cancel**: it drops the pending launch and leaves identity exactly as it
  was. Guest is reachable through exactly one door: an explicit button
  inside the picker itself ("Just practicing — continue as guest"). Tapping
  it is the only thing that ever demotes to guest, and it still trips the
  existing "sign in for this one" refusal notices for assigned banks and
  course units. A claimed kid launching generic work never sees the picker
  at all.
- **`/audit` gains reassignments; approvers can preview.** Every
  attribution move (`ReassignEvidence`) appends a best-effort entry to
  `household/school/records/reassignments.yml`, merged into `GET /audit` under its own
  `kind`. `GET /print/printables/:id/preview` streams the resolved PDF for a
  pending quota approval — no quota check, no print, no log — and a
  `Preview` link on each PrintCenter approval row lets the approver see the
  sheet before saying yes.
- **The nudge reads live teachers; stale saves are 409s.** The hourly
  `school:teacher-backlog-nudge` task reloads `teachers:` from disk instead
  of the boot-cached copy (falling back to the cached list if the reload
  fails), so a teacher added to `school.yml` gets nudged the same day.
  Concurrent-edit refusals (`STALE_SAVE`, on both assignments and periods)
  are `409`, not `400`/`500`, and error envelopes carry a real `traceId`.
- **A lost session says so.** A 410 mid-quiz/flashcard/drill no longer
  bounces the child out silently — the runner shows a "took a long break and
  timed out — your finished answers are saved" card with Back (and Start
  again wherever a restart affordance exists).
- **The console is smoke-tested live.** `tests/live/flow/school/teacherConsole.runtime.test.mjs`
  drives `/school/teacher` headless against the real running server — four
  tabs, the Today roster matching the live household roster by name, the
  Planning matrix, and the phone journey (an accessible learner disclosure,
  panels in one column). It makes no writes.

**Software-only closeout (2026-08-24).** The five choices previously left open
are closed. Multiple-choice uses tap-then-confirm; flashcards have a no-stakes
rotate-to-back lane; a settled paper result offers an explicit optional **One
more?** continuation whose `subject_next` token carries `continueToday:true`;
certificates render landscape; and a failed, remediation-enabled Catalog quiz
mints and opens a server-authoritative tutor session for the exact lesson and
bank revision. Deployment, physical-printer checks, live-model/learner trials,
and the manual stranded-session decision remain separate operational or human
verification, not unfinished software behavior.

## 3. Specced, not built

No delivery surface exists for anything in this section. Each available design
links its spec.

| Sub-project | Spec | Shape |
|---|---|---|
| **Writing assignments** | `2026-07-26-school-composition-delivery-design.md` (ops:docs/superpowers/specs/2026-07-26-school-composition-delivery-design.md) | Keyboard-first composition, curriculum-defined submission, advisory rubric feedback, and parent-controlled print/email/postal outbox |
| **Typing tutor** | `2026-07-21-school-typing-tutor-design.md` (ops:docs/superpowers/specs/2026-07-21-school-typing-tutor-design.md) | Drill (curriculum) + arcade, modelled on `PianoSpaceInvaders`' pure-engine split. No npm dependency |
| Reading (PDF / EPUB) | — | Not yet designed. Adapters exist; the two renderers are stubs |

### Decisions already made in those specs

- **Course completion is comprehension-based** — a post-video quiz, not
  watch-percentage plus presence. An attention check only proves a body was in
  the room. This is why quizzes were built before courses: they are a
  *dependency* of course completion, not a follow-on.
- **Sequential courses lock on the first *incomplete* lecture**, and incomplete
  includes "quiz not passed" — so watching fully but failing does not advance
  you. Piano locks on the first *unwatched*; this is stricter on purpose.
- That mastery rule carries a **dead-end risk** on an unattended kiosk, so
  three mitigations ship with it: unlimited retakes, a pass bar of 80 rather
  than 100, and a lock that always names the quiz to retake. A silent lock is
  the real trap.
- **Learning log and writing submissions join the same attributable record** as
  quiz attempts, so a parent's reassignment moves a whole sitting together.
  Writing drafts are the one mutable store — a draft is edited by nature; the
  submission is the event.
- **No second gate anywhere.** Only sequential courses lock. The learning log,
  writing word-counts and typing lessons are all explicitly ungated.

---

## 4. Conventions this subsystem holds to

1. **Per-child records are append-only events with `attributedTo`.** Anything
   a parent might need to reassign must survive as individual evidence.
2. **Rollups are derived, never stored.**
3. **A module is not an export surface for other modules.** Shared code moves
   to a shared home and every consumer imports from there, including the module
   it came from.
4. **The shared Player is never modified.** School chrome wraps it from the
   consumer side, exactly as Piano and Fitness do.
5. **Guests do not produce records.** No identity means no attribution, so the
   affordance is absent rather than failing on submit.
6. **Failures are never silent.** An unrecorded answer, an unsaved draft, a
   failed transcript — each surfaces at the moment it happens. Silence is what
   makes a progress record untrustworthy.
7. **Config is fail-closed.** `audience` defaults to `assigned`, so an omission
   never exposes material to a guest.

---

## 5. Gotchas

- **`data/household/school/school.yml`'s `materials:` block is live config** —
  the materials framework reads it at boot. The old staged `courses:` block is
  retired. A missing `materials:` block degrades to an empty catalog with a
  single logged warning, never a 500.
- Piano's `completion_threshold_percent` / `engagement_timeout_seconds` are
  deliberately **absent** from that file. Copying them would silently
  reinstate the watch-plus-presence completion model that School rejected.
- The old Portal menu list was deleted; the School home grid is the panel's
  navigation now. Music and Art return as material *sources* when the
  materials framework lands (they are curricular; they get no top-level
  section of their own). Ambient and Webcam are screen-level utilities, not
  School sections — still unwired.
- **The TouchChrome lane is content-only.** It is drawn when something sits
  over the screen's own layout (a cast overlay, anything on the nav stack) and
  is absent while the Portal shows the School app — which has its own header,
  back-navigation and transport, and needs the full 800px for 16:9 video. The
  School header's apple is the app's own home/refresh control: home from any
  depth, and a page reload once you are already home (the kiosk has no address
  bar). See `screen-framework/overlays/ScreenOverlayProvider.jsx`.
- Screen-framework features survive the single-widget layout — the doorbell
  subscription, PiP, casting, software volume and `portalKeys` are all
  screen-level. Casting in particular works because `ScreenActionHandler`
  mounts content via `showOverlay()` and does not need a menu widget present
  (and it brings the lane back with it, so a cast is never a dead end).
- `Fitness/player/panels/hooks/useVoiceMemoRecorder.js` is a second
  MediaRecorder implementation that predates and ignores
  `__app_modules/VoiceCapture/`. Pre-existing debt; School uses the shared module and
  adds no new fragmentation.
- **The kitchen laser printer prints over raw port 9100, NOT IPP.** The Brother
  HL-L2460DW rejects `application/pdf` via IPP (`0x040a`) and hangs on an
  octet-stream PDF; only its raw JetDirect PDF Direct Print renders a PDF. Do
  not "fix" the adapter to POST PDFs over IPP — it was tried and does not work.
  IPP is used for status only. See Printing → Transport.
- **Raw 9100 is single-session.** A print in progress (or a leaked half-open
  client socket) holds the port and blocks new connections, while IPP status
  keeps reporting the printer `idle` — the two ports are independent. A wedged
  9100 clears on the printer's own TCP idle timeout. `printPdf` resolves on
  flush, not on the printer closing the socket, precisely so a fire-and-forget
  job doesn't hang on that.
- **Duplex is the printer's setting, and the job cannot override it either
  way.** The adapter sends no IPP `sides` attribute, because this firmware
  rejects one at any value (see Printing → Duplex for the Validate-Job
  measurements). So sidedness is whatever the device default is, applied
  uniformly: a job cannot request duplex, and — the sharper edge — cannot
  request single-sided. With the device on `two-sided-long-edge`, fixed-gutter
  archetypes (`quiz`, `infopage`) print double-sided despite rendering
  `duplex: false`. **Accepted, and not a defect:** these are loose-leaf
  documents, and the 54pt base margin on both edges already clears a standard
  three-hole punch (~45pt) without help from the 18pt gutter, so the cost is
  binding-edge comfort on archived versos, not content. The PJL envelope that
  would carry a per-job override was never measured on this hardware and no
  longer exists in the adapter; reviving it would mean proving at the printer
  that it works, on a transport that now sends rasterized `image/urf` rather
  than PDF — a lot of work to buy back 18pt of comfort.
- **YAML scalar trap in question banks:** a choice written as a bare number
  (`- 12`) parses as an integer and fails the bank validator's non-empty-string
  check. Quote numeric choices (`'12'`). The error names the field but not the
  cause, so this is worth knowing before you go looking.
- **`\fbox` switches TeX to text mode**, where `\phantom` is invalid — use
  `\enclose{box}{\phantom{X}}` for a fill-in blank. Schema validation cannot
  catch this class of error; only the catalog's `--render-probe` can, which is
  why it exists. Run `node tools/cli/school.mjs catalog validate --render-probe`
  before promoting authored curriculum.
- **Never build a MathJax document without filtering out the `noundefined`
  package.** With it (the default in `AllPackages`), an undefined control
  sequence — a macro typo, the single likeliest authoring mistake — renders as
  **red literal text** instead of raising an error, and prints that way on a
  child's worksheet. `mathSvg.mjs` filters it; any new MathJax consumer must too.
- **Printable bankIds are full path-form ids.** Since the 2026-07-30
  restructure `readBankRaw` resolves the `{subject}/{work}/…` path form (the
  `quizzes/` container elided) — the old "top-level only" restriction is gone;
  this bullet previously documented the pre-restructure layout.
- **Teacher agenda dispatch is durably at-most-once.** The server reserves an
  idempotency key before contacting the printer and stores the completed receipt
  under `school/records/teacher-action-receipts/`. Completed requests replay
  across restarts; conflicting payloads and crash-indeterminate reservations
  return 409 instead of silently printing twice.


### Scanned book entry

A publisher ISBN13 received through scan ingress can wake the configured School Portal and offer an anonymous book preview with learner avatars. It never grants reading credit by itself. The Portal only opens this preview from an idle anonymous keypad; keypad digits, resolved launch cards, quizzes, and shelf drafts/saves retain their current work and show a deferred notice.

The household kiosk API is `GET /api/v1/school/book-scans/pending?screenId=<id>` (`{intent:null}` or a preview with `id,screenId,isbn13,receivedAt,expiresAt,status,book,error`; on a pile screen — the Portal — `intent` is the OLDEST live scan and `queue` lists every live one, oldest first, so an open shelf drains them in order), `POST /:id/claim` (`{screenId,learnerId}`), and `POST /:id/dismiss` (`{screenId}`), all under `/api/v1/school/book-scans` and all `no-store`. Preview status is `loading|ready|not-found|unavailable|invalid`. Only scanner ingress creates random five-minute capabilities. Claim validates the current learner directory before returning `{intentId,launchTarget,bookEntry}` with the existing book-shelf grant. Same-learner retries reuse that grant; expired, dismissed, superseded, mismatched-screen, and other-learner requests refuse. The `school.book-scan` WebSocket event is only an invalidation; retained HTTP state recovers cold mounts and reconnects.

After a fresh successful shelf read, the one-time entry opens the matching active book, the finished/read-again context, or the existing combined cover/actions view. It does not create shelf items. Failed shelf refreshes keep mutation controls blocked. On landscape screens, known-book tasks place the cover/title/context on the left and actions, page/minute keypad, calendar, or tracking-mode chooser on the right. The learner and Done remain visible above every shelf task. ISBN entry stays centered until a book is known; narrow mounts stack. The scan chooser uses the same cleaned book presentation beside a two-column learner grid with 72px portraits. Alternate-date tasks use a compact calendar with direct Save finish. Supplemental Reading circles describe book/finish/progress counts accessibly without changing required totals or daily completion.

The `upper-6` worksheet profile selects six upper-level questions with five visible choices and one or two multi-select questions, matching the difficulty of the ten-question `upper` profile. Existing worksheet snapshots retain their originally issued questions.


### Hybrid assessment repairs

Academic `stage` is derived from paper/card evidence; `access: { allowed, reason }` separately governs starting practice, review, and printing. A global pause blocks new work but does not revoke credit from an issued quiz. All assessment reads share the canonical plan projection context. Historical projections reduce linked session events before the requested boundary and explicitly mark historical card readiness unknown rather than using current mastery.

The card screen refetches assessment truth after learner/unit-scoped `assessment-changed` notifications on the `school` channel, item changes, focus, visibility restoration, and reconnect. Live card-day completion emits `school.card-ladder.day-complete` only after the durable transition; the completion bridge recomputes immediately and State Gates retain polling as recovery.

Korean choice repairs use `tools/cli/korean-course-repair.cli.mjs --base <content-base> --out <staging>` to preview and `--apply` to activate checked immutable document revisions and compatible unit pins. Existing issued worksheets retain their original revision, allocation, and answer key; new unissued attempts use compatible current forms. The normal course installer remains append-only.

`school ops course-outcome-recover SESSION --teacher ID [--apply]` previews or applies narrow recovery of an erroneous `course_questions_unresolved` outcome. Recovery requires original and current cumulative completion, valid grading/gates, and eligible session evidence; it reuses normal settlement and reward identity without physically printing during repair.

# The term grid — one verdict per school day

The term read (`GET` via `schoolApi.learnerTerm`) judges every study day of a
learner's term. The status board's card draws two rows of it — last week
above this week, seven squares each, today outlined. **Tapping those two rows
opens the full term** in a popup (`status/TermModal.jsx`): weeks as columns,
week numbers above, months below, today ringed, the week-level row when a week
carries weekly work. The popup is read-only, so it opens on the Portal too (the
one tappable thing on a panel board); a tap anywhere, its close button, or 30
seconds closes it. It draws from the term the card already holds — no extra
read — and a card whose term failed to load has no door.

`DayGrid` (`School/shared/dayGrid`) can still lay the whole term out as a
GitHub-style grid: seven rows (Monday at the top, Sunday at the bottom), one
column per week, one square per study day, coloured by how the day went, with
an optional eighth row holding one square per week for week-level work.

| Colour | State | Meaning |
|---|---|---|
| green | `met` | every obligation the day asked was served |
| amber | `partial` | some of it |
| grey | `none` | none of it |
| blue | `exempt` | nothing was asked — the house was away, the course does not meet that day, or nothing was assigned |
| violet | `exempt / day_off` → grid `dayoff` | a stay-home, enrichment or major-holiday day on which nothing was left to ask — solid, full strength, never faded and never blue |
| hollow | `unknown` | cannot say — not yet computed, a fault, or a program that keeps no history |

The reading streak wall on the living-room screen is the same object turned
ninety degrees (weeks as rows, counts shown). One layout function
(`School/shared/dayGrid`) draws both; judging stays with the domain that owns
the days.

## How a past day is judged

A day is **replayed**, not remembered. The learner's plan is projected as of
the middle of that study day, seeing only evidence stamped before the day's
window closed — work sessions by the instant their outcome was recorded,
attestations by when they were given, curriculum exceptions by when they were
decided or retracted — and only from programs that keep dated evidence. The
sections that come back are folded through the same completion rule the
piano-games gate reads, then through a fixed ladder:

1. a day after today, or not yet computed → `unknown / pending`
2. a fault (a program that would not answer, an unreachable lock) → `unknown / <fault>`, retried after six hours
3. nothing asked and every excuse is `no_history` → `unknown / no_history` — never blue: "cannot tell" is not "day off"
4. nothing asked, the household calendar says the house was away → `exempt / household_calendar`
4b. nothing asked, a day-off tier kept nothing → `exempt / day_off`
5. nothing asked, every course said not a school day → `exempt / not_a_school_day`
6. nothing asked, no sections → `exempt / no_work`
7. nothing asked, other excuses → `exempt / nothing_owed`
8. served everything asked → `met`; some → `partial`; none → `none`

Work done on an exempt day still reads `met`: the calendar never un-serves.

**Makeup** (`school.yml → makeup`, off by default) is the one exception to
"a past day is settled": spare work done later in the same week, up to the
deadline, is laid over the replayed rows on read and turns a missed section
served, stamped `timeliness: makeup`. The cache keeps the raw replay. See
[Makeup work](./makeup-work.md).
A tier day that still asked for work (scripture on a stay-home day) reads
`met` / `partial` / `none` like any other day.

Each row also carries `dayOff: {tier, label} | null`, read straight from the
household calendar for that study day, so a replayed row and a live one agree
by construction and the grid can name the square ("Veterans Day"). The ladder
is versioned (`VERDICT_VERSION`, now 2, since `day_off` was added); bumping it
recomputes every cached row.

**Config is not versioned.** Editing a course, a schedule or an enrollment
re-colours the past. That is the school convention — rollups are derived,
never stored — and the reason the verdicts are recomputable rather than a
record.

Programs that keep only their current state (an FSRS flashcard deck's
mastery, a language ladder's position, a reel, the cube) cannot be replayed.
On a past day they are neither owed, served nor faulted; a day on which they
were the only assignment reads `unknown / no_history`. Programs that keep dated
evidence — the piano course, the book log, story time, surface dispatches, and
a `card-ladder` flashcard enrollment (its frozen day plan plus dated history) —
answer for any day. The flashcards launcher is one launcher for both engines,
so it declares `replayable` and answers `no_history` itself for an FSRS deck.

Today's square is the live completion read, the same call the games gate and
the completion bridge make, so the grid's rightmost cell and the
`school.day.complete` assertion cannot disagree.

## Week-level work

`cadence: weekly` on a program unit or an enrollment means the work is owed
once per Monday→Sunday week — the same week the fitness rings use. It is
offered every day until the program reports it done on any day of that week;
the day it was done reads `served`, the rest of the week reads
`excused: weekly_satisfied`. The eighth row folds those per week:
`met`, `partial`, `none` (a closed week with nothing done), `pending` (an open
one), or `exempt / no_weekly_work`.

The book-log shelf's `obligation.per: week` is **not** this. It is a trailing
seven-day window re-measured every day, and it maps to `cadence: daily` on
purpose; a test pins that so the two cannot be quietly conflated.

## The household calendar

`school.yml → calendar` takes the same shape as a syllabus `schedule`
(`except` / `also`, each a date or `{from, to}`). Each break carries a
[day-off tier](./day-off-tiers.md) that decides what the day still asks:

| Tier | Agenda | Grid when nothing was asked |
|---|---|---|
| `normal` | an ordinary school day, named | (a school day) |
| `stay-home` / `enrichment` / `major-holiday` | only the tier's kept work; the rest `excused / day_off` | violet `dayoff` |
| `away`, or no tier | every section `excused / household_calendar` | blue `exempt` |

Blue therefore means the family was away and nothing else. The calendar is
applied inside the daily agenda, so the printed paper and the grid can never
disagree about a vacation. Weekends are ordinary days
unless a course or the calendar says otherwise. `daysOfWeek` is accepted but
not used by the household.

### A named day off

An `except` span may carry a `label` (see
[the school-day calendar](./timing-and-priority.md#7-the-school-day-calendar)),
and a labelled span is a **named** day off: not merely a day nothing was asked
on, but a day the house can name. `namedDayOff(day, schedule)` answers with the
span — label and all — or with nothing; `dayOffTier(day, schedule)` answers with
the covering span's tier (labelled or not), reading an untagged span as `away`.

It follows `scheduleVerdict`'s precedence exactly, which is the point of it
rather than an implementation note: the two cannot disagree about whether a day
was a school day, because the naming function reaches the same verdict by the
same route before it looks for a label. So a makeup Saturday named in `also`
inside a vacation range is a school day and is therefore **not** a holiday, and
a weekend is not a named day off at all — a weekend is nobody's `except`, it is
the ordinary rhythm of the week. Only a day the house wrote down gets a name.

The reading streak wall follows the tiers too: a stay-home or enrichment day
still asks for reading, so an unread one is a named miss; only an `away` day or
a major holiday draws the blue square.

### One calendar, one validation

`schoolLifecycle` validates `school.yml → calendar` once, at composition, and
exposes the value it already produced as `householdSchedule`. Every surface that
asks whether anyone was asked to work that day is handed that same object —
the daily agenda, the term grid, and `ReadingApiService` for the streak wall.

That is a consistency fix, not a performance one. `ReadingApiService` briefly
had its own read of the raw config block, which meant the house held two
independent readings of when it is on vacation and nothing that would notice if
they ever diverged — and because an invalid schedule fails open with no
complaint, neither path would have raised one either. The wall and the printed
agenda cannot judge Christmas differently now, because there is only one
judgement. (`validateSchedule` is idempotent by construction, so a schedule
that has already been normalized survives a second pass unchanged.)

## The term

The term is one of the household's academic periods (`progress.academicPeriods`,
served by `GET /periods`) — the most specific one containing today.
`lifecycle.board.term: {from, to}` narrows the days the grid shows (the Fall
semester begins 1 August on paper; the board shows from 1 September) and never
widens them.

## The cache

`household/school/records/verdicts/<learnerId>/<termId>.yml` holds the
ladder's output per day with the ladder's version. It is a cache, not a
record: delete it and the next read rebuilds. Today and yesterday are
recomputed on read, both at once, and then held until new evidence for the
learner (any completion input or School fact on the bus; a fact naming no
learner voids everyone's) or 15 minutes, whichever comes first — so the board's
5-minute poll is a cache read. They are also shared in
memory from the moment one read starts them, so concurrent reads and the
earnings roster's per-learner reads project each live day once rather than
waiting for the queued cache write); older days are
served from the file and recomputed in the background only when missing,
stale-versioned or a fault whose retry is due — the read returns
`unknown / pending` for those until they are written.

- `GET /api/v1/school/lifecycle/learners/:id/term[?termId=]` — the grid's data: `days[]` from the term's first day to today, `weeks[]` for the whole term.
- `POST …/learners/:id/term/rebuild` `{from?, to?, force?, userId}` — teacher-gated backfill.
- `school ops term <learner> [--grid]` and `school ops term-rebuild <learner|--all> --teacher ID [--force] [--apply]`.

A rebuild costs about a second per day for a learner with a piano course
(Plex is consulted per replay), so a term is a couple of minutes per learner,
once.

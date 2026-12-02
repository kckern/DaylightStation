# School read performance — how the board stays fast

How the Portal status board and the teacher console read a learner's day
quickly, what each speed-up guarantees, and the rules for new code that writes
School state. This page is the map; each mechanism's full rules live where the
code is described:

| Mechanism | Detail |
|-----------|--------|
| Parse caches, shared completion projection | [README → In-memory parse caches](README.md#in-memory-parse-caches-read-speed-not-stored-state) |
| Day-read cache, write hook, prefetch, warm-up, backstop refresh | [README → The day-read index](README.md#the-day-read-index-status-board-and-teacher-console) |
| Term grid live rows | [term-grid.md → The cache](term-grid.md#the-cache) |
| Board paint, event paint, re-read, retry | [agenda-and-completion.md](agenda-and-completion.md) (status board) |

## Why this exists

On 2026-11-30 the board's three reads per learner — `GET /teacher/day`,
`GET /lifecycle/learners/:id/agenda/preview` and `GET .../term` — took a median
of 8.6–15.7 s and a p95 of 33–35 s on the Portal. Discs stayed grey after work
was done, and a code typed at the keypad could wait behind them.

**The root cause was parsing, not computing.** Every read projected the
learner's plan several times, and every projection re-read and re-parsed, synchronously, the household's YAML history:
every session file, about 430 curriculum files, several hundred token
records, assignment and card-ladder files. That work blocked the event loop, so
requests queued behind each other and a 1 s read became a 30 s wait.

The fix is in layers. The bottom layer removes the waste at its source; the
layers above avoid repeating correct work that has already been done.

## The layers, bottom to top

```
Portal board ── paints snapshot, then per-card reads ── paints events first
    │
HTTP: /teacher/day, /agenda/preview, /term
    │
Day-read cache (SchoolDayReadIndex) ── kept answers until new evidence
    │            └─ prefetch refills on invalidation; backstop refresh
Term grid (TermVerdictService) ── today/yesterday held until new evidence
    │
GetLearnerDayCompletion ── one in-flight projection per learner and day
    │
Stores ── parse caches keyed by file signature (mtime, size, inode)
    │
YAML files on the data volume (the only truth)
```

### 1. Parse once per file change (fixes the root cause)

Stores keep the **parsed** contents of each YAML file and parse again only when
the file's signature (mtime, size, inode) changes. Any write, by this process
or another, changes the signature, so a read is never staler than the disk.
Callers get copies (or deep-frozen shared values where the caller only reads).
The shared cache (`adapters/persistence/yamlParseCache.mjs`) is bounded at
4,096 files, least recently used out; a failed read or parse is never kept.

Two more since 2026-12-01:

- The printed-activity issuance log (`YamlPrintedActivityStore`) is read
  through the shared cache. Each status call used to re-read and re-parse the
  learner's whole log synchronously, four calls per projection for a learner
  with four sheets (1.24 ms to 0.16 ms per read on a 29 KB log). Missing,
  empty, corrupt and unreadable logs are answered exactly as before.
- Piano attempt records (`YamlPianoAttemptStore`, read by the piano course's
  challenge gate and the teacher day's piano activity) are parsed with
  js-yaml's YAML 1.2 core schema instead of the `yaml` package. The values are
  the same (timestamps and yes/no stay strings, a duplicate key still throws;
  equal on all ~4,700 household records), and the parse is about ten times
  faster. This is the cost that a cold start pays: see
  [Slow reads after a start](#slow-reads-after-a-start).

*Pattern: cache the expensive, pure transform of a file, keyed by the file's
own change signature. Exact by construction; no invalidation to forget.*

The curriculum snapshot (`CurriculumAccess`, 15 s TTL) follows the same rule one
level up. When the TTL expires, the catalog's `catalogSignature()` (an async,
bounded-concurrency walk of every shelf, nested folders included, hashing each
entry's path, mtime, size and inode) is compared with the one taken before the
last load. If it and the set of bank, program and validator ids are unchanged,
the snapshot is kept and its clock restarted, with no listing, cloning or
validating of the ~430 files. An edit is still seen within one TTL; a signature
that cannot be computed means a full reload. `stats()` reports `{ reused, loads }`.

In production the catalog is `FitnessCourseCurriculumCatalog` over the YAML
datastore, and its units for authored Fitness courses come from the Fitness
playable source, which no file signature covers. Its own `catalogSignature()`
is the base signature plus a fingerprint of what it projects (each authored
course's projected work and units, or the fact that it is unavailable). To keep
that honest it refreshes its projection while signing: a changed base means a
full load; an unchanged base past the wrapper's 15 s TTL re-projects only the
authored courses from the base items it holds (the Fitness source read and
compile every TTL paid before, but no YAML re-list); a fresh one costs nothing.
A new or retitled episode therefore still shows within one TTL. A base that
cannot sign makes the wrapper's signature null too.

### 2. Share work already in flight

`GetLearnerDayCompletion` shares a projection already running for the same
learner and study day; the session store shares a household scan already
running. Nothing is kept after the work settles. A per-learner generation stops
a read that arrives **after** new evidence from joining work that started
**before** it.

*Pattern: request coalescing with a generation guard. Removes the burst cost
(one board refresh asks the same question five times) without holding
anything.*

**One session listing per cold read.** A session listing stats every session
file in the household (the learner is inside each file, so there is no
cheaper "what changed" check), and a cold preview lists three times one after
another (projection, offers, makeup). Inside one cold read scope (the
`AsyncLocalStorage` scope the cold-stages timer opens) the session store now
does the household scan once and answers the scope's later listings from it
(`readStages.scopeMemo()`, `YamlWorkSessionDatastore`). Each listing still gets
its own copies. What keeps it correct:

- **An append through the store is seen by the next listing**, even inside the
  same scope: the kept scan is filed under the store's write count, and every
  append moves it.
- **The memo dies with the scope.** A new scope, and any work a scope left
  running after it settled, scans again, so another process's edit (a CLI, a
  hand edit, a sync) is seen by the next scope that starts after it. A scope
  reuses its scan for at most 10 s, so a scope that runs long still rescans.
  **A read that starts after the edit can still miss it** if it joins scoped
  work already in flight (`GetLearnerDayCompletion`, `PlanProjection` and the
  term grid share running work): it gets that work's answer, whose listing
  may be up to 10 s old, plus the compute time. An append through the store is
  never missed: it moves the write count the scan is filed under, and the
  completion generation drops in-flight work on the evidence fact.
- **Reads outside a scope never use it.** The day-complete gate, the piano
  lesson gate, scans and the economy's direct session reads list outside any
  scope, so every one of their listings stats every file, exactly as before.
  They also never **join** work
  a scope started: `GetLearnerDayCompletion` and `PlanProjection` share
  in-flight work only between callers that are both inside a scope or both
  outside one. A gate read therefore lists the disk itself, and sees an
  in-place edit by any process at once.
- **Payouts are scoped.** `SchoolEarningEvidence` reads the term grid
  (`termVerdicts.read` → `computeDay`), and each grid day is computed in its
  own `term-day` scope. So a payout read can join a scoped projection already
  in flight from a display read, and miss another process's edit (a CLI or a
  hand edit) for up to about 10 s plus the compute time. An append through the
  store is always seen. The grid then holds today's and yesterday's rows up to
  15 minutes (above), a far longer hold than any scope.

Measured on 840 synthetic session files, a preview-shaped read (three
listings in one scope), warm parse cache, loaded host: 2,520 stats and
p50 33 ms per preview before, 840 stats and p50 10 ms after. The cold-stages
line shows it as `sessions.scan` (scans done, normally `n: 1`) and
`sessions.scan.reused`.

**Why not skip the stats altogether.** A cache keyed by each month folder's
mtime would skip the per-file stats, but an append rewrites the file in place
(`writeFile`), which does not move the folder's mtime, and the CLIs and hand
edits write in place from other processes. A write-through index would see
this process's writes but not theirs without a per-file check, and the gates
must see an in-place edit at once. So a listing outside a scope still stats
every file.

Replayed **past-day** program statuses are the one thing at this layer that is
kept after it settles. A weekly program re-asks each earlier weekday on every
projection, and a Saturday build re-asks Monday to Friday for every catch-up
program; one cold board card runs several projections. `PastDayStatusMemo`
(`application/PastDayStatusMemo.mjs`, one instance shared by the live and
preview `PlanProjection`) answers a launcher `status({ day })` once per learner
evidence generation when `day` is strictly before the live study day, keyed by
learner, launcher, program instance and day. **The live day is never kept:** a
day-less call, today and any later day always reach the launcher, because
`GetLearnerDayCompletion` gates the piano games on today's statuses. What drops
an entry: `invalidate(learnerId)` on every completion input and day-read input
fact (subscribed before the completion bridge, so its recompute never reads a
stale past day) and on every successful School write (the router's write hook),
`invalidateAll()` on a fact that names no learner, a 30-minute age, and
least-recently-used past 2,048 entries. Economy facts (`scope: 'economy'`,
coins) drop nothing: coins never change a launcher status. A replay that started
before an invalidation still answers its waiters but is not kept; a replay
still pending after 15 s is not joined (the next caller starts a fresh one, so
a hung launcher cannot hold the piano-games gate, and the abandoned replay is
never kept over its replacement); a throw, an `{ error: true }`, or a
`{ readFailed: true }` is never kept. `readFailed` marks an answer a launcher
gave after swallowing its own read failure (`SurfaceProgramLauncher` when the
DoNow log cannot be read): the agenda treats it as before (offered, not a
fault), but it is a guess and must be asked again. Grown-up day bypasses are applied outside the
memo, so a bypass is read fresh every time. `stats()` reports
`{ hits, misses, joins, size }`.

### 3. Keep display answers until the evidence changes

`SchoolDayReadIndex` keeps each learner's finished display answers (the teacher
day row, the agenda preview as data, the preview PNG), keyed by learner, study
day and the few things that change the answer (named or live day, economy line,
printed name). Despite the name it is a **response cache**, not an index: an
invalidation drops answers and the next read recomputes them from scratch; it
is never updated in place. It is bounded (512 entries, least recently used
out).

Freshness comes from **invalidation**, not from age:

- every School fact on the bus (scans, session outcomes, card-ladder and
  sentence-ladder days, piano lessons, story reads, book log, bypasses,
  assignment changes) drops that learner's answers; a fact naming nobody (a
  calendar or pass-mark edit) drops everyone's. Internal subscribers run before
  the WebSocket broadcast, so a board that re-reads on an event never finds the
  old answer;
- the School router's write hook (`api/dayReadWriteObserver.mjs`) drops answers
  after every successful write: only the learner the path names
  (`/learners/:id`, `/users/:id`, `/gratitude|debrief/:id/day/...`), otherwise
  everyone. **Per-answer and heartbeat writes drop nothing** — card-ladder
  sitting items, flashcard heartbeat / review / preview, quiz answers, a
  lesson's `/position`, learning probes, mount acks, story playback pings —
  because they arrive every few seconds while a child works, and the write that
  finishes the work (a sitting's close, a session's outcome) drops and
  announces itself. Before 2026-12-01 each of those dropped every learner, which
  emptied the cache for the whole household during study time;
- a 30-minute age, the backstop for what nothing announces (a file edited by
  hand or synced in, a course episode added in Plex).

The cache serves **display reads only**. Day-complete and piano lesson gates,
scans, the printed agenda and the term grid compute their own answers, so no
credit, gate or payout can come from a kept answer.

*Pattern: memoize the finished answer; drop on domain events and on writes;
keep an age limit only as a safety net.*

### 4. Recompute before the board asks

- **Prefetch on invalidation** (`SchoolDayReadPrefetch`): when evidence drops
  an answer someone was reading, its live-day replacement starts on the next
  turn, before the WebSocket event reaches the Portal. The board's re-read joins
  that computation or finds it kept.
- **Backstop refreshed, not waited on**: answers that are watched and close to
  their 30-minute age are recomputed at low priority while readers keep the old
  answer, so no reader pays the cold cost for the backstop.
- **Warm after a start and at 04:00** (`WarmSchoolDayReads`): a minute after
  boot, and again 30 s after each 04:00 study-day boundary, every learner's
  board answers and term grid are computed once, one at a time. A run already
  in progress is joined, not started twice. What the 04:00 run buys is
  narrow. The study day is in every key, so it gets ahead of the board's
  **first poll after the rollover**, and nothing more: the Portal polls
  through the night, which keeps its answers watched and refreshed anyway.
  Warmed answers are not kept until evidence changes them. They age out like
  any other (30 minutes for day reads, 15 for the term grid's live rows)
  unless a board keeps reading them. Its lasting effect is the term grid's
  backfill of the day that just closed: that day is replayed and its row
  written to the term's file cache. A run still going after 10 minutes is
  logged (`school.rollover.run-timeout`) and the next 04:00 is armed anyway.

*Pattern: move the unavoidable cold recompute off the reader's path — refill
right after the event that caused it, or ahead of the age limit.*

### 5. Term grid: replay rarely

The term grid replays each day honestly (about a second per day for a learner
with a piano course). Older days are a versioned file cache. Today's and
yesterday's rows are recomputed **together** and then held until new evidence
for the learner — the same bus facts and write hook as above — or 15 minutes.
Before 2026-12-01 they were trusted for 60 s and replayed one after the other,
so every 5-minute board poll paid two replays per learner (1.4–2.3 s a read).

### 6. The board never waits to show something

`AgendaStatusBoard` on the Portal:

- paints the last board it showed from a localStorage snapshot at once, then
  re-reads; the snapshot is a paint cache, never a source of truth;
- reads each learner's card on its own (digest, plan and term side by side), so
  one slow card never holds the others;
- **paints a School event first**: where the event names the disc and its new
  state (sheet graded, lesson finished, day gate satisfied), the card changes in
  the same render. The re-read replaces the card when it lands; a disagreement
  is logged (`status-board.reconcile-mismatch`). Display only;
- re-reads only the learner an event names;
- keeps what a card shows when a re-read fails, and retries at 15 s, 30 s, 60 s,
  then 120 s;
- polls every 5 minutes while visible, as the floor, not the mechanism.

## Rules for new code

1. **A write that changes what a learner's day reads must be seen.** Either
   publish a School fact on the bus naming the learner (preferred), or write
   through the School router with the learner in the path (`/learners/:id`).
   A write outside the School router that publishes nothing is only caught by
   the 30-minute backstop.
2. **A high-frequency progress write** (a heartbeat, an answer within a
   sitting) belongs in the write hook's skip list (`PROGRESS_PATH_RES`) **only
   if** the write that finishes the work drops and announces. Otherwise every
   learner's cache is emptied every few seconds.
3. **Never keep a result that was overtaken.** A computation that was running
   when its learner's evidence arrived may be returned to the readers that
   joined it, but must not be stored. Follow the index's generation pattern.
4. **Gates, credit and payouts never read the display cache.** They compute
   their own answers.
5. **New keys go in `dayReadKeys`**, shared by the readers and the prefetcher,
   so a prefetch fills exactly what the board reads.
6. **Hand out copies** (or deep-frozen values to callers that only read).
7. **Measure before and after on the household's own files**, and check that
   the answers are identical cold, kept and recomputed (see the README's
   measurements).
8. **Never open a cold read scope (`readStages.run`) around a gate or a
   scan.** Inside a scope the session store answers repeated listings from the
   scope's first scan; a gate must list the disk itself. A scope is one cold
   compute (a board answer, one term-grid day), never a long-lived context. A
   store that adds a scope memo keys it by its own writes, as the session
   store does.

## Measured on the Portal

Server time per request (`http.response` `data.durationMs`), Portal requests
only:

| Read | 2026-11-30, school hours (p50 / p95 / max) | 2026-12-01 morning (p50 / p95 / max) |
|------|------------------------------------|----------------------------------|
| `/school/lifecycle` (agenda preview, term) | 8.6 s / 33 s / 46 s | 28 ms / 253 ms / 1.0 s |
| `/school/teacher` (day digest) | 15.7 s / 35 s / 44 s | 26 ms / 43 ms / 44 ms |
| `/school/self-service` (keypad codes) | 2.6 s / 26 s / 26 s | 77 ms / 828 ms |
| `/earnings/preview` | 5.5 s / 28.6 s | 825 ms |

A board return after a lesson re-reads all four cards in 6–120 ms. An event
painted on the board takes about 0.4 s on the Portal in a burst (four learners'
gates at once); the server re-read behind it depends on whether the answer was
kept.

## Slow reads after a start

On 2026-12-01 the board's steady-state reads were fast (`/teacher/day` p50
34 ms, `/agenda/preview` p50 29 ms over 12 hours), yet `/teacher/day` peaked at
5.2 s and `/agenda/preview` at 7.1 s. Nearly all of those were **the first
reads after a container start**: 32 of the 33 `/teacher/day` reads over 1 s and
21 of the 24 previews over 1 s came within three minutes of a boot (13 boots in
those 12 hours). The Portal reconnects within seconds of a start, the warm-up
waits a minute, so the board's first reads compute everything cold, all at
once, while the event loop logged 9 to 11 s stalls.

The largest single cold cost was parsing piano attempt history: about 4,700
files, 12 MB of YAML, parsed synchronously by the first projection that asks
for a learner's challenge evidence. With the `yaml` package that was about
5.4 s of blocked event loop at a load average near 7 (more on the loaded
host); js-yaml's core schema reads the same values in about 0.55 s. A
synthetic 2,000-record history went from 2.6 s to 0.33 s for its first
listing.

Two smaller costs went with it:

- **A preview no longer walks the token registry.** `BuildAgenda` read every
  live access code (`liveAccessCodes`, about 600 token files) before building,
  even for a preview, which mints nothing. A real build still reads them once,
  timed as `agenda.tokens`. On a synthetic 600-token set the walk alone was
  15 ms and 603 stats per preview, warm, more than the rest of the preview.
- **The printed-activity log** is parsed once per change (above).

**Reading the per-launcher stage times.** Launchers' `status()` calls run in
parallel, and each `status.<launcherId>` time is wall time, so every launcher
waiting on the same blocked event loop or busy file-system thread pool reads
the same (for example `status.flashcards` 299 ms, `status.school-debrief`
298 ms in one projection). A debrief status reads one small file; it was not
the cost. Compare `cpuMs` with `totalMs` and look at `uptimeS` on the same line
before blaming a launcher.

**The piano lesson gate** (`GET .../piano-lesson-gate`) has a p50 of 8 ms. Its
two slow reads that day (3.4 s, 1.6 s) came while unrelated requests on the
same process took as long (`/shutdown/status` 3.3 s), during event-loop stalls
of 2 to 6 s: the process was blocked, not the gate. Its own share is the piano
attempt listing above.

## Known limits

- **A cold read still costs 0.5–0.9 s per learner** on a loaded host. A cold
  read stats every session file once (no longer once per listing; see
  [One session listing per cold read](#2-share-work-already-in-flight)), so
  the cost still grows with history.
- **The first reads after a deploy are cold**: the Portal reconnects within
  seconds and the warm-up starts a minute after boot (measured 2–3.8 s for the
  first board reads, 10.7 s for `/earnings/gems`; up to 7 s on 2026-12-01,
  before the piano attempt parse got ten times cheaper). With a deploy every
  hour or so, this is where most slow board reads come from.
- **Every session listing outside a cold read scope stats every session
  file** (about 270 in the household): the day-complete gate and scans, which
  must see an in-place edit at once. (Payouts read through `term-day` scopes;
  see above.) A cold read pays that once, not three times.
  Removing it altogether needs every writer, the CLIs included, to go through
  one index or to write by rename; see "Why not skip the stats altogether".
- **A 2.1 s event-loop stall** was logged at the 4 a.m. rollover on
  2026-12-01 and is not yet explained.
- **Hand edits and synced files** (`school.yml`, curriculum) are seen by the
  parse caches at once, but by the display caches only at their backstop (30
  minutes; 15 for the term grid's live rows), unless a `record-changed` fact is
  published.
- **A write that names no learner and is not on the skip list** still drops
  everyone. That is correct but costly when frequent; scope it by path.

## Watching it

Log store queries (see the repo's `CLAUDE.md` → Reading Logs):

```bash
# Portal request times by route
query=_time:1h AND _msg:"http.response" AND data.deviceId:portal
  | stats by ("data.route") count() as n, quantile(0.5, data.durationMs) as p50,
    quantile(0.95, data.durationMs) as p95, max(data.durationMs) as maxMs

# How fast an event reaches the screen, and whether the paint was right
query=_time:24h AND _msg:~"status-board.(event-applied|reread-landed|reconcile-mismatch)"
```

Cold-read stages: every uncached day read logs one `school.day-read.cold-stages`
line with `read`, `learnerId`, `key`, `totalMs`, `failed` and `stages`, a map of
`{ms, n}` per stage, plus `uptimeS` (process uptime when the read began: a
small number means a read right after a start) and `cpuMs` (CPU the whole
process used while the read ran, other reads included: well below `totalMs`
means the read mostly waited). A line logs at info whenever `totalMs >= 100`, at debug
below. `read` is one of two values:

- `day-read`: a board or teacher answer computed for the day-read cache. A term
  replay inside it adds its stages to this line.
- `term-day`: a term grid day replayed outside any day-read scope (the term
  read itself, a backfill). It logs its own line.

A scope that joins a projection another scope already has in flight waits for
it without timing its stages, so its line shows the full `totalMs` with few
or no stages. That is the join, not a fast compute: look at the other line for
the same learner. Stage names:
`projection.reads`, `projection.plan`, `projection.statuses`, `projection.sections`,
`status.<launcherId>` (each launcher status call, including weekly and Saturday
fold replays), `curriculum.load` (only when the curriculum cache was cold),
`teacher-day.sessions`, `teacher-day.events`, `teacher-day.holds`,
`teacher-day.activities`, `sessions.scan` (a household session scan done
inside the scope), `sessions.scan.reused` (a listing answered from it),
`agenda.build`, `agenda.tokens` (a real build's
live access-code walk; a preview has none) and `agenda.render`. Stages can nest
(`agenda.build` contains the projection stages), so do not add them up.

```bash
query=_time:1h AND _msg:"school.day-read.cold-stages" | sort by (data.totalMs desc) | limit 20

# Cold reads in the first three minutes after a start vs the rest
query=_time:24h AND _msg:"school.day-read.cold-stages"
  | stats by (data.read) count() as n, quantile(0.5, data.totalMs) as p50, max(data.totalMs) as maxMs
  # add `AND data.uptimeS:<180` (or `:>=180`) to split them
```

Fast successful requests can be folded into `http.response.aggregated` instead
of a line each; absence of an `http.response` line is not absence of a request.

| Event | Meaning |
|-------|---------|
| `school.selfservice.status-board.event-applied` | An event was painted; `msFromEvent` from its arrival on the Portal |
| `school.selfservice.status-board.reread-landed` | The re-read behind an event landed; `msFromEvent` |
| `school.selfservice.status-board.reconcile-mismatch` | The server disagreed with the painted event |
| `school.selfservice.status-board.reread-failed` / `reread-retry` | A card's read failed; when it is tried again |
| `school.day-read.prefetched` / `prefetch-failed` | A prefetch round after an invalidation |
| `school.day-read.backstop-refreshed` / `refreshed` | Answers refreshed ahead of the 30-minute age |
| `school.day-read.warmed` / `warm-failed` | The warm-up after boot |
| `school.rollover.run-failed` / `run-timeout` | A 04:00 run threw, or was still going after 10 minutes (the next boundary is armed anyway) |
| `system.event-loop.lag` | Whether the server itself stalled |

Rollover CPU profile (opt-in, `DAYLIGHT_SCHOOL_ROLLOVER_PROFILE=on`, needs a
restart): recording starts 10 s before the 04:00 study-day boundary and is
written 60 s after it to `<media>/logs/school/profiles/rollover-<weekday>.cpuprofile`
(`school.rollover.profile-written` / `profile-failed`). Seven file names,
overwritten each week; nothing deletes them. Open one in Chrome DevTools,
Performance, Load profile. Leaving it on has a cost: the profile is serialised
with one `JSON.stringify`, which blocks the event loop once a night (a stall
the profile cannot see, as it has already stopped), and the file is rewritten
on the synced media volume each time.

Switches (environment, default on): `DAYLIGHT_SCHOOL_WARM_READS=off`,
`DAYLIGHT_SCHOOL_DAY_READ_PREFETCH=off` (prefetch and backstop refresh),
`DAYLIGHT_SCHOOL_DAY_READ_REFRESH=off` (backstop refresh only).

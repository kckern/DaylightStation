# The reading log — a child's books, on paper, on the panel, and in the console

> **Status:** current as of 2026-09-29. This is the durable reference; the
> dated files in `ops:docs/superpowers/plans/` are the point-in-time record of how it got
> here and why particular decisions were reversed.

A child reads a physical book off-screen and records it themselves: type the
number off the back once, then say what page they are on and, eventually, that
they finished. A grown-up can see all of it and correct any of it.

This is **not** the living-room story-time feature. That one is
[`reading-sessions.md`](reading-sessions.md): a preschooler taps an NFC card,
the TV plays screen-resident content, and the natural end credits the read. The
two share a name and nothing else — different surfaces, different evidence,
different stores. The comparison table at the end says which is which.

---

## 1. The four surfaces

| Surface | Who | Where |
|---|---|---|
| **The shelf** | a child | the school wall panel, `frontend/src/modules/School/books/` |
| **The printed card** | a child | the daily agenda, on thermal tape |
| **The workspace** | a grown-up | `/school/teacher/students/:learnerId/reading` |
| **The CLI** | an operator | `tools/cli/school/booklog.cli.mjs` |

---

## 2. The unit: a reading, not a book

**A shelf record is one child's pass through one book, at one time.** The book
and the learner are attributes of it. Reading the same book twice is two
records with two histories — which the household's real data already contained
before the model admitted it.

This was got wrong once and cost a redesign. The original key was
`learner:isbn:entryId`, which welded three mutable facts into an identifier:
correcting a mis-scanned ISBN made the id disagree with its own record, and
moving a book to the sibling who actually read it was structurally impossible,
because the store parsed the learner back out of the id to choose which file to
write. The audit is `ops:docs/superpowers/specs/2026-09-06-book-log-data-model-redesign.md`.

### The stored shape

`<household>/school/records/books/{learnerId}.yml`, `schema: school.book-log/v2`:

```yaml
readings:
  - id: rdg_…                  # opaque, stable, never parsed
    learnerId: learner_a       # a FIELD — the file is chosen by it
    book: { isbn: "978…", pageCount: 184 }
    progressMode: page         # page | minutes | check
    status: reading            # reading | finished | set-aside
    openedOn: "2026-09-01"     # study day
    finishedOn: null
    entries:
      - id: ent_…
        on: "2026-09-03"       # the study DAY the reading happened
        at: "2026-09-03T19:02:11.004Z"   # when it was RECORDED
        page: 84               # or minutes, or neither (a check-in)
        source: panel          # panel | teacher | import
        idempotencyKey: "…"    # the client's retry key
    revisions:
      - { id, by, at, verb, op, before, after, reason, toldChild }
```

Four properties carry the design:

- **`on` and `at` are different questions.** "I finished it Friday" logged on
  Sunday is two facts, and one field could not hold both. Before the split,
  `noonOf()` fabricated a noon instant and a backdated finish falsified
  `openedAt` so the two would not contradict each other.
- **Entries are addressable**, so a grown-up can name the row to fix.
- **Status is stored, not inferred.** It used to be a function of array
  position: `set-aside` held only while it was the last event.
- **Reads stay derived.** Furthest page, percent, days read and last-touched
  are recomputed on every read by `projectReading`, so there is no second copy
  of the truth to disagree with the rows it came from.

**The store reads v1 and writes v2.** A v1 file is mapped on read and never
written back; a write against one takes a `.v1.bak` first. `booklog.cli.mjs
migrate` converts deliberately, dry-run by default, and refuses to write a
conversion whose readings do not project **identically** to the originals —
status, page, percent, daysRead, and every obligation measurement.

---

## 3. The child's shelf

### Three doors, one shelf

| Door | The child has | It asks |
|---|---|---|
| **The printed code** | a slip the agenda printed | six digits |
| **A scanned barcode** | the book | who is reading it |
| **The panel door** | neither | who they are |

Only the first costs paper. The other two exist because "I am holding a book I
want to log" should not begin with fetching a printout.

**The code opens the shelf directly.** A reading code used to resolve to a
launch card whose entire content was one button reading "Open Reading" over a
"Go back" — asked of a child who had just spelled out, in six digits, the
sentence that button said. The backend marks such a card
`presentation.openImmediately` and the panel runs its single action instead of
rendering it, so the child goes keypad → shelf.

**A scan never takes a screen someone is using.** The panel knows whether it is
busy — resting on the keypad with nothing running, nothing typed and nothing in
flight, or not — and a scan that lands on a busy panel does not interrupt. It
offers instead: a corner card naming the book, with a way in and a way out. The
intent lives on the server for five minutes, so the offer is real rather than a
notice; taking it clears the panel and hands over to the same "who's reading
this?" question an idle scan asks, so that question has one home. Leaving a
graded run asks first, in the card itself — a locked panel draws no header, so
the confirm cannot live where the apple's does.

This replaced a dead end. The corner state used to be one sentence with no
button behind it, while the claim path refused outright whenever the panel was
busy; a child's only recovery was to finish what they were doing and scan the
book again.

**Except on the child's own shelf, where the scan is already theirs.** The
shelf's add step says "scan the barcode" (and a finished book says "scan its
barcode"), so while a child's shelf is open the panel knows exactly who is
reading. A scan that lands then is claimed for that child at once — no corner
card, no trip home, no second "who's reading?" — and the shelf reopens on that
book. On 2026-09-30 a learner did exactly what the add screen asked; the scan
became a corner card, "Open it" sent him home, and he had to pick himself again.
`SchoolApp` passes two things to `BookScanEntry`: `shelfLearnerId`, whose
shelf is OPEN, and `scopeLearnerId`, set only while that shelf is ASKING for a
barcode — its shelf view, the add flow's barcode step, a finished book's "scan
its barcode" (`onScanReadyChange(true)`). `useBookScanEntry` claims once per
scan when its lookup settles and the scope is set (logging `scan.scoped-claim`
with the `isbn13`), and only a failed claim is drawn. Mid-entry (cover, where,
page, when, an update, a save in flight) the scope drops; a scan that lands
then simply waits, and is claimed the moment the shelf is scan-ready again.
The pile stands aside for the whole time the shelf is open (`BookPile` is
handed `shelfLearnerId`), so it can never file that scan to someone else.

**Only a scan waiting when the shelf FIRST opened is left to the pile** — it is
most likely another child's stack. That is keyed on `shelfLearnerId` changing,
never on the scope: on 2026-11-05 a child scanned four books in seven seconds
and two of them vanished, because the scope went null → learner every time the
shelf left and re-entered its scan-ready view, and each return marked whatever
had arrived meanwhile as "already waiting". A skip by this guard logs
`scan.scoped-claim-skipped {reason: waiting-before-shelf-opened, isbn13}`
(debug). A claim that the server granted after the shelf stopped being
scan-ready is still delivered while that shelf is open: once claimed, the scan
is no longer pending anywhere, so dropping the answer lost the book outright.

**A claimed scan is handed to the open shelf, not delivered by remounting it.**
The shelf is mounted once per child (`key={learnerId}`); each claimed scan
reaches it as `initialBookEntry` carrying its `intentId`, and the fresh grant
that comes with it is read by later requests without reloading the shelf.
`useBookShelf` queues each scan once and opens the next one only where a scan
is an answer: the shelf itself, the barcode pad (empty, or holding only the
last scanned number after a Back from its cover), or a finished book (the
"scan its barcode" case). Anywhere else — a pad with hand-typed digits, the cover,
an update, a save in flight — the book waits (`scan.queued`, debug, with the
`isbn13`) and opens when that step finishes. Queuing a scan re-arms the 90s idle
close, like a tap. A fresh save receipt makes the shelf NOT scan-ready for
`RECEIPT_HOLD_MS` (4s, `receiptHeld`), so the child sees their save land and a
scan made then stays pending on the server — claimed when the hold lifts, or
left in the pile if the shelf closes first. (A claimed scan is no longer pending
or offered by the pile, so a scan claimed and then dropped by a close is lost;
the receipt window was the easy way to hit that.) A close or unmount with a
scan still queued logs `school.book-shelf.scan.dropped {isbn13, reason}` at warn. Until 2026-11-05
the shelf was keyed on the scan's `intentId`: every scan remounted it, showed
"Getting your shelf…" again, and threw away an Add the child had started 24ms
before. `scan.seeded` now carries the `isbn13`.

**The shelf says at once that a scan landed** (`ScanStatusChip`, in the
`ScreenHeader` `status` slot beside Done, so it moves nothing on the shelf). A
scan the open shelf is about to take — landed after it opened, while it asks
for a barcode or its claim is in flight — reads `Got it — looking it up` until
the claim lands (`useBookScanEntry` `shelfScan`, reported up through
`BookScanEntry` `onShelfScan`). Books still behind the one on screen read
`1 more book waiting` / `{n} more books waiting`: the pile's unfiled cards
scanned since the shelf opened (`BookPile` `onShelfCards`; the pile itself is
hidden while a shelf is open), minus the one being acknowledged and any already
handed to the shelf, plus claimed scans queued in `entryQueue` (`queuedScans`).
On the Portal the waiting scans are a queue the shelf drains **first in, first
out**: after each step (and a receipt's hold) the shelf claims the oldest one,
so four scans during one step open one by one and the chip counts down
`3 → 2 → 1 → 0`. Nothing is superseded by a later scan or by a claim there
(`PrepareBookScan` `pile: true`; see reading-shelf.md, "An open shelf wins").
`GET /school/book-scans/pending` carries the whole `queue` beside the head
`intent`, and the panel walks it past what it must not take — a scan already
waiting when the shelf opened, an unreadable barcode or failed lookup, a scoped
claim that already failed — so none of them holds up the books behind it.
A card with no live intent left (dismissed, expired — the server says so when
an intent expires — or evicted from the bounded store; the pile view carries
`intentId` and `superseded` per card) is listed under the chip by title or ISBN
with `scan it again to open it`. A rescan gives the card a live intent at once: the 10 s
burst window absorbs a repeat only while its twin card's intent is still live.
A scan the chip already showed as waiting — counted while the shelf was NOT
asking for a barcode (mid-step or inside a receipt's hold) — logs no
`scan.acknowledged` when the shelf later claims it. On a scan-ready shelf the
pile read can beat the pending read by a round trip; that card is the scan
about to be acknowledged, not a waiting one, and is still acknowledged. The
book opening on a hand-off is never counted as waiting. A receipt is not replaced by the queue during its hold; the count sits
beside it. Logs: `school.book-shelf.scan.acknowledged {screenId,
msSinceReceived}` once per scan on the first "Got it", and
`school.book-shelf.scan.visible {screenId, msSinceReceived, queued}` when the
book is on screen. Both measure the panel clock against the server's
`receivedAt`, so `msSinceReceived` includes any client/server clock skew.
`queued: true` marks a scan that WAITED before it opened — on the server while
the chip counted it (it landed mid-step), or in the shelf's own `entryQueue`
behind a step — so its `msSinceReceived` holds the whole step and receipt hold
(5 s and more), not the scan's latency. Those are exactly the scans that log no
`scan.acknowledged`. The latency query below leaves them out. (The Portal never
opens a shelf from a face scan, so no face-choosing time is in the figure.)

**Scan intake rules** (`PrepareBookScan.receive`, before a scan becomes a card):

- *Run-together codes are split.* A 26-digit code whose first and last 13 digits
  are both valid ISBN-13s is two scans: each half goes through intake on its
  own and `school.book-scan.split {screenId, codes}` is logged (info). Any other
  malformed code is still one `school.book-scan.rejected`.
- *Bursts are absorbed, but only while there is something to absorb into.* A
  reader that double-fires at a book is counted as one for 10 s per screen
  (`BURST_WINDOW_MS`, keyed on screen and ISBN); the repeat logs
  `school.book-scan.burst-duplicate {screenId, isbn13, msSinceFirst}` (debug)
  and coalesces into the live intent. The window applies only while the earlier
  scan's card still has a live intent. Once it is dismissed, expired or evicted
  (or, on a screen without a pile, superseded), a rescan is the child following the chip's "scan it again to open
  it" and makes a new intent at once.

**Timing queries** (log store; stats syntax is `| stats by (...)` /
`| stats <fn>() as name`, see CLAUDE.md "Reading Logs"):

Debug events — `school.book-scan.burst-duplicate`, `school.book-shelf.scan.queued`,
`school.book-shelf.scan.scoped-claim-skipped` — never reach the store while the
backend and panels log at info (the production default); raise the log level
to see them. The queries below use info events only.

```
# Scan to book on screen (p50 / p95, ms) — scans that waited mid-step excluded
_msg:"school.book-shelf.scan.visible" AND _time:7d AND NOT data.queued:true
  | stats quantile(0.5, "data.msSinceReceived") as p50, quantile(0.95, "data.msSinceReceived") as p95, count() as n

# Scan to "Got it" (the acknowledgement)
_msg:"school.book-shelf.scan.acknowledged" AND _time:7d
  | stats quantile(0.5, "data.msSinceReceived") as p50, quantile(0.95, "data.msSinceReceived") as p95

# Cover lookup time, by winning source
_msg:"books.cover.found" AND _time:7d
  | stats by ("data.source") quantile(0.5, "data.elapsedMs") as p50, quantile(0.95, "data.elapsedMs") as p95, count() as n

# Split scans
_msg:"school.book-scan.split" AND _time:7d
  | stats count() as n

# Absorbed repeats (a double-fire or a repeat scan of a book already in the
# session; burst-duplicate itself is debug and not in the store)
_msg:"school.book-pile.card-added" AND data.duplicate:true AND _time:7d
  | stats count() as n
```

**The panel door is the mirror of a scan.** A reading icon beside the day board
asks who is reading, takes one tap on a face, and opens that child's shelf at
the ISBN pad. It is a door beside the board rather than a row on it: the board
is deliberately non-interactive, and it draws nothing at all on a settled-empty
day — which is exactly when a child most needs the way in.

That door skips everything the printed code proves: possession of paper, a cap
of twelve uses, a wrong-guess throttle, and the "is this you?" re-ask. What
pays for it is the clock. A shelf opened by tapping a face gets a grant good
for **twenty minutes**, not the printed card's eight hours — long enough to
type a number and save a page, short enough that a grant left behind on a
hallway screen is worth nothing by the time anyone finds it. The other bound is
the roster: the server, not the client, decides that the learner named is one
of today's.

The coin bank has a door of the same kind (the coin cell on the board,
`BankDoor`, `OpenBankAtPanel`): the same roster and panel checks, but no grant.
The bank read is unauthenticated in slice 1, so that door is the roster check
plus the face tap and nothing more. See the bank screen in the School README.

The door stands wherever the School panel does, the browser mount included —
the same place the printed-code keypad already opens a shelf. It briefly also
required the request to name the configured panel, which was theatre: the
client names its own screen, so that check turned nobody away except the app's
own browser mount.

The rule is narrow on purpose: exactly one action, and that action a `program`.
A printing card also carries one button, and auto-running it would fire a
thermal printer at a child who typed their code to see what was next. And it is
never set alongside `confirmIdentity`, but since 2026-11-19 a card whose only
action is the shelf (or Gratitude, or the Debrief) never carries
`confirmIdentity`: a re-entered code opens directly and the shelf's header
chip names the child. Other programs still ask.

`useBookShelf.js` owns the whole state machine; the components paint. Its four
rules, each earned:

1. **A late response may not reopen a closed card.** The panel is shared, and
   `Done` and the 90-second idle close both fire with requests in flight.
   Every `await` is followed by a generation check, or the next child sees the
   previous child's books.
2. **The number is judged before the network, behind a length gate.** A
   malformed ISBN never costs a round trip. Ten digits are the trap — the first
   ten of a thirteen-digit number pass the ISBN-10 checksum one time in eleven.
3. **Every write is idempotent.** The client mints the key before the write, so
   a double tap or a retry appends once.
4. **A failed write loses nothing.** The digits stay, the fault is named in the
   server's own words, and the next tap retries with the same key.

**The pad has no lookup button.** A finished number is its own instruction, so
the pad acts on it — and the two lengths are not the same claim:

- **Thirteen digits** are a number a child read off a book. The checksum
  settles it and nothing is left to confirm, so a short settle and it goes.
- **Ten digits** are a guess, for the reason above. The pad asks the catalog
  *at once* — hiding the round trip under the typing — but acts on the answer
  only after a second of quiet, and only on a real catalog hit. An eleventh
  digit cancels it.

**A catalog hit is the confirmation, at ten digits.** Thirteen digits carry a
`not-found` through to the honest-placeholder confirmation, because thirteen
digits name a book whether or not the catalog knows it. Ten cannot: a number
that only passes the checksum is as likely the front of someone's thirteen, and
that names nothing. So a miss at ten moves nobody and — just as deliberately —
accuses nobody, since the child may still be typing. It offers **Use this
number** instead, the one button this pad ever shows, and the only way an older
book the catalog lacks still gets logged.

**Two field-driven corrections, 2026-09-06.** A `Clear number` button sat above
the `3` and fired on pointerdown; a child wiped a half-typed ISBN four times in
88 seconds. Clearing now lives behind a 600ms hold on backspace. And the three
"where are you with it" doors were stacked text bars a pre-reader could not
tell apart; they are square tiles with icons.

### Scan-only mode (`books.manualEntry: false`)

`school.yml` → `books.manualEntry: false` closes the typed door. It is **on in
this household since 2026-09-29**; an absent key keeps the pad.

Why: the pad accepts any number that checksums, and `9780123456786` — the
digits 0–9 in order after `978` — happens to. In the week to 2026-09-29, 29 of
the 39 readings children opened were that one number (one child: 25, sixteen
in a single day), finished and re-finished for credit, against 118 rejected
keypad mashes (`not-an-identifier`) and 108 pad clears. Not one book scan was
logged in the same week. A scan needs the book in hand; a memorised number does not.

What it changes:

- **The panel draws no pad.** The Add tile reads "Scan the barcode" and the add
  view is a barcode mark and one sentence. The book arrives through the scan
  offer (above) and lands on the cover step already named.
- **The server refuses a typed book.** `POST /school/books/:learnerId/shelf` asks
  `BookEntryPolicy` first; without a pass it answers 403 "Scan the barcode on
  your book to add it." and logs `school.book-log.manual-entry-refused`. A pass
  is left by `PrepareBookScan#claim` for **that learner and that ISBN, for 30
  minutes**, in memory — a restart costs a rescan, nothing more.
- **"Read again" needs the scan too.** A re-read is a new reading, so a finished
  book tapped on the shelf says "Reading it again? Scan its barcode." A scan of
  a finished book opens it WITH the button, because that scan left the pass.
- **Untouched:** progress on readings already on the shelf, the panel door and
  the printed code (they still open the shelf), and the teacher console's "open
  a book for a child", which is a different route.

The shelf read carries `entry: {manual}` so the panel and the server read the
same flag. The flag is read per request from the in-memory config, so flipping
it needs a config reload or restart, not a rebuild.

**Waking the Portal for a scan.** Every scan asks the Portal to wake
(`wakeScreenForBroadcast`: power on, then Fully Kiosk to the foreground).
`PrepareBookScan` runs one wake per screen at a time: scans that arrive while a
wake is in flight share it. After a failed wake, scans for that screen within
10 seconds do not wake again; the panel tells the child "The screen is waking
up — wait a moment, then scan again." (distinct from the "could not wake"
message the failed scan itself shows) and the scan logs `school.book-scan.wake-skipped {screenId, reason: cooldown}`.
The failure itself is logged once per wake as `school.book-scan.wake-failed`
with `step` (`screenOn`/`toForeground` from the kiosk adapter, or `power`,
`foreground`, `wake-threw`), `power` and `foreground` (each `{ok, step?,
error?}`), and `error`, credential-shaped text redacted. Before 2026-10-19 the
line carried only `screenId`, and on 10/18 seven scans in about five seconds
fired seven wakes that all failed with no recorded cause.

### What the shelf looks like

**One grid, and the cover is the card.** Everything the child has read is a
single wrapping shelf that scrolls: the Add tile in the top-left corner, then
the books being read now, then every finished day back to the beginning,
newest first. There used to be a "Today" row and a "Finished and set aside"
row with their own headings and their own scrolling, and seeing yesterday
meant crossing a seam.

A card is its cover and nothing else. The title, the author and the progress
number moved to the panel a tap opens — on a shelf of picture books, three
lines of words under every cover made a grid mostly made of text. The title
survives as the card's accessible name and its tooltip, so nothing is lost to
a screen reader or a mouse. Progress rides ON the art as a bar across the foot
of the cover, and a finished book wears a green check in the corner while a
set-aside one wears a bookmark.

**A book with no cover art gets a drawn one**, not a blank: the title set
large over a colour derived from the title itself, so the same book is the
same colour on every shelf and two coverless books beside each other are told
apart at a glance. A blank placeholder was the one book a child could not
find.

**Days are read as colour, not as headings.** Each day takes the next colour
from a cycling palette and that colour runs as a RAIL along the top of the
whole day — one unbroken bar the width of the day's books, breaking only where
the day wraps onto the next row. Each day opens with a SPINE: a slim partition
in the day's colour carrying the day-of-month, the month below it when the
month is not the current one, and the weekday running down it.

Two rules the layout keeps:

- **A spine is never the last thing on a row.** A partition in the final cell
  announced a day whose books were all on the row below — it labelled the
  wrong shelf. The spine and the day's first book wrap as one unbreakable
  pair; everything after that first book wraps freely.
- **The month is its own line, never appended to the number.** As one string,
  "19 Aug" wrapped inside the spine while a bare "8" did not, so the numeral
  sat at a different height on those days and the spines stopped lining up.

**Tapping a book opens it.** A book in progress opens the update panel — its
page number, "I finished it", or set it aside. A finished book opens its
details and the offer to read it again. That is the only place the numbers
live now that the cards carry none.

---

### Correcting a book's details (`source: manual`)

Book metadata (title, author, page count, description) lives in the household
book cache, `<household>/books/{isbn13}.yml`, filled from Google Books and
OpenLibrary and refreshed in the background every 30 days. Some books carry a
**placeholder ISBN** — `978-0-12-345678-6` is the common one — which a provider
answers with an unrelated title (2026-09-23: *Arthur and the Elephant* showed as
a Portuguese psychology textbook).

To correct one, edit that file: set `sources: [manual]`, write the right fields,
and set anything unknown to `null` (including `coverUrl` when the provider's
link is someone else's cover — the cover route's provider ladder still finds the
real art). A `manual` record is the **whole** record: `mergeBookRecords` returns
it untouched and ignores every provider, so neither a lookup nor the 30-day
refresh can refill a deliberate blank or undo the correction.

## 4. The printed card

The card is no longer the only way in (see §3), but it is still the one that
travels: it names a book, it can be read at the kitchen table, and it works
when nobody is standing at the panel.

The agenda prints a reading card for **every** learner, enrolled or not — an
enrollment carries an obligation, not access. It is a full lesson card
(`presentation: 'lesson'`), because from a schoolwork point of view the reading
log is another course.

- **It headlines the book nearest the end** — highest percent, falling back to
  most recently touched, because percent is null for minutes-mode, check-mode,
  and any book with no page count. Ties break on id so a reprint names the same
  book as the sheet on the fridge.
- **One card, never two.** On a day the obligation is unmet the shelf is
  already the section card; the standalone card stands down.
- **The taxonomy needs four non-empty strings** — a short one fails
  `validateDocument` for the whole agenda, and the ESC/POS renderer prints
  `Course · / Unit · / Lesson ·` from it, which is the only text an operator
  ever reads about the card.
- **The code is capped at 12 uses**, not shortened in time. A slip left on the
  counter was worth unlimited opens (one code was typed thirteen times in five
  hours), but a log is genuinely repeatable. The two expiry clocks are
  deliberate and documented in `tokens.mjs`: **do not align them.**

---

## 5. The grown-up's workspace

`/school/teacher/students/:learnerId/reading` — observe, correct, account for.
Full verb table in
`ops:docs/superpowers/specs/2026-09-06-teacher-reading-admin-design.md` §3.

**Every write appends a revision** — who, when, what changed, why, and whether
the child was told. Nothing is edited without a trace.

**Five verbs tell the child, and the test is whether their own record got
smaller:** a deleted entry, an un-finish, a re-date out of the counted window, a
move to a sibling, a deleted reading. Each requires a reason, delivered through
`RecordTeacherNote` to the panel's Feedback list and the agenda's "Notes for
you". Correcting an ISBN says nothing — a feed of "a grown-up fixed the page
count" teaches a child to ignore the feed the sentence that matters arrives in.

**Every verb passes the same teacher gate** — a grown-up listed in
`teachers:`, named by `by` (or `actorId`) on the request. Each names its own
action for the log (`books.reading.reassign`, `books.reading.delete`, …), and
an undo is asserted under the action of the verb it undoes.

**Undo is a verb, not a stack pointer.** It applies the inverse and appends a
new revision, so history grows and never rewinds; undoing an undo needs no
second mechanism. Three things refuse rather than lie: a move the receiving
child has since logged against, an already-undone revision, and adding a book —
whose inverse is destroying the record, which is `DeleteReading` and should be
asked for by its own name.

**The console decides nothing the server already decides.** `GET /:readingId`
serves the counted window an obligation is measured over — as
`{state: 'window' | 'none' | 'unknown', per, from, to}`, so "this child owes no
reading" is distinguishable from "the obligation could not be read" — and it
serves, on each revision, whether it can be undone and the refusal's own
sentence. Both come from the functions the write path itself uses
(`obligationWindow`, `readingEdits.mjs#undoRefusal`). The console had copies of
each; a copy of "does this shrink the child's record?" is a copy free to drift,
and the window copy went SILENT — stopping asking for a reason entirely — the
moment a shelf read carried no obligation.

**A grown-up can open a book for a child**, and it is a SHELF verb rather than
one of the detail's bands — it makes a reading that does not exist yet, so it
carries no `baseRevisionCount` and no reason, and the child is told nothing: a
book appearing on their shelf is their record getting bigger. It asks exactly
what the child's own add flow asks — the number off the back, and where they
are with it (starting, partway with a page, finished on a day — the household's
study day when none is sent) — and answers it in ONE call, so a book cannot
land on the shelf with half the answer applied. The form looks the number up as
soon as it is a book number (a ten-digit one once the grown-up stops typing),
defaults its tracking mode from the server, offers partway in page mode only,
and warns, never blocks, when that child already logged the book today or has
it open. Its request body comes from the same `logBookPlan.js#newReadingBody`
the "Log a book" sheet uses for a new reading, so the two cannot drift.
Three things differ from the child's door, all deliberately: the day is stamped
`source: teacher`, the book's length is resolved server-side rather than typed,
and the child's backdate floor does not apply, because repairing a record from
months ago is what this surface is for. The empty shelf offers it, since that is
when the first book gets added.

**Log a book: one book, several children, today.** The console's global
navigation (rail and phone bar) opens a sheet over whatever page is showing. It
scans the barcode first, with the rear camera through the shared
`frontend/src/lib/camera/useBarcodeScanner.js`; a typed number is always
offered, and is the only path when the camera is denied. It shows the book (an
ISBN-only card when the lookup misses: a lookup never blocks a log), then every
enrolled learner's face, nobody preselected.

`GET /school/teacher/books/:isbn/readers` (`GetBookReaders`, teacher-gated,
read-only, `?by=` the picked teacher) is the server's view of each learner
against that ISBN, read after the lookup so the book's length is in the cache.
With nobody picked the server refuses it, and the sheet says "Choose who is
logging to see this book’s readers." with a **Choose teacher** button; a picked
teacher who is refused reads "*Name* can’t log books here.":

- `today`: opened, finished or logged on the study day. The face says "Logged
  today"; choosing it is warned, never blocked.
- `openReading`, `{id, progressMode, pageCount, revisionCount}`: the face says
  "Reading now", and a check-in or finish goes ON that reading, never into a
  second one. A set-aside reading is not open; the sheet starts a new one beside
  it.
- `finishedTodayIds`: lets a retry recognise a finish that landed but whose
  answer was lost.
- `suggestedMode`, from `bookShelf.mjs#defaultProgressMode`: page from 64 pages,
  otherwise check, including an unknown length.
- `unreadable`: that child's shelf could not be read, and their face is
  disabled.

What happened is one of **Finished today** (the default), **Started today**, or
**Partway, page N** (page mode only), with a tracking toggle defaulted from
`suggestedMode` that applies to new readings only. Saving is one existing
per-child verb per child, never a bulk endpoint, all inside one teacher write:
`POST …/reading` for a new reading (a finish sends no day and lands on the
study day), or `POST …/:readingId/entries` then `PATCH …/:readingId` for an
open one. Each child gets a ✓ or ✗ and a Retry that resends only them:

- Every child has its own idempotency key. A new choice after a clear refusal
  mints a new one; after an unknown outcome (no answer, a timeout, a 5xx) the
  child is held to the first request and key, because it may have landed.
- **An entry key replays, it does not repeat.** The same key with the same day
  and amount appends no second revision and serves the revision count as it
  stood right after the original write, so the finish that follows carries the
  right base. The same key with different details is refused,
  `409 IDEMPOTENCY_KEY_REUSED`.
- A retry of an open reading re-reads the readers first. A finish that already
  landed shows ✓ and sends nothing; a reading that changed underneath is said
  on that face and nothing is sent.

What the existing verbs cannot record without inventing a number ("started" on
an open page-mode reading, anything but a finish on a minutes-mode one) is
refused on that face by name.

**An unreadable shelf shows a named error and no edit controls.** A damaged
year of a child's evidence presented as "no books yet" invites a grown-up to
start fixing a file that was merely unreadable.

---

## 6. Obligations

An enrollment may carry one, and `obligation: null` is a complete, valid
enrollment — the shelf works with none. The grammar is four metrics × a
quantity × a window × an optional scope: `20 pages a day`, `2 books a week`,
`check in daily`, `read this series`. Which days count belongs to
`validateSchedule`, not here.

`doneToday` means **nothing owed today**, not "finished with books" — the shelf
never closes, and the reading code has no per-day cap for the same reason.

---

## 7. Not the same as story time

| | Reading log | Story time |
|---|---|---|
| Surface | school wall panel | living-room TV + NFC reader |
| Identity | access code → signed grant | personal NFC card → session |
| What is read | a physical book, self-reported | screen-resident media |
| Evidence | `school/records/books/{learner}.yml`, per learner | reading log, sharded by study day |
| Unit | a reading, spanning days | one read = one day's count |
| Launcher | `BookLogProgramLauncher` | `StoryTimeProgramLauncher` |

Nothing on this page moves when story time changes. The living-room launch
card's 2026-09-11 rebuild — today leading the shelf, an empty slot per story
owed, the idle window drawn on the live slot, the reopen grace after an idle
teardown — is entirely
[`reading-sessions.md`](reading-sessions.md#the-launch-card--the-shelf-and-the-slot-the-next-book-goes-into).
The wall panel's own empty-slot affordance is a different element with a
different job, and it is [`reading-shelf.md`](reading-shelf.md).

---

## Where each piece lives

| Piece | Path |
|---|---|
| Domain: projection, obligation, selection, default mode | `__app_modules/learning/school/server/domain/bookShelf.mjs`, `bookLog.mjs` |
| Store (v1 read, v2 write) | `__app_modules/learning/school/server/adapters/persistence/YamlBookLogStore.mjs` |
| Child use cases | `__app_modules/learning/school/server/application/usecases/{GetBookShelf,OpenBookShelfItem,RecordBookProgress}.mjs` |
| Teacher use cases | `__app_modules/learning/school/server/application/usecases/teacher/` |
| Readers of one book | `__app_modules/learning/school/server/application/usecases/teacher/GetBookReaders.mjs` |
| Agenda card | `__app_modules/learning/school/server/domain/documents/receipts.mjs`, `application/usecases/BuildAgenda.mjs` |
| Book resolution | `__capabilities/book-catalog/server/application/ResolveBook.mjs`, `server/adapters/` |
| Child panel | `__app_modules/learning/school/browser/books/` |
| Teacher workspace | `__app_modules/learning/school/browser/teacher/panels/ReadingShelfPanel.jsx` |
| Quick log | `__app_modules/learning/school/browser/teacher/panels/LogBookSheet.jsx`, `logBookPlan.js`; `__app_modules/learning/school/browser/teacher/useBookFacts.js` |
| Barcode camera | `frontend/src/lib/camera/useBarcodeScanner.js` |
| HTTP | `__capabilities/book-catalog/server/api/books.mjs`; `__app_modules/learning/school/server/api/{schoolBooks,school.teacherReading}.mjs` |
| Scan-only gate | `__app_modules/learning/school/server/application/BookEntryPolicy.mjs`, pass in `application/usecases/PrepareBookScan.mjs` |
| CLI | `tools/cli/school/booklog.cli.mjs` (entry), `__app_modules/learning/school/cli/booklog.cli.mjs` |

## Related

- [`reading-sessions.md`](reading-sessions.md) — the living-room story-time machine
- [`teacher.md`](teacher.md) — authority tiers, the console's state space, invariants
- [`enrollment.md`](enrollment.md) — how a program enrollment is materialized

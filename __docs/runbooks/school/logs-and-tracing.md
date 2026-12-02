# School — logs and tracing

How to find School's logs, what correlates a learner's story across events,
and what a **healthy** run of each pipeline looks like in the log store —
so a broken one is a diff, not a guess.

## 1. The one gotcha that wastes the most time

**`context.app:school` returns zero rows.** School's code paths tag
`context.app:api`, and split by subsystem in **`context.module`**:
`school-lifecycle`, `school-materials`, `school-api`, `school-print-scan`,
`school-generated-banks`. Every event name is still `school.*` (plus a few
adjacent ones: `laser-printer.*`, `piano.school-access.*`).

Two queries that actually work, against the household's log store
(see the root `CLAUDE.md` "Reading Logs" section for the base URL and the
`| stats by (...)` / quoted-dotted-field LogsQL syntax traps):

```bash
# By module (recommended — module names token-match "school-")
curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=context.module:school AND _time:24h' -d 'limit=200'

# By message prefix (catches everything regardless of module tagging)
curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=_msg:school AND _time:24h' -d 'limit=200'

# What's actually firing, ranked (do this first on any unfamiliar day)
curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=_msg:school AND _time:24h | stats by ("_msg") count() as n | sort by (n desc)'
```

## 2. Retention: the log store is not the only place School's history lives

The indexed log store keeps **7 days**. Two things extend the horizon:

- **`media/logs/school/YYYY-MM-DD.jsonl`** — a dated, file-backed transport
  added specifically for School (the lifecycle telemetry audit's Gap D fix,
  `createSchoolLedgerTransport`), pruned at 400 days. This is the place to
  look for anything older than a week, or to grep locally on the host without
  round-tripping through the log store's query API. It degrades to a no-op
  with a one-line warning if the media volume is unwritable at boot — it will
  never take the subsystem down to observe it.
- **Per-learner evidence never expires**: `data/users/{id}/apps/school/attempts/{date}.yml`
  (append-only) and the print-document allocation/worksheet-instance records
  under `data/content/school/print-documents/` and
  `data/household/school/records/` are the durable record regardless of what
  the log store retained. If the logs are gone, the evidence usually is not.

**Timestamp convention footnote.** Backend event timestamps were local
wall-clock with the `Z` suffix stripped until 2026-08-22, which VictoriaLogs
parsed as UTC — every backend event before that fix is filed **7 hours early**.
A narrow `_time` window over old logs can read as "nothing happened" when the
real events are just outside it. Widen the window before concluding a gap is
real. (One incident investigation independently re-verified this on
2026-08-25 and found the store's `_time` field itself was already genuine
UTC by then — if you're ever unsure which convention a given day's data uses,
compare the newest row's `_time` against `date -u`.)

## 3. Correlation keys

**Use `learnerId`.** It was inconsistent before the telemetry audit (some
events carried `userId` for the same concept, 15-odd events carried a bare
`{error}` with no subject at all); the audit's fix standardized the field
(18 → 30 events carrying it) but **older or unaudited call sites may still
differ**. If a query by `learnerId` comes up short, retry with `userId`
before concluding the event never fired.

Other keys worth joining on: `sessionId` (work-session lifecycle),
`testId`/`cardId` (a physical answer sheet), `uid` (an NFC tag). A `learnerId`
plus a rough time window is usually enough to reconstruct one child's morning.

## 4. Sequence traces — what healthy looks like

### 4a. Self-service card tap or panel code → agenda/worksheet on the laser printer

```
omr.ingest.nfc  (or barcode-relay ingest)     — the physical tap/scan lands
  → ResolveScanAction / ResolvePersonalCard.execute
school.card.agenda-printed { created: N }     — success, N sheets queued
  or
school.card.agenda-suppressed                 — cooldown active, no new print
  or
school.print.denied / school.print.approval-required   — quota policy (laser worksheets)
laser-printer.job-sent → (no further event = printed)
```

**What a broken run looks like:** `school.card.agenda-printed { created: 0, offers: 0 }`
means the learner has no plan file at all (an onboarding gap, not a printer
fault — see `known-issues.md`). Multiple `agenda-printed`/`token minted`
events for the same `learnerId`+subject within milliseconds of each other is
the 2026-08-25 bouncing-reader signature (§5). A `school.print.printable-excluded`
warn means the picker silently hid an item — check the paper surface
profile's declared `capabilities:` against the bank's item types.

### Keypad program launch: prepared versus opened

A successful `/act` response with `outcome: mount` prepares a local launch.
`school.selfservice.program.mount-prepared` records that preparation, with
`mountProtocol`, authenticated device/session identity and an offset-aware time.
Both preparation and confirmation also inherit `context.buildIdentity` from the
existing build metadata source: `baked-build-metadata`, `development-checkout`,
or `unavailable`. Available metadata carries a SHA-256 fingerprint and a valid
40-character commit declaration when present, explicitly marked
`declared-unverified`. Metadata input is bounded to 8 KiB; raw file contents and
paths are never logged. `mountProtocol: 1` identifies the payload protocol.
Matching declared metadata to the actual deployed artifact remains a release gate.
`school.selfservice.program.mount-confirmed` is emitted only after a signed
browser ACK commits the reserved code use. The browser waits for the matching
local runner shell to commit in React; a queued navigation, suspended target,
throwing render or overridden launch is insufficient. Follow the frontend
outcome too: `school.selfservice.mount.refused` means SchoolApp declined the
target. A committed shell can still show an API authorization error; this ACK
never awards program completion or learning credit. Historical
`school.selfservice.program.mounted` events described preparation only.

The additive protocol uses `mountProtocol: 1`, an opaque `mountReceipt`, and
`mountExpiresAt` on local `/act` responses. A reservation holds capacity for
120,000 ms. Only `mounted: true` commits a use; false releases it. Pending
reservations expire without a cleanup write from `/resolve`. Reservation,
settlement, revocation and ordinary use writes share the token registry queue
and durable atomic file replacement. One household backend owns that registry.
Duplicate successful ACKs replay their result, including after restart and at
the cap. Revocation, token expiry, learner and reservation identity are checked
again at settlement. Receipts are household-, action-, learner- and
kiosk-bound; legacy panels use a purpose-separated server-issued HttpOnly
SameSite=Strict session cookie. A body/query device label or proxy IP grants
no settlement authority. Never log receipts, access codes or program grants.

The browser retains at most eight pending opaque receipts in session storage,
retries transport failures every three seconds until expiry, and settles after
awaiting the launch promise even if navigation unmounts the keypad. Each ACK
attempt is bounded to five seconds (or the remaining receipt lifetime), aborts
its fetch on timeout, and allows later receipts to progress; late responses
cannot mutate the queue. In-process expiry uses a monotonic deadline derived
once when accepting the receipt. Epoch expiry is retained only for reloads;
wall-clock corrections cannot shorten or extend active retries. Cancellation
and the 120-second launch deadline resolve independently of a hung bank/deck
fetch, whose eventual stale result cannot mount. Reload
replays a known mount result; an interrupted result that never reached the
commit boundary is released conservatively. Lost ACK responses replay safely.

**Staged rollout:** deploy browser support and the additive endpoint first,
leaving the boot-cached household School configuration disabled:

```yaml
selfService:
  mountAcknowledgements: false
```

After reviewing the browser/API identity and commit evidence on the selected
kiosk, change only `mountAcknowledgements` to `true` in the existing
`selfService` mapping and restart the single household backend through the
approved deployment workflow. Preserve the other mapping keys. Signing uses
the existing household authentication material; missing material refuses local
preparation, without generating an ephemeral authority. Old browser bundles
receive a refresh/retry sentence before reservation or grant issuance.

**Rollback:** disable that flag while retaining this version's settlement
endpoint, receipt verifier and durable token fields. Existing reservations
remain visible to `/resolve`; their ACKs can settle until expiry. Committed
uses remain spent. Do not restore older token snapshots or remove the ACK
handler while receipts are live. A code rollback must retain these settlement
compatibility changes. Unit/browser evidence does not establish physical kiosk
recovery or enforcement; native/device validation and production activation
remain separate rollout gates.

For Gratitude, the keypad must forward `gratitudeGrant`, `learnerId` and
`today` from the launcher effect. A missing grant is refused by SchoolApp;
a wrong-purpose grant is rejected by the Gratitude API before opening or
writing work. Use the learner and time window to correlate these events;
never log the grant or code. `school.gratitude.ui.mounted` confirms the
runner rendered; successful authorized activity loading is a further check.
Neither a prepared launch nor a mounted component proves completion or
credit. Existing server code-use accounting is unchanged by grant forwarding.

### 4b. OMR sheet scan → grade → thermal receipt → HA sound cue

```
omr.ingest.nfc / quiz.decode.sheet            — the physical sheet feeds through
  → ResolveCardScan.execute
school.print.scan-resolved                    — a live/satisfied allocation record matched
  or one of: scan-unresolved / scan-unknown-card / scan-dead-card / scan-no-allocation
             (each names *why* nothing graded — see hardware-troubleshooting.md)
school.print.scan-awaiting-review             — machine can't honestly grade everything; parked
  or
[grading completes] → session outcome recorded
school.grading_hook.fired { script, result }  — the repo told Home Assistant
  or .skipped (not_configured|backoff) / .failed / .circuit_open
[thermal receipt printed — see hardware-troubleshooting.md for its own event set]
```

**What a broken run looks like:** a `quiz.decode.sheet` event with **no
successor event of any kind** for that `testId`/`learnerId` is the exact
2026-08-26 "silent scan" signature — the fix (F-1–F-4, shipped) hoisted the
diagnostic and guaranteed every terminal outcome broadcasts, but if you are
reading pre-fix logs, absence of a successor event IS the finding, not a gap
in your query. `school.print.scan-live-record-unmarked` / the newer
`scan-rows-unmarked` means the card's *new* rows are blank — almost always a
reused/cumulative card whose owner hasn't bubbled today's worksheet yet, not
a hardware fault. A `thermalPrinter.timeout` followed, seconds later, by a
`job.complete` for a job whose implied start matches an *already-refused* job
is a zombie print (2026-08-25 RC-4) — blank paper was cut even though the
caller was told "refused."

### 4c. Living-room reading session

```
session-open      — card resolved and a STARTING reservation was created
session-opened    — bounded wake returned and PROMPT was activated
delivery-acknowledged — mounted screen applied the live event or snapshot
book-selected     — a book tag confirmed the countdown
POST /playing     — the backend learns the story actually started
POST /read        — the story finished; RecordStoryRead writes evidence
session-close     — teardown (ceremony done, or idle timeout)
```

Cold-wake diagnosis is an ACK trace, not a stopwatch verdict. Query both the
School delivery events and Fully Kiosk preparation events:

```bash
curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=(_msg:school.reading.delivery* OR _msg:school.reading.session-open*) AND _time:2h' -d 'limit=100'

curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=_msg:fullykiosk.prepareForContent* AND _time:2h' -d 'limit=100'
```

Healthy cold resume may have a large `wakeMs`; it must still end in
`delivery-acknowledged`. A `foregroundUnverifiable` plus
`fullykiosk.sendCommand.error {cmd:getDeviceInfo, code:ECONNABORTED}` explains
wake latency, but does not explain a lost intent. Replays without an ACK prove
the page never applied the session; `delivery-unacknowledged` is terminal and
must correspond to one adult alert.

Every state and every failure path for this loop is enumerated exhaustively
in [`reading-sessions.md`](../../reference/school/reading-sessions.md) §7–9 —
that document, not this one, is authoritative for what each event means.
Teardown after a completed ceremony still rides the ~2-minute idle timeout
rather than firing immediately.

## 5. Reading the OMR relay's own health signals

The reader announces its health on every reconnect, riding the bus message
itself (not just its HTTP status) because a faulting reader's HTTP server is
usually the first thing to go quiet:

| On `omr.reader_liveness.reconnect_burst` | Verdict |
|---|---|
| `lastReset: "BROWNOUT"` | Confirmed power fault — check supply, cable, connector, in that order |
| `bootCount` climbing across bursts | The board is genuinely rebooting |
| `bootCount` steady through the burst | **Network** fault, not power — stop swapping hardware |
| `lastReset: "PANIC"` | Firmware crash — pull `/events` off the reader for what preceded it |
| `lastReset: "POWERON"` | Ordinary after a manual power-cycle; suspicious if nobody was there |
| both `null` | Reader firmware predates 2026-08-25 — reflash before guessing further |

Threshold is 3 reconnects inside 600s (calibrated against the 2026-08-25
incident's own reconnect spans). This is **detection only** — it tells you to
go look at the reader, it repairs nothing.

The bouncing-tap signature from the same incident: **5 `omr.ingest.nfc`
events for one UID inside ~103ms** is one physical tap producing five
electrical reads, not five taps — the relay's dedup guards the persisted
day-log but (pre-fix) not the broadcast every consumer (including print)
subscribed to. If you see a tight cluster of identical-UID events, treat it
as one tap.

## 6. Event catalog by pipeline stage

Full file:line detail lives in the code; this is the lookup table for "I saw
this event, what does it mean."

### Printing — laser (worksheets/agendas)

| Event | Level | Meaning |
|---|---|---|
| `school.print.denied` | warn | Over `maxPagesPerJob` or nothing to print — refused outright |
| `school.print.printable-excluded` | warn | A bank's item types need a paper capability the surface profile doesn't declare — silently hidden from the picker |
| `laser-printer.duplex-requested-not-applied` | warn | Duplex asked for on a direct-PDF job; this printer's sidedness comes from its own `sides-default`, not the job |
| `laser-printer.validate-job-rejected` | warn | IPP Validate-Job probe refused; adapter is trimming attributes one at a time |
| `PRINT_VALIDATE_FAILED` / `PRINT_SEND_FAILED` / `PRINT_FORMAT_UNSUPPORTED` | thrown | See `hardware-troubleshooting.md` — no bytes reached the printer |

### Printing — thermal (agendas, result receipts)

| Event | Level | Meaning |
|---|---|---|
| `thermalPrinter.preflight.refused` | warn | Pre-flight status check found a fault before sending — job aborted, correctly reported as not-dispatched. `faults: ['link_slow']` (with `firstReplyMs`) means the printer answered, but only after the normal window: its link is degraded — ping it against the other printer. `reason: 'silent-after-answering'` means a printer that has answered since the backend started gave the pre-flight no reply at all; same cause. A route with `fallback:` then prints on the next printer (`thermalPrinter.route.failover`). Physical fix, not code |
| `thermalPrinter.timeout` | error | Connect timeout; socket destroyed so it can't wedge the printer's one connection slot |
| `thermalPrinter.open.after-abort` | warn | Connect succeeded *after* the timeout already fired — printer is slow, not unreachable; consider raising the timeout |
| `thermalPrinter.postjob.fault` / `.unverified` / `.ok` | error/warn/info | Three-tier post-send verification; only `fault` is recorded as NOT printed — `unverified` is treated as printed (bias toward never telling a child their work is lost when it may have succeeded) |
| `thermalPrinter.resync.prepended` | warn | Previous job didn't flush cleanly; a NUL-byte pad was sent to resync — recurring instances mean a flaky link |
| `school.lifecycle.no-receipt-printer` | warn | `lifecycle.receiptPrinter` names an unconfigured location — console still runs, every receipt reports itself unprinted |

### OMR scan → School record (the "never silent" backstop)

| Event | Level | Meaning |
|---|---|---|
| `school.print.scan-resolved` | info | Healthy — a live/satisfied allocation matched |
| `school.print.scan-unresolved` | warn | Card ID unreadable, or ambiguous among candidates |
| `school.print.scan-bleed-resolved` | info | A multi-mark single-answer row was settled by the rows beside it (`resolvedLetter`, `neighbours`) |
| `school.print.scan-ambiguous-scored` | info | `scan.ambiguousFallback: incorrect` scored a still-ambiguous row incorrect (no review entry, no slip) |
| `school.print.scan-unknown-card` | warn | Real answers, but the store has never seen this card ID — usually a mis-bubbled ID; near-miss suggestions included |
| `school.print.scan-dead-card` | warn | Every record on the card is retired, yet marks arrived — a retired sheet was fed |
| `school.print.scan-no-allocation` | debug→warn* | Card is ours but nothing matches. *Promoted to `warn` when the card DOES carry a live record — that case is never routine |
| `school.print.scan-live-record-unmarked` / `scan-rows-unmarked` | warn | The wrong-rows signature — live rows blank while other rows on the card have marks (cumulative-card gotcha) |
| `school.print.scan-rescored` | warn | A settled record graded again — re-fed or borrowed card |
| `school.print.scan-awaiting-review` | info | Machine can't honestly grade everything; parked for a person, names `reasons`/`items` |
| `school.scan.identity-shadow-match` | warn | Shadow policy would hold; inspect active card IDs and candidates before enforcement |
| `school.scan.identity-held` / `school.print.scan-answer-sheet-held` | warn | Preflight stopped the scan before grading because answer-sheet identity needs an adult |
| `school.scan.identity-duplicate` | info | Canonically identical re-feed; no second grade or review action |
| `school.scan.identity-confirm` / `identity-reassign` / `identity-redo` | info | Teacher resolution with reviewer and review latency |
| `school.answer-sheet.rollover` | info | A constrained successor identity and whole-worksheet reservation were minted; includes predecessor occupancy and any proposed skipped tail |
| `school.answer-sheet.rollover-delivered` | info | The successor reached physical paper, making the predecessor tail skip permanent |
| `school.print.scan-not-recorded` | warn | Backstop: nothing else spoke for this scan, so this one did |

### Home Assistant grading hook

See [`home-assistant-grading-hook.md`](./home-assistant-grading-hook.md) for
the full event set (`school.grading_hook.fired/.skipped/.failed/.circuit_open/.error`).

### Lifecycle / boot wiring

| Event | Level | Meaning |
|---|---|---|
| `school.lifecycle.unwired` | info | Master switch off, or a hard-stop dependency missing — **entire console absent**, no routes mounted |
| `school.lifecycle.ready` | info | Successful boot — single-line summary of virtualDevices/media/receipts/economy/launchers. Check this first after any restart |
| `school.lifecycle.virtual-devices` | warn | `virtualDevices: true` — **all hardware is simulated.** If you see this in production logs, real printers/OMR/scanner are not in play, full stop |
| `school.lifecycle.no-receipt-renderer` / `.no-receipt-png-renderer` | warn | A rendering dependency failed to load — worksheets still print, receipts degrade |
| `school.lifecycle.self-service-off` | info | Self-service router not mounted (`selfService.enabled` not true) |

### Sessions / catalog

| Event | Level | Meaning |
|---|---|---|
| `school.sitting.write-failed` / `.read-failed` | warn | Mid-quiz resume snapshot failed — convenience only, never blocks the quiz |
| `school.bank.summarize-failed` | error | A question bank failed to summarize at boot — named and counted, never silently dropped |
| `school.attempts.shard-corrupt` | error | A day's evidence file failed to parse — that day drops from aggregates; other days unaffected |
| `school.agenda.plan-errors` | warn | A work is assigned but has no eligible published units — see `known-issues.md` for the current live instance of this |
| `school.curriculum.drafts-dropped` | warn | Draft-review-state units skipped — per [`failure-policy.md`](../../reference/school/failure-policy.md), this is deliberate, not a defect, but a *large* count every day means a course is stuck in draft |

### Self-service keypad (input side)

Emitted by the keypad component on the locked panel, all under `school.selfservice.keypad.*`
(frontend, `context.component:school`). The digits of a code are **never** logged; only lengths.
Resolve outcomes (`code.resolved` / `code.rejected`) come from the hook, not here.

| Event | Level | Data | Meaning |
|---|---|---|---|
| `keypad.digit-pressed` | info | `{}` | A digit was accepted |
| `keypad.backspace` | info | `{}` | Backspace accepted |
| `keypad.clear` | info | `entryLength` | Clear wiped a non-empty entry |
| `keypad.clear-reload` | info | `{}` | Clear on an empty entry reloaded the panel |
| `keypad.submit` | info | `entryLength` | A full code went to the resolver |
| `keypad.submit-blocked` | info | `reason` (`busy`/`incomplete`), `entryLength` | Submit refused before sending |
| `keypad.stray-press` | info | `key` | Digit/backspace dropped inside the stray window after a submit |
| `keypad.entry-abandoned` | info | `digits` | A partial entry was left to time out |
| `keypad.reject-start` | info | `{}` | The NONONO refusal animation began (a bad code) |
| `keypad.reject-complete` | debug | `{}` | The animation ran to its natural end |
| `keypad.reject-cancelled` | info | `byKey` (`clear`/`digit`/`backspace`) | A key interrupted the animation |
| `keypad.retry` | info | `{}` | Try again pressed in the degraded (offline) state |

Screen sleep is logged separately as `school.selfservice.screen-off.*`
(`armed` / `requested` / `succeeded` / `fallback` / `failed`).

### Sentence Ladder (language study)

The ladder is the one School surface with **both sides of the wire on one
correlation key**: every frontend event and every backend event it causes
carries a run id on `context.runId`, minted per program run and sent on each
request as `X-School-Run-Id`. These are the three queries worth knowing on a
morning when a child says the ladder misbehaved.

```bash
# 1. EVERYTHING ONE CHILD DID, both sides, in order. Find the run id from any
#    one of their events first (query 2), then follow it.
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=context.runId:"<id>" AND _time:6h | sort by (_time)' -d 'limit=500'

# 2. EVERYTHING THE LADDER SAID in the last hour — start here when you have a
#    complaint and no run id yet.
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="school.language" AND _time:1h' -d 'limit=200'

# 3. ONLY WHAT WENT WRONG.
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="school.language" AND level:(error OR warn) AND _time:1h'
```

**Per-sentence events are at `debug`, and `debug` never leaves the browser.**
Turn them on by loading the School surface with **`?debug=1`**:

```
https://<host>/school?debug=1
https://<host>/school/sentence-ladder-preview/<corpus>?debug=1
```

The level is read once, at mount, and put back to `info` when the surface
unmounts — so a session raised for an investigation cannot leave a panel chatty
for the rest of the week. That matters: the store is 7-day retention on a disk
cap shared with every other household subsystem, fitness telemetry at 5s
resolution included, and a noisy module evicts other people's data.

**`debug` reaches the console, not the store.** The backend drops incoming
`debug` at ingest in production (`defaultLevel: info`), whatever the browser is
set to — so `?debug=1` buys a full trace in a console standing at the device,
and changes nothing in a query run from somewhere else. What the store keeps is
`info` and above, which is why `rung.landed` (which rung the child is on, and
why) sits at `info` while the rest of its category sits at `debug`: it is where
a support call starts. To follow a live session remotely you need the events
below marked info/warn/error; to follow one keystroke by keystroke, be at the
device.

**Typing `window.DAYLIGHT_LOG_LEVEL = 'debug'` into the console does not work
on its own.** `Logger.js` reads its level only from `configure()`, so the flag
is consulted at mount and never again — set it and RELOAD, or just use
`?debug=1`. Before 2026-09-10 neither worked here at all, and the ladder's
debug events could not be reached in production by any means: if you are
reading an older runbook or handoff that says otherwise, this paragraph is the
correction.

| Event | Level | Meaning |
|---|---|---|
| `school.language.program.mounted` / `.unmounted` | info | The program opened / left. `unmounted` is the last event of a run |
| `school.language.program.day-loading` | debug | A day was ASKED for, with the capabilities it asked with. No `day-loaded` after this = the request never came back |
| `school.language.program.day-loaded` | info | Day, totals, the rung chain, blocked rungs, round-trip ms |
| `school.language.program.day-failed` | error | The day did not load — the child is looking at "Could not load today's set" |
| `school.language.program.tab` | debug | Moved to/from the Review shelf. A session that "gave me no sentences" is often this |
| `school.language.rung.landed` | **info** | Which rung, and **why**: `first`, `resume` (work already done today), `rung-cleared` |
| `school.language.rung.held` / `.replayed` / `.advanced` | debug | Repetition's choice: the sentence stayed, they asked to hear it again, they moved on. A replay is never a `complete` |
| `school.language.rung.practice` | debug | The extra-practice banner — why the same sentence keeps arriving |
| `school.language.capability.rung-blocked` | info | A dimmed rung and what it lacks (`microphone`, `textInput:KR`). Once per day, not per render |
| `school.language.capability.overridden` | info | A grown-up changed what this device claims — with what it changed `from`. Decides which rungs exist tomorrow, and persists in that browser |
| `school.language.pacing.changed` | info | Daily intake, from → to |
| `school.language.pacing.roll-refused` / `.change-failed` | warn | The button was pressed and declined. Reads as a dead button from the child's side |
| `school.language.api.rejected` / `.failed` | warn / error | A non-ok response / a request that threw. Bodies are never logged — these are the child's own sentences |
| `school.language.day-read` | info | **Backend.** Day, queue size, device chain, credit chain, blocked rungs, gate level — the first line to read when the ladder gave the wrong work |
| `school.language.day-complete` / `.day-rolled` | info | **Backend.** The day settled / the next day was opened |
| `school.language.launcher.launch` | info | **Backend.** A dispatch decision, its surface, and whether a study grant was issued |

## 7. Building a fresh trace when nothing here matches

1. Get the ranked event list for the window (§1's third query) — this alone
   usually shows which pipeline is noisy.
2. Pick the `learnerId` (or `testId`/`cardId`/`uid` if the learner isn't
   known yet) and pull everything for it, sorted by time.
3. Compare against the relevant §4 healthy sequence. The first missing step
   is where to read code, starting from the file the failing event's message
   names (School's event names are consistently `school.<area>.<event>`,
   which usually points straight at the source module).
4. If evidence exists on disk (attempts, allocation records, session files)
   but the logs are quiet, suspect the 7-day retention or the pre-2026-08-22
   timestamp shift (§2) before suspecting the code.


### Native Portal page evidence

The Portal payload exposes authenticated `/status` → `homeWatchdog.page` and
`/page/journal` (256 metadata entries). Correlate UTC `at`, `incidentId`, `stage`,
page build/activity/sequence/age, process identity/uptime, network and native safety
revision with the existing external five-second watcher. An unreachable native
process is a different failure from a live native process with a stale page beat.
Unknown/permission-denied evidence is not healthy evidence. Do not infer a historic
crash, network outage or power event from a current snapshot; mark unavailable
retained history explicitly.

The heartbeat lives above `SupervisionHost` and `SchoolShutdownGate`. Visibility
never authorizes a wake. Parent Stop remains in the existing shell Config authority;
old/unknown safety, sleeping, Stop and maintenance suppress recovery. Active page
recovery remains disabled pending actual HTTPS Fully transport and saved-state
qualification. See the [Portal release gate and device probe](../../../_extensions/portal-keys/README.md#school-page-evidence-and-recovery-gate).
No recovery path may replay act/print/grade POSTs. URL/domain-backed state can be
resumed only through existing read paths; unsaved drafts require route-specific
qualification before enabling renderer restarts.

### Local interaction replay and physical acceptance

Run the isolated replay without starting a household backend:

```bash
npm run test:file -- tests/isolated/e2e/school/incident-2026-11-16.test.jsx
```

It exercises the real School shell, quiz text inputs, Home keyboard handler,
fetch client, grading/quota services and temporary YAML attempt/sitting/print
records. Its synthetic vocabulary quiz completes before a science answer; ordinary
text spaces, held Space, repeated Space and an Enter/Check burst are delivered to
those real controls. Fake fetch can lose a response after the grade or print has
committed. The assertions require one science grade, one printer dispatch, visible
failure feedback, a usable Home and no unhandled errors or replayed writes.
Catalogue data, WebSocket subscription, diagnostic transport, PDF rendering and
physical printer output are fakes. DOM events do not establish Android key delivery,
native button activation, HTTPS loopback transport or physical device responsiveness.

The reload case reopens actual YAML stores and preserves the saved sitting ID,
finished answer and print record. It explicitly does **not** restore the unfinished
text draft or reconstruct a learner program from its URL. A saved sitting is domain
evidence, not a restored runner or grant. Do not use `/go` or replay `/act` to disguise
that limitation; keep `PAGE_RECOVERY_VERIFIED=false` until a reviewed resume design
qualifies the selected activity and its draft.

For **each** outage window, keep a private acceptance record with offset-aware times,
device/build/payload identity, retained crash/power/network history (or explicitly
unavailable history), the observed failure boundary, and artifact/rollback identities.
After authorized candidate rollout, require the real Fully HTTPS transport probe and
an on-device interaction replay, deliberate renderer termination with a saved draft,
bounded recovery or alert, sleep immunity and parent Stop. Record actual physical
readback and delivery, not merely accepted commands or heartbeats. If these cannot
be collected, retain unresolved incident status and pending physical acceptance.

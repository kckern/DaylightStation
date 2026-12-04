# Living-room reading sessions — lifecycle and state machine

> **Status:** built and wired, 2026-08-26. Cold-wake recovery repaired 2026-08-30.
> Learner hand-off was hardened 2026-09-02 after a card changed the authoritative
> session during playback and caused the finished read to be rejected.
> On 2026-09-11 the idle sweep was caught taking a child's credit — a book card
> landed 1.18 s after a teardown — so a closed session can now be reopened
> inside a grace window (§9), `POST /session/end` gained an allowlist and the
> `end()` it had always been missing, and the launch card was rebuilt around the
> empty slot the next book goes into.
> On 2026-09-18 two ways to lose a credited read were observed in one morning,
> neither of them a bug in this machine. A redeploy landed mid-session: the TV's
> socket died with the restart and its replacement re-subscribed to
> `reading:livingroom` 0.79 s after the child's book tap, so the tap logged
> `bus.topic.unknown` and reached nobody. And earlier the same morning a book
> tag was tapped ~7 s BEFORE the card's session existed, so it dispatched as an
> ordinary `play-next`: the story played start to finish with no pick and no
> credit. The grace-window reopen (§9) covers the book that arrives just after a
> teardown, NOT the one that arrives before the session. The deploy half is
> fixed outside this document — `ops:scripts/deploy-gate.sh` §5 now refuses to
> restart over an open session.
> On 2026-09-30 a cold TV lost a child twice in one minute. The initial launch
> card's ACK budget (2 × 8 s) expired 0.5 s after the page — which loaded 11 s
> after the wake returned — finally received it, and the book tapped meanwhile
> was refused to a screen that did not exist yet. His re-tapped book then played
> unclaimed, and his card 17 s later restarted it from 0:00. The initial budget
> is now ~60 s (§9), a book tapped while the first card is in flight is HELD and
> applied on the ACK (§9), and a card scanned while the reader's last unclaimed
> book is playing ADOPTS that story in place (D12).
> On 2026-11-20 a card opened sessions three times and the TV showed only the menu:
> the School Portal surface wrapper (2026-11-17) sized the panel to its layout slot,
> which sits beside the `grow: 1` menu, so the launch card drew 77 px wide behind
> it. The widget now renders inside a whole-screen layer (`.reading-session-layer`,
> and `.media-lesson-layer` for the lesson widget), as it did before the wrapper.
> On 2026-12-01 a child's whole story played uncredited. His card opened a session
> while the Shield was in standby; it painted nothing, and the 60 s initial budget
> closed the session `presentation-unacknowledged`, taking the book he had already
> tapped (HELD at +27 s) with it. He re-tapped the book 16 s later: with no session
> it dispatched as ordinary content, which woke the TV and played the story start
> to finish, and adoption (D12) never ran because it only ever ran off a second
> CARD scan. Two repairs (§9): a book that dispatches unclaimed just after a
> `presentation-unacknowledged` close is now offered for adoption to that learner
> without a card (the TV waits for the story to start, then proves it), and an
> initial presentation that is holding a book gets one 60 s extension.
> The log store was also misleading that night: a second browser (a desktop Chrome)
> has the living-room screen open as `livingroom-tv` in a background tab. It
> receives every presentation and logs `session-present` under the TV's device id,
> but never paints, so it never ACKs. Tell the two apart by `context.userAgent`.
> Implementation plans: `ops:docs/superpowers/plans/2026-08-26-preschool-reading-03-livingroom-session-screen.md`,
> `ops:docs/_archive/2026-09-11-reading-launch-card-and-timeout-race.md`.
> This document is the authority on *behaviour*; the plan is the authority on *how*.

A preschooler taps their own NFC card on the living-room reader, the TV opens to a
screen scoped to them, they tap a book sticker, it plays, and finishing it counts
toward that day's reading assignment.

Every state, every input, and every transition is enumerated here. Nine branches
were undecided when this was first mapped. All are now settled; each is marked
with its original **D-number** where it appears, and §8 lists them together.

---

## 1. The alphabet

The whole feature has **three real inputs** and **two ambient facts**. That is small
enough to enumerate exhaustively, which is why this document can claim coverage.

| Input | Source |
|---|---|
| `card` | a personal NFC card, resolving to a learner |
| `book` | a book NFC sticker, resolving to content |
| `playback-completed` | Player reports a semantic natural end, before advancing or clearing |

Derived / internal:

| Input | Source |
|---|---|
| `expire` | the confirm countdown ran out |
| `unknown` | a tag that resolves to nothing |
| `timeout` | the session sat untouched for ~2 minutes |

| Ambient fact | Why it matters |
|---|---|
| TV power | decides whether a tap must wake it |
| Something already playing | decides whether a tap interrupts, queues, or is refused |

---

## 2. Mode — the central concept

**A session is in one of two modes, and the same input means different things in
each.** This is the distinction that makes the machine tractable.

| Mode | When | Posture |
|---|---|---|
| **assignment** | the learner is enrolled in story-time **and** `count < target` | **Hardened.** Finish what you started: a book tapped mid-story is refused. |
| **browsing** | not enrolled, **or** the target is already met | **Relaxed.** Nothing is owed, so mid-story taps behave like the TV normally does. |

**Mode is derived on every evaluation, never stored.** It is a pure function of the
reading log and the enrollment, so it cannot go stale, and it flips by itself the
moment the last required story finishes.

Two consequences worth stating plainly:

- **A non-enrolled card needs no special case.** An older sibling's card opens a
  perfectly ordinary session that happens to be in browsing mode. Their reads are
  still logged; nothing is counted. **[D1]**
- **Browsing mode is also what a child gets after finishing.** Re-tapping their card
  once the target is met reopens the session relaxed.

---

## 3. What already exists — read this before building anything

**The story plays inside a SURROUND FRAME, and it is a direct mount.**
`ReadingSessionScreen` mounts `SurroundFrame` around `Player` in the overlay
slot (`ReadingStage`), with an inline definition placing `reading-credit` in a
left rail: avatar, name, subject, the book's cover, and the same progress pips
the prompt draws. It is NOT a `SurroundHost` mount — the host polls the player
handle for a backend-attached content sidecar, and a reading session's chrome
comes from its SESSION, so there is nothing for that poll to find. Two
consequences the widget owns because `SurroundStage` would otherwise supply
them: it runs the media clock itself, and it side-effect-imports its own module
registrations. See `School/reading/surround/registerReadingSurround.js`, and
`School/lesson/` for the precedent this copies.

Live state reaches the rail through a small external store, not through props:
`showOverlay` captures props once, and re-calling it to deliver a new progress
count would remount the Player and restart the story.


**The queue already has a change-your-mind window, and it is not the one the
requirements describe.**

The living-room NFC source is configured `action: play-next`. That routes through
`ScreenActionHandler.handleMediaQueueOp`
(`frontend/src/screen-framework/actions/ScreenActionHandler.jsx:199`), which branches
on whether a player is mounted:

- **No player mounted** → mount a fresh `Player` overlay. The book plays
  **immediately**. A repeat of the same content inside `MEDIA_DEDUP_WINDOW_MS`
  (**3 s**) is suppressed.
- **Player mounted** → dispatch `player:queue-op` into the running player
  (`frontend/src/modules/Player/Player.jsx:1233`), which then:
  1. refuses if the content is already playing → flashes the on-deck chip;
  2. refuses if the content is already on-deck → flashes;
  3. **if the current item has played for less than `preempt_seconds` (default 15 s,
     `__backend/src/4_api/v1/routers/config.mjs:16`) → replaces it in place**;
  4. otherwise → pushes it **on-deck**, to play when the current item ends.

So today, a second book tapped 5 seconds in *swaps*, and one tapped 5 minutes in
*queues*. That is a good design for a grown-up putting on music.

**In assignment mode the session claims the tap and refuses it, so none of the above
runs. In browsing mode the session does not claim it and all of the above applies
unchanged.** That is the whole interaction between the new feature and the existing
queue — one branch, stated once.

**End-of-content teardown already exists, and it is a live hazard.** `end: tv-off` on
the `livingroom` location flows as `endBehavior` + `endLocation` into the content
query (`WakeAndLoadService.mjs:275`), and `sideEffectHandlers['tv-off']`
(`__backend/src/3_applications/trigger/sideEffectHandlers.mjs:21`) calls
`tvControlAdapter.turnOff(location)` when content ends. **Left unmodified it would
power the TV off the instant a story ends — before the ceremony could render.** The
session must suppress the location's `end` behaviour while it is open and run
teardown itself. **[D8]**

---

## 4. The happy path

```mermaid
sequenceDiagram
    autonumber
    actor K as Child
    participant R as Living-room reader
    participant B as Backend
    participant TV as Living-room TV

    K->>R: taps personal card
    R->>B: trigger livingroom nfc uid
    Note over B: resolves to learner_action:<br/>reading-session
    B->>B: reserve session, derive mode
    B->>TV: wake, route to reading screen
    TV-->>K: avatar, prompt to pick a book,<br/>today's count, recent reads
    TV->>B: rendered-face ACK<br/>(no fullscreen overlay)
    B->>B: commit PROMPT

    K->>R: taps a book sticker
    R->>B: trigger livingroom nfc uid
    Note over B: interceptor CLAIMS it —<br/>session open at this location
    B->>TV: book-selected
    TV-->>K: cover, title, sound cue, countdown

    Note over K,TV: countdown — another book swaps the pick

    TV->>TV: countdown expires
    TV->>B: play the book
    TV-->>K: story plays

    TV->>B: Player natural-end callback, with pickId
    B->>B: RecordStoryRead to the reading log
    B-->>TV: story-read on the school topic
    alt target now met
        TV-->>K: ceremony — good job
        TV-->>K: back to their launch screen, 2 of 2
    else still owed
        TV-->>K: back to their launch screen,<br/>prompt for the next book
    end
    TV->>B: rendered-face ACK
    B->>B: commit PROMPT
```

---

## 5. States

| State | Meaning |
|---|---|
| `OFF` | TV off, no session |
| `TV_IDLE` | TV on, no session, nothing playing — menu or art screensaver |
| `FOREIGN_PLAY` | Content playing that no reading session started |
| `STARTING` | Initial card reserved the reader while it wakes |
| `PRESENTING` | A candidate face was sent; authority waits for rendered ACK |
| `PROMPT` | Launch face visibly acknowledged; "what do you want to read?" |
| `CONFIRM` | Book picked; countdown running; nothing playing yet |
| `READING` | The story is playing, attributed to the learner who picked it |
| `BOOK_DONE` | Frontend beat acknowledging ONE finished book, while the backend remains non-switchable |
| `CELEBRATE` | Frontend ceremony for the day's target being met, while the backend remains non-switchable |
| `RETURNING` | Backend has recorded/cleared the story and is waiting for the launch face to become visible again |
| `TEARDOWN` | Closing the session and powering the TV off |

`FOREIGN_PLAY` is deliberately its own state and not a flavour of `READING`. The
distinction — *did a reading session start this?* — decides whether a tap may
interrupt and whether a completion is credited. Collapsing them is how a family
movie ends up logged as somebody's homework.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> OFF

    OFF --> STARTING: card
    STARTING --> PRESENTING: wake complete, publish face
    PRESENTING --> PROMPT: exact rendered-face ACK
    OFF --> FOREIGN_PLAY: book, no session
    TV_IDLE --> STARTING: card
    TV_IDLE --> FOREIGN_PLAY: book, no session


- [ ] **Step 2: Settled decisions** — amend the D2 row by appending: "**Second exemption (D12):** content is not unrelated when it is the book last dispatched unclaimed at this reader — the card adopts it." Add a row:

    FOREIGN_PLAY --> TV_IDLE: playback-completed

    PROMPT --> CONFIRM: book
    PROMPT --> PRESENTING: different card — present candidate
    PROMPT --> PROMPT: same card — reannounce, no new session
    PROMPT --> TEARDOWN: timeout, D6

    CONFIRM --> CONFIRM: different book — swap pick
    CONFIRM --> READING: expire, or same book again D10
    CONFIRM --> CONFIRM: card — refused, D3
    CONFIRM --> TEARDOWN: timeout, D6

    READING --> READING: card — refused, D4
    READING --> READING: book — assignment mode refuses, D5
    READING --> CONFIRM: book — browsing mode relaxes, D5
    READING --> CELEBRATE: playback-completed, target met<br/>(backend enters RETURNING)
    READING --> BOOK_DONE: playback-completed, still owed<br/>(backend enters RETURNING)

    BOOK_DONE --> RETURNING: beat done, paint launch face
    BOOK_DONE --> BOOK_DONE: card — refused
    CELEBRATE --> RETURNING: ceremony done, paint launch face
    CELEBRATE --> CELEBRATE: card — refused
    RETURNING --> PROMPT: rendered-face ACK
    RETURNING --> RETURNING: card — refused
    TEARDOWN --> OFF: tv-off
```

---

## 6. The two hard inputs

### `card` — who is standing at the reader

```mermaid
flowchart TD
    A[card tap] --> B{tag known?}
    B -->|no| B1[unknown-tag capture:<br/>observed registry plus phone push]
    B -->|yes| C{carries school_learner?}
    C -->|no| C1[not a learner card —<br/>normal trigger dispatch]
    C -->|yes| D{reader declares<br/>learner_action?}
    D -->|no| D1[no_handler — named refusal,<br/>acknowledged on screen]
    D -->|yes| E{current state}
    E -->|OFF or TV_IDLE| F[reserve STARTING, wake TV,<br/>present face, await rendered ACK]

- [ ] **Step 3: States and diagrams** — in §5's `stateDiagram-v2`, replace `FOREIGN_PLAY --> FOREIGN_PLAY: card — refused, D2` with:

    E -->|acknowledged PROMPT| H[present candidate immediately;<br/>commit only after rendered ACK]
    E -->|STARTING, PRESENTING, CONFIRM,<br/>READING, CELEBRATE, RETURNING| I[refuse visibly;<br/>change nothing]
```

### `book` — what to read

```mermaid
flowchart TD
    A[book tap] --> B{session open<br/>at this location?}
    B -->|no| B1[unclaimed — plays as it does today.<br/>credited to nobody]
    B -->|yes| C{tag resolves<br/>to content?}
    C -->|no| C1["D9: say so on screen.<br/>still write observed registry plus push"]
    C -->|yes| D{current state}
    D -->|PROMPT| E[CONFIRM: cover, cue, countdown]
    D -->|CONFIRM, different book| F[swap pick, restart countdown]
    D -->|CONFIRM, same book| G[D10: confirm now,<br/>skip the rest of the countdown]
    D -->|READING| H{mode?}
    H -->|assignment| H1[D5: refuse.<br/>finish this one first]
    H -->|browsing| H2[D5: do not claim —<br/>existing queue rules apply]
```

---

## 7. Transition matrices

Every state against every input. `—` means the input cannot arrive in that state.
The two modes differ in exactly one cell, which is the point of the distinction.

### Assignment mode — hardened

| State | `card` | `book` | `playback-completed` | `expire` | `timeout` |
|---|---|---|---|---|---|
| `OFF` | wake → `STARTING` | plays → `FOREIGN_PLAY` | — | — | — |
| `TV_IDLE` | → `STARTING` | plays → `FOREIGN_PLAY` | — | — | — |
| `FOREIGN_PLAY` | adopt when the reader's last unclaimed book is playing (D12); otherwise refuse visibly, stay | existing queue rules | → `TV_IDLE` | — | — |
| `STARTING` / `PRESENTING` | **refuse, stay** | **hold** during the initial card (applied on ACK); refuse during a switch | — | — | → `TEARDOWN` |
| `PROMPT` | present learner; commit on rendered ACK | → `CONFIRM` | — | — | → `TEARDOWN` |
| `CONFIRM` | **refuse, keep pick** | swap pick / same book confirms | — | → `READING` | → `TEARDOWN` |
| `READING` | **refuse, keep exact session/pick** | **refuse — finish this one** | backend → `RETURNING`; screen may show `CELEBRATE` first | — | — |
| `CELEBRATE` | **refuse, stay** | **refuse, stay** | — | — | → `TEARDOWN` |
| `RETURNING` | **refuse, stay** | **refuse, stay** | — | — | → `TEARDOWN` |
| `TEARDOWN` | refuse | refuse | — | — | → `OFF` |

### Browsing mode — relaxed

Identical, except:

| State | `book` |
|---|---|
| `READING` | **not claimed** — the existing preempt/on-deck rules apply unchanged |

---

## 8. Settled decisions

| # | Question | Decision |
|---|---|---|
| **D1** | A card not enrolled in story-time | Opens an ordinary session in browsing mode. Reads logged, nothing counted. No special case. |
| **D2** | A card tapped while unrelated content plays | **Refuse, visibly.** Brief on-screen acknowledgement; the content keeps playing. A reading session never seizes the TV from whoever is already watching. **One exemption:** content is not "unrelated" at a reader whose last session the system tore down from THIS learner within `recentlyDeparted`'s window — that is most likely their own orphaned story, and the refusal is non-retryable, so without the exemption the child is locked out by their own book (§9). **Second exemption (D12):** content is not unrelated when it is the book last dispatched unclaimed at this reader — the card adopts it. |
| **D3** | A card during the confirm countdown | **Refuse visibly.** Keep learner, session id, and pick exactly unchanged. |
| **D4** | A card tapped mid-story | **Refuse visibly.** Keep learner, session id, pick, and playback attribution exactly unchanged, so completion cannot expire underneath the story. |
| **D5** | A book tapped mid-story | **Mode-dependent.** Assignment: refuse — finish this one first. Browsing: do not claim; the existing queue applies — and the session records **whose** the queued book is (D11). |
| **D11** | Who a queued book belongs to | **The queue is user-scoped.** A browsing-mode second book goes on deck scoped to the child at the reader now; a card tapped while it waits **re-scopes it** to that child (the playing story keeps its own attribution — D4 holds); the moment it takes the stage it is frozen into the pick, exactly as a countdown pick is. The rail shows the waiting book with the face and name it will be credited to. When the first story is credited the server advances into the on-deck pick instead of returning to the launch card, and the screen commits a fresh attribution for it. Before this, a queued story finished into a completion guard that had already fired and was never credited. |
| **D12** | A card scanned while a book tapped at this reader is playing | **Adopt it.** The server remembers the last book dispatched unclaimed at the reader (`unclaimedPlay`, 2 h bound) and presents `reason: 'adopt'` with a server-minted pick. The TV proves the running track belongs to that book (`resolveAdoptablePlayback`), ACKs, re-mounts the story inside the reading stage from the playing track and seeks to the proved position on its first frame. Credit is the ordinary natural-end read under the adopted `pickId` — the whole book counts, including the part before the scan. Any failed proof (`no-owner`, `not-playing`, `content-mismatch`, `unverified`) posts `adopt-decline`: the session closes `adopt-declined`. Only `content-mismatch` shows D2's "Something else is playing"; the others say "Tap your card again". An adoption that never commits — declined or unacknowledged — restores the departure record it displaced (`abandonAdoption`), so a child whose room a cold TV took keeps the own-room exemption. An unacknowledged adoption, and an `unverified` decline (nobody could read the book's tracks), keep the unclaimed record so the next tap retries. The proof reads `capture().snapshot` — the session source nests state, current item and position there. |
| **D13** | A book finished lately, tapped in ASSIGNMENT mode | **Refuse `read-recently`.** Added 2026-10-09 after one child read the same book on 14 of 15 days. If the learner has a credited (finished) read of the same `contentId` within their last `noRepeatDays` study days — **today included** — the tap is claimed and refused; the session stays in its current state (prompt/confirm keeps any existing pick) awaiting another book, nothing plays, no credit moves. **Window:** a read `d` study days ago is recent when `d <= noRepeatDays - 1`; with `4`, a Monday read blocks Tuesday through Thursday and Friday is allowed. Only finished reads count — the log holds no abandoned ones. **Browsing mode (target met, or not enrolled) is unrestricted.** Applies on every road that would credit the book: prompt/confirm picks, the held first-card book (refused instead of held) and D12 adoption (the running unclaimed book is NOT adopted; the learner gets the refusal, and the story is not credited). Mid-story is already `finish-this-one`. **Fails open:** an unreadable enrollment/history, or a throwing check, allows the book (`school.story-time.repeat-check-failed` warn). Config: `noRepeatDays` on the story-time enrollment (default `DEFAULT_STORY_NO_REPEAT_DAYS = 4`, `0` disables, integer 0-60). Decision: `StoryTimeProgramLauncher.repeatCheck` over the pure `recentlyRead` (`2_domains/school/storyTime.mjs`). **Suggestions (added 2026-10-19):** a refusal also carries `suggestions`, up to `STORY_SUGGESTION_LIMIT = 3` books the child may read now, so the TV can show the covers of books to go and get. The corpus is the household's NFC book stickers, asked of the trigger owner on each refusal (`contentTags()` from `createTriggerApiRouter`, over `NfcResolver.contentTags`: tags whose action is absent, `play` or `play-next`, with the content id a tap would dispatch, by the same explicit-`content` / shorthand rule; learner cards and `queue` tags are left out); `storyBooksFromContentTags` turns the sticker `note` into the fallback title. Before the trigger API exists the learner's own history stands in. Books read inside the window and the refused book are left out; order is never-read first, then least recently read; within a tier (all never-read books, or books last read on the same day) by a stable FNV-1a hash of `(studyDay, learnerId, contentId)`, then id (pure `suggestStories`). The same child on the same day gets the same three on every refusal; the next day the never-read tier is shuffled differently, so the suggestions move across the shelf instead of naming the alphabetical first three forever. "Last read" looks back 28 study days PAST the window (`noRepeatDays + 28` in all), so a long window still ranks allowed reads; an older read counts as never read. The reading log's title beats the sticker note, and on the TV Plex's title (from the same `/api/v1/info` lookup as the cover, `bookInfo`) beats both. Covers are requested at `ART_BOX.readingSuggestion` (260 px square). Over playing content (the D12 adoption path, the idle frame) the row is half-size (`reading-session__suggestions--compact`, 12vh covers) so the story stays visible. A failure to build them answers `[]` (`school.story-time.suggestions-failed` warn) and never changes the verdict. |
| **D6** | Nobody picks a book | **~2 minutes quiet → `TEARDOWN` → TV off.** Same teardown as a finished session. The TV never stays on unattended and the next tap always lands in a fresh session. |
| **D7** | A card racing `CELEBRATE` or `RETURNING` | **Refuse visibly.** The next learner may enter after the launch face has returned and its rendered ACK commits `PROMPT`. |
| **D8** | Does the TV always power off? | The session **suppresses the location's `end: tv-off`** while open and owns teardown timing, so the ceremony can render first. Not optional — see §3. |
| **D9** | An unregistered book tag inside a session | Say it on screen — "I don't know that book yet" — **and** still write the observed-registry entry and send the phone push so it can be enrolled. |
| **D10** | The same book tapped again during the countdown | **Confirm immediately**, skipping the rest of the countdown. A child tapping twice is expressing certainty, and the 3 s dedup window would otherwise swallow it. |
| **Repeats** | Re-reading a book already finished today | **Counts every time.** Simplest rule to explain, and no screen has to deliver bad news. Accepted trade-off: the target can be met by re-reading one short book. |
| **Completion** | The target is met mid-session | Ceremony, then the visibly acknowledged launch card returns in browsing mode. The ordinary idle timeout owns later teardown. |

---

## 8a. The wire — events, routes, and where each piece lives

Everything the screen knows arrives on **one WebSocket topic per reader**,
`reading:<location>` (`reading:livingroom`). Everything the backend cannot see
goes back over the HTTP routes below. There is no other channel.

### Events on `reading:<location>`

| Event | Sent by | Payload | The screen does |
|---|---|---|---|
| `session-present` | `ReadingSessionService` | `learnerId, location, sessionId, presentationId, revision, serverEpoch, reason` | render that face immediately; ACK only after the launch card is painted and no fullscreen overlay covers it |
| `session-present` `reason: 'adopt'` | `ReadingSessionService.beginAdoption` | presentation + `adopt: {contentId, pickId, studyDay, awaitPlaybackMs?}` | prove the running story (`resolveAdoptablePlayback`), ACK, then take it over at its position; on failure `POST /session/adopt-decline` and the D2 notice. Never painted as a launch card. With `awaitPlaybackMs` (the orphan path, §9) the screen re-asks every second until the story is provable or the window runs out (`adoption-awaiting-playback`, then `adoption-playback-proved` or `adoption-wait-expired`), and stops if the server closes that session. **A hidden page (`document.visibilityState === 'hidden'`) never answers an adoption** — no ACK, no decline — it waits for visibility (the `awaitPlaybackMs` window, or 16 s on the card path) and then logs `adoption-ignored-hidden` and lets the screen in the room answer |
| `session-open` | `ReadingSessionService.acknowledge` | committed session plus presentation identity, including `idleTimeoutMs` | confirm the authoritative prompt; reconnects may safely re-ACK it. The window is drawn on the live empty slot, whose light fades over it |
| `session-update` | `ReadingSessionService.update` | the whole session | **nothing** — the screen owns its own view; the session's mirror is not an instruction |
| `session-close` | `ReadingSessionService.close` | the session, plus `reason` (`timeout`, …) | back to `idle`, unless a story is still playing — that outlives the session |
| `session-refused` | the `reading-session` learner action | `learnerId, location, target, reason: 'content-playing'` | one notice over the running content, and **nothing else moves** (**D2**). NOT sent when the learner is reclaiming a reader their own session was just torn down at — see §9 |
| `session-switch-refused` | the `reading-session` learner action | requested/current learner, current session id/state, reason | keep all session state unchanged; show a toast above Player when necessary |
| `book-selected` | `ReadingSessionInterceptor.claim` | `learnerId, contentId, target, at` | cover, title, countdown. The same `contentId` twice confirms immediately (**D10**) |
| `book-refused` | `ReadingSessionInterceptor.claim` | `learnerId, contentId, reason: 'finish-this-one'` | "Finish this one first" (**D5**, assignment mode) |
| `book-refused` `reason: 'read-recently'` | `ReadingSessionInterceptor.claim`, and the adoption path of `makeReadingSessionHandler` | `learnerId, contentId, lastReadOn, today, noRepeatDays, suggestions` (`[{contentId, title, lastReadOn}]`, up to 3, `[]` when none) | "You read this on <Weekday>." / "You read this earlier today." + "Pick a different book!" (**D13**), then the suggested books as kid-sized covers with titles (covers from `bookCovers.js`; the notice stays up 20 s instead of 7 s when it has any). No suggestions: the notice is unchanged. The session is untouched. Logged `school.reading.book-refused` with `reason: 'read-recently'`, `lastReadOn`, `noRepeatDays`, plus `school.story-time.refused` `{learnerId, bookId, suggestions: <count>, location, path: interceptor|adoption}`; a skipped adoption also logs `school.reading.adoption-skipped` |
| `book-unknown` | `ReadingSessionInterceptor.noteUnknownTag` | `learnerId, tagUid, location, at` | "I don't know that book yet" (**D9**) |
| `session-error` | `ReadingSessionInterceptor.claim` | `learnerId, reason: 'obligation-unreadable'` | "I can't check your reading list" — and the prompt stays usable |

Two of those are worth calling out because they arrive from OUTSIDE the
interceptor, and could not arrive from inside it:

- **`session-refused`** comes from the learner action, before any session
  exists. There is nothing for an interceptor to intercept: the tap was a card,
  not a book, and the answer is that no session opens at all.
- **`book-unknown`** comes from the dispatcher's unknown-tag path. **An
  unresolvable tag never becomes a content `Response`**, so the content
  interceptor is never consulted and never can be. It is an *additional*
  message: the observed-registry write and the `notify_unknown` push happen
  exactly as they always did.

### `enrolled` — three answers, not two

`StoryTimeProgramLauncher.status()` carries `enrolled` so that **"this child owes
nothing" and "nobody could read what they owe" stay different answers**:

| `error` | `enrolled` | Mode | On screen |
|---|---|---|---|
| `false` | `true`, `count < target` | `assignment` | nothing special — the hardened path |
| `false` | `true`, `count >= target` | `browsing` | nothing special — they are finished |
| `false` | `false` | `browsing` | **nothing at all.** Not enrolled is an ordinary state, not a fault (**D1**) |
| `true` | `null` | `browsing`, but reported | `session-error` — relaxed on a guess, and said out loud |

While the last two shared one answer, an unreadable log switched a
mid-assignment child's hardening off with nothing anywhere to say so.

### Routes — `/api/v1/school/reading`

| Route | Body / query | Why it exists |
|---|---|---|
| `GET /session`, `POST /session/ack` | `location`, then `location, learnerId, sessionId, presentationId, revision, serverEpoch` | Snapshot/revision recovery and an exact compare-and-swap. The screen sends the ACK after two paint opportunities, only with the launch card unobscured. A stale proof is `409 stale-presentation`. |
| `POST /session/adopt-decline` | `location, presentationId, reason` (`not-playing` \| `content-mismatch` \| `no-owner`) | The TV could not prove the adoption. Closes the pending adoption `adopt-declined` and forgets the unclaimed record. `{ok: false}` when that presentation is not pending. |
| `GET /events` | `?location=&limit=` | Bounded, restart-safe timeline in `school/runtime/reading-sessions/events.yml`: opening age, ACK/progress ages, server-observed visible state and `displayedSince`, plus timestamped transitions. This is the operator answer to “what has the TV been doing?” |
| `POST /progress` | `location, sessionId, pickId, positionSec, durationSec, paused` | Liveness heartbeat. A stalled player, long pause, or terminal media without Player's completion callback enters `RETURNING` without granting credit. |
| `POST /playing` | `location, learnerId, contentId, pickId` | **Nothing else moves a session to `reading`.** The backend cannot see the first frame; without this, `state` never leaves `confirm`, D5 never fires in the field, and every book tapped during a story is claimed as a fresh prompt. It reports PLAYBACK START, not countdown expiry — they differ by however long the content takes to load, and that gap is exactly when a stray tap misbehaves. |
| `POST /read` | `learnerId, contentId, title, tagUid, location, sessionId, pickId` | The only path that writes evidence. `pickId` is the idempotency key. It performs `READING → RETURNING`; rendered-face ACK performs `RETURNING → PROMPT`. Session/pick conflicts remain `409` and are logged with both request and current identities. |
| `GET /read-status` | `learnerId, studyDay, pickId` | Resolves an ambiguous completion response from the durable idempotency key, without guessing or double-counting. |
| `POST /session/end` | `location`, optional `reason` | The wind-down after the closing ceremony. `reason` is an ALLOWLIST (`day-done` only, and the default), not free text: the interceptor reopens a session closed `timeout` and only the idle sweep, from inside the service, may say that word. Anything else is `400`. **It called a method that did not exist.** `ReadingApiService` had no `end()` while the router called it, so from the day the route shipped until 2026-09-11 every wind-down POST threw `TypeError: readingService.end is not a function` and `500`'d: the screen logged `wind-down-end-failed` and the room died on the two-minute idle timeout — the exact behaviour the route was added to remove. The day-done wind-down has therefore **never been watched working in the field**. It also kept the reopen's `reason === 'timeout'` guard dead code: no `day-done` close was ever recorded for it to refuse. `end()` is now pure delegation to `ReadingSessionService#end`, the single teardown path shared with the idle sweep. **`ok: true` means A SESSION WAS CLOSED, not that the TV went off** — `#end` swallows a failing `#onTimeout` into a `school.reading.teardown-failed` warn and still returns the closed session, so a room that stayed lit answers `200 {ok: true}`. The log line is the only place that failure appears. |
| `GET /summary` | `?learnerId=` | What the prompt puts in front of the child: display name, today's count/target, and the six newest reads across today plus the prior six study days. Every day degrades independently. |

**On deck.** `queueNext` (the interceptor, on an unclaimed browsing-mode tap),
`rescopeOnDeck` (a learner card mid-story) and `advanceToOnDeck` (`POST /read`,
when a book was waiting) are the three moves; they broadcast `on-deck`,
`on-deck-rescoped` and `on-deck-advanced`, and the read response carries the
advanced pick as `next` so a screen that missed the broadcast still commits it.

**Attribution is minted and owned by the server at pick time.** The client carries
`sessionId` and `pickId` back as a capability, but the router takes learner,
content, and study day from the stored pick. No card may change `sessionId`
while that pick is confirming, loading, playing, celebrating, or returning.

### Delivery and recovery loops

The wake is helpful, but it is not the delivery contract. A cold Android/Fully
Kiosk resume may be slow, may reconnect its socket late, or may reload the page
after the command returns. The in-process session snapshot is the authority,
and the screen's ACK of the exact presentation identity is the proof. Receipt
of a WebSocket message is not proof: the face must be committed to the DOM, the
fullscreen overlay slot must be empty, and two animation frames must pass.

For an already-mounted widget, device preparation uses the `broadcast` profile:
`screenOn` plus `toForeground`, with no audio-bridge, microphone, camera, or
`getDeviceInfo` work. Those checks belong to media/call preparation. In the
2026-08-30 incident `getDeviceInfo` alone consumed its full 10-second transport
timeout and full preparation took 29.7 seconds; none of that work could prove
that the Story Time intent had rendered. The rendered-presentation ACK can.

The scheduler and School realtime gateway are required production dependencies.
The scheduler contract is fail-fast: it bounds each ACK wait and advances the
loop to recovery. Production composition supplies one shared gateway for
activation, book selection, and read completion, and the integration tests pin
those publications.

```mermaid
flowchart TD
  A[Card or Portal launch] --> B[Reserve STARTING session]
  B --> C[Wake / foreground reader]
  C --> D[Publish PRESENTING face and revision]
  D --> E{Launch face visibly rendered and exact ACK received?}
  E -->|yes| F[Commit authoritative PROMPT]
  E -->|no, attempt less than 2| G[Re-foreground, then replay presentation]
  G --> E
  E -->|no, attempt 2| H[Close unseen initial session; alert adult]
```

```mermaid
flowchart TD
  A[Player timeupdate] --> B[POST progress: server session and pick match]
  B --> C{Observed liveness}
  C -->|advancing| D[Keep READING]
  C -->|paused over 10 min| E[Enter RETURNING, no credit]
  C -->|no heartbeat over 90 sec| E
  C -->|near end but no completion over 20 sec| E
  F[Player natural-end callback] --> G[POST read with sessionId and pickId]
  G --> H{Response known?}
  H -->|yes| I[Refresh summary]
  H -->|network ambiguous| J[Retry once]
  J --> K[GET read-status by durable pickId]
  K -->|recorded| I
  K -->|not recorded| L[Visible adult-help off-ramp]
```

### Where each piece lives

| Piece | Path |
|---|---|
| Session store (in-memory, per location, idle sweep) | `__app_modules/learning/school/server/application/ReadingSessionService.mjs` |
| Content interceptor (claim, `suppressEnd`, `noteUnknownTag`) | `__app_modules/learning/school/server/application/readingSessionInterceptor.mjs` |
| The interceptor seam + D8 suppression | `__capabilities/device-dispatch/server/application/responseHandlers.mjs` (`content`) |
| The unknown-tag observer | `__capabilities/device-dispatch/server/application/TriggerDispatchService.mjs` |
| The `reading-session` learner action (D2 lives here) | `__app_modules/learning/school/server/composition/learnerCardActions.mjs` |
| Evidence | `__app_modules/learning/school/server/application/usecases/RecordStoryRead.mjs` |
| HTTP door | `__app_modules/learning/school/server/api/reading.mjs` (the `END_REASONS` allowlist lives here) |
| What the door calls | `__app_modules/learning/school/server/application/ReadingApiService.mjs` (`summary`, `ack`, `end`, `events`) |
| Launch card, shelf, slots, ceremony | `__app_modules/learning/school/browser/reading/ReadingSessionScreen.jsx` + `.scss` (`reading-slot-breathe`, `reading-slot-idle-out`) |
| Shelf covers, sized and cached | `__app_modules/learning/school/browser/reading/bookCovers.js`, `__app_modules/learning/school/browser/plexImage.js` (`ART_BOX.readingShelf`) |
| Screen state machine | `__app_modules/learning/school/browser/reading/useReadingSession.js` |
| TV-side adoption proof | `__app_modules/learning/school/browser/reading/adoptForeignPlayback.js` |
| Adoption ACK loop, shared by the card and orphan paths | `__app_modules/learning/school/server/application/workflows/adoptionDelivery.mjs` |
| Fleet visibility — the story's Player registers with the screen's playback registry (`usePlayerSessionBinding` in `ReadingStage`), so /media fleet shows what the living room is reading | `__app_modules/learning/school/browser/reading/ReadingSessionScreen.jsx` |
| Composition | `__backend/src/app.mjs` (search `Living-room reading sessions`) |
| Mount | `data/household/screens/living-room.yml` → `widget: school-reading` |

---

## 9. Failure paths

Not state transitions, but each must land somewhere visible.

| Failure | Behaviour |
|---|---|
| Content lookup fails | The player bails today. In a session: back to `PROMPT` with "that one didn't work" |
| No book is picked | After two minutes, close the session. `end: tv-off` turns the configured display off; otherwise the widget returns to its idle/art surface. The prompt SHOWS that window running: the session publishes its own `idleTimeoutMs` and the live empty slot's amber glow eases to nothing over it (`--slot-idle-ms`, `reading-slot-idle-out`). That is a PICTURE of the sweep, never the sweep itself — the server decides off `lastActivityAt`, which every tap moves and the stylesheet cannot see, so where the two disagree the sweep wins. A `session-open` carrying no window draws no clock. |
| TV wakes slowly, fails to wake, reloads, or misses the event | Reserve before wake; publish `PRESENTING` after the bounded wake result; a client hydrated during `STARTING` polls until the presentation exists. Replay for `initialDeliveryBudgetMs` (~60 s; attempts = `max(maxDeliveryAttempts, ceil(budget / ackTimeoutMs))`), re-foregrounding only on the first `maxDeliveryAttempts − 1` replays. If no rendered ACK arrives, close the unseen initial session and alert an adult. |
| The first launch card's budget runs out while a book is held | **One extension** of `heldBookExtensionMs` (60 s), logged `school.reading.delivery-extended` (`reason: 'book-held'`). A held book is the only signal the server has that a child is standing at the reader: the wake reported success both on 2026-12-01, when the Shield was in standby and painted nothing for 84 s, and four minutes earlier, when it painted in 0.1 s. The extension re-foregrounds the reader once (`wakeScreen` `prepareOnly`). Without a held book the budget is unchanged. A page that reloads during the extension hydrates the pending presentation and ACKs it, and the held book plays with credit. |
| A book dispatches unclaimed just after a `presentation-unacknowledged` close | **Offered for adoption to that learner, without a card** (`ReadingSessionInterceptor#adoptOrphan`). Only for that close reason, and only for a book that is plausibly theirs: if the lost session was HOLDING a book, that same book inside `recentlyDeparted`'s window (a different book is skipped `different-book`); if nothing was held, any book inside the 45 s reopen grace (later is `outside-grace`). The book is still dispatched as ordinary content (that is what wakes a cold TV and starts the story) and the reader is reserved for the same adoption a card would ask for (D12). The presentation carries `awaitPlaybackMs` (`ORPHAN_AWAIT_PLAYBACK_MS`, 60 s), the screen waits for the story to start before proving it, and the shared ACK loop (`adoptionDelivery.mjs`, `origin: 'orphan'`) runs for that wait plus one replay. A pending adoption never suppresses the dispatch's own `end: tv-off`, so a declined adoption's story still turns the room off. Not offered after `timeout` (inside the reopen grace the session is reopened, and past it the book may be a sibling's), after `day-done`, or for a read-recently book. Every decision logs `school.reading.orphan-adoption-offered` or `school.reading.orphan-adoption-skipped` with its `reason`. If the offer is ABANDONED unacknowledged, or declined `unverified`, the unclaimed record stays and the child's card can still adopt the story; a decline for `no-owner`, `not-playing` or `content-mismatch` deletes the record (`declineAdoption`), so the next card is an ordinary D2 refusal or own-room exemption. |
| A book tapped while the first launch card is still in flight | **Held**, not refused. `holdBook` keeps the latest tap on the session; the ACK of the initial presentation commits `confirm` with it and broadcasts `session-open` then `book-selected`, so the child sees their book's countdown the moment their card appears. A switch or return still refuses `launch-card-not-ready` — a face is already on screen there. If the card is never acknowledged the held book is lost with the session; the child's re-tap then plays it unclaimed, and their next card adopts it (D12). |
| An adoption the TV cannot prove | `adopt-decline` → close `adopt-declined`, unclaimed record forgotten (kept for `unverified`), the displaced departure restored, and a notice that fits the reason. The TV ignores the close's own echo so that notice stays up. The running content is never touched: the TV takes nothing over until the server has committed the pick, and the ACK's `session-open` echo — which usually arrives before the ACK response — is recognised by presentation id, so no launch card flashes over the story. |
| An adoption never acknowledged | `abandonAdoption` closes `adopt-unacknowledged` (or restores the displaced departure); the story keeps playing; the unclaimed record is kept so the next tap retries. The ACK loop stops quietly if the TV declined meanwhile. |
| Candidate learner face is not acknowledged | Never commit it. Replay once, then present the prior learner again and alert an adult; all inputs remain blocked until a face is acknowledged. |
| Reading log write fails | The story still played. Surface it; never claim a read that was not recorded |
| Backend restart mid-session | Session state is in-memory and is lost — correct; nobody is at the reader after a restart |
| Player remounts or completion response is lost | Must not double-count. Player suppresses duplicate terminal notifications; `pickId` dedup plus one retry and `read-status` recover transport ambiguity. |
| Native terminal signals repeat | Player dispatches one semantic completion; the same `pickId` also dedups downstream evidence. |
| Teardown suppression fails | The TV powers off before the ceremony. Guard with a test — this is the D8 hazard |
| A book card lands JUST after the idle sweep closed the session | The interceptor reopens it. Scanning a card, walking to the shelf and scanning a book is ONE act and the sweep can land in the middle of it; on 2026-09-11 it closed a session 1.2s before the book arrived, which then dispatched as ordinary content — story played, no pick, no credit. `ReadingSessionService.recentlyClosed()` keeps the last teardown for `REOPEN_GRACE_MS` (45s, clamped to the idle timeout), and `ReadingSessionInterceptor` reopens it for `reason: 'timeout'` ONLY — a `day-done` close is a finished child and a book after it is browsing. The reopen is also the ONLY claim that wakes the screen, via the same `wakeScreen` seam as the learner-card path (power + foreground, never a content load — that would drop the WebSocket carrying `session-open`), fire-and-forget so a slow or dead TV cannot cost the claim. **Residual, NOT closed:** the sweep records the close before running its own `end: tv-off`, so the reopen fires a power-on into a teardown that is still in flight, and the two verify against *different* entities — on 09-11 the power-on reported success against `living_room_tv_power` in 3ms while the teardown's `living_room_tv_state` only reached `off` seven seconds later. So `school.reading.reopen-wake` can log `ok: true` for a room that then goes dark. Whether the child's TV ends up lit is **unverified in the field**; it needs watching the real set through the sequence. A re-wake after the teardown settles is the obvious candidate and is deliberately not built on speculation. |
| The reopen succeeds but the screen cannot be told | The reopen is **rolled back**: `#abandonReopen` closes it again with `reason: 'reopen-abandoned'` and logs `school.reading.reopen-abandoned` at warn, and the book dispatches as ordinary content exactly as it did before the grace existed. The `book-selected` broadcast is the only failure this path can see (the store's own `session-open` send swallows its failures and reports nothing), so it is what the rollback hangs off. It is not cosmetic: a reopened session that outlives its own abandoned claim is a PHANTOM, and `suppressEnd()` asks only whether *a* session is open at this reader — so the phantom would cancel the room's `end: tv-off` for the very dispatch about to play the book, and nothing would be left to turn the living room off. That is the 2026-08-28 fault arriving by a new road. The rollback **spends the grace deliberately**: the `reopen-abandoned` record is not a `timeout`, so a second tap inside the window will not try again. A bus that could not carry `book-selected` cannot carry a launch card either, and a retry would only mint a second phantom. |
| The grace is MISSED — the book lands more than 45s after the sweep, or the reopen was abandoned | The story plays unclaimed (that half is unchanged), but the child's card now gets them back in. Previously the next card tap was refused `content-playing` by the `reading-session` learner action *because the thing playing was their own book*, and that refusal is deliberately non-retryable — on 2026-09-11 the learner tapped at 17:14:01 and 17:15:02 and was refused both times, so recovery needed an adult. **The refusal now exempts the learner whose own session this reader just lost.** `ReadingSessionService.recentlyDeparted()` reads the SAME teardown record as `recentlyClosed()` through a second, longer window, and the handler exempts the tap when the departed learner is this learner AND the close reason is one the SYSTEM imposed — `timeout`, `reopen-abandoned`, `presentation-unacknowledged` (`RECLAIMABLE_CLOSE_REASONS`). A normal session opens, the reader is woken by the usual `wakeScreen` seam, and the child can scan their book again with credit. The exemption logs `school.reading.refusal-exempted` (info, with `closeReason`/`sinceCloseMs`) rather than riding as a field on a refusal line that does not fire; an ordinary refusal now carries `departedLearnerId`/`departedReason` so the field can see why it was not exempted. **What is deliberately NOT exempt:** `day-done`, because a finished day hands the room back and the reader's `end: tv-off` has already run, so content playing after it is new and belongs to whoever started it; and a bare close's `reason: null`, which states no provenance — it is an allow-list so a reason added later must be decided on rather than inherited. Note the exemption rests on a PROXY, not on content identity: `isPlaying` is a bare per-device boolean from `screen.presence` with no `contentId` on it, so "this learner was the last occupant here" is the closest available question and the window is what bounds the guess. |

---

## 10. Invariants

1. **A read is credited only from Player's semantic natural-end callback** — never on pick, play, skip, back, load failure, or explicit clear. **Both ceremony tiers hang off that same credited read**, so neither is a second source of it.
2. **Attribution is decided and stored server-side at pick time**; the client cannot replace it.
3. **No session, no credit** — until it is adopted. An unclaimed book tap plays for nobody; a learner card scanned while it plays may adopt it (D12), and so may the learner whose session the screen never painted, if the book follows that close inside `recentlyDeparted`'s window (§9). The whole read is then credited under the adopted pick.
4. **Mode is derived, never stored.** It cannot go stale and it flips by itself.
5. **Every tap is acknowledged on screen** — the same rule the scan ceremony holds.
   A child who taps and sees nothing taps harder.
6. **A reading session never seizes the TV** from content already playing — except at a reader whose last session the system itself tore down from this same learner, inside `recentlyDeparted`'s window. That is the one case where the content playing is most likely the learner's own orphaned story, and where refusing them is a lock-out with no retry (§9, D2) — and the one case in which the content playing is provably the book last tapped at this reader (D12), where the TV, not the server, is the proof.
7. **In assignment mode: one story at a time.** No queue, no on-deck, nothing silent.
8. **Only a visibly acknowledged launch card may hand off learners.** Every
   other state refuses cards without changing learner, session id, pick, or playback.
9. **Every finished book is acknowledged on screen.** The ceremony is TIERED —
   a short beat for the book, the full celebration for the day's target being
   met. It used to fire only on `doneToday`, so finishing story 1 of 2 ended in
   silence moments after the read was credited, which reads as "that did not
   count". A `session-close` arriving mid-ceremony is refused for the same
   reason `READING` refuses it: the ceremony outlives the session.

---

## 11. What is still unverified

Every rule above is pinned by a test. The pre-repair path was watched fail on the
actual living-room TV on 2026-08-30; the repaired cold-resume path has not yet
been watched succeed. Three details cannot be settled any other way:

1. **The ceremony rendering before the TV powers off** (the D8 hazard). A
   passing test proves `endBehavior` was stripped; only the room proves the
   ceremony was seen.
2. **The audible cue.** `playScanCeremonyTone` is a programmatic `Audio.play()`
   on the Shield's WebView. Book taps already start audible playback there with
   no user gesture, so there is no autoplay gate for the CONTENT — whether a
   short synthesized tone behaves the same way is a separate claim, and it has
   not been checked on the hardware. It logs its own failure, so the log store
   will answer it.
3. **The room coming back after a reopen.** A book card that reopens a
   timed-out session asks for the screen back, but it fires that power-on into a
   teardown still in flight, and the two verify against *different* entities
   (`binary_sensor.living_room_tv_power` for the wake,
   `binary_sensor.living_room_tv_state` for the teardown). `school.reading.reopen-wake`
   can therefore log `ok: true` for a room that then goes dark — the log line
   even carries that caveat. **Nobody has watched the actual TV through this
   sequence.** §9's row has the timings. This narrows the window; it does not
   close it, and a re-wake after the teardown settles is deliberately not built
   on speculation about hardware.
4. **The day-done wind-down, at all.** `POST /session/end` `500`'d from the day
   the route shipped until 2026-09-11 (`ReadingApiService` had no `end()`), so
   the ceremony's twenty-second wind-down has never once ended a session in the
   field — every room died on the idle timeout instead. The repair is pinned by
   a suite that composes the real service; the room is unwatched.
5. **Whether the D2 exemption wins the screen back.** A learner reclaiming the
   reader their session was torn down at gets a session and a wake, but
   `wakeScreen` is power + foreground and deliberately not a content load — so
   the orphaned story keeps playing, and whether the launch card comes forward
   over a fullscreen player has not been watched on the real set. The credit
   half is sound either way (the reopened session is what makes the child's
   next book scan a claimed pick), and `school.reading.refusal-exempted` says
   when this fired; what nobody has seen is the TV.
6. **The screensaver.** `living-room.yml` runs ArtMode with `showOnLoad: true`,
   and a screensaver is a fullscreen overlay over the layout this widget renders
   into. The widget dismisses it once on the way out of `idle`; whether that is
   enough on the real screen, at the real idle timings, is a thing to watch.

7. **Adoption on the real Shield.** The seek is applied to the element on the
   stage's first frame; how long the audio gap between the foreign player's
   unmount and the stage's first frame is, and whether the seek lands within a
   second of the proved position, has not been measured on the set. The
   `school.reading.adoption-*` lines and the frontend `adoption-seek` event
   answer both. Multi-track books adopted past track 1 are covered by tests only.
   A page RELOADED mid-adoption is tested only for doing it once: in the field a
   reload destroys the foreign playback, so the hydrated adoption will decline
   (`no-owner`) and the child is asked to tap again.

8. **The orphan adoption on the real Shield.** The 2026-12-01 sequence (card,
   standby screen, close, book re-tap, page reload, story start) is pinned by
   tests only. The `orphan-adoption-*` and frontend `adoption-awaiting-playback`
   lines answer whether the reloaded page proved and took over the story.

One known gap remains deliberate:

- **Teardown after the ceremony is the idle timeout, not an explicit step.** The
  screen returns to the prompt after the celebration and the session expires ~2
  minutes later (D6). The TV does power off; it does so on the timeout's clock
  rather than the ceremony's.


## The screens, and what each one is for

The full taxonomy — the jobs, which element owns each, and which are
deliberately absent from which surface — is
`ops:docs/superpowers/plans/2026-09-09-reading-information-taxonomy.md`.
The short version:

| Surface | Its question | Carries |
|---|---|---|
| **open** | *What shall I read?* | face, name, the day-partitioned shelf **led by today**, with one empty slot per story still owed (see below). No pips, no streak wall — both moved, 2026-09-11 |
| **picking** | *You picked this — sure?* | the cover, a countdown |
| **rail** (during) | *Whose is this, how far through today?* | subject mark, face, name, pips with a live one, the wall clock |
| **stage** (during) | *Which book is this?* | the cover, and nothing else |
| **ceremony** `book` | *That one counted.* | the cover that landed, the pips |
| **ceremony** `day` | *Here is what you did.* | today's covers with their clock times, the pips, the streak wall |
| **winding-down** | *The room is about to turn off.* | face, a countdown, a way to stay |

### The rules that hold it together

- **One element, one job.** The single sanctioned overload is the live pip,
  which carries both the obligation and the position — allowed because they are
  the same currency: this story fills this pip. No second position indicator may
  exist anywhere, which is why the frame forces the Player's focused shader.
- **The same job wears the same object everywhere.** The obligation is pips on
  every surface that shows it, never a sentence in one place and dots in another.
  The launch card is the one sanctioned exception, and it earns it by saying the
  same thing in the shelf's own notation: an empty slot *is* a story owed,
  drawn in the row the child is already reading. It replaces the pips there
  rather than sitting beside them — two notations for one fact is exactly what
  this rule forbids.
- **A partition and a count on one element share a scope.** The recent shelf
  partitions by DAY and dedupes only inside a day; the repeat badge sits on the
  cover it happened on.
- **The wall clock is never a countdown.** It is on the rail as incidental
  reading practice and nothing depends on it. The moment something does, it has
  stopped being incidental.

## The launch card — the shelf, and the slot the next book goes into

> Rebuilt 2026-09-11. Before this, the screen asked *"What do you want to read
> today?"* and then showed only history: pips a few hundred pixels from the
> shelf, a month-wide streak wall under it, and — on the one day it mattered
> most — a PAST day sitting where the eye lands first, because a child who had
> read nothing today got no today column at all.

**Today always leads the shelf, even empty.** It is the only column the child
can act on. `Recent` synthesises an empty group for `studyDay` when the summary
has none, and past days follow behind it.

**One empty slot per story still owed.** The count is `target - count` from the
summary, floored at zero — the obligation, in the notation the child is already
looking at. It is known before a single cover has loaded, so the shelf's
geometry is settled at first paint and covers landing one by one never move it.

**A slot is a PLACE, not a control.** This panel is a view: no touch, no cursor,
no focus ring, and the only input in the room is the card reader. So the answer
to the screen's own question has to be somewhere a book can go, not something
that looks pressable — a recessed, book-shaped gap in the shelf, lit from
behind. Never a bordered tile, never a hover lift, nothing that has ever been
pressed. Only the FIRST slot is marked `--live` and breathes: the same "this is
the one you are filling next" the live pip drew.

### The live slot carries the idle clock

The session's own `idleTimeoutMs` rides every `session-open`, lands on the live
slot as `--slot-idle-ms`, and its light eases down across that window
(`reading-slot-idle-out`). Until this existed, the picking view had a countdown
and the winding-down view had a countdown, and the one view where the timeout
actually costs a child a read showed nothing at all.

Five things about it are load-bearing:

- **It is a PICTURE of the server's sweep and never the sweep itself.** The
  backend closes off `lastActivityAt`, which every tap moves and a stylesheet
  cannot see. Where the two disagree, the sweep wins, and nothing here may be
  read back as "how long is left".
- **The duration is the backend's number.** Hardcoding 120000 would make the
  screen lie to a child the first time the sweep is tuned. A `session-open`
  carrying no window gets neither the class nor the property, and draws no
  clock: a screen that cannot know the window must not draw a confident one.
- **It dims without going still.** The fade owns `filter`; the breath owns
  `box-shadow`. Written as a second set of `box-shadow` keyframes it would have
  overridden the breath outright — later animation wins the property — and the
  slot would have gone still instead of going dark. The cue that actually lands
  is the RATE: the filter multiplies the breath along with the base glow, so the
  pulse's amplitude collapses with it, and "still pulsing" vs "barely pulsing"
  reads across glances in a way absolute brightness does not.
- **It ends on an ember, not on nothing.** The floor is `brightness(0.25)`. At
  `0.06` the live slot became indistinguishable from the dead slots beside it
  for the last stretch of the window, so the shelf stopped naming the place a
  book goes exactly when the child was closest to losing the session. The slot's
  first duty is that place; the clock is its second job, and the second may not
  eat the first.
- **`prefers-reduced-motion` holds the lit state still** — no fade, no breath.
  Motion is the message here, so when motion is refused the message survives as
  a slot that is plainly lit.

**The fade re-arms on unmount, which is not obvious.** A CSS animation only
restarts on a NEW element. `Recent` returns null while there is nothing to draw,
and every `session-open` clears the summary before refetching it — so the shelf
unmounts and comes back as fresh elements, and the clock starts over. Make that
early return "helpful" by keeping the shelf mounted through a reload and the
fade silently stops restarting: the next child inherits the last one's spent
light. If that changes, key the slot on the session id instead.

### Two smaller repairs on the same shelf

- **Covers are requested at the size they are drawn.** `bookCovers` returned
  `/api/v1/info`'s raw proxied poster — 640x640 to 1336x1920 on this library —
  into a card that caps at 205 CSS px, leaving the browser a 3–9x bilinear
  downscale whose quality tracked each poster's happenstance resolution. That is
  why some covers looked smooth and others blocky in the same row. They now go
  through `sizedPlexImage` with the square `ART_BOX.readingShelf` box, so Plex
  resamples once, server-side and cached. The box is square because these are
  square audiobook sleeves in a square card: the win is the resample, not a crop.
- **The weekday label named the wrong day.** `recentDayLabel` parsed the study
  day at UTC midnight and then formatted it in LOCAL time, so anywhere west of
  Greenwich every heading was a day early — Wednesday's books sat under `TUE`
  while the streak wall six inches below had the same days right. A study day is
  a calendar date, not an instant; it is now formatted in the zone it was parsed
  in (`timeZone: 'UTC'`). The test pins a non-UTC zone, without which the
  assertion cannot fail.

## The streak wall

> **It lives at the close, not on the launch card** (moved 2026-09-11). Eight
> states encoded as colour with no key, no weekday header, and a ragged first
> row — the heaviest thing on the waiting screen after the covers, competing
> with the one element the child is meant to act on. A wall is for lingering
> over, and the waiting screen is the one screen nobody should linger on: it
> asks a question and wants an answer. The close is where there is nothing left
> to do but look, and it is the only moment a child sees today's square turn
> green. The surround rail and both ceremony tiers still mount the pips; only
> the launch card's copies of both are gone.

Four weeks, seven columns, one square per day, oldest first so today is the last
cell. **The number is books; the colour is whether the goal was met** — green
met, amber partial, grey missed, and near-transparent for a day nobody asked
about. An over-target day is the same green as an exactly-met one, deliberately:
a wall that graded volume would teach a child that meeting the goal is not
enough.

Non-school days come from the story-time enrollment's own `schedule`, judged by
`schoolCalendar#isSchoolDay` — the same function the rest of School uses. Reading
on a rest day still counts, so a Saturday story is a green square.

### A day off has its own square, and its own name

The wall had one way to say "nothing was asked of you" and used it for both a
Saturday and Christmas. `rest` recedes on purpose — greying weekends made a
normal week read as a broken streak — but that same near-invisible square then
swallowed Thanksgiving, and a child looking at a blank week in late November was
told nothing about why.

A [named day off](./term-grid.md#a-named-day-off) is now its own state, `exempt`,
drawn blue. `exempt` is the term grid's existing word for the same idea, so the
two surfaces share one state rather than inventing a second name for it, and
blue is neither the green of a met goal nor the amber of a partial one: it reads
as *not scored* rather than as a grade. The square carries the calendar's own
word for the day as its title, so it can say "Thanksgiving" instead of the
generic "a day off".

The name comes from the **household** calendar rather than the story-time
enrollment's schedule. A course may excuse a day for its own reasons; only the
house declares Christmas.

Reading on a holiday still counts. `met` and `partial` are checked before the
holiday, exactly as they already were for a rest day, because the agenda never
un-serves work a child actually did.

**Known limitation:** no historical target is stored, so every past day is judged
against the target as it stands today. A household that changes its daily target
re-colours its own past.

## How a day ends

The closing ceremony runs, and then the room winds down: twenty seconds with a
visible countdown that any tap, any card or any book cancels. If nobody
objects, the panel calls `POST /reading/session/end`, which closes the session
and applies the reader's **own declared end policy** — the same
`ReadingSessionService#onTimeout` path the idle sweep uses, so there is one way
to turn the TV off rather than two.

Before this, a finished day returned the child to the pick screen and the room
stayed lit until a two-minute idle timer noticed.

**And that is what kept happening anyway, until 2026-09-11.** The route called
`readingService.end()`, and `ReadingApiService` had no such method — so every
wind-down POST threw and `500`'d, the panel logged `wind-down-end-failed`, and
the room fell back to the idle timeout it was built to replace. The router suite
drove a recording stub, which is the right unit for "what does the router let
through" and precisely why a missing method on the real class sailed past; a
second suite now composes the production `ReadingApiService` over a real
`ReadingSessionService` and asserts the consequence — the session is gone, the
close is filed `day-done`, and the reader's own end policy ran.

`winding-down` counts as a rendered view for presentation ACK purposes. That is
load-bearing: the ACK is what lets `beginSwitch` accept a sibling's card, so a
wind-down that did not ACK would refuse every sibling until the idle timeout.

# Media App — Intent & Design

This is the design source-of-truth for the Media App: why it exists, what a user
can accomplish with it, and the high-level shape of the experience. It is written
to be sufficient to rebuild the app from scratch. Normative capability
requirements live in [`media-app-requirements.md`](./media-app-requirements.md);
wire-level contracts live in [`media-app-technical.md`](./media-app-technical.md).

---

## Item actions and minimum Undo

Item action owners share `executeItemAction`: leaf Play Now preserves the tail;
collection Play replaces in natural order with shuffle off; Shuffle replaces in
shuffled order with shuffle on; Play Next appends to the FIFO next band; Play First
inserts at its front; Add appends. Play on / Add on choose one-shot destinations
without changing the persistent aim. Content components expose additive action
callbacks and do not import Media implementation code.
Escape dismisses an open More menu first. After a menu action closes it,
Escape follows the outer search dismissal lifecycle instead of reopening More.
The dismiss stack preserves layer ownership for the entire key event: a layer
that closes before document bubbling cannot send that same Escape to view Back.
A Browse row's More menu registers as a managed dismiss layer (`onMenuOpenChange` on
`ResultRow`, `BrowseView`), so Escape closes the menu and does not also go Back.

Each operation has a tap identity and a ten-second Undo deadline. The selected
playback owner captures the prior native position and queue generations before
mutation, guards restoration by its applied revision, and rejects late delivery
after cancellation. Queue-only Undo preserves current native playback; playback
replacement Undo restores the prior position (live streams return to live edge).
Undo appears on the action's own outcome row in the outcome tray (below), a
separate row above the mini player, so the mini-player controls stay clickable
throughout the immediate ten-second Undo window.
Remote content operations retain WakeAndLoad readiness and progress handling;
cold-wake cancellation is coordinated before receiver claim. A claim/ACK alone
does not confirm playback: progress still requires authoritative owner state.

The ordinary-input queue journey covers the minimum Undo path; exact-build runtime
verification remains required before claiming acceptance.

## Per-item playback quality

For Plex video, Quality… in an item's More menu or Details sets optional
resolution, bitrate, forced conversion and Plex automatic-quality overrides for
that selected item in this tab. Saving does not start playback. Subsequent local
or remote play/queue actions carry those overrides; Use defaults clears them.

Quality… alongside the local or peeked playback controls applies to that current
queue visit. The owner captures position and pause state before replacing the
stream, preserving tracks, queue and device settings. The sheet refuses stale
targets and reports unconfirmed remote changes. These controls show requested
limits, not measured stream dimensions. See [Playback quality overrides](../player/playback-quality.md)
for the parameter contract and remediation ladder.

## One voice for outcomes

Every play, add, send, queue edit and playback problem reports through one
outcome system (`DispatchProvider` + `DispatchProgressTray`), the same way
whichever control started it. Each record is one attempt at one screen, keyed
`{attemptId, targetId}`, holding the frozen command it was made with.

- **This device:** a quiet, brief row naming the item and "here" ("Playing
  Arrival here", "Added Nova here · 2nd in queue"), with Undo while its
  ten-second window is open. No separate toast.
- **Another screen:** the row names the screen and shows its steps in words that
  fit the kind of screen ("Turning on TV…", "Waking the speaker…", "Getting
  ready…", "Loading…"). It stays visible in every area of the app until the
  outcome is known. Confirmed playback reads "▶ Playing on <screen>" with Steer
  it. A start that cannot be confirmed reads "It may not have started on
  <screen>" with Steer it and Try again, and stays until dismissed; a newer one
  for the same screen replaces it, and it clears itself when that screen reports
  the same item playing. The phase only moves forward (`cast/dispatchReducer.js`,
  Starting → Sent → may not have started → failed / not sent → Playing): a step
  that arrives late (the watchdog's timeout after the screen was already seen
  playing, a failure after the confirmation) is kept in the steps but cannot
  take a confirmed row back; "may not have started" still becomes Playing.
- **Still starting after the Undo window:** a far start that is still waking or
  loading offers Stop (that screen's Stop, which keeps its queue), so a mis-sent
  cold wake can be aborted from the sending device.
- **Problems** never clear on their own. A press that never reached the screen
  reads "Not sent to <screen>" and is never replayed later: Media asks the
  backend for no deferred retry, and a screen with no connected receiver is not
  called "sent". Every failure has its own Retry, which replays exactly that
  attempt (same item, same screen), and "Another screen…" to send that attempt
  elsewhere. Several failures stay separate.
- **Local playback failures:** when an item on this device stops making progress
  or the Player gives up on it, it is skipped and a notice names the item, this
  device and what plays instead. The mini player shows a problem sign until
  playback is moving again. A file the server refuses to read is waited out
  first: after 3 s a notice reads "Waiting for <title> — the file is being
  repaired" (Skip now, Retry) — those words only for a refused source; a video
  held for any other reason (the stall ladder gave up) reads "<title> stopped
  loading"; it resumes if the file comes back, or after 60 s
  is skipped as "file unavailable". If the next item also waits within 60 s,
  Media holds on it with one "Library unavailable" notice instead of skipping
  through the queue.
- **Never in the way:** notices float over the page just above the mini player
  (or tab bar). They take no page space, move nothing when they appear, and
  only their own buttons take taps, so the handle's controls stay reachable.
- Screen readers hear the newest outcome through one polite live region.

## Pinning to the home screen on the phone app

Inside the household's Android phone app, Now Playing shows one more secondary
button beside Quality…: **Add to home screen** (`shell/AddToHomeScreenButton.jsx`).
Everywhere else (ordinary browsers, kiosks, a frame) it is not drawn: it
appears only while `canPinMedia()` from `frontend/src/lib/fkb.js` answers
`true`, asked when Now Playing mounts and again whenever the item changes.

**What it pins** (`shell/homeScreenPin.js` `pinTarget`). The playlist, album
or show the item was played from, so one tap on the home screen plays the
whole thing: a container expanded into the queue gives each child its
`containerContentId` next to `containerTitle`, and Now Playing pins that id
under that title. A nested season pins the show that was played, not the
season. An item played on its own (nothing contains it) pins the item. The id
is always one the app already uses (`source:localId`). An id that is a URL,
has a URL-scheme source, an empty, `.` or `..` segment, a backslash, a bar, a
control character or a modifier segment (`shuffle`, `playable`, `launchable`,
`recent_on_top`, `expand`) is never sent: the container falls back to the item,
and with neither the button is not drawn.

**The label** is the title with control, format, bidi, zero-width,
separator and private-use characters removed (control characters and
separators become a space), whitespace collapsed, trimmed, and cut to 40 code
points without splitting a grapheme. A raw id is never used as a label.

**The outcome** goes through the one outcome tray, with no Retry:

| Phone's answer | Row |
|---|---|
| `accepted: true` (Android's own dialog is showing) | "Confirm on your phone's dialog" (a brief row; it never says "Added", because the phone does not report whether the owner confirmed) |
| `rate_limited` | "One moment, then try again" |
| `launcher_cannot_pin` | "This phone's home screen can't add shortcuts" |
| `limit_reached` (the phone already keeps 24 pinned media actions) | "Too many home screen shortcuts; remove one first" |
| any other reason | "Couldn't add to home screen" |

A refusal stays until dismissed, like every problem row. The button is
disabled for five seconds after a tap, the same window in which the phone
refuses a second request. The log carries the kind (`container` or `item`)
and the outcome (`media` events `home-screen-pin.shown`,
`home-screen-pin.requested`, and `fkb.pinMedia.result`), never the content id
or the label.

## Keeping your place

A reload or crash restores what was playing, its spot, its queue, repeat and
shuffle, the aim (which does not expire) and the area of the
app — **paused**. Nothing loads or sounds until Play: the Player is not mounted
for a restored session until the person presses Play, and then it starts at the
restored spot. Saved data from an older version or in a broken shape is
discarded and the app starts clean. A network loss that lasts more than three
seconds shows a quiet "Reconnecting…" note; the app never reloads itself.

**Start fresh** (Settings, from any area) lists exactly what it will clear on this
device — what's playing, the queue, the spot, the aim — each ticked and each
keepable, and changes nothing until confirmed. The spot can be kept only with
what's playing. Clearing everything starts a new session. Other screens are
never touched.

## Steering: the handle and the one controls surface

This device's Now Playing and every screen's Remote show the **same controls
in the same layout** (`shell/TransportBar.jsx`): one bar under the seek bar,
in three zones aligned to the picture — the title (expanded video only), the
transport in the centre (prev · back 10 s · amber play/pause · forward 10 s ·
next), and at the end volume (a short slider on a pointer device, −/+ steps on
touch, never both; the level is a tooltip and aria value), Subtitles / Audio
chips, ⚙ (Speed, which cycles 1× → 1.25× → 1.5× → 2× → 0.75×, and Quality…),
**Play on…** (a screen's Remote: Move to…) and **More ⋯** (Stop, then the
session settings below). The bar shows speed only when it is not 1×. Speed works the same on a screen's Remote (peek): it is sent to the screen and its Player plays at it; the label shows the asked rate until the screen reports it, so quick presses step 1.25× → 1.5× → 2× (see **Intent versus actual** below). A
control a screen can't offer is shown unavailable with a short reason (inside
its menu), never hidden. Targets are 40 px on a pointer device, 44 px on touch.

### Intent versus actual (a screen's Remote)

The shared contract is the phone app's: `__docs/reference/android/phone.md`, the
bullet **Intent versus actual** (`Intent<T>`). The web counterpart is
`peek/intent.js`: one machine per control, kept in **one store per
PeekProvider** (`createIntentStore`), so every surface that shows a screen reads
the same intent (`useIntent(deviceId, control)`, `store.view(deviceId, control)`).
A control is used with `store.open(deviceId, control, { value, read, matches,
send, words })`; adopting another control is that call plus its tolerance.

- **States.** *Sent* (the first 300 ms: the intent, no cue), *Pending* (the
  intent with a quiet cue: "Seeking to 8:56…", "Setting speed to 1.5×…"),
  *Catching up* (the screen reports buffering), *Lost* (the screen is stale or
  offline, or its ack never came while it was: the intent greyed, "Can't reach
  Office · trying"; the timeout waits for contact), *Contradicted* (for 4 s: the
  actual, with plain words: "Office didn't move to 8:56", "Office didn't change
  speed"), *Changed elsewhere* (for 4 s: the actual, with "Changed by <who>").
- **Changed elsewhere.** A screen writes a note (`snapshot.controls.notes`:
  `{ id, kind, origin, count, at, label, putBack }`, screen-host
  `screenSessionControls.js`) for each remote command that paused, stopped,
  replaced or moved its playback. The store (`createIntentStore`'s
  `elsewhere: elsewhereNotes` and `selfIds`, wired by PeekProvider and a
  controller's own store) reads them on every report: a note ends an open
  intent with "Changed by <who>" when it is new since the intent opened, came
  from another device (its `origin.id` is neither this device's command
  origin nor its `X-Daylight-Device` id, which the backend records ahead of
  the body's: `selfOriginIds`),
  was made after the command applied (its `at` against the ack's `appliedAt`,
  both the screen's clock; with no stamps, first seen here after the ack; a
  note before the ack waits for it), and the report does not already show what
  was asked (then the report closes it quietly). The who is the note's own:
  the name in its label ("Paused by the TV remote" → "Changed by the TV
  remote"; the screen has already turned a raw id into a name or "another
  device"), else its origin's name, else "someone else". A note does not say
  which control it changed, so each kind maps to the controls it can only have
  changed (`NOTE_CONTROLS` in `peek/intentControls.js`): *paused* →
  play/pause; *stopped* and *moved* → play/pause, the item and the queue;
  *replaced* → those and Stop; *Shown briefly* → none. So a queue replaced by
  another sender during an open queue edit reads "Changed by Kitchen tablet",
  not "Office didn't take that change". Limits: a queue move or remove, a
  volume, a toggle, a seek, or anything pressed on the screen itself (its own
  remote or keyboard) writes no note, so those still end on the report
  (contradicted, or closed when it matches).
- **Stamp.** The screen's ack carries `appliedAt` (`peek/ackRouter.js` keeps it)
  and each report its own `ts` (the fleet store keeps it as `reportedAt`, with
  `replayed` for a server replay); both are on the screen's clock. A report
  stamped before `appliedAt`, one that arrives before the ack, or a replay can
  neither close nor contradict the intent.
- **Close / contradict.** The first fresh report within the control's tolerance
  closes it (seek ±3 s, or past the target by no more than the play since;
  speed equal; volume ±2; shuffle, repeat, toggles and the
  end-of-queue choice equal; tracks equal on the ids asked; quality equal; a
  note's Put it back when its offer is gone; sleep the same mode and minutes ±1; the item the
  queue item asked for, or any other item when the next one cannot be known). A fresh report that still differs 4 s after the ack, a refused
  ack, or 15 s (30 s while buffering) contradicts it. The newest intent replaces
  the older one silently; a late answer to the older command is ignored.
- **Cue versus words.** One rule, in `peek/intent.js` beside `showsIntent`:
  `intentCue(view)` is the quiet cue while the gap is open and the screen is
  reachable (Pending, Catching up); `intentWords(view)` is what shows: Lost's
  "Can't reach Office · trying" and the words after a contradiction or a
  change elsewhere. The two never hold text at once. Control panels (the bar,
  the queue, the session controls, the end-of-queue choice, the Play on…
  row's volume, the track chips, the music behind) announce the cue only
  (`media-sr-only`, `role="status"`) and show the words; line surfaces (the
  handle, the Devices card, the Home rows, "On <screen>") show either
  (`intentWords(v) ?? intentCue(v)`). `data-intent` is drawn from
  `showsIntent(view.state)`. **Each gap has one live region**: the item's cue
  and words belong to the Remote's hero status line alone (the queue only
  marks the asked row), except while the countdown banner owns them
  (`countdownOwnsItem`: a countdown is reported, or its Cancel intent is open
  or saying words), so a Next in Peek is announced once.
- **Logs.** `peek/intentLog.js` writes each store event as
  `peek.intent.<opened|closed|contradicted|timeout|superseded>` with
  `{ deviceId, control, target, actual, ms }`, plus `outcome`, `reason`,
  `by`, a refusal's `code` and, for a change elsewhere, `origin` (the name).
- **Per-control specs** live in `peek/intentControls.js`: `CONTROL_SPECS[control]
  = { read(snap), matches(actual, target), words: { pending, contradicted } }`,
  opened as `store.open(deviceId, control, { ...CONTROL_SPECS[control], value,
  send })`. Words name the screen through the store's `nameOf` ("Office is
  still paused").
- **Ser.** `createSerializer()` (same file; each controller owns one) gives
  `serialize(deviceId, control, fn)`, which keeps one send in
  flight per screen and control; of the presses made meanwhile only the newest
  is sent once it settles, and one queued longer than 5 s is dropped: its
  intent reads "Too slow to send; try again". Play/pause, the music's
  play/pause, volume, shuffle, repeat, the session toggles, sleep and the
  end-of-queue choice use it. Next, Previous, a jump, the countdown's Play now
  and Cancel and the music's Next song do not: each Next is a step, so every
  press goes out. A Stop cancels a play/pause
  still waiting in the lane (`serialize.cancel`), so a Resume queued behind a
  Pause never goes out after the Stop. Space on an aimed screen decides from
  the open intent (`valueOr`) and sends `transport.toggle()`, so two quick
  presses send pause then play.
- **Wired** for seek (drag and keyboard), the ±10 s steps (they step from the
  held target, `intent.value ?? actual`), speed, and:
  - **Seek-bar arrows.** Arrow keys step 5 s from the open seek intent's
    target (`valueOr(deviceId, 'seek', <the drawn position>)`), so three
    presses during a held seek land 15 s on even while the screen plays.
    Home and End go to the start and the end.
  - **Line up with <other>** seeks through the controller's `seekAbs`, which
    opens the seek intent. A press while that intent still holds the same
    spot (within the seek tolerance, counting the play since) sends nothing
    more (`line-up.held`, debug), so a double tap sends one seek; the button
    stays enabled, and a press to a different spot is a newer seek.
  - **Play/pause** (`playState`, `'playing' | 'paused'`; equal, with buffering
    and stalled counting as playing) on every surface that shows a screen:
    the Remote's play button, the bottom-bar handle, the Devices card, the
    Home "Playing now" row, and "On <screen>" Pause / Resume on tiles, the
    info view and search rows (`fleet/usePlayingOn.js`). All read the one
    intent, so a press on any of them shows on the others at once and
    supersedes theirs; `transport.toggle()` toggles from the open intent, so
    two quick taps send pause then play. Nothing is disabled while it is
    open. The button carries `data-intent` (a dashed ring while pending, grey
    while Lost), the handle and the card say the cue ("Pausing Office…",
    "Can't reach Office · trying"), and a refused or unmet one says "Office is
    still playing" / "Office is still paused". The handle stays up while a
    screen it is pausing is out of touch.
  - **Stop** (`stop`, `true`; met when nothing is current or the screen
    reports stopped / idle) on the same surfaces: the Home row hides at once,
    the card drops its transport buttons, the handle goes (handleStop.js), and
    a stop the screen did not carry out brings them back with "Office didn't
    stop". A play or pause ends an open stop quietly, and a stop an open
    play/pause, Next or queue edit (as a Move to's source does), so a Next
    pressed just before Stop never reads "Office stayed on One" once the
    screen stops (Remote and browser targets alike). The handle says the stop first ("Stopping Office…" while it
    shows, then "Office didn't stop").
  - **Move to…** (`shell/MoveToMenu.jsx`, `cast/screenMove.js`): once the
    source's claim is OK, the source gets a `stop` intent (`showSourceStopping`),
    so its handle, Remote and card read "Stopping Kitchen…" until its own
    report says it stopped, or "Kitchen didn't stop" after 15 s. The claim has
    already stopped the source (`transport stop`, intent `move`, so the people
    there see "Moved by …"), so the intent's send is a no-op ack: no second
    stop and no second note. A play/pause, Next or queue edit still open on
    the source ends quietly (not as a refusal once it stops). Nothing opens when the source already reports
    stopped by the time the claim answers, or when the claim is refused (the
    move's own outcome says the source kept playing). Logged as
    `screen-move.source-stopping`.
  - **The music behind a slideshow**, its play/pause (`music`, from
    `snapshot.controls.musicBehind.state`; equal, with loading and buffering
    counting as playing, so the button stays Pause while the asked music
    loads). Its pending cue is announced only; Lost and the words show.
  - **Volume** (`volume`, 0–100 from `snapshot.config.volume`; met within ±2)
    on the Remote's slider and −/+ steps and the Play on… row's − 40 % +
    (`RowVolume`), one intent shared by all three. A step counts from the
    asked level (`valueOr`), so three − taps from 40 send 30, 20, 10. A drag
    on the slider is one gesture: while the pointer is down the thumb is the
    finger's (local drag state), sends are rate-limited in the slider to one
    per 150 ms (`VOLUME_DRAG_THROTTLE_MS`, an input rate, not an intent
    timing), each opening a newer intent that supersedes the last, and the
    last value always goes out; after release the thumb shows the intent until
    the screen confirms it. Cues name the screen ("Setting Office's volume to
    20%…"), a refused or unmet one says "Office's volume didn't change" and
    shows the actual, and Lost greys the level. Another browser as the target
    (`BrowserSessionController`) opens the same intent.
  - **Shuffle and Repeat** in the queue's toolbar (`shuffle`, from
    `snapshot.config.shuffle`; `repeat`, `'off' | 'all' | 'one'` from
    `snapshot.config.repeat`; both equal). The button shows the asked value
    and the next press decides from it (`valueOr`, read at the press), so two
    quick Shuffle taps send true then false and two Repeat taps all then one
    (off → all → one → off). Cues: "Turning shuffle on for Office…", "Setting
    Office to repeat all…"; words: "Office didn't change shuffle" / "…repeat".
    Another browser as the target opens the same intents.
  - **Stop after this one** and **Queue what others send** in More ⋯
    (`toggle:stopAfterCurrent`, `toggle:addOnly`, from
    `snapshot.controls.stopAfterCurrent` / `.addOnly`; equal). The check shows
    at once and the menu (held open) shows the asked state; a second tap sends
    the opposite of what shows. Words: "Office didn't change Stop after this
    one". The Devices row's "Queue what others send is on" notice
    (`house/RowExtras.jsx` `AddOnlyNotice`) reads the same `toggle:addOnly`
    intent: its Turn off hides the notice at once (it comes back if the screen
    refuses), and the button is never disabled while it is pending.
  - **Sleep timer** (`sleep`: `{ mode: 'minutes', minutes }`, `{ mode:
    'atEnd' }`, or `null` for off, from `snapshot.controls.sleepTimer`; mode
    equal, minutes within ±1). While it is open the menu shows the asked timer
    counted from the press ("Sleep in 30:00" at once, `shownSleepTimer`), or
    "Sleep timer" at once after Turn off. Words: "Office's sleep timer didn't
    change".
  - **When the queue ends** (`endOfQueue`, from `snapshot.controls.endOfQueue`;
    equal). The chosen dot shows at once and does not snap back after the ack;
    the options are never disabled while one is pending. Words: "Office didn't
    change what happens when the queue ends".
  - **The item: Next, Previous, a queue jump and the countdown's Play now**
    (`item`: `{ queueItemId|null, contentId, title, fromQueueItemId,
    fromContentId }`, read from `snapshot.currentItem`; a screen publishes
    it without a queueItemId, so that is taken from the current queue row
    when the row holds the same content). The item asked for
    shows at once: the handle's and the Remote's title (art and subtitle too
    when its queue entry is known), "Now" on its queue row (the list itself
    stays on the reported item, so rows do not jump), and the bar's
    Previous / Next count from it (`shownQueueIndex`). The target is the
    neighbour the screen would pick (`stepItemTarget`, the way
    `session/advancement.js` advances: its published plan, an Up Next item,
    else the next in the list, wrapping only under repeat all; Previous never
    wraps). A shuffled Next without a plan cannot be known: its target is
    null and it is met by any item but the one it stepped from; the Remote's
    hero then stays on the current item and its status line says "Starting
    the next item on Office…". It closes on
    the queue item asked for, so a duration or picture arriving for the old
    item never closes it (the old status overlay did). **A second Next steps
    from the first**: from its target when known, else from the item the
    first stepped from (so it still means "not that one"). Next and Previous
    are not serialized: every press goes out. Cue "Starting Two…"; words
    "Office stayed on One" (or "Office didn't start Two" when nothing plays).
    The handle and the Remote's hero status line say them; in the Remote the
    status line is their one live region (the queue marks the row only), and
    the countdown banner instead while it owns the item (Play now).
    Another browser as the target opens the same intent.
  - **A new item** (the item intent's close, or any other change of the
    current queue item) resets the old item's `seek`, `tracks` and `quality`
    intents with no words; open play/pause and volume intents stay.
  - **The countdown's Cancel** (`countdown`, `false`; met when
    `snapshot.controls.countdown` is null) hides the banner at once; Play now
    (the `item` intent, for the countdown's next) hides it too. A refusal
    brings the banner back with "Office didn't cancel the countdown" (or the
    item's words).
  - **The music behind's Next song** (`musicTrack`, `{ fromTrack }`, met by
    any other track title).
  - **Queue edits: Move up / Move down, Remove and Clear** (`queue`: the asked
    queue, `{ items, currentIndex, upNextCount, edited }`, read from
    `snapshot.queue`; met by a report with the same queue item ids in the same
    order). The rows show the new order at once (`queueEditTarget` runs the
    screen's own `session/queueOps.js` reorder / remove / clear on the open
    intent's order, else the reported one), so a removed row is gone and a
    cleared queue is empty before the screen answers, and the moved or removed
    row carries `data-intent`. **A second edit steps from the first**: Move
    down twice moves a row two places (its neighbour is read from the open
    intent at the press, `valueOr`), and a second Remove acts on a row still
    shown. Edits are not serialized: every one is sent. The screen's ack
    carries no queue revision (the screen's `appliedRevision` stays in its
    item-action ledger and is not put in the device ack), so the order is
    compared alone; the store's stamp rule already keeps a report before the
    ack, or stamped before `appliedAt`, from closing or contradicting it. A
    refused or unmet edit puts the rows back with "Office didn't take that
    change" (Android `afterMove` / `afterRemove`). Remove and Clear still go
    through the item-action route and the one outcome system with its Undo.
    **An Undo of an edit is itself the newest queue intent**: the controller
    keeps the recent edits (each for its Undo window, tap + 10 s, with the
    order it stepped from; the log is rebased only once the screen takes an
    Undo, so a refused one leaves it as it was) and
    shows what the screen's undo does: that edit's starting order with the
    later edits applied again (`session/undoLedger.js` restores, the owner
    re-applies). Remove q3, Remove q4, Undo q3 shows q3 back and q4 still gone
    at once, and closes with no words on the screen's report of that order. A
    screen that refuses the Undo (`UNDO_SUPERSEDED`, a later edit already
    applied) contradicts it, which puts its order back with "Office didn't take
    that change"; the Undo's own caller still gets the refusal. An Undo of
    something that was not a logged queue edit is sent as before. An Add,
    Play next, Play now or other item action sent from the same Remote ends an
    open edit quietly (it changes the order the edit asked for, and must not
    read as refused). While an edit is open the rows are the asked order but
    "Now" is the screen's reported current row found in it, so a natural
    advance during the gap still shows. Another browser as the target opens
    the same intent.
  - **Subtitles / Audio** (`tracks`: the ids asked for, `{ audio?, subtitle? }`
    with subtitles off as `null`, read from `snapshot.controls.tracks.selected`;
    met when the selection has each id the target names). The bar's chips
    (`TrackButtons`, the only place the Remote shows tracks) and the panel
    variant show the asked track at once (`shownTracks`), with `data-intent` (a
    dashed ring while pending, grey while Lost) and an announced cue
    ("Changing Office's subtitles…"). A pick during an open one merges into it
    (`tracksAsked`), so a subtitle and then an audio pick both show. Sends go
    through Ser with one lane per kind, so only the newest subtitle (or audio)
    pick goes out and each body carries only the asked field. **A refusal says
    why in the bar too** (M28): the screen's ack code now rides on the
    rejection (`peek/ackRouter.js` puts `code` on the error, and the store
    hands it to the words as `code`), so an `UNKNOWN_TRACK` reads "That track
    isn't available on Office" under the bar (TransportBar), and any other
    "Office didn't take that change"; the panel variant shows the same words
    instead of its own copy. Reset with no words when the item changes.
    Limit: the two kinds share one intent, so a subtitle pick the screen
    refuses after a newer audio pick has superseded it loses its reason; the
    newer intent then contradicts with the generic "Office didn't take that
    change" once a report still lacks the subtitle. The pending cue names both
    when both are asked ("Changing Office's audio and subtitles…"). This
    device's own chips keep sending one microtask after the press.
  - **Quality…** (`quality`: the normalized quality asked for, read from the
    current item, whose quality fields playerSessionBridge spreads onto
    `currentItem`, with `qualityOverrides` once a change replaced them; met
    equal). The sheet still closes on the ack, but a sheet reopened before the
    screen reports the change starts from the asked quality
    (`controller.quality.asked()`, read in `PlaybackQualityProvider`'s
    `openForPlayback`). Sent through Ser; words "Office's playback quality
    didn't change" (or the screen's reason for `QUALITY_UNSUPPORTED` /
    `PLAYBACK_CHANGED`). Reset with no words when the item changes. Another
    browser as the target opens the same intent (and resets it on a new item).
  - **Put it back** on a screen note (`putBack:<noteId>`, `false` asked; met
    once that note no longer offers Put it back: a screen keeps the note and
    publishes its `putBack` as null, or the note ages out; `putBackSpec`,
    `controlSpec`). The Remote's note (`SessionControlsPanel`) and the Devices
    row (`house/RowExtras.jsx` `RowNotes`) hide the button at once, so a second
    press is never offered, and keep it hidden past the ack until the screen's
    report drops the offer. Cue "Putting it back on Office…". A refusal brings
    the button back with words on the Remote's note: for the screen's
    `PUT_BACK_UNAVAILABLE` (its error text is "Nothing to put back") "Can't put
    it back on Office: something newer is playing there, or it was too long
    ago", else "Office didn't put it back"; the outcome tray gives the same
    reason on both (`PUT_BACK_REASONS`, shared with `house/screenActions.js`). Single-shot: not serialized. The "Put back" outcome is still recorded
    on the ack.
  The session controls above send through Ser, one lane per control, so no
  session control waits for another: the session runner no longer has a
  single `busy` slot, and Cancel on the next-episode countdown goes out while
  Play now is still in flight. Put it back keeps a per-action guard against a
  double send only for a controller without an intent store (its intent hides
  the button otherwise).
  A refusal still also records the failure through the outcome system. A
  queued press that a newer one replaced before it was sent logs
  `session-controls.superseded`, not `session-controls.result`. This device's
  own controls (the local session, no intents) run the same surfaces; they
  differ only in no longer being disabled while a command settles, since the
  shared `busy` guard is gone. Local commands apply synchronously, so a second
  press acts on the state the first already set.
  Peek no longer uses `useStatusOverlay` at all (play/pause, Stop, Next and
  Previous are intents; the hook stays for the playback-hub admin). The rest
  adopt the same store later.
- **Seek bar.** While a seek is held the bar, thumb and elapsed time show the
  target (counting on while the screen plays), the cue takes the time-remaining
  slot, and the elapsed time pulses softly (a step between two solid colours,
  none under reduced motion); *Lost* draws the fill and thumb solid grey. After
  a contradiction the words show under the bar, unless a command failure
  already says why.
- **Between reports** (no gap open) the position glides (`peek/positionClock.js`,
  the phone's PositionClock): it counts on at the reported rate, a report less
  than a second off is absorbed over at least 400 ms, and a larger one snaps. A
  held seek that closes hands back the same way.
- **One clock on every surface.** Each remote controller exposes
  `clock.read(at)`: the drawn position (a held seek while open, else the
  screen's clock), null until the screen has reported one. While the screen
  is stale or offline the clock (and a held seek) stops where it stands until
  it is heard again. Another browser as the target (`BrowserSessionController`)
  runs the same clock and the same `seek` intent (`CONTROL_SPECS.seek`): its
  seek bar counts on between reports, a seek is held at the target, a ±10 s
  steps from the held target, and Line up and the arrows behave as on a
  screen. The Devices card and the Home "Playing now" row read the clock once
  a second while the screen plays (`peek/useDevicePosition.js`: one interval
  per mounted card or row, cleared on unmount, none while paused or offline)
  and re-render at once when the seek intent changes. Only a card or row with
  an item reads it; this device's own card (`isLocal`, or the fleet identity's
  id) carries its last report forward instead (`cast/reportedSpot.js`).
- **Logs:** `peek.intent.opened|closed|contradicted|timeout|superseded`
  `{deviceId, control, target, actual, ms}` (`closed` adds `outcome`).

- **Sleep timer** (More ⋯; its choices open in place). Stop in 15/30/45/60/90 minutes, or at the end of this
  item. The time left shows on the controls and on the handle (the mini
  player). A minutes timer fades out over its last 10 s. Afterwards the
  controls offer **Continue where it stopped** (this device pauses, so it is
  plain Play; after an at-end sleep the item is finished, so it reads **Play
  it again**) and **Continue from m:ss, where the timer was set**. The offer
  goes as soon as anything new starts here. An armed minutes timer survives
  closing the page: it keeps its deadline, or, if it came due meanwhile,
  leaves the Continue offer. On a screen the timer stops it with its queue
  kept; its Remote offers the "where the timer was set" choice. The fade
  uses the element volume, so on iOS Safari (read-only media volume) the
  timer just pauses. During the fade the screen itself offers **Keep
  playing**: OK there cancels the timer and restores the volume.
- **Next episode.** At the natural end of an episode whose next queue item is
  also an episode, a 10-second countdown names the next one, with **Play
  now** and **Cancel** (Cancel stays on the finished episode, queue kept).
  **Stop after this one** stops at the end of the current item, once.
- **When the queue ends** (bottom of the queue, with the current choice):
  **Stop**, **Repeat the queue**, or **Keep similar playing** — the next few
  items from the finished item's show/season (episodes) or artist/album
  (music), never-played first, then not played this week; never the whole
  library. Items it adds are marked "added automatically"; it stops by itself
  after about two unattended hours, and says "Nothing similar left" when it
  runs out. A screen that can power itself off also offers **Turn off**: when
  the queue plays through, the screen turns off. **Casting to such a screen
  starts on Turn off** — search, pick an episode, play it on the office
  screen, and the screen goes off when it is done; change the choice here
  for that session. These modes belong to the session: a new start resets them.
- **Add only**, shown everywhere as **"Queue what others send"** (a screen's
  Remote; one label source, `controller/addOnlyCopy.js`): one step on or off. On this device it is
  shown unavailable, with the reason (it belongs to a screen other devices
  play to). While on, Play from
  any other device is added to that screen's queue instead of replacing it,
  and the sender reads "Added <item> to the queue on <screen> · Nth in
  line". Automations still play. Anyone can turn it off.
- **Notes and Put it back.** When a device pauses, stops, replaces or moves a
  screen's playback, that screen shows "Paused by <device>" (repeats grouped,
  volume never noted). `<device>` is a real name or a configured device id
  read as a name ("Office TV"); a browser nobody has named, a made-up
  "Browser 4778f429" or any hash reads "another device" — an id never
  reaches a screen. The screen shows no repeat count; every device's Remote for that screen lists the
  same notes — so a speaker that can't show a note is still covered. For
  10 s, **Put it back** restores the item, its spot and its queue, from the
  screen or from any Remote.
- **Add to this queue** (a screen's Remote) opens the one search pointed at
  that screen for a single addition; the aim does not change.
- **Switch screen** (a screen's Remote, top of the controls) lists every other
  screen: one tap moves the Remote to it. The aim is never changed by
  switching, and Back returns to the Remote you left.
- **Shuffle, Repeat and the volume steps** on a screen's Remote take effect on
  that screen: its own state changes and the Remote shows it. They never
  interrupt what is playing. Shuffle plays the queued items after the current
  one (and any placed Up Next) in a random order without changing the listed
  order; turning it off plays them in the listed order again. **Move up/down**
  on a screen's queue reorders it and is undoable like Remove and Clear. A live
  channel has no queue panel (it is one thing, with no position).
- **Move to…** (a screen's Remote) lists **This device** and the other
  screens that can play what is on there (a film never goes to a speaker),
  the usual ones first, three before More (see [Long lists](#long-lists)). The destination picks up at the same moment; only once it has
  started is the original stopped (it shows "Moved by …"). If the
  destination can't confirm, the original keeps playing and the outcome says
  so. Moving to this device opens Now Playing when the original Remote visit
  is still active. After navigation or a screen change, the move completes
  in the playing session and the selected view stays in place. The outcome
  tray keeps the move pending until the source stop resolves.
- **Play on a screen** (fling). While something plays (or is paused) on this
  device, the handle carries one cast icon: **Play on a screen** (Now Playing
  has its one **Play on…** button, which opens the full picker instead). It opens a short list of screens (the Move to… list: content
  screens, never browsers); one tap on a screen starts the same item there —
  no search, no menus. The screen starts **from the beginning**. Once this
  device is past 10% of the item, the panel also offers **Start where I am
  (m:ss)**; the beginning stays first and selected. Live items never ask. It
  is the same hand-off as Now Playing's **Play on…**: the screen
  adopts first (waking it if it is idle), and only then does this device
  stop, so there are never two copies. If the screen does not confirm, this
  device keeps playing and the panel says so ("Office TV did not confirm.
  Still playing here."), with the screens still there to try again; the tray
  records the outcome either way. It starts **playing** there even if it was
  paused here. Like Move to…, the whole local queue goes with it: the screen
  starts this item and carries on with what follows. On a phone the handle
  hides Next when there is nothing next, so the title keeps its width.
- **Several screens.** The screen picker's **Choose several screens** aims at
  more than one; the aim then reads "Kitchen + Living Room". Screens chosen
  in the same room, or in rooms marked as neighbours in screen admin, warn
  that they can drift apart audibly. Each screen gets
  its own progress and outcome, Add to queue adds to each, and they are
  steered separately; when two play the same item, either Remote (and Now
  Playing) offers **Line up with <other>**, which seeks it to the other's
  spot.
- **Lock screen.** Playback on this device shows its title, show and artwork
  in the system media controls (lock screen, notification), with play/pause,
  next/previous and seek — the same commands as the app's own buttons.
- **Live content** (STEER.4a/AC3). Where a position would be, a live item
  shows a **LIVE** badge and **Go to live**: one 44 px button, on this device
  and on any screen's Remote. It moves playback to the live edge (the newest
  moment the stream can show) and keeps it playing. Pausing a live stream
  lets it fall behind; Go to live is the way back. The screen publishes
  `isLive` for its item, so a Remote shows the same thing.
- **The handle for another screen** (STEER.1a/AC4). Besides this device's own
  handle, a second slim bar names the screen you most recently sent to or
  steered ("Living Room TV · Playing", the title) with one Pause/Resume
  button, in every part of the app — so pausing the TV when the phone rings
  is one tap. Tapping the title opens that screen's full controls, and the
  bar steps aside while they are open. It exists only while that screen is
  playing or paused; it is never a notice and never covers content.
- **Search keeps its words after a one-shot Play on… / Add on…** (FIND.1a/AC5).
  The tablet and laptop dock search stays open with the typed words, the
  narrowing and the results while the screen picker is open and after it
  closes, as the phone's search does.
- **The screen picker** (`cast/DispatchTargetPicker.jsx`: Play on…, Add on…,
  Show on…, Show briefly on…, the Cast popover, Now Playing's hand-off and the
  destination sheet). One heading names the item ("Play Sonic the Hedgehog
  on…"). Each screen is one row: a monochrome icon for its kind (TV, desktop,
  tablet, speaker, browser — `deviceGlyph()`), its name, and one muted line
  "Room · status" in the same shape on every row (`pickerStatus()`: Ready,
  Off, Playing: <title>, Paused: <title>). The screen this browser usually
  uses for this kind of thing comes first with a quiet **Usual** tag. Speakers,
  headphones and the phone app are not rows here: they wait in the collapsed
  **Speakers and headphones (N)** section below the screens (disabled for a
  film). Three
  screens show; asleep screens and browser tabs wait under **More (k)** (see
  [Long lists](#long-lists)). **A tap
  is the send.** A screen that is playing something asks in its own row —
  "Replace Arrival? [Play here instead]" — and a second tap on that row also
  sends; a brief show, an Add and the destination sheet never ask, because
  nothing is replaced. This device is never listed among the screens: it sits
  last under a hairline as **Here (this Mac)** ("Here" when the browser has
  no name), with what it is playing; choosing it runs the item on this
  device's own session. **Choose several screens** is a quiet text button at
  the foot; only then do the rows take checkmarks and a confirm button
  ("Play on Office Screen + Living Room TV") appear.
- **Play on… while something plays here** (PLACE.6a/AC2). The picker shows
  one switch under Here, **Stop it here** (on = Move, off = keep playing here
  too), pre-set to the choice made last time; changing it is remembered. A
  tap on a screen still sends at once. Keep leaves this device playing. Move
  stops this device only after the screen has **confirmed it is playing** — a
  screen that fails or never confirms leaves this device playing. Hand-off
  from Now Playing uses the same switch.
- **Move here from the house** (HOUSE.2a/AC4, PLACE.7a/AC1). Every playing
  row in Devices carries **Move here** next to Pause and Stop (not on this
  device's own row; disabled with the reason when the screen carries no
  playback-owner identity). It is the same failure-safe move as Home's
  "Now on <screen>": this device starts the same item at the same moment with
  the same queue, and only then is the screen stopped; if it cannot start
  here, the outcome says why and the screen keeps playing. The confirmation
  says where it came from: "Moved <item> here from <screen>" (PLACE.7a/AC3).
- **Whole collections say how many** (PLAY.2a/AC3, PLAY.7a/AC2). Playing,
  shuffling or adding an album, show or playlist confirms with the number of
  items that went there ("Added <collection> (6 items) to <screen>"); a single
  item reads as before.
- **Undo has its own confirmation** (RELY.1a/AC1). Putting a removed item back reads "Put back <item> here", putting a cleared queue back reads
  "Put the queue back here"; undoing an add or a start
  reads "Took back <item> …". The window for the Undo itself is unchanged.
- **Failures a screen raises itself** (RELY.5a/AC4). When a screen you sent
  to or steer gives up on an item and skips (or stops), the outcome tray on
  your device says so — the item, the screen and what plays instead — with
  Retry, wherever you are in the app.
## Subtitles, Show briefly, and music behind a slideshow

These live in the one set of playback controls, so they work the same for
playback on this device and for any screen through its Remote
(contracts: technical doc §4.11 and §6.7).

**Subtitles and audio language (STEER.12a).** Under the transport, a
**Subtitles** button opens a menu of exactly the subtitles the item has, each
by its own name ("English [SDH]", "European Spanish"), plus **Off**; an
**Audio** button appears only when the item has more than one audio track.
The list fits the screen and scrolls. Choosing one restarts the stream at the
same spot with the subtitle drawn into the picture (Plex), or switches the
track in place (streams that carry their own tracks). The choice is
remembered for the show, on that device or screen: the next episode starts
with it (its own matching stream), and **Off** is remembered too. Players
nobody steers from here — the garage display, the piano tablet, a school
lesson — are untouched.

**Show briefly (PLAY.8a, PLAY.8b).** An item's detail page has **Show
briefly on…**: pick a screen and the item plays OVER what is on it. The
programme pauses underneath; a bar on the screen says what is showing and
where it came from ("Keepy Uppy · from Dad's phone") and when the programme
comes back. Close it on the screen (Close or Back), from the screen's Remote
(the controls show "Showing …" with **Close**), or let it finish: the
programme returns at its spot, with its queue, playing if it was playing.
Routines use the same thing: a routine that starts a camera on a screen
(`play=camera:<id>`) shows it briefly by default — 30 seconds, then back —
unless the routine says `brief=0`, which makes the camera take the screen.
Anything else that starts on the screen meanwhile wins, and nothing comes
back.

**Music behind a slideshow (PLAY.9a).** While a photo slideshow plays,
**Add music behind** opens a music search; choose a song, album or playlist
and it plays under the photos. The music has its own row ("Music behind ·
Faith" with play/pause, next and stop), so skipping a photo never skips a
song and pausing the song never stops the photos. On a screen a small plaque
shows the song. Pressing **Stop** on the slideshow asks **Keep the music
playing?** — **Keep music** stops only the photos; **Stop music too** stops
both; **Cancel** stops nothing. The music never plays under something with its
own sound: when a video or any non-photo item replaces the photos it stops
(even after **Keep music**), and when the slideshow stops without Keep it stops
too. This holds on this device and on a screen. The mini player's Stop asks the
same question; moving the slideshow to another screen, **Stop all** and **Stop
and turn off** do not ask, and stop the music.

## Browser identity and house presence

Each browser is a first-class named screen with one persisted identity:
`{ clientId, deviceId: "browser:<clientId>", name, room?, connectedAt }`.
Reloading preserves that identity and its `client-control:<clientId>` route;
renaming changes only its human label and optional room. The Settings menu owns
that rename surface and resolves a name collision with a stable identity suffix.

The local session has one authoritative house-state path: it publishes canonical
`playback_state` envelopes, the EventBus validates the registered owner and relays
them, and Fleet consumes that relay. Fleet does not synthesize a competing local
row. Canonical rows retain owner, revision, origin, queue and last-heard data.
Closing a browser emits a stopped/disconnected state; silence is shown as
uncertain after two minutes, with last-heard and unconfirmed-control copy.

Another browser is controlled through its stable registered route. Fleet Pause
and Stop use that route and await the receiver ACK without issuing a hardware
Device API write. Routine commands carry their origin, and the same routine
trigger/target is deduplicated for ten seconds while a later human-origin command
always runs.

**Names come from the household screen registry** (RQ-HOUSE-06; contract in
the technical doc §2.5). On start a browser announces itself
(`POST /api/v1/media/screens/announce` with `browser:<clientId>`) and takes the
name and room the registry holds for it, so a name chosen on one device is the
name every device shows. The same `browser:<clientId>` is the
`X-Daylight-Device` id on every request the app makes, so when this browser
starts something on a screen, that screen's "Started by" names this browser.
Rename (Settings → **Rename this device**, or **Screens** for any screen) goes
through the registry: a taken name comes back with a free suggestion
("Kitchen tablet (2)") to accept in one tap; renaming a screen a routine uses
lists those routines first and needs **Rename anyway** — routines follow the
screen, not its name. A renamed screen shows "(was <old name>)" for a week,
except when the old name was the made-up "Browser 1a2b3c4d" nobody knew it by.
With the registry out of reach a rename stays local and unique among the names
this device can see. A browser's live name (its heartbeat) wins over an older
copy of the screen list, and a difference re-reads the list.

**First use** (RQ-RELY-12): on a device that has never been named, a small
popover opens once, anchored to the destination control ("Plays on …", beside
the search box; on a phone, at the right end of the search launcher): "What should
we call this device?", the name field prefilled with a default for the kind of
device ("iPhone", "Android tablet", "Mac"), **Save** or **Not now**, and one
sentence explaining where taps go ("Things you play go to the device shown
here. Tap it to change."). Either answer is remembered
(`media-app.first-use-done`) and the popover never returns on that device;
Escape counts as Not now. It is an overlay, never page content — Home no longer
carries a card.

## The house view

The Devices view is the house at a glance; each row adds, beyond state, item
and progress:

- **Who is using it**, when the device says (`snapshot.audience`): up to four
  small faces and "Rider A" or "Rider A & 2 others" — the riders in a workout,
  the child at the living-room reader, the player at the piano. Guests show the
  generic face as "Guest". Nothing when nobody is declared.

- **Start progress or last failure, to everyone** (RQ-HOUSE-04): "Starting:
  Turning on TV…", "Started", "Added to its queue", or
  "Couldn't start at 7:02: <reason>" — whichever device sent it. The row reads
  `GET /device/:id/start-status` when the view opens (a failure from before
  still shows) and follows `device-start:*` live. A failure stays until a later
  start on that screen succeeds.
- **Started by** (RQ-HOUSE-07): "Started by Kitchen Button 1, 7:02" or
  "Started by Dad's phone, 7:02" while it plays; nothing when the start's
  origin is unknown. The same line shows in the header of that screen's
  controls (its Remote), under the screen's name and what it is doing, while
  something plays. Started by never carries an origin across a change of
  player on the screen (its fleet id and its browser id are two players), and
  says nothing when the current play's origin is unknown. It reads back from
  the item playing now, and a screen's live origin counts only for the item
  that screen is playing.
- **Add only** (RQ-PLAY-10), in the same words as Now Playing: "Queue what
  others send is on: plays from other devices join the queue." with **Turn
  off** — anyone can switch it off from the row (toast "Stopped queueing what
  others send on <screen>"). Test ids keep `house-add-only-*`.
- **Notes** (RQ-STEER-21): a screen that can't show notes itself (a speaker)
  lists its notes on its row — "Paused by Dad's phone ×2 · 7:02" — with **Put
  it back** while that is still possible.
- **Stop** (RQ-STEER-11): where the screen has device control (and is not a
  speaker or a browser), a menu beside Stop offers **Stop and turn the screen
  off** (queue kept, then `/device/:id/off`).
- **(was <old name>)** after a rename.

Above the rows, **Pause all** / **Stop all** (RQ-STEER-13) act on every screen
playing (or active) — this device included — through each screen's own
session transport. After Pause all, **Resume all (N)** plays exactly the
screens it paused. The same three sit in the handle's house menu (the house
icon on the mini player). The outcome names how many screens were reached and
lists every screen that wasn't ("Not paused: Office (not reachable)"); an
offline screen is not sent anything, and one that doesn't answer within 8 s
counts as not reached. **Screens** and **Routines** lead to the two views
below.

**Screens** (RQ-HOUSE-08): every screen under its name, room, kind and when it
was last seen. **Add a screen** (name, room); **Name and room** for any screen;
**Merge into…** folds a duplicate browser or added screen into its earlier self
after a confirmation that names the routines on both (Undo on the outcome for
10 s, **Unmerge** on the screen afterwards); **Retire** first lists the
routines that point at the screen; retired screens can be **Restored**.
**Rooms next to each other** (with two or more rooms): **Neighbours** per room
ties it to the rooms beside it (mutual); screens chosen together in neighbouring
rooms get the same drift warning as screens in one room.
Screens silent for 30 days fold into **Not seen lately**. A configured TV or
kiosk cannot be merged away.

**Routines** (RQ-AUTO-05): recent routine starts, newest first — when, which
routine, which screen, what, and the outcome ("Played", "Started, not seen
playing", "Failed: Living Room TV did not turn on", "Repeat ignored") — and,
above them, **Before they run**: routines pointed at a screen that is off,
unreachable, retired or unknown, or whose last start failed.

## The start page and the household's memory

The start page (Home) is laid out by job, most urgent first. What each section
is for, and the standard it is held to, is in
[Jobs to be done](#jobs-to-be-done); this section describes the page as built
(2026-12-01, `browse/HomeView.jsx`). Nothing on it scrolls sideways: a section
is **one line of whole tiles**, as many as fit the width
(`browse/TileLine.jsx` measures the line and its tiles and hides the rest;
never a partial tile), then **See all (k)** at the heading's right, k being the
tiles left out, which opens that section as a wrapping grid (the
`home-section` view). A section with nothing to say is absent. From the top:

1. **Playing now** (job 1), only when something is on another screen
   (`browse/PlayingNow.jsx`). One dense row per screen: a small picture, the
   title, "<screen> · started by <name or routine>, <time>" (`GET
   /started-by`), who is in the room as faces from
   `/static/img/users/<id>` with their names (the screen's own audience, else
   the play's recorded `audience`, named only for members of this household),
   and a progress bar with the time left from
   the screen's live snapshot. Then **Pause** / **Resume** and **Stop** (on
   that screen, through its session controls; Stop asks "Keep the music?" for
   a slideshow with music behind), **Remote** (that screen's remote), **Move
   here** (when this device can adopt it) and the ⋯ verbs. An **app play**
   (the screen is another app's, `play_reading.app_screens`, or the play's
   recorded surface is Piano, Fitness or School) is named as its activity
   ("Piano lesson", "Workout", "School lesson") with the screen and the item
   under it, and has no controls: that app owns what happens next. A screen a
   start is still on its way to reads "Starting on <screen>…", the words the
   item itself reads elsewhere, until it reports. Move here adopts that
   screen's session on this device and stops the screen only after this
   device is actually playing the item, and only if the screen is still on
   the same playback; if either is not true the other screen keeps playing and
   the notice says so. Nothing on here is ever offered as Carry on.
2. **Carry on** (job 2), absent when empty (`GET
   /suggestions?deviceId=<this device>`, its `carry-on` row, already
   qualified and ranked by the server; see Carry on below). A favourite the
   household is partway through is here, not under Favourites. The first card
   is larger; each says how much is left and on which screen, a series' next
   episode, or, when screens hold different spots, both ("12 m on Kid's
   tablet · 1 h 20 m on Living Room TV").
3. *(Occasions, job 3: not built yet. Their section goes here, between Carry
   on and Something for now: `SECTION_ORDER` in `HomeView.jsx`.)*
4. **Something for now** (job 5): today's picks from the household's own
   library (`GET /picks`, technical §2.9a), at most five, chosen once for the
   day (kept across a restart; only what is playing, removed or marked watched
   drops out), each with its reason as the tile's line ("Not watched yet", "A favourite,
   last played 64 days ago", "Added this week", "Next in Bluey"). **Surprise
   me** plays one of them where ▶ plays, and pressed again plays another. A
   failed read shows one line with **Try again** in the section's place.
5. **Find** (job 4): the library's main areas as tiles, one per search scope
   in the media config (Movies, TV Shows, Music, Audiobooks, …), and **Browse
   everything**. An area that is one Plex library opens Browse at that
   library; any other opens the search narrowed to that scope (search itself
   stays in the header). The areas are a short fixed set and wrap. The
   household's **Favourites** follow as one line of tiles (the picture opens
   it; its ⋯ **Continue <part>** plays the next part).
6. **History** (job 6): a link to the History page.

With nothing playing, nothing to carry on and no picks, the page leads with
Find. New and "Usually at this time" are gone (no job asks either question),
and so is the Recent row: what played lately is the History page's.

Every item, wherever it appears (start page, Played earlier, search, browse,
details), has the same verbs: Play now, Play next, Play first, Add to queue,
Play on…, Add on…, Details, Add to / Remove from favourites, Mark watched /
unwatched (playable items), and — in Carry on, Favourites and the picks —
**Remove from household list**. A removal disappears from every list on every screen and
is undone from its notice for 10 seconds. Favourites are shared by the household;
anyone can remove one. Each of these changes reports through the one outcome
system, never a separate toast.

**Saved spots.** Each screen keeps its own place. Playing an item with one saved
spot continues from exactly that spot and the confirmation offers **Start over** (for 15
seconds; it restarts the item from the beginning on that screen); when screens
hold different spots the person chooses ("1 h 20 m on Living Room TV", "12 m on
Kid's tablet", or From the beginning); with no spot it simply starts. A chosen
spot plays from exactly there on this device and on Media screens; a spot saved
before screens kept their own reads "saved earlier". Screens that load by URL
ignore a start position, so a play there makes no "Continuing from" claim. Details show how
far each screen has got when the household lists know the item.

**Played earlier.** Every screen's queue panel — this device's and any remote
one's — ends with what played there earlier, newest first, with picture, title
and time, shuffled and "keep similar things playing" runs included, each with
the full verb set. The ten most recent show; **Show more** adds twenty at a
time.

Local playback reports its progress with this device's identity (every request
carries `X-Daylight-Device`); when a routine or another device started the item,
that origin rides the progress report too, so "started by" and the ledger know.

## Looking and watching

> Media App treats looking and watching as different acts: searching,
> clicking and previewing never commit, and playing on a screen takes one
> deliberate action, aimed at the item and screen it has learned this person
> usually wants.

**Seven intents, and only the last three reach outside this device.** Each is
one deliberate step down from the one above, and Esc or Back always goes up.

| # | Intent | Allowed effects | Gesture |
|---|---|---|---|
| 0 | Aim | sets the destination (sticky) | a pick from the header's destination list (a press on "Plays on …", or Alt+↓ in the search box) |
| 1 | Find | none (remembered picks rank first) | type |
| 2 | Scan | none | ↓ ↑ / hover |
| 3 | Look | opens the info view; remembers the pick | Enter / click / tap a row |
| 4 | Preview | plays here, muted, inside the info view; records nothing, sends nothing | the Preview control in the art |
| 5 | Watch | plays on the destination, wakes it, writes history, teaches | PLAY only (row ▶ or info-view PLAY) |
| 6 | Adjust | the destination's queue | ⋯ Play next / Add to queue ("on X") |
| 7 | Redirect | one-off destination | the Play control's ▾, a right-click or long press on any ▶, or ⋯ Play here / Play on… |

**The destination is said once, in the header** (owner ruling 2026-12-01,
after a week in which every destination change was a click on the old cycling
chip and plays landed on the piano tablet by accident). Beside the search box,
outside its border, one control reads as a statement: the screen's icon,
**Plays on Office Screen**, a caret (`search/DestinationControl.jsx`, rendered
by `shell/Dock.jsx`). On a phone the compact form (icon, name, caret) sits at
the right end of the search launcher, and beside the box in the full-screen
search. It names where a film's ▶ goes now: an aimed screen; **This device**
(chosen, or where a browser with nothing stored starts); with nothing chosen,
the learned film screen, or **Choose where to play** (phone: **Choose**) when
▶ would ask. A screen that has left the fleet is never shown: once the fleet
has answered without it the aim is let go (`search.destination-stale`) and the
control falls back to This device; while the fleet is loading or unreachable
the aim is named as it stands (its name if known, else "Screen").

**A press always opens the list and never changes anything by itself.** The
whole control is one target; a click, a tap or ↓ on it opens the destination
list, and a second press closes it. **Tab is not captured**: the search box
and the control are ordinary Tab stops, and Tab out of an open list closes it
and moves on. **Alt+↓** in the search box opens the same list
(`DestinationInteractionContext.openList`), and focus returns to the box when
it closes; opened from the control, focus returns to the control. While the
list is open an open search keeps its words and results.

**The destination list** (`search/DestinationList.jsx`, `DestinationMenu`) is
one component, used by the header control, by the ▾ of every Play control and
by the right-click or long press on any ▶. Its rows: the screens that can play
the thing (a film never lists a speaker; this browser and other browser tabs
are not rows), ranked by `fleet/screenRanking.js` — the screen ▶ would use,
then habit weight, then what is on now, then by name — the top three, then
**More (k)** in place. Each row says what a play there would do: **Ready**,
**Asleep · will wake**, **Playing <title> · will be replaced** (or "Paused on
…", or "Playing this · will start over" for the item itself). The current
choice carries a ✓. **This device** is always the row after the screens, one
press away. A one-off list ends with a quieter **Choose several screens…**,
which opens the several-screen picker (`cast/DispatchTargetPicker.jsx`).
Opening the list only reads the fleet store: nothing is woken, powered or
contacted. Logged as `dest.list-opened {current, screens, via, oneOff}` and,
for every change of destination picked from any list, once,
`dest.list-picked {from, to, via, rank, oneOff, contentId}` (`via`: `header`,
`play-control`, `row`, `tile`; `from` is the ticked row, `local` for This
device, `none` when ▶ would ask). The browser logger redelivers events that
were queued while its socket was down (`context.redelivered`), so a change
made during a backend restart still reaches the log store.

**Screens that belong to another app** (a piano lesson tablet, the garage
Fitness kiosk) are configured once, in the media config's
`play_reading.app_screens` (see `__docs/reference/core/configuration.md`),
served to the browser as `appScreens` by `GET /api/v1/media/config` and
marked on fleet devices as `appScreen` (`fleet/appScreens.js`). Every list
keeps them under More (shown on top only while one is the current choice),
the learned destination never lands on one, and an aim at one restored from
storage is let go on the next load (`aim.app-screen-released`), falling back
to This device. Until the app-screen list has answered, a restored aim is held
as unconfirmed: a plain ▶ asks (the list opens) rather than sending, so the
order things load in never decides where a play lands; if the list cannot be
read the aim is kept, since the config is unknowable. Only a person picking
one in this page aims at it.

The choice is **sticky**: kept per browser in localStorage
(`media-app.cast-target`, `cast/aimState.js`) with no expiry; This device is a
choice of its own. A record from before 2026-12-01 that aimed nowhere
(`here: false`, which let a film's ▶ follow a learned screen or ask) is read
once as This device and written back so, so every browser on the build starts
alike (`aim.restored {migrated}`). Start fresh returns an aimed browser to This
device. A one-off pick of the aimed screen itself plays with the aim's mode. No control aims at several screens (several:
a one-off list › Choose several screens); a stored aim that names several is
still read everywhere ("A + B", before the fleet answers "2 screens").

**A tap is a look.** Tapping a search row, a start-page tile, a browse row or
a Played earlier row opens the item: a playable item's detail page (poster,
facts, summary, how far anyone got, every action), a collection's list. It
never starts playback anywhere. Cameras and single photos are the one tap that
shows something — on this device, as before.

**From search, the detail page lands on its PLAY, and Back comes back.** For a
film already known to play on the usual screen this is type, Enter, Enter — or
type and press the row's ▶. A result opened from the search (Enter on the highlighted row, or a tap) opens
its detail page with the primary Play focused, so a second Enter plays it —
that is the button's own activation; no key handler anywhere plays on a stray
Enter, and an auto-repeating (held) Enter arriving on PLAY is ignored. The nav entry carries `{ contentId, focusPlay: true, from: 'search' }`
(`search/useContentDispatch.js`). Back or Esc from that page returns to the
search exactly as it was: on a wide screen the box takes focus again and its
kept list (`retainQueryOnClose`) reopens with the same words and the same row
highlighted — kept by item id, so a list that reordered still lands on it, and
one that no longer holds it highlights row 1; on a phone the full-screen
search reopens with the same words and the same narrowing — the shell opens
it with `keepScope` (MediaAppShell), so a return is the same search session,
not a new one (`search/useReturnFromSearchDetail.js`, `search.returned`). A
row's ⋯ → Details is the same look on a wide screen: the list closes with its
words kept (the shared combobox's `onMore` or `onAction` returns `'close'`;
Media passes `onAction`, so its Details arrives there), the detail page opens
as `{ contentId, from: 'search' }` (no PLAY focus: it was asked for details),
and Back returns to the list.

**The ▶ is the act; the header says where.** A row's ▶ (search results,
Browse rows, the phone's search) is an icon, the cast mark when it plays on a
screen and the triangle when it plays here, named for screen readers "Play
<title> on Office Screen" / "Play <title> here"; rows never repeat the
destination in words (a collection under way still reads **Continue S2E7**:
what, not where). On a phone a row ▶ is a 44 px target both ways, in search
and Browse. A tile carries a small amber disc on its art with the same
name. The detail page and Browse headers have one Play control (below). A
right-click or a 500 ms press on any ▶ or disc (Continue rows included) opens the destination list for
that one play (`search/PlayChoice.jsx`, `usePressChoose`, built from the
tile disc's gesture); a pick plays it there and the remembered destination
stays. Not offered while the item is already on a screen (the ▶ is then that
screen's pause) or while its start is in flight. When ▶ would ask, a plain
click opens the list too. Where it goes (`habits/playDestination.js`):

1. the aim, when a screen is aimed;
2. otherwise **This device**, when that is the choice (`here`, and where a new
   browser starts);
3. otherwise the screen this browser last played that kind of thing on (films
   and episodes are one kind, music and audiobooks another), if that screen is
   still in the house, can play it, and is not another app's screen;
4. otherwise a film asks (the list opens) and anything else plays here.

The ⋯ menus' Play Now carry the same words, and offer **Play here** when the
▶ goes elsewhere. Shuffle and the queue verbs (Play next, Play first, Add to
queue) follow the same destination — after "Play on Office Screen", Play next
belongs in that screen's queue — and say so where they are not in a menu
headed by it ("Shuffle on Office Screen", the detail page's "Play Next, Play
First and Add to Queue go to Office Screen").

**What the app learns** (`habits/mediaHabits.js`, localStorage
`media-app.habits`, this browser only). Two things, both from deliberate acts
only — typing, scrolling and looking at a detail page write nothing:

- *Picks.* Opening or playing a result remembers it (and enough of its row to
  draw it) against the words in the box. The next search for those words (or
  while they are still being typed, from three letters; or words that extend
  them) shows that item in row 1 at once — before any source answers, in the
  catalog-wide scope — and swaps in the real row in place when it arrives, so
  nothing shifts under the pointer (a search that settles without the item,
  say it left the library, drops the placeholder); everything else follows in
  the order it came. Queue verbs in the ⋯ menus name the screen too ("Add to
  Queue on Office Screen") when it is not here. Picks fade by half every 30 days; the more often and more lately an
  item was picked, the higher it sits. Enter picks from the list as shown.
- *Screens.* Each deliberate play of a film — its ▶, a pick from a one-off list, a
  move of local playback — counts for the screen it went to, and the counts
  fade like picks. The strongest names the ▶, so one "Play here" does not
  undo a habit, while a new habit takes over within a few plays. Showing a
  camera here teaches nothing.

**Play on… only offers what can play it.** Sound-only devices (speakers,
headphones, the phone app: `isAudioOnlyDevice()` in `habits/playDestination.js`)
are never among the screens. They sit in their own **Speakers and headphones
(N)** section after the screens, collapsed by default (the header is a button
with `aria-expanded`). It opens by itself when one of its devices is chosen,
aimed, asking, or the Usual one for the item. For music, talks and unknown
kinds its rows are ordinary tappable rows. For a film or episode the section is
still listed but every row is disabled (`aria-disabled`, tap does nothing) with
the line "Sound only: plays music, not films", because there is no path for
only a film's sound. Toggling it logs `picker.speakers-toggled` (debug).
`canPlayOn()` remains the can-it-play rule for the learned and header
destinations. A display listed for the house view only (`fleet: true` with no
`content_control`, e.g. a gym screen whose page has no receiver) is never
listed at all. A learned screen is not checked for being awake: sending wakes
it, as a send to the aim always has. The list is ranked — the screen ▶ would
use first, then the screens this browser uses for that kind of thing, then
what is on now, then by name — and shows three before **More (k)** (see
[Long lists](#long-lists)); its send button stays on screen at the bottom of
the sheet.

**Preview is a look at the film, never a play.** On the info view a neutral
**Preview** control (film glyph, no amber, no ▶) plays the film muted on this
device inside the art (`browse/InfoPreview.jsx`). It exists only for
direct-play video files, through the plain progressive proxy URL; an item that
would need a transcode gets no Preview control at all. It goes through no
session, Player, dispatch or `play/log`: no queue or session change, no wake,
no resume, watched, Carry on, Recent or habit. Every send on the page (PLAY,
Play here, Play on…, queue verbs) stops it first, and Back stops it. Logs
`preview.started|stopped {contentId, seconds}` and `preview.failed`.

**The app prepares while you look, and starts at once on PLAY.** About 400 ms
after the info view opens on a screen destination, the app asks the server to
warm what it can (`cast/usePrepareStart.js`, `POST api/v1/device/:id/prepare`):
the queue and the Plex playback decision only. It never starts a transcoder and
never powers, wakes or commands the screen. The server keeps that decision for
two minutes against the screen and the item, and PLAY on that screen reuses it:
the start skips the queue and the decision and only starts the transcoder
(server log `play.prepared-reused {deviceId, contentId, savedMs}`). On PLAY the
item reads "Starting on <screen>" immediately, the list stays, and the bar at
the bottom follows the start — Starting → Playing, or why it did not start
with Retry and Play here (below).

### After PLAY: one bar, honest states (2026-11-26 addendum)

Eight patterns adopted from JellyBox, all inside the taxonomy above (none lets
a look reach outside this device):

1. **One bar follows the play.** After PLAY to a screen the handle at the
   bottom reads **▶ <title> · <screen>** at once: **Starting on <screen>…**
   (with the wake step, a spinner, Undo and Stop) while it wakes and loads,
   then **Playing** / **Paused** with pause, next and stop bound to that
   screen's own session controller — the same one its Remote uses. Tapping the
   title opens the Remote. The start is the outcome record the tray used to
   show; the tray now leaves that one record to the bar (and still announces
   it). This device's own playback keeps its own bar (`shell/MiniPlayer.jsx`);
   the screen's half is `shell/ScreenHandle.jsx`, its state rules
   `shell/screenHandleModel.js` (`pickHandlePlay`, `handlePlayView`). Once a
   screen that had reported goes idle, the start is over and the bar falls
   back to the screen last steered (STEER.1a).
2. **Picker states.** Play on… rows read **Asleep** (a tap still sends: waking
   it is the send), **Waking up…** or **Starting <title>…** with a spinner
   while a start is in flight there (disabled, its status line says why),
   **✓ Playing this** (disabled: Start over lives on the info view), else the
   plain status. The screen ▶ is aimed at shows its volume inline as **− 40 % +**
   in steps of 5 while it plays — never a slider (`castCopy.pickerRowState`).
3. **Specific failure, with a way out.** A start that fails says which screen
   and why — **Office Screen didn't start · The TV did not turn on**, **Office
   Screen may not have started** (no confirmation), **Office Screen is now
   playing Bluey** (another session took the screen) — with **Retry**, **Play
   here** and dismiss, on the same bar (`castCopy.failureReason`).
4. **Search pending placeholders.** Until the words typed are the words
   searched (debounce, a stream not yet started), the results list shows
   skeleton rows — desktop dropdown and phone sheet alike — and never "No
   results" for words nobody has searched (`useContentCombobox.searchSettled`,
   `SearchSkeletonRows`).
5. **Already playing is shown.** An item that is playing or paused on a screen
   right now reads **On <screen>** — in its search or Browse row's line, on its
   tile, on its info view — and offers **Pause** (or **Resume**) there and
   **Open <screen>** (⋯ on rows and tiles, a button on the info view), never a
   fresh ▶. The info view's PLAY becomes the explicit **Start over on
   <screen>** (restart there). `fleet/usePlayingOn.js`.
6. **Only the pressed control spins.** The row ▶, tile disc and info-view PLAY
   of the item being started spin (and take no second press) while that
   start is in flight; nothing else on the page waits
   (`useStartingOn().isStarting`).
7. **One menu table.** Every item menu — a search or Browse row's ⋯, the ⋯ on a
   tile, Played earlier or a Now-on card, the info view's **More ⋯**, and Move
   to… — takes its entries and words from `actions/itemMenuTable.js`, keyed by
   item kind (leaf, collection, still) × surface (row, tile, detail). The words
   are **Play Now, Play here, Shuffle, Play Next, Play First, Add to Queue, Play
   on… / Show on…, Add on…, Show briefly on…, Open detail, Quality…, More**, the
   household verbs, and Move to…'s **This device**. A row or tile ⋯ shows four
   of them first, the rest behind its More (see [Long lists](#long-lists)); the
   info view's More ⋯ is its own surface and is not split again.

**The info view's actions (owner ruling 2026-11-26).** Under the art, facts
and description, and under the **On <screen> · Playing** status line with
Pause / Open (item 5, status rather than an action), row 1 is exactly
(consolidated 2026-12-01):

- the **Play control**, one amber split button. Its main part plays where it
  says: **▶ Play on <dest>**, **Play here**, **Resume on <dest> · 42:10**,
  **Continue S3E7 on <dest>**, or **Start over on <screen>** when the item is
  already on that screen; it takes focus when the view was opened with Enter
  from search, so a second Enter plays. When ▶ would ask it reads **Play on…**
  and opens the list. Its **▾** (a 44 px part joined to it, "Choose where to
  play <title>"; ↓ opens it too) opens the destination list for this one play,
  with This device and Choose several screens… in it. There are no separate
  Play here and Play on… buttons;
- on a container (playlist, album, show, season, collection), a **Shuffle**
  switch beside the Play control (`browse/containerShuffle.js`). It is
  remembered per container in this browser (localStorage
  `media-app.container-shuffle`), off by default. On, the Play control's main
  part and its ▾ both play the container shuffled (the `shuffle` item action)
  and the main part says so (**Shuffle on Office Screen**, **Shuffle here**);
  a row ▶ inside the page is unaffected. Logged as `browse.shuffle-toggled
  {contentId, on}`;
- **More ⋯**, a menu holding everything else, grouped: the queue (**Shuffle**
  for a collection, **Play Next / Play First / Add to Queue**, each named "on
  <screen>" when they go to one, then **Add on…**) · **Show briefly on…** ·
  **Quality…** (films and episodes) · **Add to / Remove from favourites**,
  **Mark watched / unwatched** (playable items). Pressing and holding Play
  Next there still offers **At the very front**.

There is no separate caption saying where the queue verbs go: their own words
say it. Tab goes PLAY, its ▾, More; Esc closes More's menu and returns
focus to More without leaving the info view. Opening More is a look — a
running Preview keeps playing until a verb is picked; a pick from the ▾ list
stops it. On a phone the Play control takes its own full-width line (normal
height) and More follows.
8. **Space = play/pause the current session**: the aimed screen's while it
   plays or is paused, else this device's. It never starts anything, and it
   leaves Space alone in a text field, the search box, and on any control
   Space activates itself (a button, a menu item) (`shell/useSpaceToggle.js`).

**A send to a speaker** (a playback-hub speaker, `speaker-<colour>`, such as
the upstairs bulb) goes to the hub's play command, not through a screen's
wake and load ([technical §2.3](media-app-technical.md#get-apiv1deviceidload)).
The backend answers as soon as the hub takes it, but a speaker that is off can
take 12–60 s to page, switch its light on and start, so the same bar reads
**Starting on <speaker>…** (no wake step named) until that speaker's own state
reads playing, then its session as for a screen. Not playing within 60 s, it
reads **Didn't connect**, with Retry and Play here; nothing retries on its own,
and the speaker playing later clears it. A refusal reads **<speaker> didn't start · <why>**,
in the hub's own sentence when it sends one, else plain words for its reason
(**The speaker is busy with another request**, **The playback hub doesn't know
this speaker**, **This can't play on a speaker** for anything but a Plex item,
**The playback hub is not set up**); never a reason code. A hub that does not
answer in time is not a refusal: the bar reads Starting on… and the speaker's
own state decides. A speaker reports
the track it plays, not the playlist sent, so it is never read as "now playing
something else". The tray, when the bar is not showing it, says the same
(`cast/speakerStart.js`, log `outcome.speaker-resolved`). The 60 s count starts
when the start entered "sent", stored once.

**A move onto a speaker** (Move to… or Play on… from this device's own
playback, an `adopt` dispatch to `speaker-<colour>`) plays the session's queue
on the hub: the current item's container as the content, the current item as
where to start, and shuffled when the session was. It waits for the hub: until
the hub honours a start item (`SendHubCommand` `supports.start`, coming with
BULBCAST task B9) a move would restart the container from track 1, so it is
refused with the old words, **A speaker can't take over a session: send it
something to play** (`no-handoff`). Once it is supported, only a session that
plays one whole album or playlist from Plex can move: every queue item from the
current item's container, more than one item. A queue built from search, a mix
of albums, or a single song started from an album page (moving it would play
the whole album) is refused with **A speaker can only take over an album or
playlist from Plex: send it something to play** (`handoff-unsupported`).

Known limits: a speaker already playing something when the play is sent
confirms at once (any playing state counts, because the hub reports the track,
not the playlist sent). The hub's own refusal sentence is not passed through
yet: today's use case keeps only the reason code, so the plain words for it
show until the hub side ships `message` in its skips. The words follow the
phone widget's states in the cast-to-speaker spec
(ops:docs/superpowers/specs/2026-12-01-cast-to-hub-speaker-design.md §3).

Logs: `screen-handle.play-state` (`status` starting / playing / paused / failed
/ preempted / ended, with the outcome `phase`), `screen-handle.retry`,
`screen-handle.play-here`, `picker.volume-step` / `picker.volume-failed`,
`playing-on.command` / `playing-on.failed` (pause, play, toggle, startOver, open),
`fleet.command-failed` (a Devices card's Pause / Resume / Stop; its words come
from the intent), `shortcut.space-toggle` / `shortcut.space-toggle-failed`.

### Long lists

One rule for every long list (spec addendum 2026-11-26 (b)): the top few,
ranked by what this browser actually uses, then one **More (k)** that opens
the rest in place (a menu opens them in the same dropdown, below a divider).
What is active, selected or current is always in the top part; a row once
shown stays while the surface is open; a More that would hide one row shows it
instead; once opened it stays open until the surface closes. Enter or Space
on More opens it and moves focus to the first new row. One shared component
(`lib/ui/TopMore.jsx`, `splitTopMore`), never a per-surface copy.

| Surface | Shown first | Under More |
|---|---|---|
| Play on… / Add on… picker, Fling, Move to…, Send elsewhere | 3 screens (Move to… also This device) | the rest; asleep screens and browser tabs fall here first |
| Destination list (header control, a Play control's ▾, a ▶'s right-click) | 3 screens and the current one, then This device (and Choose several screens… for a one-off play) | the rest, and always another app's screen |
| Remote's Switch screen | every screen with something on, plus 3 | the rest |
| Search results (search box, full-screen search, Devices-page play search) | 8 (habit-ranked), then **Show all N** | the rest of the results |
| Queue panel | the current item and the next 5 | earlier and later items; opened, the whole queue in play order |
| Subtitles / Audio | Off, the current track and 3 in the languages chosen last | the other tracks |
| Item ⋯ menu (search and Browse rows, tiles, Played earlier, Now-on cards) | Play Now (or Continue <part>), Play on… / Show on…, Play Next, Add to Queue — always these | every other verb, with its dividers (`splitItemMenu`) |
| Played earlier | the 10 most recent | **Show more**, 20 at a time |
| Routine runs | the 10 most recent | older runs |
| Devices page | screens that are on | **Off or not heard from (k)** |
| Start page sections (Carry on, Something for now, Favourites) | the whole tiles that fit on one line at this width, never a partial tile | **See all (k)**, which opens the section as a wrapping grid of its own (`home-section` view); nothing scrolls sideways |

Screens rank (`fleet/screenRanking.js`): the screen ▶ would use (aim or
learned), then habit weight (`habits/mediaHabits.js` `screensFor(kind)`, every
remembered choice with its faded weight; a screen in several choices sums
them), then what is on now (the Devices page's order, `liveRank`), then by
name. Browser tabs rank after every screen and take a top place only when
used before or chosen. A habit keeps an asleep usual screen on top. Lists are
kind-filtered: a film never lists a speaker. Track languages are a small
per-browser memory (`media-app.track-languages`, `shell/trackLanguages.js`,
written only when a track is chosen). The combobox's "Show all N" is a row of
its keyboard model: Arrow onto it and Enter opens the rest with the highlight
on the first new result.

Not collapsed: browse rows (natural order, paged), scope chips, rooms, short
fixed menus, and the start page's Find areas (a short fixed set that wraps).

Logs: `list.more-expanded` `{ surface, shown, hidden }` (surface `play-on`,
`fling`, `move-to`, `send-elsewhere`, `aim`, `peek-switch`, `search`,
`search-mode`, `devices-play-search`, `queue`, `subtitles`, `audio-tracks`,
`played-earlier`, `routine-runs`, `devices`, `row-menu`, `item-menu`); the
start page's See all logs `home.see-all` `{ section, shown, hidden }`.

Logs: `item.opened` (a tap that looked),
`search.returned` (Back to the search), `dest.list-opened`, `dest.list-picked`,
`play.prepared`, `play.prepare-unavailable`, `preview.*`, `play.sent` (where a ▶ went and
whether the aim, learning or a one-off choice decided it), `habit.pick-recorded`,
`habit.screen-recorded`, `habit.results-ranked` (debug).

## Finding and starting things

- **Collections carry an inline play** (FIND.8b/AC2). A collection result (show,
  season, album, playlist) shows **Play**, or **Continue S2E7** when the
  household has that show under way (an unfinished episode, or the episode
  after the last finished one). Continue plays that episode, Play plays the
  whole collection as a queue — both where the row's ▶ says (Looking and
  watching). A collection tap still opens it.
- **Cameras and single photos** (FIND.8b/AC3) are the one tap that shows
  something: a tap shows them on this device, and the second action reads
  **Show on…** (instead of Play on…) to send them to another screen.
- **Starting on…** (PLAY.1a/AC5). While an item's start on a screen is in
  flight (sent, not yet confirmed playing), the item itself reads **Starting
  on Living Room TV…** — in the result row, the start-page tile and the
  detail page — and a second tap does not send it again.
- **Play next, held** (PLAY.5a/AC3). Pressing and holding **Play next** (about
  half a second; a held Enter or Space works too) offers **At the very
  front**, which queues the item ahead of the other "next" items. Releasing a
  hold does not also run Play next. Play first remains in the menus.
- **An id for a source that does not exist** (`plex-main:12345`) settles within
  a second to "No results": the search names the unknown source instead of
  asking every library for the literal text.
- **A pasted video or Libby link** (both search surfaces: the phone's full-screen search and
  the dock's box). Words holding an http(s) URL, or exactly one 11-character video
  id, also ask the share router what the link is (`GET /api/v1/share/preview`;
  a bare id is asked as `https://youtu.be/<id>`), 350 ms after the last keystroke,
  aborted when the words change. A video it can describe, or a Libby audiobook on
  loan, gets ONE row above the results, from the same shared result row: its
  thumbnail, title, and channel · length (a book: cover, title, author). Its ▶
  names a screen (the aimed or learned screen for videos, or for audio on a book,
  when a share reaches it, else the share default) and plays the link there AS A SHARE
  (`POST /api/v1/share/link`): the screen shows the share intro, the fetch, the
  failover to streaming, newest wins. ⋯ lists **Play on <screen>** for every screen
  a share target names (`GET /api/v1/share/targets` gives each target's household
  `device`; a screen with no share target is not offered). A tap on the row opens
  that list (looking, never playing). There is no Play here and no phone: the
  phone's own share sheet is the way to play a link on the phone. The row says
  **Sending to Office…**, **Sent to Office** or **Couldn’t play on Office**, and a
  play teaches the habits store that screen for videos. Ordinary words are
  unaffected: the server's "no preview" (404, or title, channel and length all
  null, as an 11-letter word gets) shows nothing extra, and normal search runs
  alongside. Logs carry the link's host or the bare id, never the link
  (`search-link`: `search.link.previewed | preview-failed | targets-failed | play |
  played | play-failed`). Code: `__app_modules/media/media/browser/search/link/`.
  Details: `__docs/reference/core/share.md` ("Played from Media's search").

## Browse pages: headers and navigation (2026-11-27)

- **Every container page has a header** (`browse/BrowseHeader.jsx`): picture
  (round for an author or artist, square for an album or book, 2:3 for a show
  or season), the name, the parent as a linked chip with its picture (a book's
  author, an album's artist, a season's show), one muted facts line
  (`browseHeaderModel.headerFacts`: kind, year, content rating, up to three
  genres, country for people, seasons/episodes, books/albums, a book's length),
  and the summary clamped to 3 lines on the Mac and 2 on a phone, with **Show
  more** only when it overflows. On a phone the summary sits below the buttons.
- **The header's buttons are the info view's row 1** (`browse/ItemActionRow.jsx`,
  shared with `DetailView`): the one Play control (its main part, **▶ Play on
  <dest>**, and its ▾ destination list for this one play) and More ⋯ from
  `actions/itemMenuTable.js` (Shuffle and Add to Queue live there). With a
  saved spot PLAY names it — **Resume on <dest> · 42:10**, or **Continue S3E7
  on <dest>** for a show under way — and **From the start** moves into More
  (`itemMenuTable.resumeLabel`). A collection plays whole and replaces the
  queue (`playContainerAsQueue`, which also takes a one-off `targetIds`).
- **The page reads its own info** (`GET /api/v1/info/:source/:id`), so a page
  opened by its address gets the same header. Plex containers carry
  `contentRating`, `genres` (shows, seasons), `art`, `leafCount` and a show's
  `seasonCount` (`PlexAdapter.plexContainerFacts`).
- **A show with one season lists its episodes under the show header** — no
  "Season 1" tile to open first (`browse.sole-season`).
- **An author's or artist's page lists by kind**: "Books (14)", "Albums (9)",
  natural order within each, ten shown then "More (k)" (`TopMoreList`), empty
  kinds left out.
- **Breadcrumb**: Home / the trail you took, or for a page opened by its
  address the content's own parents (`ancestorsOf`). Every part is a link (the
  current page's goes to its top). It never names the app area you came from
  ("Devices") and never shows a raw id — "…" until the title arrives.
- **One tap to the parent** from the info view: the parent chip under the
  title opens the author, artist or show page.
- **Focus on arrival**: Back returns to the row you left, scrolled where you
  left it; otherwise a container page puts focus on its PLAY (unless you are
  typing).
- **Eager, without outside effects**: resting the pointer on (or focusing) a
  container row, a breadcrumb or the parent chip reads that page's first list
  page and info into the shared resource cache (`browse/prefetchBrowse.js`,
  GET only, once per 30 s per page); opening it then paints without a skeleton.

- **Watch marks.** Show and season tiles carry a badge with the number of
  unwatched episodes (✓ when all are watched; a finished film's tile gets ✓);
  show and season rows add "8 unwatched" / "All watched". The counts are the
  household's own progress (90 % = watched), not the media server's:
  `GET /api/v1/content/query/unwatched?ids=…` (`ContentQueryService.unwatchedCounts`,
  ≤ 40 ids, kept a minute), batched on the page by `browse/unwatchedCounts.js`.
- **Episode rows on a show or season page** read "E3 · 12 min · 9 min left" /
  "E3 · 12 min · Watched" — no library name.
- **A show without a summary** shows its first season's, when that has one.
- **A one-file book** (its single track is the book itself) shows only its
  header, no list of itself.
- **Width**: Browse runs to 1280px on a wide screen, with its rows in two
  columns from 1200px; header text keeps a ~760px measure.
- **Kinds are named by library** (`content-catalog/browser/lib/kindLabel.js`,
  shared by the search rows, result subtitles and the headers): an audiobook
  library's track is an **Audiobook**, its album a **Book**, its artist an
  **Author**; a music track is a **Song**; a movie a **Film**; never "Track".

Logs: `browse.header-shown`, `browse.parent-opened`, `browse.crumb-opened`,
`browse.sole-season`, `browse.summary-expanded`, `browse.prefetched` (debug),
`list.more-expanded` (`surface: browse-section-<kind>`).

### Playback failure notices on this device

- **One notice per failure.** A newer notice about the same item replaces the
  older one, and a notice whose "Now playing X" has itself just failed is
  withdrawn, so the tray never contradicts itself (`playback.notice-replaced`).
- **A failed item is not tried again from a copy right behind it** in the
  queue (Retry used to leave the failed copy queued): the session steps past
  entries for the same item after an error, stall or refused source
  (`playback.duplicate-skipped`).

## Visual system

The app's look is one small system, defined in the Media pack
(`frontend/src/modules/Media/theme/mediaTheme.js`, `MEDIA_TOKENS`) and surfaced
as `--media-*` custom properties on `<html>` (`frontend/src/Apps/MediaApp.scss`)
so portaled popovers and menus read the same values. It is a daily-use control
surface: the art is the interface, the chrome stays out of its way.

**Colour tokens.** `ink` `#14161B` (body), `surface` `#1D2027` (raised: menus,
popovers, the handle bar), `line` `#2B2F38` (hairlines and borders), `text`
`#ECEEF2`, `muted` `#9AA1AE`, `accent` amber `#E5A00D`. Amber appears **only** on
the primary Play/Resume control, the destination control's device name, the
selected scope segment's underline, the rail's 3 px selected marker, and focus
rings. Never on per-tile bars, filled pills or progress.

**Type.** One family, Atkinson Hyperlegible Next (SIL OFL), self-hosted from
`frontend/public/fonts/atkinson-hyperlegible-next/` (latin + latin-ext variable
files, licence beside them; declared in `theme/_fonts.scss`). Scale: row heading
1.25 rem / 600, tile title 0.9375 rem / 600 / line-height 1.3, meta 0.8125 rem /
400 muted, header controls 0.9375 rem / 500, body 1 rem. Sentence case
everywhere: no all-caps labels, no letter-spaced eyebrows, no arrow glyphs
(back links use a chevron icon).

**One left edge.** The content area is the full width minus the rail (72 px)
with a fixed gutter — 24 px on a laptop/tablet, 16 px on a phone. The header's
destination control, every heading, every row and every block start at that
edge. Rows run the full content width, scroll sideways with scroll-snap and **no
visible scrollbar**; with a pointer, ‹ › step buttons (44 px, keyboard
operable, hidden when the row fits) sit at the heading's right end.

**Tiles** (`browse/HomeTile.jsx`, rules in `browse/tilePresentation.js`):

- *Art first, aspect by kind*: video / episode / clip stills 16:9; film, show,
  book and audiobook posters 2:3; album / playlist / track 1:1; unknown types
  fall back to 16:9. An "album" whose art loads clearly portrait (an audiobook
  cover) switches to the poster shape so its title is not cropped.
- *Title* wraps to two lines (never a single-line ellipsis); *one* muted meta
  line carries the most useful fact — "2 h 39 min left · Garage", "Next
  episode", "Recently added", "4 editions". When screens stopped in different places, a Carry on tile shows one short
  line per spot (at most two) instead.
- Tapping the art or the title opens the item (a look); the small amber ▶ disc
  on the art's bottom-right corner is the one deliberate play, named for where
  it plays ("Play Sonic on Office Screen"). There is no per-tile Play bar (a
  next part is "Continue …" in the ⋯ menu).
- ⋯ is a 44 px target on the art's corner: visible on hover/focus with a
  pointer, always visible but muted on touch (`@media (hover: none)`).
- *Progress*: a 3 px bar along the art's bottom edge in the text colour at 70 %
  for unfinished items.

Browse keeps its list rows (focus restoration and per-row verbs depend on them);
they take the same tokens and type.

**Data presentation** (display layer only): a date-named item ("20261005",
"2026-10-05") reads "<show or source> · Oct 5", never the bare date;
editions of one thing in a row (same normalized title and type) collapse to one
tile whose meta says "4 editions" and whose ⋯ menu opens each; every device
label goes through `displayDeviceName()` (`fleet/deviceDisplay.js`) — a made-up
"Browser 4778f429" or raw browser id reads "a browser" (or "this device" for
the viewer's own browser).

**When something fails to load** (Home rows, Browse, an item's detail, search):
one quiet muted line in the place the content would have been ("Couldn't load
suggestions.", "Couldn't load search results.") and a normal-size secondary
**Try again** button (44 px, not full width, never amber). The user never sees an
HTTP code, a server message or "failed to load"; the detail goes to the log
(`load.failed`, `household.load-failed`). One component and one copy table:
`shared/LoadErrorLine.jsx` and `shared/loadErrorCopy.js`. A source that merely
did not answer inside a search is said by scope (`failurePlacement`,
`combobox/StreamStatusLine.jsx`): a scoped search names its own library at the
top ("Plex did not answer", Retry); a source the scope does not ask for is
never mentioned; an everything search gathers its failures into ONE quiet line
under the results — "Some libraries didn't answer · Retry" (`SourceFailureNote`,
`search-failure-note`; Retry asks each failed source again) — never a row per
source. Same in the dock list, the phone search sheet and the Devices-page Play
search.

**Alignment details.** Tile titles reserve two lines so every meta line in a row
sits on one baseline; the gear rides the header's right edge whether or not the
house indicator shows; the Devices grid uses equal-width columns; Browse names a
source by its human name ("Movies & TV", not `plex`) and shows a single Home
crumb (an extra Back crumb appears only when Back would land somewhere other
than Home); artwork-less rows show a quiet centred initial.

**One destination, one title.** The header's destination control (beside the
search box; the phone's search launcher and search sheet) is the only place the
aim is shown; rows do not repeat it; Browse lists and Now Playing do not repeat "Playing on
<name>" (a phone keeps one aim line inside Now Playing, after the queue, where
the header is out of thumb reach). **Now Playing is one hero** (ruling
2026-11-27, `shell/NowPlayingView.jsx`, `shell/nowPlayingModel.js`): the video
inline (Expand fills the view; Esc shrinks) or the art, the title once, a
subtitle (show · S1 E3, or artist · album) and where it plays ("on This
device"); the state word only when it is not simply playing. A video shows its
own poster until it plays. On a wide screen the queue sits beside the hero; on a
phone the hero sticks with its transport and the queue scrolls under it. The
bottom bar never shows on Now Playing (one status). ← / → seek 10 s unless a
field or a control owns the arrows; Space per the Space rule. Expanded and
playing, the controls fade after 3 s without a pointer move (held while a bar
menu is open) and come back on any move, touch or key. Add only appears as
**Queue what others send** in More ⋯, with its one-line explanation; on this
device it is unavailable ("This device only plays what you start on it").
Played earlier is not on this device's Now Playing (the History page lists
plays per screen); a screen's Remote keeps its own. Browse rows without artwork lead with a real icon per
source (`browse/sourceIcons.jsx`), never a letter tile, and two source roots that
read the same are one row.

**Header, scope and house indicator.** The destination is its own 44 px
control after the search box ("Plays on Office Screen", at most 18rem, 13rem
below 1100 px, a long name ellipsised); on a phone, the search launcher is
drawn like that box with the compact control at its right end
(`shell/Dock.jsx`), under the house indicator and the gear. Scope
is one segmented control, the same 44 px height as the search field. The house
indicator hides at 0, otherwise "N playing" with a small dot at the same height.

**Handle and rail.** The bottom handle names what is there — art, title, and
the state in words ("Ready to play", "Paused", "Playing on <this browser>") —
with **Resume** as its one amber control when ready or paused (the word shows
from 480 px up; on a narrower phone the amber play glyph, still named Resume,
leaves the title the room). The rail keeps Home / Browse / Devices; the selected
item is text colour with a 3 px amber left marker, the others muted.

## What This App Is

The Media App is the household's **universal content front door and universal
remote**. It is one surface — opened in any browser at `/media` — where a person
can:

- find **anything** the system knows how to play (movies, shows, music, hymns,
  audiobooks, photos, livestream channels, camera feeds, apps),
- play it **right here** in this browser,
- or send it **anywhere** in the house,
- while seeing — and controlling — **everything** that is currently playing on
  every screen and speaker the household owns.

The app adds no content knowledge of its own. It is a thin dispatcher over the
content paradigm (`__docs/reference/content/`): anything resolvable by the Play
API is in scope, and a new content format landing in the platform appears in
this app with zero app changes.

## Objectives

1. **One front door.** A user never needs to know which backend system holds a
   piece of content. Search and browse span the entire catalog.
2. **The browser is a first-class playback surface.** Local playback is not a
   preview mode — it is a full session with a queue, transport, volume,
   shuffle/repeat, and persistence.
3. **Every screen in the house is one tap away.** Dispatching content to a TV
   or kiosk is as easy as playing it locally, including waking the device.
4. **Total session awareness.** The fleet view answers "what is playing in my
   house right now?" at a glance, live.
5. **Control without disruption.** A user can pause, seek, or re-queue any
   device's session from this app without touching what they themselves are
   playing (peek), and without walking to the device.
6. **Sessions are portable.** What's playing on the TV can be pulled to a
   laptop (take over); what's playing on a laptop can be pushed to the TV
   (hand off) — position, queue, and settings travel with it.
7. **Nothing is lost, nothing blocks.** Reloads and crashes resume where the
   user left off. A dead device, a failed dispatch, or an unreachable backend
   never takes the rest of the app down with it.

## Non-Goals

- **Running on the TVs themselves.** Kiosks and TVs run a separate
  screen-framework player app. This app dispatches to them and observes them;
  it is never installed on them.
- **Accounts, profiles, personalization.** No login, no watchlists, no
  recommendation engine. The start page works from what the household holds and
  has played (see [Jobs to be done](#jobs-to-be-done)): it offers picks from
  the household's own library with a stated reason, and learns nothing about
  one person. (A per-browser display name exists purely so external
  observers can label this client.)
- **Catalog management.** Read-only against the content APIs.
- **Livestream channel administration.** Programming a channel (DJ board,
  per-channel queue admin at `/media/channels/*`) is a separate app. This app
  consumes channels as tunable content only.
- **Surveillance UI.** Camera feeds are tunable content; PTZ, detection
  overlays, and other camera-specific controls belong elsewhere.

---

## Jobs to be done

Every surface in this app is designed from the job a person is trying to get
done, then from the stories that make the job concrete, and only then from the
data that happens to exist. A section earns its place because a job needs it.
A list the backend can produce is not a reason for a section.

This section is the standard that the User Stories and the start page are held
to. Where the built page differs, the difference is listed under
[Where the start page stands](#where-the-start-page-stands).

### The method

Apply these steps, in order, to the whole view and then to each section on its
own. A section is analysed independently: it does not inherit its neighbour's
container, card size or count.

1. **Name the job** in the person's words, as situation, want and outcome:
   "When …, I want …, so I can …". If no situation can be named, there is no
   job and no section.
2. **Write the stories**: who is asking, on which device, at what time of day,
   and what they do next. A story that never ends in an action is a report, and
   belongs on a history or admin page.
3. **Decide what qualifies.** State what the section includes and what it must
   leave out. Exclusions are part of the design.
4. **Decide the order.** Say which signals rank the items and why the first
   item deserves to be first. A section sorted only by time is a log.
5. **Choose the interface for that job**: how many items, what size, the one
   fact each item shows, the one action it leads with, and where the rest go.
6. **Say how it will be measured.** Every play and open started from the start
   page logs the section and the position it came from. A section whose items
   are never used is removed or redesigned.

### The jobs of the app

| # | Job | Situation |
|---|-----|-----------|
| 1 | **Control what is on** | Something is playing in another room; I want to see it and stop, pause or steer it without walking there. |
| 2 | **Pick up where we left off** | I was partway through something; I want back in, at my spot, on the right screen. |
| 3 | **Start an occasion** | We are about to do something we do regularly (the morning programme, family movie night); I want it going, on its screen, without assembling it. |
| 4 | **Find a specific thing** | I know what I want; I want to reach it without knowing which system holds it. |
| 5 | **Find something for now** | I have time and no plan; give me a few good options, or just pick. |
| 6 | **Look back** | I want to know what played (that song, what the children watched) and maybe play it again. |

Jobs 1 to 3 are answered by the start page without typing. Job 4 is search and
Browse; the start page's part is to make both reachable at once. Job 5 is a
few picks and a way to be surprised. Job 6 is occasional and belongs on its
own page.

Two things a media library can easily list are not jobs here, and have no
section: **what was added lately** and **what usually plays at this hour**.
Nobody in the household opens this app asking either question. Being new is
at most one reason a pick is offered (job 5), and the time of day is at most a
signal for which occasion comes first (job 3).

### Two kinds of play

A play means one of two things, and the household's memory has to keep them
apart.

- **A media play.** Someone chose to watch or listen to the item. The item is
  the point. "Carry on with this" is a real job.
- **An app play.** Another app played the item as part of its own activity: a
  ride video behind a Fitness workout, a lesson video as a step in a Piano
  course. The activity is the point. That app already decides what comes next,
  under its own rules (workout governance, lesson credit, course order), and on
  its own device.

Offering to carry on an app play from the Media start page answers a question
nobody asked. Nobody wants the last fifteen minutes of a ride video on the
office TV; they want to ride again, in the Fitness app.

The distinction is how the play was started, never which library the item is
in. Someone who deliberately puts a piano lesson on the living-room TV from
this app has made a media play, and it is treated as one.

| Surface | Media plays | App plays |
|---------|-------------|-----------|
| Playing now | yes | yes, named as the activity ("Piano lesson on Piano Tablet") |
| Carry on | yes | no |
| History | yes | yes, named as the activity |
| Search and Browse | always | the item is always findable and playable |

Media play and app play are the two commonest readings of a play's context.
The full set, and the facts behind them, are in
[The context of a play](#the-context-of-a-play).

### The context of a play

The item's own metadata says what it is. It cannot say why it played: the same
lesson video is a step in a course on the piano tablet and a deliberate choice
on the living-room TV. That belongs to the play, so every play carries a
context, and the start page and History read the context before they decide
anything about the play.

The household's plays come from many places, and each means something
different:

| Context | Example | What the play means |
|---------|---------|---------------------|
| Picked in Media | a film chosen from search and sent to a TV | a media play; the item was the point |
| Fitness | a ride video behind a workout | part of a workout; Fitness owns what is next |
| Piano | a lesson video in a course, a backing track | part of a lesson; Piano owns what is next |
| A household list | a clip played from the Family Home Evening list | part of that occasion; the list was the point |
| A routine | the office morning programme | scheduled; nobody chose the item |
| Phone or car listening | songs and radio on the phone app or in the car | ambient; a sitting of many short items |
| Speaker listening | a playlist sent to a bulb speaker, its songs playing on | ambient, like phone music: background listening, a sitting of many songs ("Music · 20 songs") |
| A queue running on | shuffle, "keep similar things playing", the next episode starting by itself | a consequence of an earlier choice |
| Development and testing | a demo clip played while building or checking the app | not household use at all |

**Recorded facts.** Written once, when the play happens, by the surface that
started it. They are never guessed afterwards, and a play that predates them
simply lacks them.

| Fact | Answers | Values |
|------|---------|--------|
| Surface | Which app or system started it | Media, Fitness, Piano, School, a routine, a share, the phone app, the car, a development build or test harness |
| Initiation | How it started | picked by a person, resumed, advanced by a queue, scheduled, sent from another device |
| Entry point | Where the pick was made | search, Browse, the start page with its section and position, a details page |
| Launched from | What it was playing as part of | a show, album, playlist, station, course, workout, or household list (named: "Family Home Evening") |
| Who | Who started it, and who was there | the starting device or person; the audience when the screen knows it |
| Outcome | How it ended | finished, stopped, skipped within seconds, replaced, screen went off, failed; and the time actually played |

`audience` is the household members using the screen when the starting app knows them (the Piano app's current pupil, the Fitness riders), recorded as user ids.

**Declared context.** Whoever starts a play may also state its context
outright, as optional tags that ride with the play: "this is development",
"this is Family Home Evening". A declared tag is a recorded fact and wins over
anything worked out. This is how a test on a real screen through the real app
is kept out of the household's memory: the person testing says so (a switch in
the app, a parameter on a link or an API call), and every play made that way
carries the tag. Development builds and test harnesses set it by themselves.

**The car.** The phone app already knows when Android Auto is the one driving
playback (`DrivingRadio.isCar`, by the controller's package), so the car is a
surface the phone reports and not something to infer from the songs.

"Launched from" is the distinction Fitness already draws between an item's own
identity and its launch context
(`__docs/reference/fitness/item-identity-vs-launch-context.md`); it is one
idea across the apps, not a second one for Media. The ledger's `origin`
(a routine or another device) becomes two of these facts, surface and
initiation.

**Readings.** Worked out from the facts, by rules that can change and be run
again over the same facts. Nothing here is stored as if it were recorded.

- *Kind of play*: a media play, an app play, an occasion, ambient listening,
  scheduled, or not household use.
- *A sitting*: plays that share a surface, a screen and a launched-from, close
  together in time, read as one thing ("In the car · 8:28 to 9:08 · 7 songs").
- *Resumable*: whether the item is something a person goes back to. This is
  the one judgement the typed-decision gateway makes (see Ranking).

**What each surface does with it.**

| Kind of play | Playing now | Carry on | History |
|--------------|-------------|------|---------|
| Media play | yes | yes | yes |
| App play (Fitness, Piano) | named as the activity | no | named as the activity |
| Occasion (a household list) | named as the occasion | the list as a whole when it was left unfinished, never one clip from it | one entry for the occasion |
| Ambient listening | yes | no; its station or album is reached through its occasion | one entry per sitting |
| Scheduled | named as the routine | no | named as the routine |
| A queue running on | yes | counts for its series or album | inside its sitting |
| Not household use | marked as a test | no | no; a debug view only |

History is where context matters most. Without it History is a list of titles
and times; with it, it reads as what the household did: "Family Home Evening ·
Living Room TV · Sunday evening", "Piano lesson · Piano Tablet", "Workout ·
Garage", "In the car · 7 songs".

### The start page, section by section

**Whole page.** Job: "When I open Media, show me the one or two things I most
likely came for, and get me to everything else in one step." The page is
ordered by job, most urgent first: what is on now, what to carry on, what we
are about to do, something for now, how to find something. A section with nothing to say is absent. A page with nothing
to carry on is correct, and leads with search and Browse.

**Playing now** (job 1)

- *Stories.* "The TV downstairs is still on after bedtime; I want to stop it
  from my phone." "I can hear music in the office; what is it and who put it
  on?" "A film is on in the living room; I want it on my tablet instead."
- *Qualifies.* Every screen with something on, app plays included, this device
  excluded (it has its own bar).
- *Shows.* What, where, who or what started it and when, how far in and how
  long is left, who is in the room when the screen knows.
- *Leads with.* Pause and stop, then Remote and Move here. An app play shows
  only what its app allows to be steered from outside.
- *Interface.* One dense line per screen, pinned to the top. It takes room
  only when something is on.

**Carry on** (job 2)

- *Stories.* "We stopped the film last night with half an hour left; put it
  back on the same TV." "We are three episodes into a series; next one."
- *Qualifies.* Media plays only. Left out: finished items; anything too short
  to resume (clips, idents, single songs); items barely started, which were
  browsed and not watched; items within the credits; test and shared clips;
  items gone stale for their kind; anything playing now.
- *How it is decided today* (`domain/carryOnRules.mjs`, called from
  `HouseholdMediaMemoryService.carryOn`). The kind of an item is the reading
  (`kindOfPlay`) of its newest play-ledger row in the last 45 days, with
  `play_reading.app_screens` for plays recorded before contexts existed; an
  item the ledger never saw is kept, so nothing vanishes for lack of history.
  A next episode takes the kind of the episode it follows, so the next ride
  video after a workout is not offered either. Then, in order, an entry is
  dropped as: `kind:<kind>` (any kind but media), `song` (type `track`),
  `finished`, `too-short` (under 5 minutes long), `barely-started` (under a
  minute or under 3% in), `credits` (past 95%), `stale` (last played more than
  30 days ago for a film, 21 for an episode, 14 for anything else; a next
  episode by when the one before it was finished). A Continue listening row
  (a book, a talk) has already been judged by
  Continue listening's own rules (`domain/continueListening.mjs`;
  [technical reference](media-app-technical.md#get-householdcontinuelimit20)),
  which leave out a book whose newest play was an app's or a test's, for the
  phone's Continue and here alike. Ambient (the car, a phone), scheduled (a
  routine-started bedtime story) and occasion (a talk from a household list)
  plays keep it: carry on's own kind rule would drop every book. Forty candidates are read before the cut so
  dropped ones do not starve the list.
- *Order.* How recently, how much time was put in, how much is left, whether a
  series has momentum (several parts this week), whether it played on this
  screen or the one this device plays to, whether this is its usual time, and
  who started it. Today the score is 0.45 recency (halves in about five days)
  + 0.2 time put in (full at 30 minutes; a next episode counts half) + 0.15
  momentum (distinct media plays of the series in the last 7 days, full at 3)
  + 0.1 fit (an hour or less left) + 0.1 this screen (the asking device or any
  duplicate merged into it: `?deviceId=`, else the page's `X-Daylight-Device`
  header; suggestions rank for the screen they answer). After sorting, only
  the best entry of each series is kept. The usual time and who started it are
  not yet used. An answer that dropped something logs
  `media.carry-on.ranked {kept, dropped: counts by reason}` at info; one that
  dropped nothing is sampled.
- *Shows.* One card per series, course or album, never several parts of the
  same thing. Each card says why it is here: "27 min left · Living Room TV ·
  last night", "Next: episode 4".
- *Interface.* A few items, the first one largest. Never a long row. Often
  empty, which is correct.

**Occasions** (job 3)

An occasion is something the household does with media, by name: the morning
programme, the evening programme, family movie night, Family Home Evening,
cartoons, music while working. It is the same idea as "launched from" in
[The context of a play](#the-context-of-a-play), seen from the front: the
contexts plays come from are the things the start page offers to start.

- *Stories.* "It is 7 am in the office; start the morning programme." "It is
  Friday evening; movie night, help us pick." "Put the cartoons on for the
  children while I cook."
- *Qualifies.* Occasions are worked out, never asked for. The household's own
  lists (programmes, menus, watchlists, queries) are the strongest statement
  of what it means to do, so every one is a candidate; a pattern in the play
  history that no list names is a candidate too. A candidate becomes a tile
  only on evidence: how many days it was used, whether it keeps a rhythm of
  weekday and hour, on which screen, and what its sittings are made of. The
  typed-decision gateway then classes each candidate from that evidence:
  a living occasion (a tile), automatic (it starts by itself or belongs to
  another app: no tile), seasonal (a tile in season), dormant (a list nobody
  uses: no tile), or a one-off or a test (no tile). A list is never shown
  just because it exists, and the set is worked out again as habits change.
- *Order.* By how likely it is now: its usual days and hours, and this
  device's usual screen. This is all that remains of "usually at this time".
- *Shows.* The occasion's name, its screen, and what starting it would do:
  "Next: Genesis 12 · 3 items · 22 min" for one that knows its sequence;
  "Pick a film" for one that needs a choice.
- *Leads with.* **Start**, for an occasion with a sequence: one press, on its
  usual screen. **Pick**, for one that needs a choice: it opens a short list
  made for that occasion (for movie night, family films not yet watched, a
  few suggested first, and **Surprise us**).
- *Interface.* A small set of named tiles, the likeliest first and larger.
- *Built* (2026-12-01): `browse/OccasionTiles.jsx` on the start page,
  between Carry on and Something for now; the rules in
  `server/domain/occasions.mjs`, the nightly work in
  `server/application/OccasionsService.mjs`
  ([technical reference](media-app-technical.md#29b-occasions-job-3)).
  - *Candidates.* Every programme, menu and watchlist with something to
    play, except a screen's own home menu (most of its entries open other
    lists or apps). A weekly list (Family Home Evening, now one Agenda list per
    week) is one occasion across its weeks: a week's own hymn or clip still
    counts for it, through the hymn and clip collections its entries name.
    Then patterns in the history that no list names, by screen and what the
    sittings hold, seen on five days or more.
  - *Evidence* from 60 days of sittings: days used, weekdays, usual hour,
    screens, what a sitting holds, and days that were only a burst of quick
    starts (someone trying things).
  - *Classed once a night* (03:20, and after a restart when a day old). The
    rules settle what they can without asking: never played, or played on
    fewer than three days and not in the last two weeks → dormant (a list
    used once or twice lately is asked about: it may be coming into
    season); only bursts → a one-off; only started by
    a routine or another app → automatic; a pattern with nothing to open
    (songs on the phone, "films on this screen") is kept but not classed.
    Each of the rest is one typed decision over the six classes; below 0.6
    confidence it is uncertain. Only living occasions, and seasonal ones
    played in the last three weeks, become tiles. On the household's data of
    2026-12-01: 45 candidates, 15 decisions a night.
  - *Order.* Usual weekday, usual hour within 90 minutes, and usual screen
    being this device's or the one it plays to; then how many days. At most
    six.
  - *Shows.* Name, screen, and what it would do, read from the list itself:
    "Next: Genesis 12 · 3 items · 22 min" for a programme or watchlist;
    "Pick from 33" for a menu; "This week's list" for a weekly list. No
    tile while its list cannot be read or holds nothing (a week not yet
    published counts as nothing); the first tile is
    larger; the section is absent when there is nothing to show or the read
    fails.
  - *Leads with.* **Start** for a programme or watchlist: the list sent to
    its usual screen, which is always a screen of the household's fleet,
    never someone's browser, a phone or a speaker (by its type in
    `devices.yml`), or another app's screen (one with no such screen is
    offered as Pick), recorded with the list as launched-from, so the play
    reads as that occasion. **Pick** for a menu, a weekly list or a series
    pattern: opens its page. A weekly list is Pick, not Start: its steps
    include apps (Charades, Gratitude) that only the screen's own menu runs,
    and Media has no action that opens a menu on another screen.
  - Logged: `home.occasions-shown {offered, shown, ids}`,
    `home.occasion-started`, `home.occasion-picked`, and on the server
    `media.occasions.rebuilt {candidates, living, dormant, calls, ms}`.

**Something for now** (job 5)

- *Stories.* "I have an hour and no plan." "Just put something good on."
- *Qualifies.* Things in the household's own library, each with a reason it
  can state: not watched yet, a favourite not seen for a long time, the next
  thing by someone whose work was just finished, added this week. Nothing is
  suggested that the household does not hold.
- *Leads with.* Play, and **Surprise me**, which picks one and can be pressed
  again.
- *Interface.* A handful of picks, different each day and the same all day.

**Favourites** (job 3)

- *Stories.* "The things we always come back to, without searching."
- *Interface.* Small fixed shortcuts beside the library entry points. A
  favourite that is also in progress appears once, in Carry on.

**Find** (job 4)

- *Stories.* "I want a film but do not know which." "Take me to Music."
- *Interface.* Search stays in the header. The library's main areas are tiles
  on the page, in sight without scrolling to the end.

**History** (job 6)

- *Stories.* "What was that song an hour ago?" "What did the children watch
  this afternoon?" "Play yesterday's story again."
- *Shows.* Plays grouped into sittings ("Phone · radio · 8:28 to 9:08 · 7
  tracks"), app plays named as their activity.
- *Interface.* Its own page. The start page carries a link to it.
- *Built* (2026-12-01): `browse/HistoryView.jsx`, `browse/historyModel.js`,
  `browse/History.scss`, at `/media?view=history` (a Home-area view, so Back
  names Home). It reads `GET /api/v1/media/household/history?days=14&limit=60`
  (technical doc §2.4): two weeks of plays, grouped into sittings and named
  on the server (`sittingLabel` in `server/domain/playReading.mjs`).
  - One vertical list under the title "History", grouped by the household
    date a sitting started on (its `localTime`): "Today", "Yesterday", then
    dates ("Mon, Nov 30"). Days and clock times are the household's (the
    response's `tz`), whatever zone the browser is in.
  - One row per sitting, newest first: up to three small pictures from its
    first items, overlapping (an icon for its kind when none has a picture:
    a car, a note, a piano, a barbell, a school, a calendar, a list, a film);
    its name; then "<screen> · 8:28 to 9:08 AM · 7 songs". The second time is
    when the sitting's last play started (the ledger records starts only),
    not when it ended. A sitting of one
    item reads "<screen> · 7:05 PM", with the item's title after it when the
    name is not already that title. Counts use the item kind (songs,
    episodes, films, videos), "things" when the kinds are mixed or unknown.
  - Names: an occasion by its list ("Family Home Evening"), a routine by its
    name, an app by its activity ("Piano lesson", "Workout", "School"),
    ambient listening as "In the car" (the car) or "Music", a media sitting by
    its first item's series or title. Playback-hub speakers are recorded like
    screens (the backend reads the hub's status, since a speaker sends no
    progress of its own), so songs on a bulb are background music: a
    playlist sent there reads "Music" under the speaker's name, with its
    count of songs, and a cast someone sent shows who sent it. When the plays recorded who was there,
    their names follow ("Piano lesson · <name>") and their photos
    (`/static/img/users/<id>`, the generic user photo if one is missing) sit
    at the row's end. Only members of this household are named: an id whose
    profile is missing or belongs to another household is left out of the
    name and asks for no photo.
  - Media, occasion and ambient rows carry ▶, and it replays what the sitting
    played, nothing else (`sittingPlayTarget` in `browse/historyModel.js`):
    - a show or a season (a media sitting whose items are all episodes of
      one series) carries on from its newest episode, through the usual play
      with its saved spot, rather than starting again at the first episode;
      a sitting of one item plays that item the same way;
    - anything else (an occasion such as a household list, ambient listening,
      an album, a playlist, or a mix) plays the sitting's own items as one
      queue, in the order they played, at most 50
      (`useContentDispatch.playItemsAsQueue`: one item action with
      `collectionItems`, here or on a screen, compacted to ids and short
      titles with one shared play context so it fits the load URL; with no
      screen chosen yet, Play on… sends the same list). A speaker has no
      queue and refuses it in plain words.
    - A list, album or playlist id is never played: what a list holds today is
      not what was played that evening.
    App and routine rows have no ▶: that app or routine decides what plays
    next.
  - A press on the row opens it in place (one open at a time) to its items,
    each with picture, title and the time it started, a press to open it,
    and the full ⋯ verbs (`useItemVerbs`); a play from there records the
    entry point `{ point: 'history', position }`.
  - A read the server marks `degraded` (catalog lookups ran out of time, so
    some pictures are missing) is read once more ten seconds later, like the
    start page's (`household/useRetryDegradedResource.js`).
  - The first read shows five skeleton rows; a failed read is one line,
    "Couldn't load history.", with Try again; nothing played says "Things
    played on any screen will show up here."
  - Rows from before play contexts (2026-12-01) have many null kinds and
    some missing titles. They still read as words: "Something played", "2
    things", "Untitled"; no id or "undefined" reaches the page.
  - Logged: `history.shown {sittings, days, kinds, degraded, tz}` and
    `history.sitting-opened {kind, surface, count, position}` (info).

### The header: what, and where

The header holds two jobs, and each gets its own control.

**What** (job 4): "What do I want to see, play or explore?" This is the search
box. Everything inside its border is about the query: the text and its scope.

**Where**: "Where will this play?" It has two parts, and the first is far more
common than the second.

- *Know before pressing.* "If I press ▶ now, which screen starts, and what
  happens there?" A press late at night must never wake a TV in another room
  by surprise.
- *Change it.* "Put the next thing on the living-room TV."

Where applies to every ▶ in the app (start-page tiles, Browse rows, details),
so it is a setting of the whole app and not a part of a search.

- *Stories.* "I am at my desk and want this on the office screen." "I picked
  the living-room TV yesterday; today I want it here." "Is that screen in use?
  I do not want to replace what someone is watching."
- *Shows.* Always, in words: the screen ▶ plays on. In the list, each screen's
  state and what a play would do there: ready, asleep and will wake, or busy
  with a named item that would be replaced.
- *Leads with.* One press opens the list of screens. A press never changes the
  destination by itself: a choice is made from options the person can see.
- *Interface.* Its own control in the header, beside the search box and
  outside its border, reading as a statement ("Plays on Office Screen"). One
  target, not a label and a separate arrow. **This device** is always in the
  list and always one press away.
- *One play somewhere else.* Any ▶ can be asked where instead: a right-click
  or a long press on it, or the ▾ of a Play control, opens the same list for
  that one play, and the remembered destination stays as it was
  (`search/PlayChoice.jsx`, 500 ms hold, built from the start-page tile's
  disc; logged as `dest.list-opened` with `via` and `oneOff: true`); not
  offered while the item is already on a screen, where the ▶ is that
  screen's pause.
- *Remembered per device.* The choice belongs to the browser it was made in
  and is kept there (local storage), with no expiry. The laptop in the office
  keeps pointing at the office screen; the phone keeps its own choice. One
  device's choice never changes another's, and nothing about it is stored for
  the household.
- *Qualifies.* Screens that can play media for anyone. A screen that belongs
  to another app's activity (a kiosk running Piano or Fitness, configured in
  `play_reading.app_screens`) is offered under More, and is never where a
  default, a habit or a restored choice lands; only a pick in this page aims
  at it.
- *Built* (2026-12-01): `search/DestinationControl.jsx` (the control),
  `search/DestinationList.jsx` (the list), `search/PlayChoice.jsx` (the ▶
  gesture), `browse/ItemActionRow.jsx` (the Play control), `fleet/appScreens.js`
  and `cast/aimState.js`. The two-hour aim expiry and its activity clock
  (`cast/aimLifetime.js`) were removed; nothing had read them since the aim
  became sticky.

### Layout rules that follow

- **No endless sideways rows.** A sideways list with no order and no end
  serves no job. A section shows whole tiles on one line for the width it has,
  then **See all (k)**, which opens a page of its own. This is the
  [Long lists](#long-lists) rule applied to the start page.
- **Size follows importance.** The most likely next thing is the largest thing
  on the page. Equal tiles claim equal importance.
- **Every card gives its reason** in one line, and leads with one action.
- **Space is spent on jobs.** What sits above the fold on the common screens
  (a laptop or desktop in landscape, then a phone in portrait) is decided by
  job order, never by which list loaded first.

### Ranking and typed decisions

Qualification and order are rules and a score, computed on the server, the
same on every visit until something changes. An order that moves between
visits with no cause reads as broken.

The typed-decision gateway (`IDecisionGateway`, Jev) is for judgements a rule
cannot make from fields, asked once per item and kept: "Is this something a
person resumes (a film, a lesson, an audiobook), or something played once (a
song, a backing track, a clip, a demo)?" It never runs while a page loads.

### Where the start page stands

Since 2026-12-01 the start page is laid out by job as described in
[The start page and the household's memory](#the-start-page-and-the-households-memory):
Playing now, Carry on, Occasions, Something for now, Find, then History,
with no sideways rows. What still differs from the standard above:

- **Occasions** (job 3) are built from lists and history (2026-12-01), but
  family movie night has no tile yet: the household's films play as a
  pattern ("films on the living-room TV") that no list names, and the short
  pick list the standard asks for (family films not yet watched, a few
  suggested, Surprise us) does not exist, so there is nothing for Pick to
  open. Such a pattern is kept with its evidence and not classed. A weekly
  list opens its page instead of starting on its screen (see Occasions).
  Most household-list plays still carry no launched-from (only Media sends
  one), so occasions are matched by the items they hold.
- Carry on keeps only media plays someone would resume, one per series,
  ranked (see Carry on above); its usual time and who started it are not yet
  part of the order.
- **Something for now** draws its "next" reason from carry on's next-episode
  candidates that carry on does not show (often a series left for a few
  weeks), not yet from "the next thing by someone whose work was just
  finished" (a director's or author's next work); "not watched yet" reads
  only Plex films and shows from the libraries the search scopes name.
- **Playing now** steers an app play not at all; which apps may be steered
  from outside is still open (see below). Audience names come from the play's
  recorded `audience`, so a screen whose app sends none shows no faces.
- Recent was a flat list in which most entries were single songs and station
  idents. Since 2026-12-01 History has its own page of sittings
  ([History](#the-start-page-section-by-section), job 6, `/media?view=history`), and the
  start page links to it in place of the Recent row.
- The destination used to sit inside the search box as a chip that changed
  on each click (and on Tab). In the week to 2026-12-01 all 22 destination
  changes were chip clicks, mostly runs through every screen in turn within
  seconds; none used Tab; the list was opened 7 times; 21 of 25 plays went
  where the remembered destination pointed, and some landed on the piano
  tablet by accident. Built the same day: the destination is its own control
  beside the box ("Plays on …"), a press opens the list and never cycles, Tab
  is not captured, a browser with nothing stored starts on This device, and
  another app's screen is only ever picked. Every play surface has one Play
  control or ▶; the rows do not repeat the destination. Changes are logged
  once as `dest.list-picked {from, to, via}`.
- A play records its device, item, start time and, for routines and casts
  only, an `origin`. `play/log` now accepts and stores a `context` (surface,
  initiation, entry point, launched-from). Piano and Fitness send one on every
  report: their surface, `initiation: 'app'`, the course (Piano) or launch
  context (Fitness: the show, season or playlist the episode was launched
  from) as launched-from, and the pupil or the household riders as audience
  where known. The Media app sends one on every play it starts, here or on
  another screen: `surface: media`; `initiation` `picked`, `resumed` (a saved
  spot), `sent` (another screen) or `queue` (reached by the queue, not the
  tap); the entry point (home with its section and place in it: `now-on`,
  `carry-on`, `picks`, `favourites`; search with the result's place, browse,
  details, history, link); and the show, album or playlist as launched-from
  when it was played as a whole or from inside its page. No other surface
  sends one yet, so household-list, phone, car and development plays are
  still indistinguishable from untagged plays; outcome is not recorded, and
  time actually played is unknown.
- A Media app play records the section it started from (`context.entry`, and
  `entry` on the `play.sent` log line), so a section's use can be counted from
  here on. Plays before this, and plays from other surfaces, have none.

### Not yet decided

- Whether a person can pin or dismiss an occasion by hand (today the set is
  worked out again every night).
- Which other apps make app plays (School media lessons, living-room reading
  sessions) and whether Playing now may steer them.
- Where audience ("who is in the room") comes from and which screens have it.

---

## User Stories

Each story below serves one of the [jobs to be done](#jobs-to-be-done).

### Discover
- As a household member, I want to type a few characters and see live results
  from every source at once, so I can find content without knowing where it
  lives.
- I want to narrow a search to a scope ("Movies", "Music", "Books") from the
  search box itself. Every new search starts catalog-wide; scope is
  deliberately never carried over between searches or reloads.
- I want a home screen with my in-progress item and recent plays, so the
  common case is zero typing.
- I want to drill into any category, folder, or collection and page through
  it, with containers and playable items distinguished.
- I want a detail page for any item showing artwork, description, and every
  action I can take on it.

### Play locally
- I want to play anything in this browser immediately, and keep browsing,
  searching, and queueing while it plays.
- I want playback to continue uninterrupted no matter which view I navigate
  to — a persistent mini player tells me what's playing and lets me
  pause/stop from anywhere.
- I want a full Now Playing view with seek, transport, volume, the queue,
  and a hand-off control.

### Queue
- Against any search result, browse row, or detail page, I want the four
  queue actions — **Play Now**, **Play Next**, **Play First**, **Add to
  Queue** — without leaving where I am, with instant visual confirmation.
- I want to see the queue, jump to any item, remove items, clear it, and
  toggle shuffle and repeat (off/one/all) — whether or not anything is
  playing.

### Cast
- I want to send any item to one or more devices in a single action, choosing
  per dispatch whether my local playback **transfers** (stops here) or
  **forks** (keeps playing here too).
- I want to watch the dispatch progress live (wake → prepare → load), and
  retry a failed dispatch without re-entering anything.
- I want to set a preferred cast target once so subsequent casts are one tap.

### Observe and control the fleet
- I want one view listing every configured device with its live state:
  online/offline, what's playing, position, and queue — marked stale when the
  connection drops rather than silently lying.
- I want to open a remote-control panel for any device (peek) and drive its
  transport, seek, volume, and queue — and have controls respond instantly
  even though the device confirms asynchronously.
- I want to pull a device's session to this browser (take over) and have the
  device stop while I continue from the same position with the same queue.
- I want to push my local session to a device (hand off) with everything
  intact.

### Trust it
- When I refresh or my browser crashes, I want my session — item, position,
  queue, settings — exactly where I left it, with an explicit, confirmable
  way to reset to a clean slate when I want one.
- When something fails to play, I want the app to move on to the next queue
  item and tell me, not freeze.
- As a home-automation author, I want to open the app with `?play=…`/
  `?queue=…` deep links and to observe/control the browser session over
  WebSocket, so the app composes with the rest of the house.

---

## Primary User Journeys

All journeys are concurrent and non-exclusive — the app never forces a mode
switch. (These J-numbers are referenced by the requirements doc.)

### J1. Discover and play locally
Search or browse → pick an item → it plays in this browser. Browsing,
searching, and queueing remain available before, during, and after playback.

### J2. Build and manage the queue
From any item: Play Now / Play Next / Play First / Add to Queue. Against
the queue: remove, jump, clear, shuffle, repeat (off/one/all). Available at
all times, for the local session and for any peeked remote session alike.

### J3. Dispatch to a remote device
Find content → pick target device(s) → choose Transfer or Fork → dispatch.
The device wakes if needed; progress streams live; failures are retryable.

### J4. Observe the fleet
One view, every device, live: state, current item, progress, queue. Offline
devices stay visible with their last-known snapshot.

### J5. Peek and control a remote session
Open a device's remote-control panel and drive its transport and queue
without altering the local session in any way.

### J6. Take over a remote session
Pull a device's session to this browser: the device stops, the local session
adopts its item, position, queue, and config, and resumes seamlessly.

### J7. Hand off local to a remote
Push the local session to a device, Transfer or Fork. The device adopts the
full session state and resumes within seconds of where local was. The fast
path is **Play on a screen** on the handle: one tap on a screen moves what plays
here, starting from the beginning unless "Start where I am" is chosen.

### J8. Resume after disruption
Refresh, crash, or network blip → the session restores from persisted state.
An explicit reset action (with confirmation) returns to a clean slate.
A session that was persisted as **ended** (the queue played out, or an end was
held) replays from the start of that item when you press Play after a restore.

### J9. External trigger
An external system opens `/media?play=<contentId>` (plus optional shuffle/
shader/volume) and the content autoplays locally — exactly once, idempotent
across refreshes. Remote dispatch from external systems goes through the
Device API, never through this app's URL.

---

## High-Level Design

### One shell, three regions

The app is a single-page shell with a persistent **dock**, a primary **nav**,
and a **canvas** that shows exactly one view at a time:

```
┌────────────────────────────────────────────────────────────┐
│ DOCK  All Video Music Books  [search…  ▶ Mac ▾]             │
│                                   • 2 playing, 1 paused   ⚙ │
├──────┬─────────────────────────────────────────────────────┤
│ NAV  │  CANVAS                                             │
│ Home │    one of: Home · Browse · Detail · Now Playing ·   │
│Browse│            Devices · Remote (+ Screens, Routines)    │
│ Devs │                                                     │
├──────┴─────────────────────────────────────────────────────┤
│ outcome rows (overlay: one per attempt, never in the page)  │
│ handle: art · title + state · Resume/Pause · next · stop ·  │
│         Play on a screen (while playing here) · ⋯            │
│ phone only: tab bar  Home · Browse · Devices · Search       │
└────────────────────────────────────────────────────────────┘
```

**The dock is the app's constant.** It carries:

- the **search bar** with the scope control (All / Video / Music / Books, a
  text-weight and underline segmented control) — search is always
  one keystroke away (`/` focuses it on a laptop and opens it on a phone),
  never a destination page; results drop down inline, with what this person
  picked for these words before first. A row tap opens the item (its detail
  page, or a container in Browse); every row carries a trailing ▶ that names
  where it plays (a container's plays the whole thing) and a ⋯ (**Play on
  Office Screen** / **Play**, **Play here**, **Play next**, **Add to queue**,
  **Play on…**, Open detail, favourite and watched marks),
- the **house indicator** — "N playing" (and "M paused"), an at-a-glance
  summary of the house that opens **Devices**; it is hidden when nothing is
  playing or paused, and its words, not the small dot, carry the state,
- the **destination control** — "Plays on <name>", beside the search box (on
  a phone, compact, at the right end of the search launcher; see Looking and
  watching): where a plain Play goes (This device, the named screen, or
  "Kitchen + Living Room" for a stored aim at several). A press opens the
  destination list; a pick changes it; Escape closes the list and keeps the
  choice. The same destination line
  ("Playing on …") opens the one destination picker
  in Search Mode, on Browse and Detail, and on **Now Playing**. A machine name
  ("Browser 4778f429") is never shown: an unnamed browser reads "this device"
  for its owner and "a browser" to everyone else. An
  aim is sticky: nothing expires it, so the destination chosen stays until
  changed. Opening or leaving
  a screen's **Remote** never changes the aim,
- the **settings menu** — rename this device, Screens, Routine history, Start
  fresh (itemised and confirmed).

The same words are used everywhere: **Play**, **Play next**, **Add to queue**,
**Play on…**, **Move to…** and **Remote**.

Below the canvas, at every width, the shell stacks:

- the **dispatch progress tray** — live step-by-step progress of in-flight
  casts, with each failure row retrying only its original target, content,
  options, and hand-off snapshot,
- the **mini player** — current local item, live progress strip, queue
  position counter, play/pause/next/stop, **Play on a screen** while
  something plays here (a small live picture for video);
  tapping the title opens Now Playing. **Stop on the bar clears the item**
  (ruling 2026-11-27, `shell/handleStop.js`): the spot is saved, the session
  ends, the bar leaves at once and a reload restores nothing; the tray says
  "Stopped <title>" with Undo for 5 s (restores it paused). The screen
  handle's Stop is optimistic: it hides at once, stays hidden while the screen
  still reports the stopped item, and comes back as "Couldn't stop on
  <screen>" with Retry if the stop fails. Now Playing's own Stop (More ⋯) keeps
  the queue.

Local Now Playing and a remote Peek use the same ordered controller frame:
seek, transport, then queue. The queue is the whole play order: what already
played folds into one "N played ›" row that opens in place, the current row
reads **Now**, then the next five and More (k). A row opens the item's info
view; its ⋯ holds Play Now, Move up / down, Remove from queue and Open detail
(`actions/itemMenuTable.js` surface `queue`). A queue holding only what plays
now lists nothing (peek UX, 2026-11-27): its one row, count and Shuffle /
Repeat / Clear repeated the player above, so `queue-panel` holds just the end
choice and Played earlier until a second item is queued. "When the queue ends" is one
compact segmented control under the queue. Capability differences do not remove controls;
the control stays visible and states the receiver-provided reason it is
unavailable. Stop retains the queue and Clear remains a separate action.

A destructive Move is a two-owner transaction. Its request binds an
`operationId`, destination, captured snapshot, and the source owner/revision.
HTTP or command receipt is never adoption proof. The destination must return a
typed started receipt bound to that operation, queue/current-item identity,
destination revision, and an admitted native renderer that is ready and
advancing for a playing source, or ready and still paused at the captured
position for a paused source. Paused adoption is issued without autoplay.
Rejection, timeout/uncertainty, or any newer source revision keeps
the source playing. Only confirmed adoption may conditionally stop the exact
unchanged source; **Keep playing here too** never stops it. The Now Playing
hand-off uses the same destination as the Remote's Move to…: the typed
hand-off when the screen has a playback owner to capture, else (an idle
screen, which answers `INVALID_CAPTURE`) the ordinary adopt load, counted as
adopted only once the screen itself reports the same item playing
(`cast/screenMove.js` `createScreenMoveDestination`, shared by `useHandOff`).
The screen's copy starts at this device's spot, not at 0:00 (PLACE.8a/AC2),
unless the hand-off names a start: **Play on a screen** (`shell/FlingButton.jsx`)
calls `useHandOff(id, { mode: 'transfer', startAt })` with `startAt: 0` (from
the beginning, the default) or the hot-tier position read at the tap ("Start
where I am", offered at ≥ 10% of a known duration, `cast/flingStart.js`). The
start rides the snapshot `position`, which both destinations already honour —
no new wire field.

A Remote names its screen once, in the header (name, then room); the hero's
state line is the state alone ("Playing", "Paused"), and Played earlier reads
titles, never ids (`householdModel.readableTitle`: a row whose title is its own
id reads as its show or album, else "Untitled <kind>"). Hidden screen-reader
text (`.media-sr-only`) is `user-select: none`, so a copy of the page carries
only what is on screen.

Aim labels always read the one persisted global aim, including while a person
is steering a different screen in Peek. A Remote shows the aim label only when
the aim is somewhere other than the screen it steers: aimed at that screen it
would repeat the header, and its busy note would repeat the Started by line. A busy origin is shown only when a
fresh receiver snapshot carries explicit `meta.origin` provenance: either a
known `{ kind: 'device', id }` belonging to a different client/device, or a
named `{ kind: 'routine', name }`. The current browser client and configured
fleet-device identities are compared by their canonical IDs, never by display
name; canonical `fleet:<id>` provenance and the roster's bare `<id>` identify
the same configured device. Receiver ownership metadata is not sender
provenance and is never presented as such.

**On phones the dock cannot hold all of that at once — so it doesn't try.**
At 360px there is ~336px to spend; splitting that between a scope selector, a
search input, and a 168px icon cluster left the input ~50px wide (its own
placeholder didn't fit), and a `.media-dock:has(.media-search-bar:focus-within)`
rule used to hide the scope selector and the icon cluster the instant the
field got focus — the one moment scope mattered. That rule is gone. Under
`mobile-only` the dock is now a **launcher**: a full-width "Search media…"
button plus the settings gear (`Dock.jsx`). Tapping the launcher mounts
**Search Mode** (`search/SearchMode.jsx`) — a full-screen overlay, not a
route, rendered by the shell alongside the current canvas view (which stays
mounted underneath, untouched) — giving search the whole screen instead of a
shared row:

```
┌────────────────────────────────────────┐
│ ✕  [ search…                        ]   │
│ ▶ Aim: This device                      │
│ [All] [Video] [Music] [Books]           │
│ results…                                │
└────────────────────────────────────────┘
```

Search Mode resets scope to catalog-wide ("All") on every open (except the
return from an info view it opened: `keepScope`), autofocuses
the input, and reuses `useContentCombobox` (the same search state/transport
machine `MediaContentSearch` uses) but renders its own plain results list
rather than mounting the Mantine `Combobox` popover, which doesn't fit a
full-screen surface. It mounts `ScopeChips` and `DestinationLine` unchanged —
the same components the desktop dock and Now Playing use — so "where does a
tap go" reads identically everywhere. A row tap dispatches through the same
`useContentDispatch` path as the desktop search bar: it opens the item, so it
closes search and replaces its history marker. A row's ▶, explicit container
playback and queue actions retain the search surface, query and narrowing. Browser Back or explicit close consumes the one marker pushed
on open, so repeated playback actions do not add extra Back presses. The
**Play on…** (send one item to a screen other than the aim) is in every
result's ⋯ menu; the tap on a screen sends it (three taps: ⋯, Play on…, the
screen), and the outcome row names where it went with Undo. A screen that is
busy asks "Replace …?" in its own row first; several screens take a confirm
button. The house indicator stays in the phone dock beside the
launcher; the Devices tab carries the playing-count badge as well. The phone's
bottom tab bar also carries **Search** (it opens this same Search Mode), so
the one-handed reach to search, play/pause and the aim does not depend on the
top of the screen.

Every search surface consumes one lifecycle value:
`SearchState = { query, scope, sources, results, phase, failedSources }`, where
`phase` is exactly `idle | loading | partial | complete | failed`. A new query
generation retires older callbacks, while widening may retain already observed
source failures. Pending, partial, failed and widened states therefore use the
same wording and ordering on the dock, Search Mode and destination picker: a
named source failure and its Retry action appear before any wider result claim,
and a settled empty result cannot still present as loading.

A scope the person picked is honoured (2026-11-27). When it settles empty the
search stays in that scope: the list reads "Nothing for “words” in ‹scope›"
with one action, **Search everything** (a row of the dock's keyboard model:
Arrow onto it or just press Enter; a button in Search Mode). Only that action
widens; the widened list then carries the "Not in ‹scope› — From everything"
line. A source that errored is still retried in the scope first. Logs:
`search.scope-empty {scopeKey}` and `search.widened-by-user {scopeKey, via}`.
The combobox's `widenOnEmpty: 'offer'` does this; the music picker behind a
slideshow keeps `'auto'` (a scope the app chose, widened on its own).

The empty box (owner ruling 2026-11-27): focused and empty, the dock list and
the phone sheet show **Continue** (up to 4 unfinished items, most recently
played first, from the same `household/carry-on` read Home uses, shown from its
cache with no spinner) and **Recent searches** (the last 5 distinct words, each
with its scope tag, "nephi · Scripture"). Continue rows are ordinary result rows
(select opens the info view, ▶ plays to the destination). A recent search
refills the box and reruns it in its scope; × forgets one, Clear forgets all.
Words are remembered (localStorage `media-app.recent-searches`, cap 20, one per
words case-insensitively, newest scope wins) only when a result was opened or
played. Both are rows of the keyboard model (↓ in, Enter picks); typing
replaces them; with both empty the quiet placeholder stays. Code:
`search/recentSearches.js`, `search/useSearchRecents.js`, the combobox `idle`
prop. Logs: `search.recents-shown {continue, searches}`,
`search.recent-picked {kind}`.

At tablet-up widths the dock shows the persistent search bar (with inline
scope chips), the aim line and the house indicator. On a laptop the aim label,
chips and field get room to read in full (no clipped chip or truncated name).
The left search icon remains `pointer-events: none` — it is decoration, never
a tap target.

### Comfortable use, size parity and screen input

Measured on the running app at 360, 390, 820 and 1440 px by
`media-app-p0-accessibility.runtime.test.mjs` (RELY.11a, RELY.12a, RELY.13a,
NF-A11Y, NF-DEV):

- **Every function at every size.** Search, the aim, play/pause, the house
  menu, favourites, Remote, Move to…, the sleep timer and the rest are present
  at phone width; layout differs, capability does not. No page scrolls
  sideways.
- **44 px hit targets**, portalled menu items, dialog buttons and tray rows
  included (the Mantine theme sets the floor for Buttons, icon buttons, inputs,
  menu items, checkbox rows and the dialog close). A disabled control is not a
  target.
- **Keyboard.** Tab reaches every enabled control in reading order with a
  visible focus ring; `/` focuses search (or opens it on a phone); Esc closes a
  menu, dialog or search and returns focus to what opened it. /media has no
  gamepad layer — that requirement belongs to the arcade menu only.
- **Announcements.** Each outcome is announced once through one polite live
  region (the outcome tray's announcer); ticking values (a sleep time left, a
  countdown's seconds) are `aria-hidden`; every state is also written in words
  (Playing, Paused, Off, Uncertain, …), never by colour alone.
- **Large text.** At 200 % text nothing is clipped or overlapped: the dock
  grows and wraps, the seek bar keeps its track and puts a reason on its own
  line, the handle's controls stay on screen.
- **Reduced motion.** Under `prefers-reduced-motion` the shell, menus, dialogs
  and the search dropdown stop animating (spinners keep turning).
- **Contrast** of text and confirmations is at least 4.5:1; the aim line is
  14 px or more. The edge of every control you press or type in (search field,
  destination control, secondary and transport buttons, scope chips) is at
  least 3:1 against what is behind it. The edge uses `--media-control-line`
  (the ramp's dimmed grey, no new colour and no amber); the quiet `--media-line`
  hairlines between regions are unchanged.
- **One thumb on a phone.** Search (tab bar), play/pause (handle) and the aim
  (tappable on Now Playing, and its picker) are all in the lower 60 % of the
  screen; none needs two hands.
- **Notices never take page space.** Measured layout shift while an outcome
  row leaves is under 0.02.

**Screens on the TV (Shield/FKB) accept only the D-pad, OK (Enter) and an
unreliable Back** (FKB swallows Esc). Every prompt a screen shows is therefore
operable with arrows and OK alone: the next-episode countdown takes focus on
**Cancel** (arrows move to **Play now**, OK presses, Back cancels as well);
**Put it back** is pressed by OK while it is on screen; the sleep fade offers
**Keep playing** (OK); **Show briefly** holds focus on **Close** (OK or Back closes
and the programme returns; arrows and play/pause still reach the Player, so a
call or doorbell overlay appearing meanwhile keeps the D-pad). OK on a prompt
yields to any other control that holds focus or any overlay that is up, and
**Put it back** on a "paused by" note is not claimed (OK already resumes). The end-of-queue notices and the music plaque are
informational and need no input. Journeys: `screen-tv-input.runtime.test.mjs`.

### Views

| View | Purpose | Reached from |
|---|---|---|
| **Home** | The start page by job: Playing now on other screens, Carry on, Something for now (picks with Surprise me), Find (library areas and Favourites), and the link to History; one line of whole tiles per section, See all for the rest — see [The start page](#the-start-page-and-the-households-memory). A section's See all opens it whole (`home-section`). | Default; nav; breadcrumb. |
| **History** | The household's plays on every screen over two weeks, as named sittings grouped by day; a row opens to its items with the full verbs (see "History (job 6)"). | The start page's History link. |
| **Browse** | Hierarchical catalog listing with artwork or a recognisable placeholder, kind labels, natural part ordering, and a breadcrumb containing every parent. Long collections page automatically as the end approaches; there is no separate load-more hunt. Pages are 50 titles: `GET /api/v1/list/...?take=50&skip=N` returns `{ items, total }`, and for Plex path containers (e.g. `library/sections/6/all`) the page is fetched from Plex itself (`X-Plex-Container-Start/Size`), so a 2,800-title library opens in ~0.3 s instead of sending every title. Each history entry owns `{ path, scrollTop, focusedId, loadedCount }`, captured before drilling into a container or opening Detail through either Details or More → Open detail. Back re-fetches `loadedCount` rows in one request (capped at 1,000) so a row the person had scrolled to exists again, then restores the exact prior collection viewport and triggering row focus. `loadedCount` is a viewport snapshot like `scrollTop`: re-selecting the Browse area ignores it when matching the original root entry. A specific container adds Play / Shuffle / Add at the top and names the current destination. | Nav; container rows; container taps in search. |
| **Detail** | One item: artwork, what it is and how long ("Movie · 1 hr 56 min", "TV Show · 12 episodes"), description (the source's summary when it has no description), how far each screen has got, one primary Play that names where it plays ("Play on Office Screen" / "Play here"), Play here (when it goes elsewhere) and Play on…, then **More ⋯** with the queue verbs named for their screen, Add on…, Show briefly on…, Quality…, favourite and watched marks. Opening it never plays. | A tap on any row or tile; ⋯ Open detail. |
| **Now Playing** | Full local transport: seek bar, prev/play-pause/next/stop, volume, the queue panel, the tappable aim line, and the same session controls as a screen's Remote. Hosts the visual output of the player. | The handle; Escape/Back returns (the Back button names where it goes, e.g. "Home" with a back chevron). |
| **Fleet** | Configured devices and named browser screens, live and sorted with playing first. Each card offers **Remote**, **Play…**, inline **Pause**/**Stop** while active, and a truthful unavailable **Move here** until safe native adoption exists. Silent browser rows become uncertain after two minutes. Rows also carry start status, Started by, Add only, notes and "(was …)"; the view offers Pause all / Stop all / Resume all (see "The house view"). | Nav; fleet indicator. |
| **Screens** | Screen admin: add, name and room, merge/unmerge, retire after the routines are shown, restore; "Not seen lately". | Devices → Screens; Settings. |
| **Routines** | Routine history and the routines flagged before they run. | Devices → Routines; Settings. |
| **Peek** | Remote control for one device: transport, seek, volume, and the same queue panel bound to the remote session. Controls show the asked value at once and stay live until the device confirms it (see **Intent versus actual**); a newer press supersedes, and a second Next steps on from the item the first asked for. | Fleet cards. |

The queue panel is **one component used twice**: bound to the local session in
Now Playing, bound to a remote session in Peek. Queue semantics are identical
either way — that symmetry is a core design intent, not an implementation
convenience.

### Navigation model and paths

The app owns a single route, `/media`. Views are addressed by **URL query
state**, not by sub-routes, so navigation state and playback deep-link
parameters coexist in one URL:

| URL | Shows |
|---|---|
| `/media` | Home |
| `/media?view=browse&path=<source/segment>` | Browse at a catalog path |
| `/media?view=detail&contentId=<source:id>` | Item detail |
| `/media?view=nowPlaying` | Now Playing |
| `/media?view=fleet` | Fleet |
| `/media?view=history` | History |
| `/media?view=peek&deviceId=<id>` | Remote control for a device |
| `/media?play=<contentId>&shuffle=1&shader=<s>&volume=<v>` | Deep-link autoplay (J9) |
| `/media?queue=<contentId>` | Deep-link queue append, no autostart |

Rules of the navigation model:

- In-app navigation is a **stack** (push/pop) mirrored to the URL, so the
  browser Back button, sharing a URL, and refreshing all do the right thing.
- Reselecting a primary area traverses to its existing root entry; one Back
  then reaches the prior area. Saved browse scroll and focus do not change
  that root's route identity, and its viewport snapshot remains available.
- Navigation parameters (`view`, `path`, `contentId`, `deviceId`) and playback
  parameters (`play`, `queue`, `shuffle`, `shader`, `volume`) are disjoint
  namespaces; writing one never clobbers the other.
- Deep-link playback parameters are processed **once** — a dedupe token makes
  refreshes idempotent. Unknown parameters are ignored and logged.
- Remote-dispatch parameters (e.g. `device=`) are deliberately **not** part of
  the URL contract; external remote dispatch uses the Device API.
- `/media/channels/*` belongs to the separate livestream-admin app.

### Playback is ambient, not modal

The defining architectural intent: **playback belongs to the session layer,
not to any view.** The player renders into a hidden mount that lives above
the view layer; navigating between Home, Browse, Fleet, or Peek never
unmounts or interrupts it. The Now Playing view doesn't *own* playback — it
merely re-hosts the player's visual output while open. The mini player is the
always-visible handle on the ambient session.

Consequences this design must preserve in any rebuild:

- Audio continues across all navigation.
- The session (item, position, queue, config) outlives every view.
- Format-specific rendering is delegated entirely to the platform's playable
  format registry; the app never branches on content format.

**How re-hosting must be implemented.** `PlayerBridge` owns exactly one DOM
node, always portals the player into it, and re-parents that node with
`appendChild` as views claim and release the host (`usePlayerHost`). Views
never receive the player as portal *target* directly. Rendering the player
inline when unhosted and portalling when hosted reads as equivalent but is
not: React treats a portal and a plain element at the same position — and two
portals with different `containerInfo` — as a type change, so every host
transition unmounts the media element and kills in-flight playback with
`AbortError: The play() request was interrupted because the media was removed
from the document`. Audio claims no host at all (the mini player's dock claim
is video-only), so an audio track dispatched from search mounted in the
off-screen park and was then remounted by the arriving claim; recovery fell to
the 15s stall watchdog, 19s after the tap. Guarded by
`PlayerBridge.test.jsx`.

The bridge initializes from the local controller’s snapshot and observes its session-store transitions. The action identifies an explicit restart even when the content ID stays the same.

`contentId` is the bridge's playback identity. Resolved metadata, duration,
position, and native paused/playing state are reconciled into the current
session and matching queue entry without replacing the active Player item.
Transport commands do not claim a state or position change until Player or
native-media evidence arrives. The bridge follows Player's native media
accessor (including the video element inside the DASH player's shadow root),
so host changes and focused-video presentation retain the same media element.
Native `seeking` updates the transient position display from the element's
observed position, without persisting it or claiming decoder completion.
Native seek completion publishes the element's actual position even while
paused, when another progress tick may not arrive. Seek completion does not
prove that a buffering decoder has resumed playback. Discrete native events
must match the active playback generation, accessor node, and mounted content
identity before updating the session, so a pending source replacement cannot
attribute the previous source's events to the newly selected item.
Mounted identity comes from resolved renderer metadata (`contentId`, or the
`id` field returned by `/play`), never from an unresolved playback request.
Host claims can request Player's existing `focused` shader without moving
playback ownership out of the bridge.

DASH's initial autoplay probe expires as soon as the native element emits
`play` or `playing`. A successful start followed by a user pause therefore
cannot be resumed by the delayed startup check, including a pause while the
first frame is still buffering. A source that has never accepted playback
keeps its startup probe so browser autoplay rejection can still be detected.

Plex DASH fallback streams explicitly disable stream-copy at both decision
and start. Copied source GOPs were observed at timestamps different from the
fixed-duration MPD, leaving a seek permanently without a decoded frame.
Re-encoding restores the advertised segment timeline; eligible original MP4
direct play, audio URLs, and non-DASH copy remain available. This is a global
DASH policy, not a Media-only setting: it adds encoder load and may reduce
quality/frame rate (existing defaults: 8 Mbps, 1080 resolution, 30 fps).
The historical garage 60 fps software-transcode/throttle stall remains a
regression risk; passing two movie seeks does not verify those other clients.

### Concurrency: nothing blocks anything

Every capability runs in parallel with every other: search while playing,
dispatch while browsing, peek one device while local plays and a second
dispatch is in flight. There are no modal "now casting…" states; long-running
operations surface in the dock tray and the user keeps working.

### Filter rehearsal (Remote, 2026-12-01)

When the screen a Remote steers is filtering the film it plays, the Remote shows a **Filter rehearsal** panel:
the film's filtered parts (the ones that act; start time, effect), so a grown-up can see them on the real
screen. Look-only except for the flag. The screen publishes `snapshot.filter`
(`{ contentId, on, profile, level, part }`, see media-app-technical.md) from the Media video presentation; the
panel shows only while `filter.on` is true and `filter.contentId` is the same title as `currentItem.contentId`.

- **Jump.** A part row or **Next** seeks the TV to 4 s before the part. **Replay** goes back to the part in hand.
  **Start over** forgets what this browser checked. Keys, only while focus is inside the panel (the Media app has
  keys of its own): Enter jump, N next, R replay, F flag.
- **Checked.** A part is checked once the live position passes its end, counted only after the position has been seen
  at or just before the jump target (the seek itself is not a pass; checks read the live position). Checks are kept per film in this browser (`media.cf-rehearsal.<ratingKey>` in local
  storage), never on the server.
- **Copy.** The screen's `part` against the review's `copyPart`: unconfirmed ("Copy unconfirmed") when the screen
  does not say, mismatch ("This screen is playing a different copy; times may not line up", which also blocks
  the flag), else silent.
- **Flag.** A signed-in grown-up flags the part in hand's timing; the row reads flagged and **Undo** removes it
  (rules in [content-filter.md](../core/content-filter.md), "TV rehearsal flags"). Without a grown-up token the button asks
  to sign in (an in-panel sign-in dialog). The flag is blocked, with the reason shown, while the list is being
  rebuilt, a refine runs, the copy mismatches, or nobody is signed in. A part waiting for redo reads "Waiting for redo".
- **Reads.** One review read per film (and on **Reload the list**), never a poll; failure shows **Try again**.
  Log events: `content_filter.rehearsal.opened`, `.jump`, `.checked`, `.flagged`, `.unflagged`, `.flag-failed`,
  `.load-failed` (app `media`); the screen logs `content-filter.screen-state.published`.
- **Before family viewing.** A read-only readiness CLI and the flag round-trip are in
  [content-filter-tv-rehearsal.md](../../runbooks/content-filter-tv-rehearsal.md). A flag withdraws a standing parent approval;
  undo restores it only when the certification stamp is unchanged and no other TV flag is open.

### Remote control feels local

Every remote command takes a network round trip before the device's
broadcast state reflects it. The peek surface therefore renders
**optimistically**: the affected control flips to the predicted state
immediately and locks (visually pending) until the device's real state
arrives or a short timeout expires. Conflicts between concurrent controllers
resolve by last-writer-wins at the device; the device's broadcast state is
always ground truth and the app always converges to it.

Previous and restart-current are separate transport meanings: Previous moves
to the preceding queue entry, while restart-current is an explicitly named
seek to zero. Seeking exposes `seekable`, `live`, and an unavailable `reason`
for both local and remote sessions, so live or duration-unknown playback shows
why a position control is unavailable instead of silently doing nothing.
Queue Add likewise resolves only after authoritative session state reports
the increased queue revision and appended ordinal; a transport HTTP ACK alone
is not an Add outcome. Confirmed Add receipts name the item and screen and show
that ordinal (for example, “2nd in queue”).

### Config-driven surfaces

What scopes search exposes is household configuration, not code: it comes
from the media app config
(the household `media/config.yml`, falling back to the legacy `media/app.yml`
where the scopes live today; served at `/api/v1/media/config` —
`searchScopes` becomes the scope tree; see
[`search-scopes.md`](./search-scopes.md)). Adding a search scope is a config
edit, not a deploy. `browse` entries in that file are no longer read: they fed
the home category cards, which were removed.

### Conceptual subsystems

A rebuild should preserve these seams (each is an independent concern with a
narrow interface):

| Subsystem | Responsibility |
|---|---|
| **Client identity** | Persisted per-browser `{clientId, deviceId, name, room?, connectedAt}`; the stable ID owns logs, canonical broadcasts, rename-safe routines and external control. |
| **Local session** | The playback engine: queue state machine, transport, config, persistence to `localStorage`, stall detection, auto-advance, position heartbeat. |
| **Fleet observation** | Device roster + live per-device session snapshots over WebSocket, with staleness and offline synthesis. |
| **Peek control** | Command issuance to one remote session (transport/queue/config) with ack correlation and optimistic overlay. |
| **Cast / dispatch** | Target selection, fork/transfer choice, multi-target fan-out, wake-progress tracking, retry. |
| **Session portability** | Take over (claim remote snapshot → adopt locally) and hand off (push local snapshot → device adopts). |
| **Search** | Streamed multi-source search with scope filtering and inline-actionable results. |
| **External control** | URL deep-link command processing and inbound WebSocket commands targeting the local session. |
| **Shell & navigation** | Dock, nav, canvas, view stack ↔ URL sync. |

The local session and each peeked remote session present the **same
controller interface** (snapshot + transport + queue + config) to the UI;
panels like the queue and transport are written once against that interface
and bound to either side. This symmetry is what makes J2/J5 "identical
semantics" cheap, and it should survive any rebuild. A stopped session keeps
that same queue reachable through the mini-player's explicitly named queue
handle until clear/reset removes it.

React components observe a resolved controller through `useControllerSnapshot`.
It returns the current durable snapshot, or `null` while the controller is
unavailable. `useSessionController` resolves the local or remote target and
exposes its commands. Progress displays subscribe to the separate position
channel through `usePlaybackPosition`.

### Platform relationships

- **Content paradigm** (`__docs/reference/content/`) — defines content IDs,
  formats, the Playable Contract, and the Play/Queue/Info/Display/List APIs
  this app consumes. This app restates none of it.
- **Playable format registry** — renders every format; the extension point
  for new content types (N5.1: new format = zero app changes).
- **Screen framework** — what the *devices* run. Not a dependency of this
  app; it is the other end of the command/state contracts in the technical
  doc.
- **Device session APIs & WebSocket topics** — transport/queue/config/claim
  endpoints and `device-state` / `device-ack` / `homeline` / `playback_state`
  / `client-control` topics, specified in
  [`media-app-technical.md`](./media-app-technical.md).
- **Logging framework** — all diagnostics are structured events per the log
  taxonomy in the technical doc; no raw console output.

---

## Code & Doc Pointers

- App entry: `__app_modules/media/media/browser/MediaApp.jsx` (route `/media`)
- Modules: `__app_modules/media/media/browser/` — `shell/` (dock, nav, canvas,
  views), `session/` (local session), `fleet/`, `peek/`, `cast/`, `search/`,
  `browse/`, `externalControl/`, `logging/`, `house/` (house view rows,
  house-wide actions, screen admin, routine history; events `house.*`),
  `identity/` (browser identity, registry naming, first use), `habits/`
  (what this browser learned, where a ▶ goes — "Looking and watching")
- Requirements: [`media-app-requirements.md`](./media-app-requirements.md)
- Contracts: [`media-app-technical.md`](./media-app-technical.md)
- Search scopes: [`search-scopes.md`](./search-scopes.md)
- Content paradigm: `__docs/reference/content/`

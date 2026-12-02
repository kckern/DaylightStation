# Content filter: the review page

The Admin page where a grown-up reviews one film's filtered parts (Admin → Content filter → a film).
The rest of the content filter (pipeline, EDL, player, workshop API) is in
[content-filter.md](./content-filter.md).

## The review page (2026-11-21, design "cf-journey")

The page is a queue of the film's **filtered** parts with one part in hand. `ReviewHeader.jsx` is its
one line: ‹ Films, the title, a red chip for a
failed or interrupted last run, an orange alert for a run that may be stuck, and one action: **Stop**
while a run is open, else **Refine all r** (Shift+R) on the Refine tab while filtered parts are
rough. It carries no status badge: where the film stands is said once, by the rail. The ⋯ menu holds
Refine all filtered parts again, Refine the whole film (every part, slow), "Re-refine N parts marked
Redo" (only while some are), bleep quieter/louder and All keys. A film not matched to Plex offers
no runs. The page uses the whole window (no 1200 px page cap); the list column grows with it
(380 px to 520 px).

**Stage rail** (`ReviewRail.jsx`, `railStages.js`; owner 2026-11-22: "a process chevron interlocking
rail that also serves as tabs"). Directly under the header, one 36 px row: three interlocking
chevrons, **Refine › Review › Approve**, then a plain tab **Plays n**. The chevrons are both the
film's progress and the page's navigation (`role="tablist"` / `tab`, `aria-selected`, roving focus;
← → Home End move between tabs while one has focus; a click does not keep focus, so ← → go on
seeking the film). **Plays is a toggle**: clicking it (or Enter / Space on it) while it is open goes back to the stage the reviewer was on before Plays (`setStage` remembers it), or to the film's default stage when Plays was the way in (a permalink to a part that plays); while open it shows a visible "× Back" and its title says "Click again to go back" (`via: 'toggle'` in `content_filter.review.stage_tab`). A held timing draft refuses it like any tab change. The open stage rides in the URL as `?stage=` (kept with `replace`, so Browser Back is unchanged) and wins over the linked part on arrival, so a reload returns to the stage the reviewer was on; a permalink without `?stage=` still opens Plays for a part that plays. It replaced the "Refine first" line under the header and the list's
Filtered / Plays control.

| Stage | What it says (`railStages`) | Selecting it shows |
|-------|-----------------------------|--------------------|
| Refine | "16 to refine"; the run's own words while one is open (`runState`: "Refining 10 of 18 · about 4 min left"); "Stuck: no progress for 45 min" / "Filter worker not running"; "Done", or "7 with unsure timing" with an amber "!" in place of the check while parts refine could not vouch for wait for a look ("15 to refine · 1 timing unsure" while both remain); "Not refined yet"; "… not matched to Plex" | The filtered parts on rough timing or with a `refine-*` reason (never a true scene) plus any part in a refine or queued for one. The header's Refine all sits here; the card shows no verdict buttons |
| Review | "0 of 16 reviewed" (with "· refine first" while refine has parts left); "Nothing is filtered"; with no parts yet, why ("Checking the result…", "Nothing until the film is refined") | The filtered parts: Not reviewed only, order |
| Approve | "Not yet: " + the first `signOff.missing` line; "Ready"; "Approved by …" | The sign-off panel in place of the part card (`ApprovePanel`): what is missing with a **Review the N parts without a verdict** button back to Review, **Approve for family** when the sign-off would be accepted, or Withdraw approval |
| Plays n | the count | The parts that play (browse only) |

Each stage has one state, from the data alone: **complete** (green check), **current** (filled: the
first stage still to do, or Approve when it is ready), **waiting** (muted, with the reason in its
text) or **stuck** (orange, from `runState().stuck`; the full sentence is its tooltip and the
header's alert). The open tab carries a bar along its bottom edge, so "where the film is" and "what I
am looking at" are separate marks. The film opens on its first stage still to do (`defaultStage`;
a finished film on Approve; a permalink on the tab its part is on); after that the tab is the
reviewer's choice and a stage finishing never moves it. The tab is the review scope's `stage`
(`reviewScope.js` `stageScope`), so the list, the timeline and stepping follow from one value; when
the part in hand is not among the new tab's parts, the first open one is taken in hand. On Approve
the part card is not on screen, so the part keys are off (`useReviewKeys` `partKeys: false`); Space
still plays and pauses the film and `?` lists the keys. Picking a part from the list or the
timeline goes back to Review (or Plays).

**Reviewed or not** (owner, 2026-11-22: "verified or not"). A part's status is one of **Not
reviewed**, **Kept filtered**, **Lets play** or **Redo** (and Plays for a part that plays); there is no
"To do" / "Check" split. The part card says it **once**, in one state chip (`PartState.jsx`, words from
`partState.js`: "Not reviewed", "Kept filtered", "Lets play", "Redo" or "Redo: edges", the refine word,
"Plays"); the list's status words (`rowStatus`) are the same. There is no separate timing chip, and no
green "Refined" pill. A filtered part refine left a `refine-*` reason on (word not found, coarse
edges, unknown) keeps that doubt on its **timing**: the list's timing icon is amber and the card's state chip carries
the doubt after its word ("Not reviewed · Word not found", "· Rough after refine", "· timing unsure"),
amber on an open or redo part, never a green "Safe window". The rail still counts these parts
(`reviewScope.js` `needsCheck`) as "n with unsure timing". Every tab change logs
`content_filter.review.stage_tab` (`stage`, `from`, `via`: default / click / key / part, `shown`).

**Layout** (Fable design 2026-11-22, owner: "no vertical scroll at all"). The page is exactly the
window: `.cf-review-page` is `100dvh` less the Admin breadcrumb bar and 24 px of padding, and
nothing scrolls but the list's rows; the list is `clamp(380px, 30vw, 520px)` wide. The review
column (`.cf-review__side`, 2026-12-01: the picture at 38 %, the room to the detail track) is one
grid and a size container:

| Row | Height | Areas |
|-----|--------|-------|
| 1 | `minmax(160px, auto)` | `video` (the picture) and `head` (the part's head panel; `contain: size`, so it stretches without growing the row) |
| 2 | 36 px | `transport` (Filtered \| Original, Play / pause, Play part, + Part) |
| 3 | auto | `lanes` (the Film and Near timeline lanes) |
| 4 | 20 px | `caption` (`.cf-strip-caption`: the I / O label on the left, the saving text on the right) |
| 5 | `minmax(96px, 1fr)` | `strip` (the timing strip takes what is left) |
| 6 | 40 px | `fix` (the fix row) |
| 7 | 48 px | `decide` (the decision bar) |
| 8 | 28 px | `status` (the key bar, the live region for keyed actions, and notices) |

**Live regions.** The key bar (`aria-live="polite"`) is the live region for keyed actions: the station's last message, the redo prompt and the preview retry. Other announcements are separate and narrow: the strip caption's saving text (`role="status"`), the part card's notice (`RowEditor`), the page notice and the new-part draft's note (`ReviewPage`, `PartDraft`), the run lock (`RunLock`), and `role="alert"` on the header's stuck-run and error lines. The part state chip, the I / O label and the Original badge are static: they do not announce.

Columns are `auto minmax(0, 1fr)`: the picture is 16:9 at `38cqh` tall, but never wider than the
column less the head's minimum (`--cf-head-min`, 180 px), so on a narrow column the head panel stays
readable and the picture is sized by width instead; row 1 is the picture's height, so what it gives up
goes to the strip. Measured with the render harness: 1920x1080 picture 619x348 (0.38 of the column),
strip 288 px; 1440x900 picture 480x270 (0.37), strip 187 px; 1280x800 picture 368x207 (0.32,
width-bound), strip 155 px. In the head the state chip wraps rather than cut its words. A new part and the Approve panel are
boxed panels over rows 4 to 8, both columns. Arriving without a
permalink selects the first part still to do on the opening tab (no URL change) and puts the film
4 s before it, **paused** (`previewStore.jumpToCue(cue, { play: false })`). A paused film is the
frame under review, so the Player's pause overlay is a small corner badge and nothing dims the
picture (scoped CSS under `.cf-review__player`).

**Focus.** Only controls take focus; a pointer press on a button, mark, handle, track or the player
never moves focus (`.cf-review-page` mousedown), so Space always pauses and outlines nothing; a ring
shows only for the keyboard (`:focus-visible`). Text fields and menus keep their own focus.

**A run working on the film is shown where it locks (owner, 2026-11-30: a greyed strip with the
reason in small grey text read as a broken page).** While a run holds the film, the part card leads
with `RunLock.jsx`: a lock icon, what runs ("Making this film's filter"), how long it has run, the
phase in plain words with its count and ETA (`runProgress.js`, the film status card's own words), a
bar, that effects, timing and the card are locked until it finishes and why, and a confirmed **Stop
the run…**. The timing strip is hatched and says "Locked while the run works", so a run's lock never
looks like the brief grey of a save in flight. In the library, a film with a run queued or going
shows it on its poster: a spinner, the phase with its count, a bar, and the elapsed time in its
tooltip (`RunBadge`; the library's `job` carries `kind`, `startedAt` and each step's status and
measured count while a run is open). Logged: `content_filter.review.run_lock_shown`,
`run_lock_stop`, `run_lock_stop_failed`.

**A Blur you choose is never hidden (owner, 2026-11-30: "full frame blur").** An untracked Blur
plays as a whole-picture blur; the household's long-hide limit (`full-blur.maxSec`, 5 s) turns a
longer whole-frame blur into a hidden picture only when the household settings chose the blur. A part
whose effect is the parent's ruling (`cueOverrides.<id>.effect`) is marked `ruled` by the resolver and
`convertLongHides` skips it; the effect menu's Blur caption says "whole picture (not tracked)".

**Moving a whole part (owner, 2026-11-30).** Pressing inside a part's band on the timing strip, away
from its edges (the 12 px edge grab still wins), takes the whole part: dragging moves both edges
together, length kept, never before 0 or across a neighbour, and the paused film follows its start. A
press that does not move is a click and seeks, as before. It saves like any timing change.

**Peeking and the playhead (owner, 2026-11-30: "the editor needs to be able to peek through to see
what needs to be censored without changing a setting to Don't filter", and changing the handling or
filtered/unfiltered must not reset the playhead).** **W** / **Original** lifts the filter off the part
in hand *where the film is* (`previewStore.peek(id, { seek: false })`); no setting changes and nothing
is saved. **W** again, or **Enter** / **Filtered** while peeking, puts it back where the film is; Enter
when not peeking still replays the part from 4 s before. A handling change or a bleep-level change
refreshes the filter in place and never seeks. Logged: `content_filter.review.peek_on` / `peek_off`.

**Seek and step keys (owner, 2026-11-30).** `←` `→` seek the film 1 s (Shift: 5 s) and keep the part
in hand, so a moment can be found by ear and then marked with I / O; held, they keep seeking.
`Page Down` / `Page Up` step to the next / previous part (they were `→` / `←` before). A focused
timing handle or rail tab keeps `←` `→` for itself, as before. What I / O mean depends on where the
playhead is: from 5 s before the part in hand to 2 s after it they move its edges, elsewhere they mark
a new part (see [Marking with I and O](#marking-with-i-and-o-2026-12-01)). 5 s is the 4 s a step parks
the film before a part, plus 1, so I / O on arriving at a part adjust that part.

**Timeline** (`ReviewTimeline.jsx`): two lanes, **Film** (the whole film) and **Near** (90 s around
the part in hand; its range is the label's tooltip, so the label never changes width). Everything
on a lane goes somewhere when clicked (owner: "anything on a timeline, you click it, it should go
there"): a mark, or a click within 6 px of one, takes that part and seeks to it; a click on empty
track seeks the film to that time and keeps the part in hand. Each mark has a 12 px hit pad; both
lanes draw the film's playhead, and the Film lane runs to the film's real end
(`previewStore.duration`), not to its last part.

**Seeking and zooming from the lanes (owner, 2026-11-30).** A click on empty track (under 4 px of
movement) seeks there when the button is let go. A drag selects a range: an amber band follows the
pointer, and on release the timing strip zooms to that range (`stripView.request`, adopted by the
open strip as a manual pan; 1 s to 10 minutes wide around its middle, never before 0; with no part in
hand there is no strip and the range goes nowhere). This replaced press-and-hold scrubbing. Hovering
shows the time under the pointer. On the **Film** lane only a direct hit on a mark takes a part (a whole film's marks are too
dense for the 6 px reach, which made most clicks select instead of seek); **Near** keeps the 6 px
reach. The zoomed views are outlined where they sit: Near on the Film lane, the timing strip's window
(`stripView.js`, published by the strip) on both. When the film goes outside Near (a seek, or playing
on), Near follows the playhead until another part is taken. The timing strip does the same: a seek
outside its window centres it on the playhead at the same zoom, and playing past its end pages on,
so a part can be added or edited anywhere. Shift + wheel pans the strip in every browser (Chrome
sends it as a sideways scroll).

**Gestures (owner, 2026-11-30, the confirmed table).** A click is a press that moves under 4 px.

| Where | Click | Drag | Wheel |
|---|---|---|---|
| Film / Near lanes | seek (a mark, or Near within 6 px of one, takes that part) | select a range, the strip zooms to it | — |
| Strip ruler (the tick rail, grab hand) | seek | pan the window (a manual pan) | zoom at the pointer |
| Strip track, empty | seek | select a range, the strip zooms to it | zoom at the pointer |
| Strip part band / edges | seek; a **neighbour's** band becomes the part in hand | move the part / the edge | zoom at the pointer |

Double-click the ruler to fit the part in hand (its usual window, part ± 6 s). A press on a
neighbour's band (not on its handle) picks that part through the page's own selection
(`onPickPart` → `station.pick(r, { seek: false })`): the playhead stays where it is, and words in
quick succession can be taken from the strip itself. An unsaved draft refuses the pick, as anywhere.

**List** (`ReviewList.jsx`): one 32 px line per part (status, time, effect and channel icons,
label, status word, timing icon; "Not reviewed" is the hollow circle alone, its word for screen
readers), the part in hand marked but never expanded (the card carries its details). The **effect
icon is a control**: it takes that row in hand and opens the effect menu (it stays shut when the
pick is refused, e.g. while unsaved timing holds the cursor).

**Part card** (`RowEditor.jsx`, `aria-label="Part under review"`) has no box of its own
(`.cf-card-part--spread`, `display: contents`): its pieces sit on the review column's grid. The
**head panel** (`.cf-card-part__head`, beside the picture; the effect family's colour on its left
edge) holds a run's notice, the identity and the why line; below the lanes come the caption, the
strip, the fix row, the decision bar and the status line, each a fixed row except the strip, so
nothing ever moves:

1. **Identity**: the **effect button** (icon, word, ▾; a click target, no key hint) that opens the **effect menu**; the
   label (two lines at most, the span in its tooltip); the channel icon (group and channel in its
   tooltip); the part state chip. The position and Previous / Next live in the decision bar.
2. **Why** (`whyLine.js`, up to three lines in the head panel, full text in its tooltip). Refine is no longer here: it sits in
   the decision bar (More, or alone on the Refine tab).
3. **Timing**: the strip. There is no Save step: a drag, a ← → nudge or I / O saves itself 0.5 s after
   the last move (never while the pointer is still down), shown as "Saving…" and an amber pulsing
   marker under the band that settles to grey. A refused save shows its message and is not retried on the same draft. Each band carries its part's label (the word to listen for;
   an ellipsis when narrow, full name on hover). "Saving…" shows only in the strip caption (right end), never in the fix row.
4. **Fix row** (`FixRow.jsx`, `.cf-fix`, 40 px, always rendered, so the card never changes height).
   Closed: one quiet line, "E fix timing or effect · , . nudge · I O mark · drag an edge · wheel
   zooms". Open (`E` on **Fix it**, a drag on a handle, or I / O; Esc closes it after the station's own
   Esc work; a new part closes it): the **In** and **Out** chips (time to 0.01 s, tabular, fixed width;
   the active edge is pressed, a second `E` switches edge) each with "−" / "+" buttons (`In 50 ms
   earlier`, `In 50 ms later`, same for Out), then one button per effect that fits the part (icon,
   word, key; the current one pressed; no "off", that is **Let it play**), then **Undo timing change**
   (the last autosaves of this part, back to what each replaced, or to the measured timing if the part
   had no hand fix) and **Back to measured timing** (drops the hand fix), each only when it applies.
   Every control has a word and nothing is filled. The full row is drawn first; when it overflows
   (`scrollWidth > clientWidth`, checked after each layout and on resize) it collapses before paint:
   the effects become one **Effect** ▾ menu and the ways back read **Undo timing** and **Measured**;
   if that still overflows, **Undo timing** becomes **Undo**. The row never scrolls. It widens again once the row is as wide
   as the looser form needed. `NARROW_PX` (600) is only the fallback without a ResizeObserver. Under
   600 px the key hints go and the edges tighten (`@container`, on the review column).
5. **Actions**: the film's own controls are not on the card: they sit under the picture (see **Filtered | Original**
   below). The card's row is the **decision bar**
   (`DecisionBar.jsx`, `.cf-decide`, `role="toolbar"` "Decide"), left to right: **Undo** `U` (a
   labelled tool, only when there is a verdict to undo), **More** ▾ (menu: **Redo…** `D`, which opens
   the reason prompt, and **Refine** / **Refine again** `R` while refining applies), then the three
   verbs **Let it play** `L`, **Fix it** `E` (`aria-pressed` while the fix row is open) and **Keep
   it filtered** `F`, a divider, and ‹ **Previous** (Page Up), "17 of 22", **Next** › (Page Down). On
   the Refine tab there are no verbs and no More: one **Refine** `R` button (filled when refining is
   the fix, outlined as "Refine again" once it has tried). A part that plays has no verbs and no
   More. Keep it filtered goes through the station's guarded path, so it is refused while the
   Original plays. After a saved verdict the status reads "Kept filtered." or "Lets play.", then the
   usual auto-advance.

**Button roles** (one decision per card). Exactly one button is **primary** (filled, the accent
colour): **Keep it filtered**, only while the part has no verdict, is not being heard as the original, and
the card is not on the Refine tab. Everything else is **secondary** (outlined gray: the other verbs,
the play buttons) or **tool** (quiet: Undo, More, Previous, Next). No orange, no green, and no ring
or check on any verb: a part that has a verdict is told so by the list and the status line, not by a
lit button. Only gray buttons get a gray border.
6. **Status** (28 px): the station's last message, the redo reasons (one line), notices and run
   notes. The decision bar drops its key labels at 780 px and under (with Undo showing it needs about
   750 px with them; their tooltips keep the keys); under 600 px (a 1280 window) its buttons tighten and
   Undo drops its arrow, so Next › stays whole.

The **effect menu** (`EffectMenu.jsx`; a menu, not a cycle, so no effect is saved on the way): the
effects that fit the part's channel with their keys (said `M` mute, `P` bleep, `K` skip, off (no key: menu only);
shown `B` blur, `H` hide picture, `K` skip, `F` off; true scenes `K` skip, `B` hide picture, `F`
off; `O` is the out point), the current one checked; then **Use household settings**; for a word, **More for this
word…** (a popover: this word in this film, Settings / Play / Mute / Bleep, and all of its group in
this film); for a skip, the card shown in place of it (a popover with Approve card, Draft,
Withdraw). The effect keys work with the menu closed and inside it (a letter picks and closes it).
On a shown part the filter does not track, the **Blur** item says what Blur will actually play, before
it is picked: `Blur · whole picture (not tracked)`, or `Blur · plays as hide picture (not tracked,
39 s)` when the span is past the household's hide limit; a tracked part reads plain `Blur`.
"Tracked" is the part's own track, not what it plays now: a sighting (a keyframe with cells or
`whole`; one with empty `cells` and `box: null` is a gap) in the refined cue's `regions` or in
`cueOverrides[id].regions`, by `hasSighting` (`shared/contracts/content-filter/regionTrack.mjs`, the
player's rule). A part playing hide picture or skip, or one whose profile withholds the track, has no
regions in its resolved pieces, yet a Blur on it follows the track, so it still reads plain `Blur`.
The `untracked-visual` unsure flag still reads the resolved pieces (an overlay drawn without a track). The caption judges this part alone (the player also merges neighbouring whole-frame blurs within
`BRIDGE_SEC` and pads before comparing to the limit, so a long run of short parts can still hide). The rule is
`blurPlaysAs` (`shared/contracts/content-filter/blurPlaysAs.mjs`), the same one the player's long-hide
conversion uses (`maxHideSec`, which lives there too); rows carry `tracked` and the review payload
`maxHideSec` (null when conversion is off). The "plays as" note after a save uses the same words.
While any menu is open the station keys stand aside entirely, Esc included: Esc closes the menu and
nothing else (it used to drop an unsaved timing change behind an open menu). A word skipped as an exchange is listed with
scenes but is a cue: `isSceneRow` (no members, not `cue:`) decides scene handling, `keysKindOf` the
effect keys.

**An effect change shows at once and is never dropped** (`effectHolds.js`; review 2026-11-23). The
list is the film's audit, and an effect change makes it stale: the new effect only reaches the rows
when the re-audit lands, seconds later. Until then a **hold** shows the chosen effect on the row, the
card and the list (`effectHeld: true`). A fresh audit that agrees lets go of it
(`content_filter.review.effect_settled`, `settleMs`). One that plays the part differently (Blur on a
part with nothing to blur plays as hidden) lets go and says so by name: `Blur plays as hidden on
"<part>".`, or `Skip plays without the filter on "<part>".` (`…effect_resolved_differently`, `asked`,
`plays`). A fresh audit that disagrees is believed only when it answers a reload the page issued
after the save (the page counts its reloads): the audit digest is content-based, so a save that
changes nothing leaves the audit fresh and no stale answer ever comes. A hold the audit never
settles ends 20 s after the click, saved or not, with the note `Blur is taking long to confirm;
showing what the server has.` (`…effect_unsettled`). Notes queue and are shown by the station only
while its view is live; each names its part, so it reads right wherever the cursor has moved.
Every write to one film (timing autosave, effect, card, verdict, widen, undo, household settings)
goes through one queue (`queueWrite`), so the effect button stays live while timing saves: a click
made while another write is out waits its turn (`content_filter.review.effect` carries `waited` and
`saveMs`), a later click on the same part replaces one still waiting (`…effect_superseded`), and a
write the server does not answer within 15 s rejects so one hung request cannot stall the film's
chain; the request itself is not cancelled and may still land late, the queue only stops waiting for it. A failed save puts the row back on what the server has, with the error, unless a later write
to that part has since succeeded; a part with several cues reloads after a partial failure.
**F, L and D wait while the part's effect is held**: the page says `Saving the effect: one moment,
then keep it filtered.`, sends nothing and logs `content_filter.review.verdict_refused` (`reason:
'effect-saving'`), since a verdict would judge the old effect.

While a film-wide refine runs, an effect change (key, effect menu or "use household settings") is refused up front: the page shows the run's sentence and sends nothing, instead of the server's 409, and logs `content_filter.review.effect_refused` (`rk`, `rowId`, `to`, `reason` `run` | `refining` | `channel`).
Asking for the effect a part already has (the page says `Already mute.`; a held change shows its
new effect at once, so a repeat press lands here) logs `effect_refused` with `reason: 'already'`.

The **part menu** (`PartMenu.jsx`; owner, 2026-11-22: "right-click and I can change what it is or
how it's handled"): a right-click on a part anywhere it appears (a list row, a timeline mark, a
band on the timing strip, the part in hand's or a neighbour's; the strip finds the band by time,
and empty track keeps the browser's menu), or the context-menu key / Shift+F10 on a focused list
row, opens one menu for that part. It takes the part in hand first (`pickPart`; when the pick is
refused, e.g. by unsaved timing, the menu stays shut). It names the part and its time, then
**Play filtered (↵)**, **Play original (W)**, **Jump to it**; the effects that fit with their keys
(current checked; off reads "No effect") and **Use household settings** (`station.handlers.settings`,
the same `{ effect: 'profile', disabled: false }` PUT as the card's menu); **Keep it filtered (F)**, **Let it
play (L)**, **Redo (D)** (the reason prompt, as the Redo button) unless the part plays; **Refine
(R)** unless it plays or is a true scene; **Set in point here (I)** / **Set out point here (O)** for
a single cue. The keys work inside the menu (Enter is Play filtered unless an item has focus). An
item runs on the next render, through the same handlers as the keys, and only if that part is still
in hand: a cursor that moved meanwhile (a verdict's save stepping on) drops it
(`content_filter.review.part_menu.dropped`), so it never fires on a later visit. Logs `content_filter.review.part_menu` (`rowId`, `from`:
list | timeline | strip | key) and `content_filter.review.part_menu.action` (`action`, `value`).

**Filtered | Original** (`ModePill.jsx` in `ReviewTransport.jsx`, directly under the picture): one pill
of two radios (`role="radiogroup"`, "What is playing"; `kbd` W). **Filtered** on is green text and border;
**Original** on is a filled amber (`--ds-warning`, dark text) and the pill gets an amber edge. Clicking the
mode that is off is W (`previewStore.peek`, with its effect off where the film is); clicking the one that is
on does nothing. The pill is the player's own report (its peek set publishes `peeking` to the preview store
when it starts and when the playhead passes the part), never a guess, so it returns to Filtered by itself
when the peek ends. While it is on the player carries an amber **Original: filter off** badge and outline
(`data-original`; the badge is not a live region) (`content_filter.review.unfiltered`). Filtered stays
clickable whenever Original is on, even when the part in hand has left the list (`peek_off`,
`via: 'no-part'`). Stepping and picking a
part end a peek at once (`previewStore.unpeek`). The transport row also holds **Play / pause** `Space`,
**Play part** `↵` (replays the part from 4 s before) and **+ Part** `/`. **Keep it filtered** (F, the
button, the part menu, widen) is refused while Original plays: the page says `You are hearing the
original. Press W for Filtered, then F.` and logs `verdict_refused` (`reason: 'original'`). The part menu
says **Play original**.

**Refine** (`useReviewStation.js`): R sends a send-back of the part's member cues (on a hand-fixed
part, the first R warns that refining drops the hand fix and the second sends); Shift+R (on any tab),
the Refine tab's Refine all button and the overflow Refine all again send one send-back of their filtered, non-scene
targets (rough timing for Shift+R, every filtered part for Refine all again), never the parts that
play. The overflow count and disabled state use that same eligible target set, so scene-only films
do not offer an empty refinement. If any bulk target contains hand-fixed timing, the first action warns and the same action a
second time within four seconds confirms the exact target before sending or queueing it. One run per
film: presses while a run is open collect on the page ("Queued") and go out as one send-back only
when the run finishes
`done`; after a stopped or failed run they stay queued and the page says so (the next R sends them).
A refine moves a part, which drops its verdict, so a part being refined takes no verdict ("Give it a
verdict when the new timing lands") and auto-advance skips it. While filtered parts are rough, the
rail's Review stage reads "· refine first" and the Refine tab says verdicts are given on the Review
tab (a verdict resets when its part is refined); the sign-off lists "Refine the filtered parts first:
approval needs their measured timing" for an unrefined film. A rough part refine already tried (it carries a
`refine-*` reason: not found, coarse edges) is not refined again by Refine all, and its card never
pushes Refine: the Refine stage counts it as to check (above), and it never holds back the Approve stage
(review 2026-11-22: Sonic's picture parts keep coarse edges, so "Refine all 5" looped). Keys on a part that plays send nothing (it needs no verdict and is
not refined); R on a part waiting in the page's queue takes it out again. A send-back
on an already synced film takes about 10 s per part (measured: preflight 2 s, refine 5 s, audit
1 s); a film's first refine transcribes it once. The transcript's decode is judged against the audio stream's own
end (its last packet), not the container's duration: a film whose picture or subtitle track runs on
past its sound (Sonic: audio ends 12 s before the picture) used to fail "audio decode stayed short".

**A run never claims progress it does not have** (owner, 2026-11-22: "if stuck you need guardrails,
the UI should never lie"). The 480p film copy's lock holds its builder's pid: a lock whose holder is
gone is taken at once (a worker restart had left one that a refine waited on for hours; the age rule,
3 h, stays as a backstop). Refine announces "Waiting for the film copy" / "Making the film copy" on
stderr (also after the transcript, if the copy is not ready), and these are progress phases
(`copy-wait`, `copy`). The Refine stage's text (`runState`) names the real step (Waiting for the film
copy, Making a small copy of the film, Transcribing the film, Lining up the film's clock, Refining n
of N), how long it has been in it, and past the longest that step takes (copy-wait 30 min, copy 45,
transcribe 150, sync 10, a part 10, other 20) the stage turns orange ("Stuck: no progress for …") and
the header shows an orange alert: "…: no progress for
2 h 29 min. It may be stuck; Stop it and refine again." A queued run with no live worker is flagged too.

While a remote worker holds the film, a plain verdict (approve/redo/ignore, no change) may still be
recorded (`jobs.heldRemotely`); Let it play and Undo answer 409 "A refine is running on this film.
Approve and Redo work now; Let it play and Undo wait until it finishes.", effects, timing and cards
"… can change when it finishes." On the card a run locks only effects, timing and card text. The
worker's override is saved with the current file's review marks kept (`applyResults`), through the
same per-film write queue as verdicts (`titleQueue`), so a verdict cannot land between its read and
its write.

**Timing strip** (`TimingStrip.jsx`; its edge buttons and times are the fix row's; owner 2026-11-22: "a mini timeline with handlebars i can
drag", and Fable design 2026-11-22). It fills its grid cell (the strip track is about 500 px for a
12 s window at 1440x900) and carries **no timecode readout**: the readout changed width and shook
the row. A window around the part (the part ± 6 s, or ± half its length for a long one, at least
12 s wide) with a tick every second and a label every 5 s (coarser on long windows); the part in
hand as a solid band with white handles; **every other filtered part that overlaps the window** in
its effect family's colour (owner: two bleeps close together must both show and be adjustable),
one-cue neighbours with their own thinner handles, multi-cue ones hatched with none; the film's
playhead (amber, read every 100 ms) and, once the span is edited, a thin line where the saved span
is. The track decides which handle a press means: the nearest edge within 12 px (a press farther
away is a click, which seeks), so two close parts never steal each other's handles; a drag stops at
the next part in the window, never crossing it; a grab keeps its offset (the edge does not jump
to the pointer); while dragging, a bubble shows the edge's time and the paused film follows the
handle (`previewStore.seekTo`, every 100 ms). The window holds still during a drag and widens by
3 s when a handle is let go at its edge. Keyboard: Tab to a handle (`role="slider"`, "Start" / "End",
a neighbour's "heck: Start"): `←` `→` move it 50 ms, with Shift 250 ms (`NUDGE_SEC`, `NUDGE_BIG_SEC`), `Home` / `End` put it at the
playhead, `Esc` lets go of it. The start stays at least 0.05 s before the end. The part in hand has one **active handle** (`is-active`: brighter and thicker, 6 px; the other is
mid-grey): the last one dragged, focused, nudged or set with I / O. The station's `,` and `.` nudge it
the same 50 ms / 250 ms (`TimingStrip` `apiRef.nudge(edge, bySec)`, through the strip's own neighbour and
minimum-gap limits), autosave and play the whole part like any edit. A click on the strip
seeks the film there. While a handle has keyboard focus the station's `←` `→` do not seek the film; a
handle dragged with the pointer takes no focus. Every dragged span is a draft for 0.5 s, then the autosave writes each changed part (`nudge: { in, out }` to `PUT /:rk/cues/:id` or `/scenes/:id`), as
one action; a run locks the strip with the rest of the timing.

**Waveform** (`Waveform.jsx`, `reviewPeaks.js`; the filter worker cuts the peaks at `nice 19`, see Review clips): the audio under the strip's window, drawn in the band body (below the
ruler and the band label row) as a mirrored `<canvas class="cf-strip__wave" data-wave="on">` in `--ds-text-mid`, over the bands
and under the playhead and handles, `pointer-events: none` and out of the accessibility tree. The data is the review clips'
peaks (`peaksUrl` on a clip in `GET /:rk/clips`; one byte per 5 ms, see Review clips): `usePeaks(from, to)` fetches the peaks
of the clips that overlap the window as it reaches them, keeps them for the visit, and never asks again for a URL that
failed. Bars are 1.5 px every 2 px of width, so a 1 s window is still a waveform, not blocks. While the wave shows the
track carries `has-wave` and its bands take their family colour mixed toward the page background (the wave reads through
them). **Where it is missing:** a stretch with no clip, a clip without peaks (the worker has not cut them, or the clip has
no sound) or a failed fetch draws nothing, and a window with none at all renders no canvas, no class and no message: the
strip is exactly the strip without waveform. Logs: `content-filter.review-peaks.loaded` `{ ratingKey, name, bins }` and
`content-filter.review-peaks.load-failed` (warn) `{ ratingKey, name, error }`.

**The editing loop (owner, 2026-11-30).** While an edge of the part in hand is dragged, the film loops
from 1 s before that edge to 0.5 s past it (`previewStore.playSpan`, restarted at most every 0.5 s), so
the cut is heard as it moves. When a change settles (a drag let go, I / O, a handle nudge, a moved part
dropped), it plays the whole part once from 1 s before the in point to 1 s past the out point, then
pauses (`LOOP_LEAD_SEC`, `LOOP_TAIL_SEC`, `EDGE_TAIL_SEC` in `RowEditor.jsx`). Logged at debug:
`content_filter.review.edge_loop`, `whole_pass`. A manual pan or zoom of the strip (wheel, Shift +
wheel, a ruler drag, a range zoom, a ruler double-click) stops it following the playhead until playback resumes after a pause or a seek jumps over 2 s.

**A hand fix hides exactly what you mark (owner, 2026-11-30).** Once a part is hand-fixed it is never
padded: the resolver skips `widenCue` for `handFixed` cues, the strip saves the span exactly as shown,
and a part can be as short as 0.05 s (`MIN_GAP`). The padded-core conversion described next applied
before this and is superseded: its pads had put a 0.4 s floor under a mute, so an out point kept being
refused. An I / O press the strip refuses says why and logs `content_filter.review.mark_refused`. A
press anywhere on a handle's 20 px box grabs that handle (the out handle's box reaches 16 px past its
edge; a 12 px reach had sent those presses to seek), and a press on the track takes an edge within 16 px.

**The strip shows the padded span; a save writes the part's own edges.** A row's `in`/`out` are what
the filter hides, the effect's pads included (a mute: 0.2 s before, 0.15 s after). The row also
carries `core: [in, out]`, the part's own edges inside those pads (rows version 5). A save, the draft
the player previews, and Undo all send `core` moved by however far each edge was dragged. So an edge
left alone saves back exactly, and a dragged edge stays where it was dropped once the re-audit lands.
(Before 2026-11-30 the padded span was saved as the edges and padded again: a trim about the size of a
pad snapped back, and the untouched edge crept out by its pad on every save.)

**A save in flight never stops the handles.** While a timing save is out the strip greys
(`.cf-strip.is-saving`) but its handles and I / O stay live; only a filter run locks them. The
autosave holds until that save is in, then writes the span as it is now, so the most recent position
wins. Each reload of a save is matched to the saves sent, oldest first: the reload of an older save
leaves a newer span on screen, and only the latest save's reload (or a mismatch, logged as a
`timing_landed` warn) replaces it. A padded part cannot be dragged narrower than its pads plus 0.05 s
(`minGap`): inside that the part itself would end before it starts.

**The wheel zooms the strip** around the pointer at d3-zoom's rate (owner, 2026-11-30: the old ×1.25
a notch was too sensitive): the window scales by `2 ** (dy × 0.002)`, ×10 with Ctrl (a trackpad pinch),
with `deltaMode` normalised (lines ×16 px, pages × the track width), so a 100 px notch is ×1.15.
Deltas add up and apply once per animation frame. From 1 s to 10 minutes wide, never before 0; a
sideways scroll or Shift + wheel pans. Zoomed under 12 s the ticks go to half and tenth
seconds and the labels to whole seconds. A save keeps the zoom while the saved span is on screen.

**Strip anatomy.** Above the strip sits the caption (`StripCaption.jsx`, one 20 px row): a left slot and,
at the right, where the timing save stands, "Saving…" or "Timing not saved" (`role="status"`; the fix row
no longer repeats it). The strip has three bands of height: the ruler (`--cf-ruler-h`, 26 px: ticks and
their labels), an 18 px row for the band labels, then the wave area; bands start under the ruler and the
handle bars start under the label row, so a handle never covers a label. The playhead's line starts at
the ruler's bottom edge and a 7 x 6 px cap marks it at the very top of the ruler (labels start 11 px
down), so it never crosses a tick label. The lanes' playheads are unchanged.

**Motion.** The playhead on the strip and both timeline lanes is `Playhead.jsx`: it reads the film's
time every animation frame and writes its own `left` (no React state, nothing written while paused),
so it moves with the picture and jumps cleanly on a seek. It was polled into state every 100 ms (strip)
and 250 ms (lanes), and stepped. Discrete jumps glide instead: the strip's handles, band and ticks
(zoom, a key nudge, a save landing) and the lanes' marks ease out over 140–160 ms, inside
`prefers-reduced-motion: no-preference`. Nothing transitions while a handle is in the pointer's grip
(`.cf-strip.is-dragging`), and the playhead is never transitioned.

**Unsaved timing holds the cursor.** While any span in the strip differs from its saved one and the
autosave has not written it, stepping (keys,
‹ ›), picking another part (list, timeline), changing tab, a verdict, Undo and Refine all
stop with "Timing is saving: one moment, or press Esc to drop it" (`content_filter.review.unsaved_timing_blocked`,
`what`); `Esc` drops the change (`…unsaved_timing_dropped`). Nothing is discarded without a word.
A draft the autosave wrote no longer holds the cursor, though the strip shows it until the re-audit
brings the saved span back (holding it that long refused 21 moves in a minute: review 2026-11-23).
A draft the server **refuses** is not retried as it stands: the card reads "Timing not saved" with
the server's own sentence (not the HTTP text), and a held move says "This timing was not saved:
<reason> Change it, or press Esc to drop it." (`…unsaved_timing_blocked` carries `refused`). Changing
the span again autosaves the new draft.

**List** (`ReviewList.jsx`, `partVisuals.jsx`): the parts of the rail tab in hand (on Plays: "Nothing
here needs a verdict"; on Refine: what refine does, and "Nothing is left to refine." when empty); "To
do only" (on Review only); Film order (default) or Needs a look first; and **?**, the icon key. A part
is one line (owner 2026-11-22: "more compact, better icon usage, better visual language"): a status
icon, its time (`m:ss.s`, `h:mm:ss.s` from an hour on), its effect and channel icons, its label on one
line, the status in a word on every row (`rowStatus`: Not reviewed, Kept filtered, Lets play, Redo, Ignored,
Plays; owner: an icon "should have a word too"),
and its timing mark, or a spinner / clock while it is in a refine. The part in hand opens to its
whole label and the same facts in words (span · group · said/shown · effect, its timing, unsure
reasons, card). Icons are Tabler SVGs, each with its word as tooltip and accessible name.

| Meaning | Icon | Colour |
|---------|------|--------|
| Not reviewed / Kept filtered / Lets play / Redo / Plays | circle / circle-check / circle-check / refresh / play | white / green / green / orange / grey |
| Muted, Bleeped | volume-off, wave | audio (`--cf-fx-audio`) |
| Blurred, Picture hidden | blur, eye-off | picture (`--cf-fx-picture`) |
| Skipped | skip-forward | skip (`--cf-fx-skip`) |
| Said / Heard / Shown | message / ear / eye | grey |
| Refined / Safe window | target / brackets | green / grey |
| Rough / unsure after refine (Rough after refine, Word not found, Check timing) | dashed circle / alert triangle | orange |
| Refining / Waiting, Queued | spinner / clock | blue |

**Colour roles.** One colour language across the page. **Green is done** (approved, refined, a stage
complete). **Orange is redo or needs a look** (Redo, rough or unsure timing, a stuck run). **Effect
families** each own one colour in the list's icons, the part card's effect button and the
timeline's and strip's marks: audio (mute, bleep), picture (blur, hide), skip. **The state chip** (`.cf-state`) is the one chip on the part card: a fixed-height
pill whose word ellipsizes, coloured by tone (`done` `--ds-success`, `warn` `--ds-warning`, `busy` /
`neutral` / `quiet` text tokens). The list's timing icons keep their own colours (`.cf-ico--timing`). Grey plays
or has nothing to say; the accent blue is the stage in hand and the selection.

## Adding a part by hand (2026-11-30)

A moment no cue list covers (a word nobody tagged, something on screen, a sound, a whole scene) is
added on the film's own review page, in the part card's place (`PartDraft.jsx`). Design:
`ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md`.

- **Open.** `/`, or the small **+ Part /** button under the film, opens a new part at the playhead
  and pauses the film (`content_filter.review.part_draft`). On the Approve tab the button goes back
  to Review first.
- **What is it** sets the channel, a default length from the playhead and the handling (owner
  ruling 3): **Word** (`kind: speech`) 0.6 s from 0.1 s before, Mute; **On screen** (`visual`) 3 s,
  Blur; **Sound** (`sound`) 1 s, Mute; **Whole scene** (`visual`) 10 s, Skip. Changing it resizes the
  span until the span has been moved, and keeps a handling that still fits.
- **Category** is grouped: the language groups for a word (`language/profanity`,
  `language/blasphemy`, `language/language_sexual`, `language/language_racial`,
  `language/language_childish`; the **Label** says the word), the sources' other category paths for
  the rest (`handPart.js`). **Handling** lists the channel's effects (`E` opens it).
- **Timing.** The timing strip (drag, wheel zoom, Shift+wheel pan) and `I` / `O` at the playhead
  (`←` / `→` seek 1 s, Shift 5 s). After I / O, a dragged edge or a change of kind the film plays the
  part from 1 s before to 1 s after. The part plays filtered in the preview while it is a draft
  (`previewStore` drafts `$add`); `Enter` plays it from 1 s before.
- **Save** (`S` or the button) posts it (`POST /:rk/parts`); a draft is never saved on its own.
  Refused in words when the category or label is empty or the span is under 0.05 s. **Cancel**
  (`Esc`, also from the label field, or the button) drops it (`part_cancelled`). While a draft is
  open the keys that act on the part in hand (verdicts, Page Up / Down, effect letters, U, R, W)
  only say "Save the new part (S) or cancel it (Esc) first."
- **After Save** the part is in hand and marked approved by the admin who added it. Until the
  re-audit lists it, the page shows the row built from the saved part (`provisionalRow`, `withHandEdits`); a part removed
  before then stays gone.
- **What you mark is what is hidden** (owner ruling 2): a hand part is never padded, snapped,
  refined, turned into a line skip or into a hidden picture.
- **A part added by hand** (`row.hand`) has, in its card's effect menu and in its part menu,
  **Details** (what it is, category, label: `PUT /:rk/parts/:id`, `part_edited`) and **Remove part**
  (`DELETE /:rk/parts/:id`, drops its rulings and mark; `part_removed`). It has no Refine and no
  "Back to measured timing"; its timing saves through the usual autosave as its own in/out, and Undo puts
  the previous span back. `R` on it says it is not refined; Refine all and rework skip it.
- **A film started from scratch** (library **Start a filter**) opens with "No parts yet. Press / at a
  moment to add one." in the list and the status card. Its card counts "Parts added by hand".

### Marking with I and O (2026-12-01)

Owner: "whenever it's playing on a space that is sufficiently distant from the segment in question,
the I and the O buttons should basically create new segments … the trouble is not to confuse it with
adjusting existing in and out points." So I / O have two modes, decided at the key by the playhead
(`markMode.js`). The window near the part in hand is asymmetric: from `NEAR_PART_SEC = PREVIEW_LEAD_SEC
+ 1` = 5 s before its in point (so the spot a step parks the film, 4 s before the part, counts as near)
to `NEAR_AFTER_SEC` = 2 s after its out point (an I pressed after the out point is refused by the card,
so a wide window there sent the parent the wrong way; past 2 s I starts a new part). The mode is only
the playhead's position, so the label always matches what the key does. The strip caption's left slot says which
(`MarkMode.jsx`, `.cf-markmode[data-mode]`, not a live region; nothing before the player reports a time):

- **This part's edges** (`I/O → Part 17 edges`, blue like the part in hand's band): the playhead is
  inside the part in hand, up to 5 s before it or up to 2 s after it. I / O set its in / out point, as before.
- **A new part** (`I/O → new part`, a dashed green outline): the playhead is farther away, or no
  part is in hand. `I` marks the new part's in point there (`markStore`); the part in hand is not
  touched. `O` alone says "Press I first to start a new part."
- **Marking** (`marking new part from 1:00:00.0 — O to finish, Esc to cancel`, solid green): an in
  point is marked. A green band runs from it to the playhead on the Film and Near lanes and on the
  strip (`PendingMark.jsx`), open at the playhead's end; before the playhead passes it, it is a
  flag. On the Film lane, among the teal ticks, the mark is a text-high line with a large green flag
  outlined in text-high. `I` again moves the mark. `O` opens the usual new-part card (Adding a part by hand) with that
  span and plays it once from 1 s before; O before the mark swaps them ("In and out were swapped."),
  O at the mark or closer to it than the shortest part (0.05 s, `MIN_PART_SEC`) is refused ("The
  out point is where the in point is: play on, then press O."). `Esc` cancels the mark (after the `?` sheet, before everything else Esc does); `/` cancels it
  and opens a part at the playhead as usual; leaving the film drops it. Meanwhile the keys that act
  on the part in hand (verdicts, Page Up / Down, effect letters, `E`, `,` `.`, `U`, `R`, `Shift+R`,
  `Shift+D`, `W`, `[` `]`) only say "Finish the new part (O) or cancel it (Esc) first."
- **Off**: near a part with no single edge to move. The label says why: `I/O off: several parts
  together`, or `I/O off: this part plays as it is` for a part that plays. I / O do nothing.

While a new part is open, I / O always set that new part's own edges wherever the playhead is, and
its caption always reads `I/O → this part's edges` (`<MarkMode alwaysEdges>`). A new part that crosses
a saved part on the same channel (audio with audio, picture with picture: a word inside a blur is
normal) says so on its card (`Overlaps "bravo"`, `+ n more`) and its band on the strip is hatched
(`is-overlap`; the same rule for the part in hand). The parts it crosses, on any channel, do not limit
its handles (only the ones wholly before or after it do). The part menu's **Set in / out point here** always moves the part in hand's
edge, wherever the playhead is.

## Films read from their subtitles (2026-12-01)

A film started with **Read its subtitles** (library Start a filter; pipeline and EDL in
[content-filter.md](./content-filter.md), Films from their subtitles) has no list until Jev has read
its subtitles. Its page has three states before the ordinary review, and the review then carries
Jev's reasons and the subtitle lines.

- **Pending** (`GET review` -> `pending: 'subtitles'`, run `queued` or `running`, `PendingSubtitles` in
  `ReviewPage.jsx`). The page shows the run lock (`RunLock.jsx`): "Reading this film's subtitles", the
  step's count ("Read n/N stretches"), the time it has run and **Stop**. While the `subtitles` step is
  the one running the lock says "Its parts appear here when the read finishes. Stopping it keeps
  nothing, and the film goes back to Start a filter."; a later step (the check) uses the usual
  "Effects, timing and the card are locked" copy. **Stop** leaves the film with nothing, so it goes back
  to the films list (`content_filter.review.subtitles_stopped`). The page polls until the list lands.
- **Failed** (run `failed` or `interrupted`). "Its subtitles were not read", then the run's own error in
  words (clock mismatch, no decision model, Jev unavailable, "Jev did not answer for n of m stretches;
  nothing was saved."; an interrupted run: "The read stopped before it finished."; "Read n/N stretches"
  progress lines in the step's error are left out) with **Try again**
  (`POST start { from: 'subtitles' }`) and **Start empty instead** (`POST start`). A refusal shows under
  them in the server's words (`subtitles_start_refused`). The library says "Subtitles not read" for the
  film and its card step reads "Subtitles: <why>".
- **Empty** (read finished, nothing flagged: the film is `household` with a `subtitles` header and no
  parts). The list and the sign-off card say "Its subtitles had nothing to flag. Press / at a moment to
  add a part." (not "No parts yet"); when the listed words were not read (`subtitles.words.read: false`)
  it says "Its subtitles were read for situations only (<why>). Press / at a moment to add a part."
  instead. A stretch Jev did not read shows as one line, "Its subtitles were not read between
  12:10-15:00", on any subtitles film, and a skipped word pass shows beside it as "Listed words not
  checked: <why>" (e.g. "fra subtitles").
- **The evidence list.** A part read from subtitles (`row.evidence`, up to six `{ at, text }`, merged
  parts de-duplicated by time) shows **From the subtitles** under its why line in the part card: each
  line with its time (`clock`), text only, in the film's own case. A word shows its line; a situation
  shows the anchor line and its neighbours.
- **The why lines** (`whyLine.js`; reasons from `reviewRows`, `REVIEW_ROWS_VERSION` 8). Jev's doubt comes
  first, then whatever refine found (a word not found, a safe window, a long rough part):
  `subtitles-innocent` "Jev thinks this word is innocent here", `subtitles-unjudged` "Jev did not judge
  this word", `subtitles-differs` "Jev reads it as <group>; your word list keeps its own group" (the
  word keeps the list's group, so the household setting for that group decides its effect),
  `subtitles-unsure` "Jev was not sure about this" (confidence under the household `minConfidence`,
  0.75 by default). These parts stay
  filtered until the grown-up decides; they are unsure, never removed.

## Review station

One capture-phase listener owns the keys (they work while the video has focus; never inside text
inputs or an open dialog). `ReviewKeyBar.jsx` under the card is only the redo prompt, the station's
last message, the preview retry and the `?` keymap sheet.

- **Keys.** `Space` play/pause the film, always (a focused button is blurred, never pressed);
  `Enter` play the part with its effect from 4 s before (a focused button or link keeps Enter);
  `W` play it without the effect; `←` / `→` seek the film 1 s (Shift 5 s); `Page Down` / `Page Up` next / previous part; `F` keep it filtered (approve; refused while Original plays); `L` let it play
  (remove); `E` fix it (opens the fix row, or Handling while a part is being added); `,` / `.` nudge the active timing handle 50 ms (Shift 250 ms, held keys repeat); `A` and `X` are retired and only say "A is now F (Keep it filtered)." / "X is now L (Let it play)."; `D` redo, then `1` edges, `2` category, `3` action, `4` timing or `Enter` for none;
  `U` undo; `R` refine this part; `I` / `O` near the part in hand set its single cue's in / out point at the playhead (the
  timing saves itself a moment later), away from it mark a new part ([Marking with I and O](#marking-with-i-and-o-2026-12-01)); `Shift+R` refine every rough filtered part; effect keys as above;
  `[` / `]` the film's bleep level; `Shift+D` re-refine the parts marked Redo; `/` add a part at the playhead
  and, while one is being added, `S` save it / `Esc` cancel it ([Adding a part by hand](#adding-a-part-by-hand-2026-11-30)); `?` keymap (it lists the timing
  handles' keys too); `Esc` closes the `?` sheet, else cancels a new part being marked, else drops an unsaved timing change, else closes the fix row. An effect
  key or button applies the effect through `PUT /:rk/cues/:id` / `/scenes/:id`
  (`content_filter.review.effect`), refreshes the player's filter and replays the part with the new
  effect (`previewStore.refresh()` then `jumpToCue`; if the refresh is refused the message says so
  and nothing replays). It records **no verdict** and does not move the cursor: the part waits for
  `F` ("Mute applied. Watch it, then press F to keep it filtered."). While the `?` sheet is open only `?` and `Esc` act.
- **Cursor and scope.** Moving the cursor seeks 4 s before the part and plays. One scope drives the
  list, the timeline and stepping: the rail tab (`stage`) × To do only × order. A part that plays is never
  "open" except on the Plays tab. Stepping does not wrap ("That is the last part in this view.").
- **Auto-advance.** A saved verdict moves to the next open part in the scope; at the end: "All N in
  this view reviewed", or "End of this view. N still open above."
- **Verdict semantics.** `approve` = fine as it is; `ignore` = no opinion and counts as done; `remove`
  disables the cue or scene (a false positive; it is terminal once the re-audit lands, because the row
  leaves the audit); `redo` = rework, with an optional reason. Undo (`U`, or `DELETE`) drops the verdict
  and reverts what it applied, including merged in-place changes (the effect or edges go back to `from`,
  a removed row is re-enabled; re-verdicting over a `remove` also re-enables and re-audits). A verdict whose row's span later moves is dropped and the row returns to
  unreviewed.
- **Permalinks.** Every filter has one: `/admin/content/filter/<ratingKey>/<rowId>` selects and seeks
  that row (an unknown id says "That filter isn't in this film any more"); selecting a row updates the
  URL in place.
- **Timeline.** Under the player, a review timeline shows the parts in the current scope with the
  cursor (playing parts grey); clicking one seeks to it.
- **Rework.** `Shift+D` (press once to arm, again within 4 s to send; the ⋯ menu item is one step; at most 500 reasons) queues one run for only the rows flagged redo: a send-back of their cues, or the
  scenes stage when only scene rows are flagged (scene rows stay flagged when mixed with cues). Each
  row's redo reason is stored on the run.
- **Draft preview.** Every unsaved span in the strip (the part's and its neighbours') goes to the
  preview store (`setDrafts`) and the player applies it, so Filtered plays what was dragged or
  marked while it autosaves; the save refreshes the player, Esc drops a draft not yet saved.
- **Bleep volume panel.** The header's **Bleep n %** button opens one panel for both levels:
  **Household** (the `bleepLevel` every film follows, `PUT /profiles/family/settings`) and **This
  film** (its own level, or "Follows household", with **Follow household** to drop it), each with
  − / + in 5 % steps (no sliders), plus **Test bleep**, which sounds at the level in force. The
  household stepper shows each click at once and writes in click order through the same serialised
  queue as the film level; a write whose session changed is not sent and is not logged as saved.
  Every button has a tooltip naming what it does.
- **Bleep level.** The bleep tone volume, effective = film setting, else household profile `bleepLevel`,
  else 0.25 (clamped 0 to 1). `[` / `]` change the film's level by 0.05; a debounced write saves it to
  the film's settings. After the player accepts the refreshed profile, Review replays the cue if it
  is still selected. If the preview read fails, Review keeps the saved level visible and offers
  Retry preview. Press Enter from the review station or activate the button to reread the preview
  without saving the setting again. The level applies at playback.
- **Bleep level for one cue.** A single bleeped cue can have its own level, over the film's and the
  household's: effective = cue `cueOverrides.<id>.bleepLevel`, else film, else household, else 0.25.
  The card's effect menu and the part menu offer "Bleep volume for this cue…" (− / + in 0.05 steps,
  "Follow film" clears it) for a single bleeped cue, and also for a single cue that still holds a
  level after its effect changed, so the level can be cleared; each step is `PUT /:rk/cues/:id { bleepLevel }` (0..1 clamped, null
  removes), saved in order. The review read carries it as `row.bleepLevel` (null = follows the film).
  Like the film level it is loudness only: it starts no audit and is left out of the filter digest,
  so the check never goes stale over it. `resolveEffectiveCues` puts it on the effective cue and the
  bleep handler passes it to the tone as `level`; when two bleeps merge into one tone it sounds at the
  louder of their levels; a named sound plays at the set's volume as before.

**Review video quality.** On the transcode path only, the review player requests the film at 360p / 1000 kbps (`REVIEW_QUALITY` in `ReviewPlayer.jsx`; the standard `maxResolution` / `maxVideoBitrate` playback-quality caps, see `__docs/reference/player/playback-quality.md`), so seeks and jumps land fast. The `direct` and `stream` modes (see Direct play) send no caps. Raise the transcode quality for a closer look at a picture effect.

### Review clips (2026-11-30)

Stepping to a part never waits on a live Plex transcode (owner: "optimistically gather chunks around
the cues in question … 480p or lower is acceptable … not wasteful of time, compute, or memory";
before this, far seeks on the 360p transcode stalled 57–67 s under host load). The filter worker
cuts a short 480p H.264/AAC MP4 around each part of the film's review list ahead of time; inside a
clip's window the review player plays the clip, everywhere else the stream as before.

- **Windows** (`server/domain/content-filter/reviewClips.mjs`): each row's `in − 15 s` to
  `out + 15 s` in whole seconds, windows within 10 s merged, a longer one cut in consecutive clips of
  at most 5 min, at most 40 min of film per title (parts still to judge first, then acting ones,
  then parts that play). A row counts as covered when clips hold `in − 4 s` (the jump lead) to
  `out + 2 s` end to end, so a hand fix that moves a part a little needs no new clip.
- **Asking** (`useReviewClips.js`): opening a film sends `POST /:rk/clips/want`, then reads
  `GET /:rk/clips` every 5 s while the worker is still cutting (`pending`), else every minute, and
  hands the clips to the player (`previewStore.setClips`) and to the strip's waveform (`reviewPeaks.setClips`). `pending` is true
  only while clips are still to be cut: a batch of only peaks, or a re-check, leaves it false, so "preparing clips" stays off; `peaksPending` (peaks still to be cut) makes the poll fast (5 s) so the wave appears soon. The app also asks when a run settles (so
  a freshly refined film has its clips before anyone opens it) and when an audit lands for a film
  that has clips (moved rows). Nothing waits on a clip: with none, or before they exist, the stream
  plays.
- **Playing** (`preview/useClipStage.jsx`, `preview/clipStage.js`, wired in `videoPresentation.jsx`):
  a seek (`jumpToCue`, ← →, a lane click, the editing loop, a skip-card's own seek) that lands inside
  a clip shows a clip `<video>` over the stream (under the filter's overlay) and pauses the stream;
  one outside every clip goes back to the stream at that time, carrying play or pause across. A clip
  that ends hands on to the next clip that carries on from its end, else back to the stream. The
  filter and the review transport see the clip through a facade on the film's timeline (clip time +
  `start`), so mutes, bleeps, blurs, cards and peeks act on the clip exactly as on the stream; the
  film's length still comes from the stream. While a clip plays the stream stays paused (a Player
  start-up or recovery play is paused again), the Player's loading spinner and pause overlay stay
  away (`setClipCovering`, `suppressPauseOverlay`), and a click on the picture plays or pauses the
  clip. A clip that fails to load goes back to the stream and is not tried again on this visit.
  Other screens never set clips, so they never get the clip element.
- **Making** (worker): see content-filter.md, Pipeline runs → Review clips.

**Verify** (Home Alone, rk 655107; Sonic, rk 775444): open the film's review page; the log store shows
`content-filter.clips.wanted` (server), then `content-filter.clips.worker.cut` lines (worker journal:
`journalctl --user -u daylight-cf-worker`) and `content-filter.clips.saved`; `GET /api/v1/content-filter/655107/clips`
lists them. Step through parts: each lands at once, `content-filter.clip.entered` (frontend) per clip,
the card's mutes and bleeps act on it, and the player container carries `data-clip`. A seek far from
every part logs `content-filter.clip.left` and streams as before.

### Direct play (2026-12-01)

The review plays the film's own file when the browser can decode it, and falls back to the 360p
transcode otherwise. The decision is made before the Player mounts (`useReviewPlayback`, with the
pure rule in `chooseReviewPlayback`, `reviewPlayback.js`); until it is made the page shows only the
loading state.

**Modes.**

| Mode | Player | When |
|------|--------|------|
| `direct` | the raw part file, no caps | a raw part and `canPlayType` answers `probably` |
| `stream` | Plex remuxes without re-encoding, no caps | Plex cannot serve the file direct (`server-no-direct`) but the browser can decode its codecs |
| `transcode` | the 360p / 1000 kbps capped stream | everything else |
| `pending` | loading state only | before the decision |

`direct` and `stream` never carry `maxResolution` or `maxVideoBitrate`; only `transcode` does.

**Reasons** (`reason` on the decided log):
- `server-no-direct`: Plex has no direct file, so the mode is `stream` when the browser can decode.
- `codec-string-unknown` and `browser-cannot-play`: `transcode`.
- `metadata-timeout` (Plex info took longer than the 3 s budget) and `metadata-unavailable` (the read failed): `transcode`.
- `multi-part` (more than one version or part) and `probe-unavailable` (no `canPlayType` probe): `transcode`.
- `browser-can-play`: the `direct` reason.
- `high-bit-depth`: a video stream deeper than 8 bits is never `stream` (Plex would re-encode it at full size); `transcode`.
- `fell-back`: `transcode` for the rest of the page load.

The `mime` on the decided log is a probe string, `video/mp4; codecs=...`, even for an MKV film.

**The watch** (`useDirectPlayWatch`) is active for `direct` and `stream`. A MediaError of code 3 (decode) or 4 (unsupported) fails at once. 8 s of wanting to play with fewer than 3 frames ready is a stall. Code 2 (network) is left to `__docs/reference/player/media-source-healing.md`. A paused stream and a stretch where a review clip plays never count.

**The fallback.** A failure switches to `transcode` once per film per page load, and the capped Player starts at the position where it failed (`startSeconds`). A film that has fallen back is not tried direct again until the page reloads. A code-4 error on a direct file falls back at once, and the film stays on transcode until reload.

**Log events** (component `content-filter-review-playback`):
- `content-filter.review-playback.decided` (info): `ratingKey`, `mode`, `reason`, `container`, `videoCodec`, `audioCodec`, `mime`, `decideMs`.
- `content-filter.review-playback.fallback` (warn): `ratingKey`, `from`, `cause`, `code`, `at`.
- `content-filter.review-playback.error` and `.stalled` (warn, from the watch): `ratingKey`, `code` or `waitedMs`, `readyState`, `at`.
- `content-filter.review-playback.metadata-failed` (warn): `ratingKey`, `error`.

Check them with `_msg:~"content-filter.review-playback" AND _time:1d`.

Review clips (above) still play inside part windows in every mode.

## Flagged on TV (2026-12-01)

A part a grown-up flagged from the Media remote's TV rehearsal reads **Flagged on TV** (a flag glyph, tone redo;
hover shows the screen it came from). It is the redo state plus `verdict.source === 'rehearsal'` (`tvFlagged`,
`reviewScope.js`). In the list it is always open, whatever the scope hides, and sorts **first**, whether the order
is by film or by status; the other rows keep their order. The review's missing line reads "N part(s) flagged on TV"
until each is looked at and re-ruled; sign-off stays blocked. Undo from the TV puts the earlier mark back.

## Observability

Every event is `content_filter.review.<name>`, logged by the review station (frontend, `context.app`
of the admin page) unless marked server. `rk` is the film's rating key. Fields:

| Event | Fields |
|-------|--------|
| `session.start` | `rk, rows, reviewed` |
| `session.end` | `rk, rows, reviewed, durationMs, verdicts, effects, blocked, refused, how` (`leave` = page unmounted, `pagehide` = tab closed / kiosk reload). Logged once per session. A page restored from the back/forward cache starts a new session. On `pagehide` the page calls `flushLogs({ timeoutMs: 400 })` right after it, since the log transport batches on a 1 s timer and the event would otherwise go with the page (confirm with one real tab close after a deploy: a `how:pagehide` row in the store) |
| `arrived`, `permalink.opened`, `unfiltered` | `rk, rowId` (+ `rows`, `found`) |
| `stage_tab` | `rk, stage, from, via, shown` |
| `scope` | `rk, stage, show, order, timing, kind, action, needs, group, shown` |
| `cursor` (debug) | `rk, rowId, via` |
| `verdict` | `rk, rowId, kind, category, effect, verdict, reason?, change?, dwellMs, replays` |
| `verdict.recorded` (server) | `ratingKey, rowId, kind, category, verdict, reason, by` (undo: `verdict: 'undo', undid`) |
| `verdict_refused` | `rk, rowId, reason` (`effect-saving`, `original`) |
| `undo` | `rk, rowId, undid` |
| `effect` | `rk, rowId, kind, from, to, waited, saveMs` (the write succeeded; "household settings" omits `waited`/`saveMs`) |
| `effect_settled` | `rk, rowId, to, settleMs` (the audit shows the asked effect) |
| `effect_resolved_differently` | `rk, rowId, asked, plays, settleMs` |
| `effect_unsettled` (warn) | `rk, rowId, to, saved, waitedMs` |
| `effect_superseded` | `rk, rowId, to` (a later click replaced it before it was sent) |
| `effect_refused` | `rk, rowId, to, reason` (`run`, `refining`, `channel`, `already`: the part already has that effect) |
| `effect_preview_stale` (warn) | `rk, rowId` |
| `unsaved_timing_blocked` | `rk, rowId, what` (`step`, `pick`, `verdict`, `tab`, `undo`, `refine`) plus `own` (this part's span is a draft), `others` (row ids of other drafted parts), `draft` (`[in,out]` or null), `saved` (`[in,out]`) |
| `unsaved_timing_dropped` | `rk, rowId` (Esc) |
| `timing_autosaved` | `rk, rowId, parts`; for this part also `shown` (the dropped span), `sent` (the edges saved), `was` (the span before) |
| `timing_landed` (warn when `driftMs` > 20 or no save matches) | `rk, rowId, dropped, sent, shown, core, driftMs, newer` (saves sent after the one that landed; null when none matched): where the re-audit put the part after a save, against where it was dropped |
| `part_menu`, `part_menu.action`, `part_menu.dropped` | `rk, rowId, from` / `action, value` / `action, cursor` |
| `refine`, `refine_queued`, `refine_failed` (warn), `rework` | `rk, cues, what` (`rework`: `rows, cues, kind, reasons`; failed: `error`) |
| `bleep_level`, `bleep_level_failed`, `cue_bleep_level`, `cue_bleep_level_failed` | `rk, level?, scope?, value, rowId?, error?` |
| `toggle_play` (debug) | `rk, to` |
| `mark.mode-changed` (debug) | `rk, from, to, at, rowId`: what I / O mean changed (`edges`, `new`, `pending`, `none`) |
| `mark.pending` | `rk, at, moved`: a new part's in point marked (`moved`: I again moved it) |
| `mark.created` | `rk, in, out, swapped, overlaps` (row ids on the same channel the new span crosses): O opened the new part |
| `mark.cancelled` | `rk, at, via` (`key` Esc, `slash` /, `leave` the film unmounted) |
| `mark_refused` | `rk, rowId, edge, at` (+ `span`, or `mark` for an O at the pending mark) |
| `action_failed` (warn) | `rk, rowId, key, to?, error` |
| `audit_requested` (server) | `ratingKey, reason` |
| `subtitles_pending`, `subtitles_retried`, `subtitles_started_empty`, `subtitles_stopped`, `subtitles_start_refused` (warn) | `rk, status, runId` / `rk` / `rk` / `rk` / `rk, how, error`: the pending and failed pages of a film read from its subtitles |

Review clips log under `content-filter.clip.*` (player, frontend), `content-filter.review-clips.*`
(the page), `content-filter.clips.*` (app) and `content-filter.clips.worker.*` (worker journal):

| Event | Fields |
|-------|--------|
| `content-filter.review-clips.wanted` / `.loaded` / `.want-failed` / `.load-failed` (warn) | `ratingKey, windows` / `clips, pending` / `error` |
| `content-filter.clip.entered` | `ratingKey, start, end, at, reason` (`seek`, `end`: run on from the previous clip), `from` (`stream`, `clip`) |
| `content-filter.clip.left` | `ratingKey, start, end, at, reason` (`seek`, `end`, `error`, `clips-changed`) |
| `content-filter.clip.failed` (warn) | `ratingKey, start, end, code` (the media error code) |
| `content-filter.clips.wanted` (server) | `ratingKey, reason` (`page`, `run-settled`, `audit`), `windows, seconds, have` |
| `content-filter.clips.claimed` / `.claim-expired` (warn) / `.saved` / `.replaced` / `.evicted` / `.done` (server) | `ratingKey, owner, windows` / `owner` / `name, bytes, evicted?` / `source, removed` / `removed, films, bytes` / `cut, failed, error?` |
| `content-filter.clips.worker.claimed` / `.cut` / `.cut-failed` / `.done` / `.error` / `.disabled` (worker) | `ratingKey, cuts, replaced, picture` (`copy`, `copy-encoded`, `film`), `kind` / `name, bytes, ms` / `error` / `cut, failed` |

`refused` in `session.end` counts `effect_refused` plus `verdict_refused`; `blocked` counts
`unsaved_timing_blocked`.

### Queries

Aggregation is `| stats by ("field") count()`; dotted names are quoted. Verified against the log store.

- **Stuck clicks**: the same part asked again for the effect it already shows, twice or more within
  5 s (a click that seemed to do nothing). The first press writes (`effect`) and the hold shows the
  new effect at once, so every repeat is an `effect_refused` with `reason:already`.

  ```
  "content_filter.review.effect_refused" AND data.reason:already AND _time:7d | stats by (_time:5s, "data.rk", "data.rowId", "data.to") count() as n | filter n:>=2 | sort by (n desc)
  ```

  Read the hits next to `effect_superseded` / `effect_unsettled` / `effect_resolved_differently` for the same `data.rowId`.
- **Blocks per session** (per minute, or per session via `session.end`):

  ```
  "content_filter.review.unsaved_timing_blocked" AND _time:7d | stats by (_time:1m) count() as blocks | sort by (blocks desc)
  "content_filter.review.session.end" AND _time:7d | stats by ("data.rk") sum("data.blocked") as blocks, count() as sessions
  ```
- **Effect settle time** (how long the list takes to show a saved effect):

  ```
  "content_filter.review.effect_settled" AND _time:7d | stats quantile(0.9, "data.settleMs") as p90, count() as n
  ```

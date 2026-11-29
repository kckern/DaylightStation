# Player Subsystem

The Player is the shared media-playback engine behind every surface that plays
video, audio, slideshows, or ambient music — the fitness display, the living-room
TV, kiosk screens, ArtMode, and the interactive MediaApp. It takes a resolved
playable (a URL plus metadata) and is responsible for getting pixels and sound on
screen and **keeping them there** through transcode warmup, dead sessions, dropped
frames, network blips, autoplay blocks, and stalls — without an operator touching
anything.

**Depends on:** Plex transcode proxy (`/api/v1/proxy/plex/*`), the queue API
(`/api/v1/queue`), the structured logging framework, and `dash-video-element`
(the `<dash-video>` web component wrapping dash.js).

---

Explicit limits and MediaApp controls are documented in
[Playback quality overrides](./playback-quality.md), including URL parameters,
current-item replacement and the stall remediation ladder.

Screens that level loudness (`audio.leveling: true` in the screen config: a
quiet film lifted toward a loud clip through Web Audio makeup gain and a gentle
compressor) are described in [Loudness leveling](./audio-leveling.md).

How a chosen subtitle reaches the screen (text subtitles drawn by the Player
as a sidecar WebVTT, image subtitles burned by Plex) is in
[Subtitles: sidecar vs burn](./subtitles.md).

## How It Fits

```
Resolved playable (url + meta)
        │
        ▼
Player.jsx ──────────────── resilience orchestration (overlays, remount, recovery)
        │
        ▼
SinglePlayer ───── picks a renderer by mediaType
        │
   ┌────┴───────────┬──────────────┬───────────────┐
   ▼                ▼              ▼               ▼
VideoPlayer     AudioPlayer    SlideShow       RemuxPlayer
(<dash-video>   (<audio>)      (images)        (MSE remux)
 / <video>)
        │
        ▼
useCommonMediaController ── DOM access, transport, seek, stall state, quality
        │
        ▼
useMediaResilience ── recovery state machine ── usePlaybackHealth (telemetry)
```

The controller hook owns the imperative side (the media element, seeking,
transport, quality sampling). The resilience hook sits above it as a state
machine that watches health telemetry and escalates to progressively more
destructive recoveries. `Player.jsx` is the conductor: it holds resilience state,
renders overlays, and decides when to remount the renderer.

Controllers are registered for the active renderer lifetime and native-node
registration epoch. `onController(controller)` may return a release function;
`useCommonMediaController` calls it when its registration effect retires. That
release applies only to its own registration, and retired callbacks cannot
replace the current controller. All controller readers, including the shared
transport adapter, validate ownership at call time rather than waiting for
passive cleanup. Existing consumers that return nothing remain supported.

Readalong renderers register native audio access without a common media
controller. After a video-to-readalong transition, play/pause therefore uses the
current registered audio accessor; that accessor takes precedence over a
previously exposed native node, which may belong to the retired video.

---

## Two directories, two responsibilities

The Player code lives in two places. They are not duplicates — one is the engine,
the other is a small kit of pure/leaf helpers consumed by it and by ArtMode.

### `frontend/src/modules/Player/` — the engine

This is the real subsystem: the entry component, the renderers, the controller and
resilience hooks, and the recovery library.

| Area | Role |
|------|------|
| `Player.jsx` | Entry point + resilience conductor. Holds playback metrics, registers media accessors, drives overlays, owns the remount hammer. |
| `renderers/VideoPlayer.jsx` | Renders `<dash-video>` (Plex DASH) or `<video>` (files). Wires dash.js diagnostics, the stale-session watchdog, dash-error recovery, autoplay-block detection, and `hardReset`. |
| `renderers/AudioPlayer.jsx`, `SlideShow.jsx`, `RemuxPlayer.jsx` | Audio, image slideshow, and MSE-remux renderers. |
| `renderers/ContentScroller.jsx` | Scrolling-text engine shared by `ReadalongScroller` (scripture, talks, poetry) and `SingalongScroller` (hymns, primary songs). See below. |
| `hooks/useCommonMediaController.js` | The imperative core: DOM/shadow-DOM element access, transport API, seek-to-offset, stall detection, quality/dropped-frame sampling, keyboard. |
| `hooks/useMediaResilience.js` | Recovery state machine. Maps health signals → reload requests → overlay props. |
| `hooks/usePlaybackHealth.js` | Telemetry source — progress tokens, element signals, frame info that the state machine resets timers against. |
| `lib/` | Recovery primitives: stale-session watchdog, dash-error recovery decision, dash cleanup, stall verdict, end-of-content / close watchdogs, seek trace, playback logger. |
| `utils/` | Cross-cutting helpers: media identity, pause arbiter, telemetry. |
| `components/` | Overlays (loading, paused), progress bar, quality readout. |

See `frontend/src/modules/Player/README.md` and
`frontend/src/modules/Player/hooks/README.md` for the in-tree control-flow
diagrams, and `README.media-resilience.md` for the resilience change log.

#### Scrolling text: placement and the manual nudge

The shared scroller repeats the original paper texture from
`media/img/player/paper.jpg`, served at `/api/v1/static/img/player/paper.jpg`.
The image lives on the media volume rather than in the source tree or bundle.
It scrolls with the text; an unavailable image leaves a plain warm paper color.

`ContentScroller` derives its scroll position from the clock alone — media time
becomes a progress fraction, which becomes `translateY`. Two singalong-specific
behaviours sit on top of that:

- **The lyric block is placed left of centre.** `useCenterByWidest` shrink-wraps
  the text to its widest stanza and takes a `bias` — the share of the leftover
  horizontal space placed on its left. `SingalongScroller` passes `0.35`. Ragged-
  right lyrics whose bounding box is centred read as sitting too far right, so the
  block is deliberately indented instead of centred. `0.5` is the default and
  means true centring.
- **Arrow keys scoot the text, not the audio.** A recording and its transcribed
  stanzas can disagree — a missing or repeated verse, a lead-in that doesn't match
  `yStartTime` — and the derived position then has no way back into register. With
  `manualScrollNudge` (set by `SingalongScroller` only), ArrowUp/ArrowDown add a
  persistent pixel offset of one rendered line on top of the derived position,
  logged as `player.scroll-nudge`. The media clock is never touched, the offset
  resets per track, and presses that would push the text past either end do not
  accumulate. The cost: on singalong content those two keys no longer cycle
  shaders. Every other content type keeps the shader binding.

### `frontend/src/lib/Player/` — leaf helpers

Small, mostly pure modules with no resilience concerns. Used by the engine and by
ArtMode's ambient-music feature.

| File | Role |
|------|------|
| `mediaTransportAdapter.js` | Normalizes a media element / controller into a uniform transport (play, pause, seek, volume) with clamping. |
| `useMediaKeyboardHandler.js` | Keyboard-shortcut handler (delegates to the central keyboard manager; legacy seam). |
| `useBackgroundMusic.js` + `playlist.js` | Config-driven ambient audio for ArtMode — resolves a queue, drives a hidden `<audio>`, advances/loops/skips, exposes the current track for the on-frame music plaque. |
| `useCenterByWidest.js`, `useDynamicDimensions.js` | Layout/measurement hooks for text and dynamic sizing. |

---

## Shaders

A play's `shader` (request, queue, or cycled by the viewer) is one of `default`,
`focused` (alias `minimal`), `night`, `blackout`. `default` is the plain look: a
video shows no progress bar (the teal strip across the top was a testing aid, and
was dropped from the default on 2026-11-21); audio keeps its bar and timing text.
`focused` also hides the player's text (`p`, `h2`, `h3`), which on audio is the
title and timing, so it is not the default. `night` tints the picture and keeps a
red progress bar.

## Resilience layers

Playback resilience is defense-in-depth: several independent watchdogs, each
tuned to a different failure mode, escalating from cheap in-place fixes to a full
remount and finally to an operator-facing retry surface.

### The shared recovery ledger

Since Milestone B (2026-07) there is exactly **one recovery accounting
authority**: `lib/recoveryLedger.js`, a session-scoped ledger shared by every
actuator. Its budget model:

- **Incident cap 3 / rolling cap 6 per ten minutes** — disruptive actions from
  every actor share the owner's current visit. A decoder remount, quality
  adoption, seek, pause, or source-refusal clear retains both histories. Explicit
  Retry opens a new incident while retaining rolling history and actor limits.
- **Four-second minimum spacing** — applies even to legacy cooldown-bypass
  requests. Configured stricter actor cooldowns and per-mount budgets still apply.
- **One action in flight** — `reserveAction` supplies an action ID; duplicate IDs
  never debit twice. `completeAction` releases only the matching reservation.
  Adoption acknowledgement does not mean renderer success. Legacy native progress
  can complete its actor's reservation; full owner replacement readiness is separate.
- **Sustained success** — only `useMediaResilience` reports eligible health via
  `observeHealth`. Sixty continuous healthy seconds clear incident actions while
  retaining rolling history. Pause, hidden tabs, stale observations and unknown
  media evidence earn no healthy credit. On-time visible owner heartbeats advance
  a pending action's fifteen-second eligible deadline even if the native node has
  not appeared; stale owner heartbeats freeze it.
- **Owner-held identity** — `ownerId:visitId` scopes budgets. `intentRevision` and
  `rendererGeneration` validate asynchronous work and never renew budgets.
  Media's controller supplies its store through PlayerBridge; direct/screen
  Players own a store exposed through the session bridge. Queue advance, repeat-one,
  replay and cross-owner adoption create new visit tokens. Quality adoption carries
  an explicit `manual-quality` or `recovery-quality` reason to retain the visit.
- **Terminal binding** — `useCommonMediaController` accepts `ended` (and the
  end-of-content watchdog) only for the target it bound to the element. A
  renderer-only claim (`beginRenderer`) retires that binding at once, so a
  stale element cannot end the item. When the claim refreshes the URL on the
  same element (`VideoPlayer.hardReset`, the stall-jolt path), that element's
  next `loadstart` adopts the newer `rendererGeneration` (same owner, visit and
  intent only) and logs `playback.terminal-rebound`. A refused end logs
  `playback.terminal-rejected` with `reason: 'stale-target'`.

Source repair checks retain their initiating recovery target across backend
polls. A readable response can clear the source wait, but an accepted Pause,
Seek or manual Quality change supersedes its restore intent before it reserves
an action. Cooldown-deferred restores retain and recheck that same target.

Every actuator asks the ledger before acting: the resilience state machine's
startup/warmup deadlines, the stall-jolt rungs, VideoPlayer's dash-error
resets, the user-facing forceReload, and the controller's nudge and
duration-lost softReinit (legacy bypass requests still obey minimum spacing and
the shared reservation). No actuator retries outside the ledger's accounting.

**In-place recovery must still reach the cap (2026-10-07).** A stream aborted at
the network layer (an hls.js fatal `networkError`) is recovered in place: the
renderer's `hardReset` reloads the manifest without a remount, so the Player's
`status` stays `recovering`. The startup-deadline watchdog (15s) used to re-arm
only on a status change, so such an item got two attempts (startup, then
recovering) and then sat on the spinner forever with no `onExhausted`. The
deadline path now re-arms itself after every recovery it triggers
(`resilience-deadline-rearm`, debug), so the ledger's three-action incident cap ends in `resilience-recovery-exhausted`
and `onExhausted` (finite video holds; audio/continuous owners retain their terminal policy). The same re-arm covers the transcode-warmup deadline. A browser-refused autoplay
(`autoplayBlocked`, awaiting a tap) is not a failing stream: the deadline holds and
no attempt is spent. Covered by `useMediaResilience.inPlaceExhaustion.test.jsx`. Remounting recoveries are
unaffected: a remount already starts a fresh watchdog.

### Held movie controls

A finite video never advances or clears automatically when recovery is exhausted,
including Media's 60-second source-unavailable timeout and terminal error/stall
reports. Audio, live and continuous playback retain their existing terminal policy.
The held event is `{kind: 'resilience-held', reason, attempts, target, retryAfterMs}`;
`target` is the owner's RecoveryTarget. Media projects it as a `waiting` problem,
and a held report/renderer clear cannot be interpreted as natural completion.
Backend source checks and repair still run within their existing bounded wait.

#### The held card: only what this surface can do

A held video shows one solid card in place of the spinner, because nothing is
loading. It has a headline saying what happened ("The video stopped loading",
or "Waiting for the video" while the server repairs the source) and where it
stopped. `heldRecoveryModel` (`lib/heldRecoveryModel.js`) decides what the card
offers, by one rule: **offer an action only when this surface can perform it,
the host does not already provide it, and it means something now.**

**How the surface is operated** comes from `PlaybackSurfaceContext`. Screens
provide it from `input.type` in their config (`inputFromScreenType`). The
fitness app and the piano tablet provide `touch`. With no provider (MediaApp,
admin) it is `pointer`.

| Input | Surfaces | The card |
|---|---|---|
| `touch` / `pointer` | fitness, portal, piano, MediaApp | Tap targets, no key hints |
| `remote` | living room (D-pad) | The same buttons. The first enabled action takes focus, arrows move, OK activates once and never reaches page keys. A key line appears only when there is a choice |
| `numpad` | office keypad (function keys, no OK or arrows) | No buttons and nothing shaped like one (no key pills): a plain sentence that names the keys by the screen's own key map labels (`keyLabelsFromKeymap`; `ScreenRenderer` fetches `api/v1/home/keyboard/<keyboard_id>`), e.g. "Press play/pause to try again. Press play to skip to <next>." The `toggle` key retries while held; during the rolling-cap cooldown it is swallowed and the sentence reads "…try again in Ns." The screen's next-episode countdown and sleep fade likewise show no buttons; the countdown says "Press back to cancel." |
| `none` | an undeclared screen | No buttons. `useAutoHeldRecovery` retries every 20 s, 3 times, then plays the next item if there is one. Otherwise the card reads "This video couldn't be loaded". A retry refused by the shared ledger's rolling cap is not an attempt: it waits out the cooldown it names. A recovery that holds for a minute gives the next stall a fresh count |

The actions:
- **Try again** is the first action. It shows "Try again in Ns" during the
  rolling-cap delay.
- **Skip** appears only when the Player's own queue has a next item, and it
  names it ("Skip to …"). OK/Next skip keys (`useSourceWaitSkipKeys`) act
  under the same condition. On the last item a skip is only an exit.
- **Close/Exit** is never offered. Every host owns its exit: the fitness ✕,
  Back on screens, keypad 4. A host that runs its own queue (MediaApp,
  `onSkipHeldPlayback`) keeps Next in its own transport.
- **Quality** has no desktop form on a TV. The card offers one rung:
  **Lower quality (720p / 480p)**, below the playing picture height, for a
  source that accepts limits. It is applied straight through guarded owner
  snapshot adoption (same visit, paused position, content timeline). Other
  overrides already in force (a bitrate cap, a forced transcode) are kept. The
  picture height is remembered per item, because the ladder's last remount
  leaves an element with no frame yet. A host
  with its own quality sheet (`onOpenPlaybackQuality`, MediaApp) gets
  **Quality…**, which opens it.

Events: `playback.held-card-action {action, input}`,
`playback.held-quality-lowered {maxResolution}`,
`playback.held-auto-retry {attempt, limit}`, `playback.held-auto-skip`.

Blackout still suppresses all overlays. Retry displays the remaining rolling-cap
delay, keeps the current queue visit and intentional pause, and uses the same
shared ledger as other recovery actions. The browser/screen transport action
`retry` carries the expected RecoveryTarget as `value`; owner/visit mismatch rejects
it, while newer pause intent in the same visit remains authoritative. Screen
Retry observes the registry's optional `onResult` callback and emits
`media:playback-applied` with the actual admission `{ok, code?, retryAfterMs}`.
The command ACK publisher waits for that outcome for Retry only; stale/rolling-cap
refusals produce negative ACKs and leave the held tray row in place. This is
recovery admission, not renderer readiness or healthy playback. Other transport
commands retain their existing receipt semantics. Held outcome
tray Retry sends that owner action instead of replaying Play. Explicit Skip is the
only terminal-failure action that advances the queue.

### The layers

| Layer | Watches for | Response |
|-------|-------------|----------|
| **Transcode warmup** | Consecutive 0-byte / empty segments while Plex spins up its encoder | Emits `transcodewarming` / `transcodewarmed`; the loading overlay stays up instead of failing |
| **Stale-session watchdog** | `dash.error` code-28 bursts (3 within 10s) — MPD points at a dead Plex session | Escalates `stale-session-detected` before the startup deadline fires |
| **Dash-error recovery** | `dash.error` 27 (segment unavailable) / 28 (manifest/init unavailable) | `hardReset({ refreshUrl: true })` — cache-busts the `src` so the proxy mints a fresh transcode session. Ledger-gated: 3 per mount, counts toward the session cap |
| **Controller stall detection + nudge** | Soft/hard stall timers on the media element | Detection lives in `useCommonMediaController`; its only in-place actuator is a ledger-gated **nudge** (±1ms seek to kick the buffer). If the nudge is denied or fails, escalation belongs to the resilience jolt ladder — the controller has no ladder of its own |
| **Duration-lost softReinit** | Stalled with `duration` gone (dead pipeline) | Ledger-gated soft reinit of the dash element (serialized and cap-bounded) |
| **Fatal media error** | `MediaError` code 2 (`NETWORK`) or 3 (`DECODE`) mid-playback — a dead pipeline, which fires no `waiting`/`stalled` at all and can still report a full buffer | `usePlaybackHealth` exposes `hasMediaError`, which is a fourth cause in the jolt ladder's `isStuck`, so the ladder arms on a dead stream and not only a starved one. Mechanism, the pause-classification guard, and the three gaps it leaves: `README.media-resilience.md` |
| **Refused source** | The media server will not read the file: Plex 404 on a direct-play part (NAS zeroed its mode, or Plex mid library scan), or the proxy's 503 `source-unreadable`. Mid-playback it can arrive as an unlabelled `Format error` / `PIPELINE_ERROR_READ`, which is checked with the backend; the jolt ladder also checks before exhausting, so a refused file waits instead of being skipped | The recovery ladder stands down, and `useSourceAvailability` waits on `POST /api/v1/media-source/check`, which runs the repair ladder. The Player remounts once when the file is readable. See `media-source-healing.md` |
| **Resilience jolt ladder** | Unrecovered stall past the grace deadline | Rung 1: `hardReset({ refreshUrl })` in place → rung 2: full renderer remount. Each rung asks the ledger; a cooldown denial reschedules the rung at `waitMs` |
| **Slow link hold** | A stuck episode whose buffered end is still growing (≥0.5 s of media per 6 s window), with under 5 s buffered ahead, readyState below `HAVE_FUTURE_DATA` and no media error; or, before metadata, an element still receiving bytes (`progress` events) | The jolt ladder holds instead of firing a rung (a rung re-requests the stream and throws the download away), re-checks every 2 s, and shows "Slow connection — waiting for the video to download". The startup deadline defers the same way while bytes arrive, and the controller's `duration-lost` softReinit stands down while the element is still loading its header. Every hold is bounded (120 s backstop; a frozen playhead passes 5 s ahead first). See [Slow links](#slow-links-wait-for-buffer-do-not-re-request) |
| **Stall exhaustion** | Session cap reached | Finite video stays on the same visit/queue/confirmed position and reports `resilience-held`. The held card offers what the surface can do (Try again, Skip when something is next, Lower quality); see [The held card](#the-held-card-only-what-this-surface-can-do). Retry opens an incident through the owner, retaining the rolling cap and deliberate pause |
| **User forceReload** | Operator reload request | Records a ledger attempt like everything else — reload-hammering lands on the exhausted overlay (which still offers retry) instead of looping raw reloads |
| **Autoplay block** | Browser `NotAllowedError` (Firefox won't fire `canplay`) | Click-to-play overlay; resumes from a user gesture |
| **End-of-content / close / stale-session watchdogs** | Natural end, manual close, abandoned sessions | Clean teardown (`dashCleanup`) to prevent SourceBuffer orphans |

> 2026-07-09: the Shaka-era "buffer resilience" layer (`useBufferResilience`/`BufferResilienceManager`) was removed as dead code — it was never mounted after the move to dash.js; the live 0-byte detector is VideoPlayer's transcode-warmup emitter. The unreachable quality/ABR engine and `stallConfig` strategy-override machinery were removed at the same time (see `ops:docs/_wip/audits/2026-07-09-player-module-sedimentary-fixes-audit.md` §4).
>
> 2026-07-09 (Milestone B): the controller's private `_recoveryTracker` and VideoPlayer's `dashErrorRefreshAttemptsRef` were replaced by the shared `recoveryLedger`; the controller's internal escalation ladder was demoted to detection + nudge/softReinit, with all escalation owned by the resilience jolt ladder. See the audit's §8 Phase 1 DONE note for the behavior-change register.

**The loading/buffering spinner never sits over visibly-playing video.** The health
layer samples the media clock directly and exposes an *advancing* signal — whether
`currentTime` actually moved forward between samples while not paused or ended. That
signal is the authority for "it's really playing": any lingering `waiting` /
`buffering` flag (e.g. a `waiting` event whose matching `playing` was missed because
a recovery swapped the element out) is treated as stale and suppressed while frames
advance. The clock poll is self-contained, so it keeps reporting the truth even when
the metrics bridge goes quiet during a stall — exactly when the spinner decision
matters most.

The escalation ladder is deliberate: nudge in place → refresh the URL in place
(jolt rung 1) → remount the renderer at the last known position (jolt rung 2) →
operator retry from the exhausted overlay. Each step is more disruptive than
the last. The ledger serializes every action; only sixty continuous eligible
healthy seconds close an incident, retaining rolling safety history.

### Slow links: wait for buffer, do not re-request

A starved playhead on a link that is merely slow looks exactly like a stall:
`waiting`, readyState 1–2, a frozen clock. Before 2026-10-28 every such stall
past the 9.5 s grace fired the jolt ladder, whose rungs re-mint the URL and
reload or remount the element. That discards what has downloaded and restarts
the request on the same link, and a remount re-fetches the mp4 header (moov),
so a 0.3x-realtime link went into a reload loop. A piano lesson logged 9 jolts
and 4 softReinits in seven minutes, then exhausted.

`lib/bufferProgress.js` tells the two apart. It is pure and the thresholds are
unit-tested:

Rules are checked in order, first match wins:

| Verdict | Condition |
|---------|-----------|
| `stuck: media-error` | The element has a recoverable media error |
| `stuck: slow-link-budget-spent` | This playback session has already held for `SLOW_LINK_SESSION_BUDGET_MS` (5 min) without 30 s of media playing in between. Any 30 s of playback after a hold refills the budget, so a slow but watchable lesson keeps its protection. A trickle that never yields media reaches bounded recovery; finite video stays held after exhaustion |
| `stuck: slow-link-hold-expired` | This hold is over `SLOW_LINK_MAX_HOLD_MS` (120 s). One rung fires, then a new hold may start |
| `slow-link: metadata-loading` / `stuck` | readyState 0: holds only if bytes (`progress` events) arrived within the quiet window |
| `stuck: buffered-but-frozen` *(confirm)* | `SLOW_LINK_FROZEN_AHEAD_SEC` (5 s) or more buffered ahead of a frozen playhead. This is a decoder wedge, because progressive downloads keep going while the decoder is wedged |
| `stuck: ready-but-frozen` *(confirm)* | readyState ≥ 3 and still frozen |
| `slow-link: buffer-growing` | The buffered end gained ≥ `SLOW_LINK_MIN_GROWTH_SEC` (0.5 s) in `SLOW_LINK_WINDOW_MS` (6 s). After a hold has started, any growth within `SLOW_LINK_QUIET_MS` (15 s) also counts |
| `slow-link: bytes-arriving` | Progressive only (not MSE/`blob:`): a `progress` event within `SLOW_LINK_QUIET_MS` (15 s), even before a hold and even if under 0.5 s of media decoded. A 6–10 s Wi-Fi gap at the first check therefore does not fire a rung |
| `slow-link: connection-open` | Progressive only, fetch still open (`networkState` LOADING): a `progress` event within `SLOW_LINK_OPEN_QUIET_MS` (45 s). This covers a server that sends in bursts with long gaps; a busy Plex did this on 2026-11-25. Restarting the download cannot make the server faster. Still bounded by the 120 s hold cap and the session budget, so a black-holed socket is restarted within two minutes |
| `stuck: no-download-progress` | None of the above |

*Confirm*: a frozen verdict acts only after it has held for
`WEDGE_CONFIRM_MS` (2 s) with `currentTime` unchanged. Chromium flips
readyState, and often lands a burst of buffer, a beat before the clock visibly
moves, and a rung fired in that instant would restart a download at the very
moment it recovered.

The quiet window is 6 s until a hold has started. After that it is 15 s,
because degraded Wi-Fi routinely goes 6–10 s without delivering anything.

The buffer reading follows the incident's geometry. When `currentTime` is in no
range, it measures the range starting up to 2 s ahead (a seek target whose
bytes are landing) or one ending up to 0.5 s behind (a starved progressive
download). Chromium often reports the playhead a few ms past the buffered end.

On MSE (dash.js, hls.js) the element's `progress` events say nothing reliable
about the bytes the playhead needs, so there only buffered growth counts as
life. That keeps a DASH seek past the transcoder head on the old jolt path.

**A viewer seek during a hold** starts a new episode at the new position: the
intent is re-captured and the 9.5 s grace re-armed. A rung never jumps back to
the pre-seek point.

The 6 s window fits inside the 9.5 s jolt grace, so the verdict is ready by the
first rung.

**Logs.**
- `playback.stalled` now carries (measured over the window *before* the starvation, so read `bufferGrowthRate` together with `networkState`: 1 = the browser had idled the download) `bufferAheadSec`, `bufferedEndSec`, `readyState`, `networkState`, `bufferGrowthSec`, `bufferGrowthRate` (media seconds per wall second, where 1.0 is realtime), `bufferGrowthWindowMs` and `connection` (`navigator.connection`: `effectiveType`, `downlinkMbps`, `rttMs`).
- The controller's hard-stall nudge (a 1 ms seek) is skipped for a starved progressive element: fetch open, under 0.5 s buffered ahead, readyState below `HAVE_FUTURE_DATA`. It logs `playback.nudge-skipped-starved` (info). A seek cannot conjure bytes, and each nudge spends one of the session's recovery actions.
- A hold logs `playback.resilience-slow-link-wait` (warn) once per episode. `playback.resilience-slow-link-wait-ended` reports `outcome` and `waitedMs`.
- The startup deadline logs `playback.startup-deadline-deferred-slow-link`.
- The controller logs `playback.duration-pending-load` where it would previously have fired `duration-lost`.

**Host link probes.** A host that can see the device's own link registers a probe
through `__capabilities/playback/browser/linkProbe.mjs`
(`registerPlaybackLinkProbe(() => Promise<object>)`). On each `playback.stalled`
the controller calls it, bounded to 1.5 s and with errors swallowed, and logs
`playback.stalled.link` with the same `mediaKey`/`currentTime` and a `link`
payload. The piano kiosk registers the bridge's `GET :8770/wifi` (RSSI, link
speed, band, BSSID, recent throughput). See `__docs/runbooks/piano-kiosk-midi.md`
§7c.

```
# Was the link delivering when it stalled? (rate < 1 = slower than realtime)
query=_msg:"playback.stalled" AND _time:24h | fields _time, data.title, data.bufferAheadSec, data.bufferGrowthRate, data.readyState
# The tablet's Wi-Fi at each piano stall
query=_msg:"playback.stalled.link" AND _time:24h
```

### A scheduled remount must not fire after playback recovered

`scheduleSinglePlayerRemount` arms a timer with a backoff that grows with the
attempt (0 ms, 1 000 ms, 1 500 ms, …). The window between arming and firing is
exactly the window in which a slow stream can finally release — and a timer that
fires then tears down a **playing** element and restarts it from its effective
start. Two independent brakes close that, and both leave a log line:

| Brake | Where | Event |
|---|---|---|
| **Cancel on success** | `compositeAwareOnState` clears the pending timer on the resilience hook's transition to `RESILIENCE_STATUS.playing` — the thing that armed the timer is told the reason for it is gone | `player-remount-cancelled`, carrying the pending `attempt` / `backoffMs` so it joins to the `player-remount-scheduled` line it cancelled |
| **Fire-time guard** | `lib/scheduledRemountGuard.js` compares the playhead against the position captured at arm time; defence in depth for any other path that arms the timer | `player-remount-skipped`, carrying `armedAtSeconds` + `playbackSeconds` + `advancedSeconds` |

Three things the guard has to know, all of them paid for:

- **`isSeeking` is an input, not just `stalled`.** A forward seek past the
  transcoder's head jumps `currentTime` instantly and then wedges with
  `el.seeking` true — the one stall class that *advances* the clock. Reading
  that as progress would make the guard cause a stall.
- **`stalled` / `isSeeking` are best-effort.** Only `SinglePlayer` forwards
  them, and it coerces `isSeeking` with `?? false`, so that field never latches
  there; `RemuxPlayer` and `ImageFrame` omit both. Sub-100 ms movement is
  treated as timer jitter, not playback.
- **Consent comes from the hook's `userInitiated`, never from `forceRemount`.**
  A user-initiated retry bypasses *both* brakes deliberately — the exhaustion
  nonce can make the backoff window up to 45 s, long enough for either brake to
  swallow an explicit retry and the `seekToIntentMs` position with it. But
  `forceRemount` is **not** that signal: it is a statement about *mechanism*
  ("an in-place `hardReset` won't do"), and it reaches Player from three places,
  two of them automatic — `retryFromExhausted` (a human), the **stall-jolt
  ladder's rung 1** (fires ~9.5 s into any mid-playback stall), and
  `requestRecovery` (host app, unknown). Inferring consent from it flagged the
  automatic ladder as a human and re-opened this bug on exactly the path where
  it is most likely. `useMediaResilience` now sends an explicit
  `userInitiated: true` from `retryFromExhausted` only, and `Player.jsx` reads
  it rather than deriving it.

---

## Diagnostics

The renderer emits structured `dash.*` and `playback.*` events through the logging
framework — they are the primary tool for diagnosing a stall. Key events:

| Event | Meaning |
|-------|---------|
| `dash.buffer-level` | Sampled buffer depth per track (10% sample) |
| `dash.fragment-loading` / `dash.fragment-loaded` | Per-segment fetch start/finish + byte count |
| `dash.transcode-warming` / `dash.transcode-warmed` | Encoder behind / caught up |
| `dash.playback-stalled`, `dash.waiting` | Rendering stalled / starved |
| `dash.error` | dash.js error with code (27/28 = dead session) |
| `playback.video-ready` | First frame painted |
| `playback.fps_stats` | Periodic dropped-frame / fps snapshot |
| `playback.stale-session-detected` | Stale-session watchdog tripped |
| `playback.stream-url-refreshed` | `src` cache-busted, fresh session requested |
| `player-remount-cancelled` / `player-remount-skipped` | A backoff-scheduled remount was called off because playback recovered first (see the resilience section) |
| `crt.frames-skipped` | Frames the CRT canvas never painted (see below) |
| `crt.renderer-created` / `crt.stopped` | CRT renderer instance lifecycle; `crt.stopped` carries that instance's `drawn` / `skipped` totals |

### When the CRT applies

`useUpscaleEffects` (preset `auto`) puts the CRT on **sub-SD** sources only:
narrower than 640 **and** shorter than 480. 640 wide is square-pixel SD, so
640×360 and widescreen SD like 768×432 play clean; 480×360 and 320×240 get the
CRT. It used to be height alone (< 480), which put the CRT on a modern 768×432
kids' show (2026-10-09). A menu item, play or queue can override with
`upscaleEffects: none | blur-only | crt-only | aggressive`.

### `crt.frames-skipped` — presentation drops the decoder cannot see

Under the CRT shader the `<video>` is hidden and what the eye sees is a WebGL
canvas repainted once per `requestVideoFrameCallback`, on the main thread. A late
or coalesced callback is a frame the viewer never sees, and
`getVideoPlaybackQuality` cannot report it — that API counts **decoder** drops
only. `lib/crtFrameStats.js` keeps the previous `metadata.presentedFrames` (the
spec's monotonic count of frames submitted for composition); a gap of N means N
frames were composited that the canvas never drew.

Four caveats, all of which will mislead a reader who does not know them:

1. **It detects, it does not attribute.** A gap cannot be separated into
   main-thread starvation versus legitimate rate capping. Attribution needs a
   `drawFrame`-vs-inter-callback timing instrument, which does not exist yet.
2. **Firefox's fidelity in populating `presentedFrames` is UNVERIFIED.** The
   first read of these logs must sanity-check that values are non-null and
   monotonic before anyone concludes anything. A browser that omits the field
   yields `skipped: 0` forever, which reads exactly like a healthy session.
3. **`drawn` counts real paints.** `drawFrame()` bails out on a lost context, a
   failed upload and `readyState < 2`, and the pump keeps re-arming through all
   three; only a pass that actually painted is counted. A pass that failed is
   not observed at all, so its frames surface as skips on the next real paint.
4. **The counters are per RENDERER INSTANCE, not per session.** The hook remounts
   the renderer on a context restore, a source change or a resolution change, and
   each instance starts from zero — one observed session logged
   `crt.renderer-created` twice, 2.25 s apart. **Summing a session means summing
   every instance's `crt.stopped`, or you will undercount.** Check the
   `crt.renderer-created` count before reading any total.

Payload keys are deliberately distinct: `skipped` is *this* gap, `skippedTotal`
and `drawnTotal` the running totals. The event is rate-limited (6/min,
aggregating), and the rAF fallback passes no metadata at all, so no phantom skip
is ever reported there.

A buffer that drains to zero on **both** audio and video together, with
~one-segment depth and ~1.5s segment fetches, is the encode-bound signature — see
the encoding-resilience doc.

---

## Related docs

- `__docs/reference/player/playback-encoding-resilience.md` — Plex transcode decision pipeline, native-60fps direct-stream fix, MSE codec constraints
- `__docs/reference/player/hardware-decoding.md` — GPU decode/encode offload, the AMD Cezanne AV1-decode boundary, and a benchmark plan for SW vs HW transcode
- `__docs/reference/player/media-source-healing.md` — refused media files: proxy 404→503, the Player's wait state, the backend repair ladder (Plex checkFiles, host chmod over a restricted SSH key, push alert)
- `__docs/reference/player/lessons-and-gotchas.md` — recurring failure modes, breakthroughs, and traps mined from audits/bugs/plans + git history (read before changing Player code)
- `__docs/reference/media/dash-video-resilience.md` — stall/seek troubleshooting runbook (warmup, recovery seek, stale sessions)
- `__docs/reference/content/content-playback.md` — content resolution → playable → stream URL
- `__docs/runbooks/fitness-player-recovery.md` — operator-facing recovery troubleshooting
- In-tree: `frontend/src/modules/Player/README.md`, `hooks/README.md`, `README.media-resilience.md`

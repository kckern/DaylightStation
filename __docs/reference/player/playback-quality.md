# Playback quality overrides

Plex video accepts explicit quality intent on device loads, play resolution and
stream minting. MediaApp exposes the same fields under **Quality…** in an item's
More menu and Details, and alongside the controls for current local or remote
playback. These are requested limits; the controls do not report measured output
resolution or guarantee smooth playback.

| Parameter | Values | Meaning |
| --- | --- | --- |
| `maxResolution` | `240`, `360`, `480`, `720`, `1080`, `1440`, `2160` (optional `p` suffix) | Maximum video resolution class. Plex currently clamps to its 1080p server ceiling. |
| `maxVideoBitrate` | Positive integer, in **kbps** | Maximum video bitrate. Plex clamps to its 8000 kbps server ceiling. `4000` means 4 Mbps. |
| `transcode` | `auto`, `force` | `force` disables video direct play and stream copy. `auto` uses the normal policy, subject to explicit caps. |
| `adaptive` | `true`, `false` | Controls Plex's `autoAdjustQuality` request. `false` sends `0`, and also opts the visit out of the automatic step-down below. |

`maxVideoResolution` is an input alias for `maxResolution`. Conflicting aliases,
invalid classes, partial numbers, and invalid booleans return HTTP 400 before a
device load. Missing fields preserve the existing policy. Supplying either cap
forces video encoding even when the original would otherwise be copyable; this
makes explicit downscaling predictable. Audio keeps its existing delivery policy.
The current MediaApp UI exposes the supported server ceilings, up to 1080p and
8000 kbps. Unsupported sources and audio do not offer video quality controls.

For example, using installation-specific identifiers and origin:

```text
/api/v1/device/<device-id>/load?play=plex:<rating-key>&maxResolution=720&maxVideoBitrate=4000&transcode=force&adaptive=false
/api/v1/play/plex:<rating-key>?maxResolution=720&maxVideoBitrate=4000&transcode=force&adaptive=false
```

Screen autoplay URLs and MediaApp `?play=` / `?queue=` deep links preserve
the same fields, including `adaptive=false`; quality changes also distinguish
Media deep-link dedupe tokens. Links without quality fields retain the legacy
saved token, preventing an unchanged Play URL from replaying after an upgrade.

The same quality query is accepted by `/api/v1/proxy/plex/stream/<rating-key>`
and the legacy `/api/v1/play/plex/mpd/<rating-key>` endpoint. The proxy stream
path remains opaque to callers; Plex authentication stays on the server.

## Selected items and current playback

Selected-item overrides live in this browser tab's session storage, keyed by
content ID. Saving them starts no playback. Play and queue actions attach them
to that item's queue input, including remote item actions. Standalone Cast
and one-shot destination pickers capture the same preferences at dispatch; Retry
replays the original captured command even if saved preferences later change. Video containers pass
limits to their video children. Other items keep their own preferences. **Use
defaults** removes saved overrides for that item.

Current-playback overrides affect only the current queue visit on the selected
owner. They do not change the saved selected-item preferences or another queue
visit of the same content. Applying them replaces the decoder briefly, retaining
the owner's captured hot position, pause state, selected tracks, queue identity
and configuration. **Use defaults** removes the current visit's quality fields
and reloads using the ordinary policy.

Commands freeze the content ID plus available queue visit/session IDs when the
sheet opens. The playback owner rejects a command after that target changes;
the UI keeps the sheet open and explains the failure. Remote success means the
owner acknowledged applying the change, not proof of decoded dimensions or
sustained playback. Older owners can reject unsupported commands.

```text
POST /api/v1/device/<device-id>/session/quality
{
  "commandId": "<unique-id>",
  "contentId": "plex:<rating-key>",
  "queueItemId": "<current-visit-id>",
  "sessionId": "<current-session-id>",
  "quality": {"maxResolution": "720", "maxVideoBitrate": 4000, "adaptive": false}
}
```

The browser control channel uses a `session` envelope with `action: "set-quality"`
and the same target and quality fields. An empty `quality: {}` clears overrides.
The local, named-browser and screen adapters share target validation. Owner
entries carry an authoritative `qualityOverrides` object after replacement,
including an empty object on clear, so original launch props cannot restore
removed limits. Local quality replacement preserves the existing queue policy;
it does not freeze shuffle into a portability execution plan.

## Diagnose and remediate stalls

Use a ladder that preserves the movie and its timeline:

1. Inspect playback health, buffer, segment delivery and Plex's actual decision.
   Check CPU/GPU contention, but also whether the encoder is ahead and segment
   responses are being held. Free CPU alone does not explain every stall.
2. Use the existing player recovery actions for transient transport/decoder
   problems. A decoder retry can recover a dead stream; repeating the same
   expensive rendition cannot solve sustained throughput failure.
3. Apply a lower bitrate ceiling; if needed, request 720p/4000 kbps, then
   480p/2000 kbps. Retain position, pause intent and track choices. Do not skip
   the movie to hide a playback failure.
4. Verify advancing native time, buffer recovery and delivered dimensions. A
   successful manifest request or command acknowledgement proves neither.

Step 3 can run automatically (see **Automatic step-down**); step 4 is still a
person's check. Shared
accounting now retains an owner/visit budget across short progress and quality
adoption: three incident actions, six per rolling ten minutes, four-second
minimum spacing, one action in flight, and a sixty-second continuous healthy
reset that preserves rolling history. Explicit Retry also preserves that history.
The automatic ladder respects explicit quality ceilings and `adaptive=false`.

## Automatic step-down

When a re-encoded video cannot be delivered at real time, the Player lowers the
quality itself, keeping position, pause intent and tracks. It is **off unless the
household enables it** in the player config (`data/household/player/config.yml`,
served by `GET /api/v1/config/player` as `adaptive_quality`):

```yaml
adaptive_quality:
  enabled: true
  displays: []            # display ids (?device=) or screen names (/screen/<name>); empty = every display
  floor: "480"            # never step below this class
  remint_first: false     # first step re-mints at the same rung before lowering
  rungs:                  # high to low; maxVideoBitrate in kbps
    - { max_resolution: "1080", max_video_bitrate: 8000 }
    - { max_resolution: "1080", max_video_bitrate: 4000, when: link }  # slow link only
    - { max_resolution: "720",  max_video_bitrate: 4000 }
    - { max_resolution: "480",  max_video_bitrate: 2000 }
  delivery:               # which limit a deficit is (fragment timing)
    window_seconds: 60
    min_slow_fragments: 3
    encoder_wait_share: 0.6   # median first-byte share of a slow request at or above: encoder
    link_wait_share: 0.4      # at or below: link
  deficit:
    window_seconds: 60    # stalls counted inside this window
    min_stalls: 3
    max_buffer_ahead_seconds: 1
    min_growth_rate: 0.1  # median below this = nothing arrives (the jolt ladder's case)
    max_growth_rate: 0.95 # median at or above this = keeping up
    seek_settle_seconds: 5
  dwell_seconds: 45       # time a new rung gets before it is judged
  max_steps: 2            # per visit
```

Malformed fields keep their defaults; a bad value never switches the ladder on.
The decision is `shared/contracts/media/qualityLadder.mjs` (pure, shared with the
server); the Player's per-visit state is `lib/qualityLadderRunner.js` and
`hooks/useQualityLadder.js`.

- **Evidence.** Every declared stall (`playback.stalled`) reports buffer ahead and
  buffer growth rate (media seconds per wall second). A *delivery deficit* is at
  least `min_stalls` starved stalls inside the window whose median growth lies
  between `min_growth_rate` and `max_growth_rate`. Stalls within the settle time
  of the start or a person's seek do not count; the Player's own recovery seeks
  do. A link delivering nothing is not a deficit (the jolt ladder owns it).
- **Where it runs.** Only on a video re-encode: the play response carries
  `expectedConversion` (`none` original file, `remux` video copied, `video`
  re-encoded), predicted from metadata with the same gates the mint uses. A copy
  or original cannot get cheaper by asking. Never with `adaptive=false`.
- **Which limit.** The Player's fragment timings (`playback.delivery-observation`)
  say what is short. Among fragments slower than the media they carry, a request
  spent mostly waiting for its first byte means the encoder had not produced the
  segment (2026-11-27: ~6 s first byte, ~50 ms transfer per 3 s segment); a quick
  first byte with a slow body means the link. Too few slow fragments, a mixed
  picture, or no timing at all (native HLS, original files) is `unknown`.
- **The step.** For an encoder limit or an unknown one: the next rung strictly
  below the playing resolution (`when: link` rungs skipped) — encoder work
  scales with pixels, and a lower bitrate cap barely changes it. For a link
  limit: the next rung with a lower bitrate at or below the playing resolution,
  so 1080p/8000 becomes 1080p/4000 before the picture shrinks. Bitrates are
  capped by any explicit bitrate a person set; a remembered start (risk memory)
  climbs resolution rungs only, and keeps a remembered bitrate step's bitrate. It is
  applied as a `recovery-quality` adoption (the Quality path), so it keeps the
  queue visit and recovery budget. The loading overlay says "Lowering the picture
  quality to keep the video playing" while the new rendition starts.
- **Bounds.** Stalls before the last step do not count; the next step waits
  `dwell_seconds`; at most `max_steps` per visit; at the floor or the cap the
  ladder stops and ordinary recovery takes the stalls again. A new visit starts
  fresh. Quality never steps back up within a visit.
- **Budget.** While the ladder owns a stall (a step taken or settling) the media
  controller skips its 1 ms nudge, which adds no throughput and would spend one of
  the visit's three recovery actions.

Log rows (`context.source:frontend`): `playback.quality.stepdown` (from, to,
bitrates, attempt, evidence, `limit` and `limitEvidence`: slow fragments and their
median first-byte share), `playback.quality.floor`, `playback.quality.hold`
(ladder not applicable, once per visit and reason), `playback.quality.step-refused`,
`playback.nudge-skipped-ladder`. Their fields are under `data.payload.*`.

## Risk memory

The server remembers where a play of a known-hard item should start, so the
next play does not repeat a step-down the client ladder already made. It is
part of the automatic ladder and is off with it (player config
`adaptive_quality.enabled`).

```yaml
# household player config
adaptive_quality:
  enabled: true
  risk_memory:
    scope: display      # display (screen / device id) or client (browser profile string)
    expiry_days: 7      # an entry lapses this long after its last bad play
    demote_after: 3     # healthy plays at the start rung that raise it one rung
```

An entry is keyed by content ID, scope key and environment version. The scope
key is `display:<id>` or `client:<profile>`, from what the client reports; the
kind is part of the key, so changing `scope` never mixes the two. The
environment version is the provider's transcode-policy version
(`TRANSCODE_POLICY_VERSION` beside the Plex transcode profile, passed in by
composition): bump it whenever caps, codec advertisement or the copy gates
change, and everything learned under the old policy is ignored.

The client reports outcomes; the call is idempotent on `incidentId`:

```text
POST /api/v1/playback/outcomes
{
  "incidentId": "<unique per outcome>",
  "contentId": "plex:<rating-key>",
  "display": "<device-id>",          // and/or "client": "<profile>"; or "scopeKey"
  "kind": "stepped",                 // stepped | held | floor | healthy
  "rung": {"maxResolution": "720", "maxVideoBitrate": 4000},
  "evidence": {"stallCount": 3, "medianGrowthRate": 0.68, "windowMs": 60000}
}
-> 200 {"duplicate": false, "change": "recorded", "entry": {...}}
```

`stepped` and `floor` record the rung that held or was reached; `held` records
the rung reached but never raises a remembered one; `healthy` at or above the
start rung counts toward demotion, and reaching the top rung forgets the
entry. Malformed bodies return 400. `display` falls back to the
`X-Daylight-Device` header. While the policy is off nothing is written
(`change: "disabled"`). Evidence is logged (`playback.outcome.recorded`), not
stored.

On `/api/v1/play/...`, the optional `display` and `client` query parameters (or
the device header) select the entry. When the policy is on, the request has no
explicit quality (no cap, no `transcode`, not `adaptive=false`) and an unexpired
entry exists, the remembered rung becomes the play's quality exactly as explicit
quality would: `maxResolution`/`maxVideoBitrate` on the response and in the
stream URL, plus `qualitySource: "risk-memory"`, and `playback.start-rung` is
logged. Explicit quality always wins. Like any cap, the ceiling forces a video
encode; entries come only from plays that were already re-encoded.

The Player (`hooks/useQualityLadder.js`) sends its display (`?device=` id,
else the `/screen/<name>` route name) on every play request, and reports:
`stepped` with the new rung after each applied step, `floor` once when the
ladder ends at the floor or step cap, and `healthy` once for a visit that
started at a remembered rung (`qualitySource: "risk-memory"`) and took no step
in its first ten minutes. A failed report logs `playback.quality.outcome-failed`
and never affects playback.

The memory is one YAML document in the household data directory
(`playback/risk-memory.yml`), loaded at boot into memory; the play path reads
only that snapshot. A write re-reads the file, applies one outcome, replaces
it atomically and refreshes the snapshot. A Dropbox conflicted copy beside it
is never read; an unreadable file reads as empty (`playback.risk-memory.unreadable`)
and the next write replaces it. Config changes take effect on restart.

## Quality while a movie is held

Recovery exhaustion keeps finite video on the current visit, including Media's
60-second refused-source timeout. The held overlay exposes focusable Retry,
Quality and Skip controls. Quality uses the same form and owner adoption as the
normal controls, preserving queue, current position and deliberate pause. The
Media bridge opens its existing Quality sheet; direct/screen Players render the
shared form in place. The inline TV dialog has scoped D-pad navigation: arrows
move focus, OK enters/leaves native value editing, and Back exits editing then
closes the dialog. Apply and Close are reachable without a pointer; closing
restores the held Quality action's focus. The shared form's desktop behavior is
unchanged. An open direct/screen form rejects a superseded recovery
target before changing the queue. Retry remains bounded by the rolling action
cap and displays its remaining delay; it never replays a new Play command.
Audio, live and continuous terminal behavior is unchanged.

On a direct or screen Player whose host has no Quality sheet (the fitness
player, for one), the held card offers a single **Lower quality** step instead
of the form. It keeps the quality fields already in force (a launch bitrate cap,
a forced transcode) and lowers only the resolution, through the same adoption as
every other quality change (next section).

## Where a quality change resumes

Every quality change is an owner adoption of the current visit with new quality
fields, never a new Play. That holds for the held card's **Lower quality**, the
automatic step-down's `applyStep`, a screen's quality port
(`ScreenPlayerFeaturesHost` through the session bridge) and MediaApp's Quality
sheet (`LocalSessionController.quality.setOverrides`, `ADOPT_SNAPSHOT`,
`PlayerBridge`). The adoption replaces the decoder and starts a renderer
operation on the new one, and that operation is what seeks the new stream to the
place playback was at. A renderer operation on a mount also switches off the
controller's other start paths (the requested start and the last-position
fallback), so an operation that never starts leaves the stream at 0:00.

**How the place is chosen** (Player `applyQualityToCurrent`, used by the held
card and the step-down):

| Source | Used when |
| --- | --- |
| `native` | The element's `currentTime` maps to content seconds through the item's `contentTimeline` (renderer and content origins known). |
| `metrics` | The element's clock cannot be mapped (a catalog end without origins) and the last reported position is above 0. |
| `explicit` | Neither is available: the item's explicit start (`seconds` on the play prop or the resolved item). |
| `none` | Nothing is known: 0. |

MediaApp captures its position through `portability.capture()` (the element's
content time, else the last position tick) and the bridge hands the same value
to its renderer boundary and to the Player's `seconds` prop.

**Who must acknowledge the new renderer.** An operation can require observers:
callers that need proof that the new decoder belongs to them (a handoff, the
Media bridge) subscribe with `subscribeMountedMediaOperations` and are named in
`requiredObserverIds`.

- An adoption that names observers waits until each one acknowledges the new
  renderer. If a named observer is no longer subscribed, or never
  acknowledges, the operation does not start (it fails closed).
- An adoption that names none takes the Player's own subscribers when there
  are any (the held card and the step-down pass no list), and otherwise starts
  its own seek. An explicit list from the session bridge is used as given.
- A handoff start (`adoptAndBeginHandoffStart`) always requires its observer
  (`requireObserver: true`). In the bridge's instance-swap window it has no
  subscription yet; the operation then waits rather than playing on both
  screens while the handoff executor times out.
- The same operation id sent twice: before the operation starts, a repeat of
  the same execution (same content, target, autoplay and format) joins it
  (observer ids are merged and the stricter observer rule wins); any
  difference is `RENDERER_OPERATION_CONFLICT`. After it started, a repeat
  that differs, or names an observer the start was not proven to, is refused
  with `RENDERER_OPERATION_CONFLICT`.

On 2026-12-01 the held card's Lower quality restarted a fitness video at 0:00
from 1743 s: the adoption carried the right target, but its operation required
an observer that no local caller named, so it never started. The rules above
replaced that default.

**Events** (Player `playbackLog`; in the log store they are named
`playback.<event>` and their fields sit under `data.payload.`):

| Event | Level | Fields | Meaning |
| --- | --- | --- | --- |
| `quality-change-position` | info | `reason` (`manual-quality` or `recovery-quality`), `position`, `source` (`native`, `metrics`, `explicit`, `none`), `paused` | The place a Player quality change resumes at, and where it was read from. |
| `renderer-operation-waiting` | warn | `reason`, `operationId`, `source` (the boundary's source, e.g. `legacy-adoption`) | An operation could not start. `no-observer`: one is required and none is named. `observer-gone`: a named id is no longer subscribed. `observer-not-ready`: subscribed, but has not acknowledged. Logged once per operation. |
| `renderer-operation-started` | info | `operationId`, `waited: true` | An operation that was logged as waiting has started. One that never waited logs nothing. |

A `renderer-operation-waiting` with no `renderer-operation-started` for the same
`operationId` is an operation that never started; look for a `playback.started`
with `data.currentTime:0` after it (that event's fields are top-level under
`data.`, not under `data.payload.`).

```bash
# Where quality changes resumed, and from which source
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="playback.quality-change-position" AND _time:24h' -d 'limit=50'

# Operations that waited, by reason
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="playback.renderer-operation-waiting" AND _time:7d | stats by ("data.payload.reason") count() as n'

# Follow one operation from waiting to started
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=data.payload.operationId:"<operation-id>" AND _time:24h | sort by (_time)'
```

## Playback signal limits

The player exposes `recoveryHealth` alongside its existing health fields. It
samples native element observations every 500 ms using monotonic time; samples
expire after 2 seconds. `contiguousRunwayMs` measures only the buffered range
containing the playhead, divided by playback rate. A known gap yields zero;
an absent or unreadable observation yields `null`.

Clock progress and presentation progress are separate observations. Native
`requestVideoFrameCallback` supplies submitted-frame evidence when supported;
without that API, presentation progress remains `null`. Submitted frames do not
prove the physical display showed them. Decoded and dropped counters remain
available as diagnostics; increasing decoded counts alone cannot establish
presentation progress. Dropped-frame ratios use counter deltas and stay unknown
when either counter is unavailable or resets.

Hidden intervals, scheduling gaps of 2 seconds or more, and the first sample on
visibility return provide no progress or failure evidence. A subsequent fresh
visible interval can establish progress again. Seeking, pause and stop provide
no playing-progress credit. Consumers must check freshness and viewing intent
before using these observations for automatic recovery or sustained success;
the existing recovery ladder is still being migrated to this contract.

## HLS timeline and buffer units

Plex decision and start requests use `secondsPerSegment=3`, matching the
encoder's three-second segments. A synthetic five-second playlist over
three-second encoded segments can end playback early despite a full source
file. Verify the whole timeline and final segment, not just initial playback.
`mediaBufferSize=102400` is **KiB** (100 MiB), not a byte count.

Native HLS uses a full-timeline manifest at offset zero, then seeks after metadata.
Starting an offset manifest can require fetching many synthetic placeholder
segments before metadata becomes available. Preserve the existing renderer's
seek strategy when replacing a stream.

Catalog movie duration is preserved in `/play.contentTimeline.expectedEndSeconds`
with `provenance: catalog`, separately from observed renderer `duration`.
The provider's presentation descriptor supplies verified renderer and content
origins. The current Plex descriptor supplies zero origins for originals,
full-timeline DASH, and zero-offset HLS. Sources whose renderer plays the
whole recording from its first second supply zero origins for a video with a
known length (`wholeMediaTimeline`, content-catalog domain): `files:` (and the
`freshvideo:` pick, a files video), `immich:` video assets, a resolved
`youtube:` or `stream:` recording, and `share:` (fetched or streamed). Because a whole
file's end is then its timeline end, its length must be the file's own:
`files:` probes a video first (cached) and uses the progress memory's
estimated duration only as a fallback. An Immich video in a queue plays from
its queue entry without `/play`, so the item itself carries the full timeline
(`wholeMediaContentTimeline`) and `toQueueItem` copies it. A `stream:` item that
yt-dlp reports `is_live` is live (`isLive`, `metadata.live`) and describes
none. A clip
window over such a file (`segment`) is in the file's own clock and maps
through those origins. A stream with no known length (live), audio, images and
embeds describe none. `readalong:` video chapters and `talk:` videos describe
it too: each is one file streamed whole with ranges and played from 0 by
ContentScroller, whose registered element is the Player's clock, so without
origins their published position froze. Their completion is not
timeline-gated (ContentScroller advances on `ended`). A resume offset in a stream URL does
not establish a relative timeline. A verified relative renderer maps its time
as `nativeSeconds - rendererStartSeconds + contentStartSeconds`; these origins
belong to its renderer generation.

Native EOF, clip completion, and the at-duration watchdog pass one completion
gate before marking ended, clearing recovery timers, or advancing. Configured
clip ends use original content seconds and take precedence over catalog end.
A terminal signal more than three seconds early enters the shared bounded
recovery budget, then holds the movie with Retry, Quality, and explicit Skip.
Known catalog end with unknown mapping holds as `timeline-unverified`. Retry
is explicit; held playback does not spend more automatic recovery attempts.
Accepted terminal signals complete once per visit, including repeat-one.
Pause, play, and seek retain completion ownership for the current native node.
A renderer replacement claim retires the prior terminal target; old-node
callbacks stay rejected while a replacement resolves and after newer controls.
Stop supersedes pending terminal events without spending a recovery attempt.
Playing a stopped finite audio/video item starts a new visit through the
existing renderer boundary, with a fresh native binding at zero or the authored
clip start, or where a seek made while stopped put the playhead (a Remote that
seeks a stopped screen and then presses Play). The clip window survives a fresh full-item transport descriptor.
Without a catalog or clip end, ordinary EOF remains available and records
`completion-unverified`; this does not validate the whole film.

Progress and durable play logs use mapped content seconds and catalog duration,
so a renderer ending at 4,370 seconds of a 5,895-second movie reports 74.1%,
not a completed watch. Video clip UI progress remains relative to the clip;
its `contentSeconds` and durable resume logs remain in original movie seconds.
Audio clips retain native track time for resume logs and use their configured
clip window for UI progress and completion.
Unknown mapping cannot publish a confirmed position or completed-watch log.
Media and screen capture/Quality adoption prefer mapped content time and retain
the prior confirmed position when mapping is unknown. The optional Player
`getContentTime()` exposes this clock; legacy `getCurrentTime()` remains native.
Provider-origin guarantees still require full-film verification on the target
device; unit descriptor tests do not establish external stream behavior.

A native-HLS workaround improved an incident where the encoder was ahead but
three-second segment responses were held for six seconds. Several request and
renderer variables changed together, so that observation does not establish
that resolution alone, native playback alone, or range requests alone caused
the improvement.

## Implementation and verification

The shared contract is `shared/contracts/media/playbackQuality.mjs`. Device and
play routes normalize once at their boundary; `PlaybackReadService`,
`PlayResponseService`, `RegistryContentCatalogGateway` and
`RegistryPlaybackStreamGateway` preserve intent through `PlexAdapter` decision
and start requests. Browser fetches, Player props and queue projections retain
all four fields, including explicit `false`.

MediaApp owns `PlaybackQualityProvider` and mounts its sheet inside the Media
dismiss stack. `useContentDispatch` attaches selected preferences. Active changes
use `controller.quality.setOverrides`, the browser command handler, or the screen
host's quality port; they reuse owner snapshot adoption rather than issuing a
new Play action.

Focused tests cover malformed inputs, the real Plex adapter decision/start
construction, copyable-source enforcement, selected local/remote dispatch,
receiver acknowledgements, stale targets, and a real PlayerBridge decoder
replacement retaining a paused full-timeline position. Where a change resumes
is covered by `Player.qualityKeepsPlace.test.jsx` (held card, step-down, the
session bridge's swap window, repeated operations and the events above) and the
900 s case in `PlayerBridge.test.jsx` (MediaApp's Quality sheet). They do not
constitute production acceptance or measured stream-quality verification.

## Fragment delivery observations

VideoPlayer reports optional `onDeliveryObservation(observation)` callbacks
through SinglePlayer and Player. DASH observations use actual media segment
start/completion/abandon events; HLS uses fragment/part load, load failure, and
abort events. Manifest, initialization, buffer-stall and health-probe events
supply no fragment timing. Native HLS and original native video can recover
without any delivery observations. A completed transfer or successful health
probe does not establish healthy media playback or diagnose its root cause.

Each request captures the full recovery target at start:
`ownerId`, `visitId`, `intentRevision`, and `rendererGeneration`. The observation
keeps that target, a binding-specific `requestId`, and increasing `sequence`.
Unmatched starts, duplicate terminal events, superseded targets, and outgoing
engine/source callbacks are discarded. Intent changes on a retained node do
not recreate the engine for telemetry; new requests may capture the new intent.

`normalizeDeliveryObservation(engine, event, context)` normalizes terminal
fragment evidence. Context supplies the captured target, request ID, sequence,
and `{wallMs, monotonicMs}` clock mapping. DASH runtime request dates map to
browser monotonic milliseconds; HLS loading stats already use that clock.
`requestStartMs`, `firstByteMs`, and `endMs` remain separate. Derived
`firstByteDurationMs`, `transferDurationMs`, and `requestDurationMs` describe
only observed active requests, never scheduler gaps. Missing fields stay null.
The installed DASH runtime uses `endDate`; its synthesized first-byte fallback
(equal to start time) is treated as unknown. Internal DASH retry timing describes
the final attempt, with its retry count retained; earlier attempt timing and HTTP
status are unavailable from these fragment events. HLS default zero timing
fields are unknown. If HLS replaces loader stats after a key-gated start,
unmatched attempt telemetry is discarded rather than assigned a new identity.

The source-bound `createDeliveryObserver` adds
`newlyDeliveredMediaSeconds`: the positive-byte completed interval union delta,
separately for audio/video and each full target. Retries, repeated completions,
and overlapping fragments cannot count an interval twice. Empty Plex warmup
responses remain observable with zero bytes and zero credited media; missing
bytes or interval values yield null credit. Failed and aborted requests credit
zero. Intervals represent delivered media, not decoded or presented frames.
Pathological histories beyond 512 disjoint intervals per kind retain unknown
credit instead of forgetting intervals and double-counting them.

Player emits sampled `playback.delivery-observation` summaries (at most twelve
per minute). They contain hashed owner/visit keys, numeric generation/intent,
request sequence, timing, byte/status/retry values and interval credit. They
exclude source URLs, credentials and raw owner/visit tokens. Full target tokens
remain inside the observation callback for owner validation.

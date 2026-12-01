# Session Time-Lapse Recap Reference

This document covers the fitness session time-lapse: the always-on camera capture, the
frame store, and the deferred recap render that turns a workout into a silent, sped-up
highlight video.

---

## Overview

Every fitness session produces a silent, motion-forward recap MP4 — the person working
out as the hero shot, with a live picture-in-picture of what they were watching, a header
(show / episode / coin counter / elapsed), and a stat strip (avatars, heart rate, zone,
rpm). The recap is generated automatically; the user does nothing.

The recap exists to give each workout a memorable artifact and a quick visual summary of
the whole session, compressed from tens of minutes down to a few minutes.

Two things make this reliable rather than best-effort:

- **Capture is decoupled from the UI.** The camera records for the entire session no
  matter which panel or widget is on screen, so the common case — a plain show-player
  workout with no camera widget visible — still produces a recap.
- **The render is a safety net, not a single trigger.** Most sessions never send an
  explicit "end" (they time out, the tab closes, or the client crashes). A periodic sweep
  catches those and renders them once they have settled.

---

## What gets captured

Two image streams are captured client-side in real time, both at the configured time-lapse
cadence, and both uploaded through the same screenshot endpoint:

- **Camera frames** (`role: camera`) — the webcam pointed at the person. This is the recap's
  primary feed. With no camera frames there is nothing to render and the recap is skipped.
- **Player frames** (`role: player`) — the workout video element grabbed to a same-origin
  canvas (so the pixels are readable). These become the picture-in-picture overlay; they
  are optional, and a recap renders fine without them (PiP is simply omitted).

Camera capture runs headless for the whole session. A hidden, fully-transparent webcam
surface is kept mounted and decoding (transparent, not removed, so the browser keeps
delivering full-resolution frames) and uploads on an interval independent of any visible
fitness UI. Capture pauses while the tab is hidden and serializes uploads (one in flight at
a time) so a slow network can't pile up requests.

Each upload is recorded against the session as a capture record carrying its role, index,
timestamp, and filename. The raw image files land under the session's screenshots folder in
the media tree; the capture records live in the session's persisted document.

**A frame is never overwritten by a later one.** The frame index is a per-role counter that
resets only when the session itself changes — pausing and resuming capture mid-session
continues the count rather than replaying it. As a second guard, the store refuses to
overwrite an existing frame with different image bytes: a colliding index is relocated to the
next free slot and the collision is logged. Only a byte-identical re-send of the same frame
overwrites in place, which keeps retries idempotent. Both guards matter because the manifest
dedupes by filename, so a replayed index would otherwise evict the earlier frame's record as
well as its file.

Capture pauses while the tab is hidden, and each pause is logged — an unexplained hole in a
recap is otherwise indistinguishable from a clean run.

---

## Capture → store → settle → recap → encode

```
 During the session
   ├─ camera frames (role:camera) ─┐
   └─ player frames (role:player) ─┴─► save_screenshot ─► session screenshots dir
                                                          + capture records on the session

 Session ends (one of several ways)
   ├─ explicit "End Session"   ─► fire recap (background)
   ├─ emergency lockdown        ─► finalize active sessions + fire recap (background)
   └─ inactivity / closed tab / crash ─► (no trigger — handled by the sweep)

 Recap render (deferred until settled)
   has the session settled? ── no ─► defer (try again later)
        │ yes
        ▼
   map output frames ─► pick nearest camera + player capture per frame by timestamp
        ▼
   composite each frame (hero + PiP/poster + header + stat strip)
        ▼
   ffmpeg stitches frames ─► silent H.264 MP4
        ▼
   record video on the session ─► move the raw frames to _trash (7-day retention)
```

The encode gets 15 minutes (`fitnessApi.mjs`). A ~3000-frame recap takes ~100s on a
quiet host, so the ffmpeg adapter's 120s default failed under load, and because a
failed recap is retried hourly and every retry re-renders all frames on the backend's
main thread, one timeout cost hours of event-loop stalls.

**The render rests between frames.** Each frame is drawn on the main thread (node-canvas,
2x supersample, then downscaled); its JPEG is encoded on the libuv pool (the callback
form of `toBuffer`). After each frame the use case waits as long as that frame took,
capped at `MAX_FRAME_REST_MS` (2 s, `GenerateSessionTimelapse.mjs`, injectable as
`frameRest`), so the render never holds more than about half of the event loop. Added
2026-11-30: a 1,605-frame recap rendered back to back at about a second a frame pushed
event-loop p99 from ~100 ms to 1-1.8 s for its whole run, every School read on the
Portal timed out, and a child's finished day did not turn green on the status board.
A recap takes up to twice as long; nobody is waiting on it.

### Settle window (why the recap waits)

An interrupted workout that is resumed — or manually stitched — shortly after is treated
as **one** session: a recently-ended, non-finalized session stays eligible to be resumed or
merged for a fixed window after it ends. The recap must obey the same window, because
rendering **clears the raw captures** as cleanup (moving them to `_trash`). Recapping a
session that could still be consolidated would pull the frames the merged session needs out
from under it.

So a recap renders only once the session has **settled**, meaning either:

- it was explicitly **finalized** — a clean split the consolidation logic will never
  merge — and can render immediately, or
- it ended **longer ago than the resume/merge window**, so consolidation is no longer
  possible.

A session that has not ended, or ended within the window, is **deferred**: nothing is
rendered, no frames are touched, and the session's recap status is left untouched so a
later attempt retries cleanly. The settle window is a single shared constant used by both
the consolidation logic and the recap, so the two can never drift apart.

### Render statuses & idempotency

The recap status on the session moves through a small state machine:

- **processing** — render in flight; acts as a soft lock against concurrent triggers.
- **ready** — rendered; the video is recorded and the raw frames have been cleaned up.
- **skipped** — the session had no camera captures, so there was nothing to render.
- **failed** — an adapter error during render; the raw frames are **kept** so a retry can
  succeed later.

The render is idempotent. A `ready` or `processing` session is left alone (a `ready`
recap's frames are already gone, so re-rendering would produce nothing and wrongly flip a
good recap to failed). `failed` and `skipped` are **not** skipped — their frames survive,
so an automatic retry is safe and wanted. A manual re-generate can force a re-render past
this guard.

---

## How recaps get triggered

Recaps reach the render along three paths:

1. **Explicit end.** Ending a session fires the recap in the background; the end request
   returns immediately without waiting on the render.
2. **Emergency lockdown.** A lockdown finalizes every active session and fires each one's
   recap in the background.
3. **The recap sweep (the safety net).** Most sessions end the quiet way — inactivity
   timeout, a closed tab, a crashed client — and never trigger paths 1 or 2, so their
   frames would otherwise pile up un-recapped forever (cleanup only happens after a
   successful render). A periodic sweep walks the last few days of sessions and renders the
   recap for any that have settled, still have camera captures, and have no finished recap.
   Sessions that are already done, in flight, known to have no captures, or still within the
   settle window are passed over.

The sweep is a thin orchestrator: every real decision (the settle defer and the idempotency
guard) lives in the render use case, so the sweep can never jump the gun or double-render. It
runs on the agents scheduler, which only ticks in the production container — there is no
dev-instance double-fire — and the `processing` status is the soft lock across any concurrent
trigger.

---

## Frame cleanup: confirm → trash → retain → delete

Raw frames are only ever cleaned up **after the recap MP4 is confirmed on disk** (encoded and
non-empty). If encoding produced nothing, the render fails and the frames are left untouched
for a retry — the frames are never removed on the strength of an unconfirmed video.

**Coverage has the final say over cleanup.** Before rendering, the mapper measures how well
the stored captures actually cover the output timeline per role: how many distinct captures
the render will use, the longest run of output frames served by a single capture, the largest
gap between captures, and the share of frames sitting near a real capture. That measurement is
logged every run (at warn when it comes out degraded), because a recap can otherwise encode
"successfully" with a pane frozen on one held image for most of its length — the render itself
cannot tell the difference. When coverage is degraded the recap is worth re-rendering, so its
frames are promoted to a permanent archive regardless of configuration, and the promotion is
logged.

Cleanup has two destinations and **neither hard-deletes**. The default is the `_trash`
lifecycle below, which bounds the footprint at seven days while leaving time to re-render.
Opting in to a permanent archive instead keeps the frames beside the session indefinitely —
nothing sweeps that copy, and the media tree syncs to Dropbox, so an unconditional archive is
a slow storage leak of roughly 300 MB per session. That is why the permanent copy is opt-in
and reserved for recaps that actually need it. If no trash root is configured there is nowhere
safe to put the frames, so they are left in place rather than destroyed.

Cleanup is a **soft delete**: the session's `screenshots/` dir is **moved into a sibling
`_trash` root** (`media/apps/fitness/_trash/<date>/<id>/`), never hard-deleted inline. The MP4
is the durable artifact; the raw frames stay fully recoverable in `_trash`. The trash entry's
mtime is stamped to the moment it was trashed, which drives retention.

A separate **trash-retention sweep** is the only step that hard-deletes. It runs daily, walks
the `_trash` root, and permanently removes entries that have sat there longer than the
retention window (**7 days**), then prunes the emptied date dirs. It is bound to the `_trash`
root and only ever deletes paths under it — it can never reach the live `sessions/` tree.

The net lifecycle: **capture → confirmed recap → frames moved to `_trash` → (7 days later)
hard-deleted.** Nothing outside `_trash` is ever hard-deleted, and everything is recoverable
for a week.

---

## Render details

For each output frame the mapper picks the nearest camera capture (and, if present, the
nearest player capture) by timestamp, then composites the hero camera shot, the PiP /
poster rail, the header, and the stat strip. A best-effort show poster is fetched for the
PiP rail and participant avatars are loaded for the stat strip; either absent simply
degrades that element gracefully. Captures are buffered and reused across frames so one raw
image isn't read from disk many times.

Encoding stitches the rendered frame sequence into a silent H.264 MP4 (audio explicitly
dropped) at the configured output frame rate and quality. The finished video is written into
the fitness video media folder and recorded on the session; only then — once the MP4 is
confirmed — are the raw captures moved to `_trash` (see *Frame cleanup* above). Anything short
of a confirmed video leaves the frames in place for a retry.

The whole render is configurable (enable/disable, speed-up factor, output frame rate,
encoder quality, PiP, header, stat strip) and config changes take effect on the next backend
start.

---

## Related references

- [Session consolidation / race grouping](./race-session-grouping.md) — the resume/merge
  behavior whose window the recap defers to.
- [Governance engine](./governance-engine.md) — the in-session state (zone, coins) surfaced
  on recap frames.
- [Fitness system architecture](./fitness-system-architecture.md) — where capture and recap
  sit in the larger fitness subsystem.

---

## Source map

- Frontend capture: `frontend/src/modules/Fitness/player/`, `frontend/src/hooks/fitness/`
- Render use cases & policy: `__backend/src/3_applications/fitness/usecases/`,
  `__backend/src/3_applications/fitness/`
- Snapshot store & encoder: `__backend/src/1_adapters/persistence/yaml/`,
  `__backend/src/1_adapters/video/`
- API & scheduler wiring: `__backend/src/4_api/v1/routers/fitness.mjs`,
  `__backend/src/0_system/`
- Operational procedures: `__docs/runbooks/fitness-session-timelapse.md`

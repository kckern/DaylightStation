# Piano Tablet Screen Control

Who turns the piano tablet's backlight on and off, and how a manual hold works.

## Writers

| Writer | Where | Does |
|---|---|---|
| Browser screensaver | `__app_modules/learning/piano/browser/PianoKiosk/usePianoScreensaverHooks.js` | Wakes on MIDI/touch, sleeps after `screensaver.timeoutMinutes` idle or during quiet hours. Calls `GET /api/v1/device/:id/screen/{on,off}`. |
| Manual "Turn off screen" | `usePianoScreenOff.js` → `useScreenControl.js` | FKB JS bridge `turnScreenOff()`, then `POST …/screen/suppress-wake` to open an **off hold**. |
| Physical piano button | `DeviceScreenControlService.toggle` / `setOverride` | Toggles the panel; ON opens an **on hold** (`button.onHoldMinutes`). |
| MIDI wake (backend) | `PianoMidiWakeService` | Pokes FKB `screenOn` on a note, unless an off hold is live. Relays the hold deadline to the bridge APK's on-device waker. |
| Power authority | `PianoScreenAuthorityService` | Piano power OFF ⇒ screen OFF. While a hold is live, its reconcile tick (~45s) **enforces the hold's state** on the real panel. |

## Holds (`ScreenOverrideService`)

A hold is `{state:'on'|'off', until}` per device. The configured MIDI-wake tablet records its current screen decision atomically
in household piano state before relaying a manual hold or release. The shared
screen authority restores it before MIDI-wake startup. On the first migration
an unexpired tablet deadline within the 24-hour limit can seed a missing
decision. A saved release or expired hold takes precedence over an old tablet
deadline, including after an offline release.

- `GET  /api/v1/device/:id/screen/override` — read it (the browser polls every 15s).
- `POST /api/v1/device/:id/screen/override {state}` — open one.
- `POST /api/v1/device/:id/screen/suppress-wake {minutes}` — open an off hold (manual screen-off path; default `screensaver.offCooldownMinutes`, 30).
- `DELETE /api/v1/device/:id/screen/override` — release it early. Releasing an off hold also unmutes MIDI wake on the backend and on the APK.

**A touch on the panel releases an off hold.** The browser calls `DELETE` whenever a touch or keypress lands while either its local cooldown or a server off hold is live. Before this (fixed 2026-10-02), a touch cleared only the browser's cooldown. The server hold stayed, and the authority reconcile blacked the panel out every ~45s, mid-play, until the 30 minutes ran out.

## How the browser screensaver orders its own calls

The screensaver is page-internal automation with no visible control, so it uses ordering, queueing and backoff, not a pending cue.

- **Override reads are ordered against writes.** Every override write (the touch-release `DELETE`) and every override `GET` poll takes a local monotonic sequence number when it starts. A poll's answer applies only if no write started after the poll did. A touch release followed by a late poll answer therefore cannot re-arm the hold it just released.
- **On/off is an intent.** While a command is in flight, a newer request is queued (one slot, newest wins) and sent when the first settles. A queued target equal to the confirmed state is skipped. So a wake during an in-flight off is sent after it.
- **The believed state is read, not assumed.** `screenOnRef` is read from `GET /api/v1/device/:id` (`content.screenOn`, the live device status) at three moments only: on mount (the seed), before each wake, and once when the page comes back to `visibilitychange` → visible. It is never re-read on the 15 s poll: that GET makes a live Fully Kiosk call, and the server holds no last-known `screenOn` to return from the override GET. Each read logs `piano.screen-reconcile {source: mount|wake|visible, screenOn, ok}`.
  - **Before a wake.** A wake (`screen/on`) is sent only after the read. A read showing the panel already on skips the wake and corrects the belief to on (`piano.screen-wake-skipped`). A read that fails, answers without a boolean `screenOn`, or has not answered within **1500 ms** (`SCREEN_READ_TIMEOUT_MS`) counts as failed (a timed-out read is aborted, so its GET does not keep running), and the wake goes out anyway: a read never blocks a wake. A Turn off screen press during the read cancels the wake. Sleeps (`screen/off`) are sent without a read. The wake is also dropped if the hook unmounts or is disabled during the read, or if an off hold (the local cooldown or a server `off` hold) appears during it.
  - **Back to visible.** One read, which only corrects the belief. It sends nothing itself; the idle poll and the wake paths then act on the corrected state as usual. The listener is removed on unmount. A wake from dark therefore logs two device reads: the `wake` read, then the `visible` read when the panel lights. That is expected, not a duplicate.
  - **Holds win.** A mount or visible read that shows the panel on while a manual off hold is live (the local cooldown or a server `off` hold) leaves the believed off in place (`piano.screen-reconcile-held`). Reads never clear a hold. A read that started before the latest on/off command never overrides it.
- **On and off failures back off** 1, 2, 4, then 8 s (cap 8); a success resets. Requests inside the backoff are dropped, and the next note after it retries.

## Diagnosing "the screen keeps turning off"

1. `curl -s localhost:3111/api/v1/device/yellow-room-tablet/screen/override`: a live `off` explains forced blackouts.
2. Log store: `piano-screen-authority.reconcile.override` lines whose times match `page.visibility hidden` mean the authority is enforcing a hold.
3. `piano.screen state:off` from `piano-kiosk` is the browser screensaver's normal idle sleep.
4. FKB `deviceInfo`: `isPlugged`, `screenOn`. FKB's own timers (`timeToScreenOffV2`, `screensaverTimeout`) are 0 by design.

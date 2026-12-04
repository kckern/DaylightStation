# Runbook — piano kiosk MIDI (the one-way outage)

**Symptom that brings you here:** keys light up on the kiosk screen, but the piano
makes no sound from voice changes, the on-screen keyboard, or score playback.
MIDI is one-way: IN works, OUT is dead.

Recurred 2026-08-22, 2026-08-23, 2026-08-26. Each time the diagnosis stalled
because **every layer reports success**. Read §2 before trusting any signal.

---

## 0. The only question that matters

> Did the **piano** echo our probe?

The APK sends an inaudible probe note (C#-1, velocity 1) once per heartbeat and
waits for the MDG-400 to echo it. The piano is the only witness downstream of every
component that can lie.

```bash
node tools/cli/piano-midi-e2e.cli.mjs        # reads the loopback verdict; exit 0 = healthy
curl -s http://{tablet}:8770/loopback  # the raw verdict
```

`outVerified: true` → OUT works, right now. `outVerified: false` with
`lastEchoAgoMs: -1` → it has **never** worked this process lifetime.

⚠️ **`ble.in` is cumulative.** Before 2026-08-26 this CLI thresholded that lifetime
counter at zero, so a counter frozen 19 hours earlier still printed
`VERDICT: healthy (both directions)` — during the exact outage it was written to
catch. Any signal that cannot go false while the fault is present is not a health
check. Use the echo.

---

## 1. Triage ladder — stop at the first false

| # | Check | Command | Healthy |
|---|---|---|---|
| 1 | Piano powered + on USB | `curl -s --compressed http://{jamcorder}/api/device-state/get \| grep -o '"usbState".\{0,200\}'` | `MG-300 Grand Piano`, `isOutTaskRunning: true` |
| 2 | JamCorder routing | `curl -s http://{jamcorder}/api/midi-io/settings/get` | `bleToDin: true`, `bleToUsb: true`, `filtering: false` |
| 3 | Tablet↔JamCorder BLE up | `curl -s http://{tablet}:8770/status` | `ble.state: CONNECTED` |
| 4 | **The piano echoes** | `curl -s http://{tablet}:8770/loopback` | `outVerified: true` |
| 5 | Far-end receipt climbs | `node tools/cli/piano-midi-e2e.cli.mjs --send` | `ble.in` **delta** > 0 |

Checks 1–3 were green during every outage so far. They are necessary, never
sufficient.

---

## 2. What each layer can actually prove

| Signal | Proves | Does NOT prove |
|---|---|---|
| `pbctl status` → `CONNECTED` | A GATT link exists | That writes traverse it |
| `midiWrite.open: true` | Android handed us a port object | That the port reaches the air |
| `dumpsys midi` → `mInputPortOpen=[true]` | The framework thinks a writer exists | Anything about delivery |
| Web MIDI `port.state: connected` | The browser's opinion of its own link | Delivery (wrong for hours on 08-22) |
| Bridge `/midi/send` → `200 {"ok":true}` | The APK accepted the bytes | Delivery — it is fire-and-forget |
| `ble.in` **cumulative** | Something arrived once | That anything arrives now |
| `ble.in` **delta** | Bytes crossed the BLE hop | That the piano acted on them |
| **loopback `outVerified`** | **The piano's CPU received it** | That it was audible (volume, local control) |

**Rule:** never derive a link's health from the subsystem that owns it.

---

## 3. The asymmetry is the sharpest clue

IN working while OUT is dead is not noise. All three flows share ONE characteristic
on ONE GATT connection and differ only in ATT mechanism:

| Flow | ATT mechanism | 2026-08-26 |
|---|---|---|
| IN (piano → screen) | Notification — the JamCorder's transmit | **works** |
| Subscribe | Write **Request** — acked, retried, flow-controlled | **works** |
| MIDI OUT | Write **Command** — no ack, no error path | **dead** |

What that rules out with no further testing:

- **Not a stale/wrong handle.** Notifications route by handle against the same cache
  the CCCD write used. A shifted cache breaks IN too.
- **Not a security/bond mismatch.** Subscribing *is* a write. If writes were rejected
  for insufficient authentication there would be no subscription — and there is one.
- **It is Write-Command-specific**, i.e. the tablet's BLE *transmit* path: the one
  mechanism with no acknowledgement and no error path back to the app.

---

## 4. Root cause (2026-08-26) — two GATT clients, one queue

Android exposes **one `BluetoothGatt`** for `midi-relay-01`, shared by the piano-bridge APK
and Chromium's Web MIDI, and it permits **one outstanding GATT operation at a time**.

When the kiosk page re-acquires Web MIDI while the BLE link is rebuilding, its
operation stalls and blocks the queue behind it. Every ATT Write Command — all MIDI
OUT — is silently discarded. Notifications keep flowing because inbound data never
touches that queue. Hence one-way.

**The tell: MTU pinned at 23.** Android requests a larger MTU on every fresh BLE MIDI
connection. A pinned 23 means that request never completed — the queue is stuck.
Check it with `curl -s http://{jamcorder}/api/bluetooth/state/get`.

This is why the failure survived everything: reconnects, a radio bounce, a JamCorder
reboot, a WebView restart, and a **full tablet reboot** — because the kiosk page
re-creates the wedge within seconds of every boot.

### The cure

Quiesce the browser, *then* rebuild the link. Order is the whole trick.

```bash
PW=<fkb password>                      # data/household/auth/fullykiosk.yml
# 1. park the WebView so it holds no Web MIDI
curl -s "http://{tablet}:2323/?cmd=loadUrl&password=$PW&type=json&url=about%3Ablank"
sleep 10
# 2. NOW bounce the link — the same rung that fails while the page is live
curl -s -X POST http://{tablet}:8770/reset
# 3. bring the kiosk back
curl -s "http://{tablet}:2323/?cmd=loadStartUrl&password=$PW&type=json"
# 4. verify
curl -s http://{tablet}:8770/loopback
```

Measured 2026-08-26: step 2 returned `{"fixed":true,"recoveredAt":"L2",
"linkVerdict":"VERIFIED"}` — the identical `/reset` had returned
`"STILL DOWN after radio bounce — likely physical"` three times earlier that day
with the page live. `ble.in` +12, echo at 30ms. OUT survived the kiosk reload.

**Do not trust `/reset`'s "likely physical (JamCorder/USB/piano power)" verdict.**
That string is a guess baked into the endpoint. It is what sent this investigation
downstream into a JamCorder reboot, a speaker teardown, and a tablet reboot — none
of which were the problem.

---

## 4a. Phantom connection: `CONNECTED` with no client (2026-11-18)

**Tell:** `/status` says `ble.state: CONNECTED`, the loopback never echoes, and the
JamCorder's `/api/bluetooth/state/get` shows `"clients": []`. MIDI is dead in **both**
directions. `ble.in` and `ble.out` stay flat while `usb.in` climbs.

On older payloads `CONNECTED` only meant `openBluetoothDevice` returned a device object, so
the bridge could reach it with no link and stop retrying. Later reopens returned in about
10 ms with no GATT connection. What started the 2026-11-18 episode is unknown: it followed
79 minutes with the piano plug off, but the JamCorder is not on that plug.

**Cure: reboot the tablet.** Check `piano-kiosk-idle.sh` first, then send FKB
`rebootDevice`. The link came back about a minute later on 2026-11-18.

**These did not work:** the §4 sequence (including `/reset`, which still answered
`fixed:true`), `/forget` + `/connect`, and a JamCorder reboot. The likely mechanism is a stale
device held by Android's MIDI service, which is not proven.

**Automatic repair.** `PianoBridgeSupervisorService` reboots the tablet when all of these hold:
the piano has been on for 5 minutes, the echo is failing, the JamCorder reports no client for
3 minutes, no speaker repair is running, and nobody is at the kiosk. "Nobody" means no game on
screen, no kiosk event outside a known background list in 5 minutes, and, with the screen on,
proof the page is still logging. It allows one reboot an hour and three a day, and stops after
three reboots with no echo between them. If it cannot act it sends one "lost its connection"
push per reason. Unknown evidence never causes a reboot.

Config lives under `bridge_supervisor.link_repair` (`enabled`, `hold_ms`,
`min_reboot_gap_ms`, `max_reboots_per_day`, `reboot_grace_ms`, `power_on_settle_ms`). The JamCorder address comes
from `bridge_supervisor.jamcorder_url` or `effects.jamcorder.web`. That address is DHCP, so a
stale value disables the repair rather than triggering it.

```bash
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=_msg:~"piano-bridge.supervisor.link-" AND _time:7d' -d 'limit=50'
```

Events: `link-missing`, `link-reboot`, `link-reboot-failed`, `link-reboot-unconfirmed`,
`link-reboot-blocked` (`reason`: `busy`, `unknown`, `gap`, `cap`, `reboot-failed`),
`link-repaired`.

**The bridge now tells the truth.** From payload `p37a-gatt-link`, `ble.state` reaches
`CONNECTED` only when Android reports a GATT connection, and `/status` adds
`ble.gattConnected`. An open with no link after 30 s, or a link missing for two 5 s checks,
goes to `FAILED` and retries, backing off to one attempt a minute.

`ZOMBIE` with `data.speaker:false` is normally just the piano being off. Do not count those
hours as an outage. `/scan` returned 0 devices even with MIDI healthy, so do not use it as
evidence.

---

## 5. Reading the history

### Short hardware smoke test

With a recorder running, use the repository CLI to verify a drum marker, one
melodic Program Change, and three notes. It is dry-run by default; `--send` is
required for live output:

```bash
node tools/cli/piano-midi-smoke.cli.mjs              # inspect the exact sequence
PB_HOST={tablet}:8770 node tools/cli/piano-midi-smoke.cli.mjs --send
# very short (~2–3 s) pilot:
PB_HOST={tablet}:8770 node tools/cli/piano-midi-smoke.cli.mjs --mini --send
```

The marker uses GM channel 10 (kick/snare/closed-hat/snare/kick), while the
melodic test uses channel 1, Program Change 0 (Acoustic Grand), and C4/E4/G4.
The tool finishes with All Notes Off on both channels.

Voice selection always sends Bank Select MSB and LSB before Program Change,
including explicit zeroes for the 128 GM voices. Bank Select is sticky MIDI
channel state: omitting bank 0 after selecting an Asian-folk/variation voice can
make the next low-numbered GM Program Change select an unrelated variation. The
hardware sweep likewise reasserts bank 0 for every sampled program so its results
cannot inherit state from an earlier session.

Every Program Change goes out this way, not just the Sound sheet's. The Producer's
onboard-GM tier and the GM probe both target channel 0 — the same channel the
Sound sheet selects on — so a bare Program Change from either would have been
served out of whatever bank was last picked there.

### Reverb / chorus: the effect is chosen by the SLOT PATH

The kiosk drives effect type with GM2 Global Parameter Control:

```
F0 7F 7F 04 05 <sl=01> <pl=01> <vl=01> <slot path 01 ss> <param 00> <type> F7
      reverb: … 01 01 01 | 01 01 | 00 | tt        chorus: … | 01 02 | 00 | tt
```

`ss` picks the block (01 reverb, 02 chorus); the byte after the slot path is the
parameter id, and Type is 00 for **both**. From the 2026-06-30 audit until
2026-09-06 the chorus message was built with the reverb slot path and 02 in the
PARAMETER byte, so every chorus write landed on the reverb block.

That produced a symptom that pointed at the wrong control entirely: **the reverb
type row looked completely dead while the chorus type row appeared to work.** A
tap on either row replanned the whole preset (voice + reverb + chorus), so a
correct reverb-type message was always followed ~4 ms later by the mis-addressed
chorus message overwriting it — while changing the *chorus* type was what actually
moved the reverb algorithm. Paired `piano.device.effect` events 4 ms apart in the
log store are the fingerprint:

```bash
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="piano.device.effect" AND _time:1h' -d 'limit=20'
```

An effect tap now sends that one effect only.

### …but this piano ignores effect type entirely

Fixing the addressing did not make the type pickers work, because **the MDG-400
has one fixed reverb algorithm and one fixed chorus algorithm.** Only the send
level (CC91 / CC93) is addressable, and it does work.

Established by a controlled A/B on the instrument, 2026-09-06: send level pinned
at CC91=127, voice reset to Acoustic Grand, staccato notes so the tail was
exposed, Small Room vs Plate alternated A/B/A/B through three transports —

1. GM2 Global Parameter Control, as the app shipped it
2. the same, after **GM2 System On** (`F0 7E 7F 09 03 F7`)
3. the **Roland GS** reverb macro at `40 01 30`, after a GS Reset

All twelve notes decayed identically. The device profile now carries
`typeAddressable: false`, which hides both type rows and stops the type message.

**The claim that "sysex works; cc is ignored by this unit" is wrong about type,
and it came from a confounded experiment.** Every candidate in
`effectProbe/candidates.js` compares a dry arm at level 0 against a wet arm
carrying a type message *and* level 127:

```js
dry: [GM2_SYSTEM_ON, PIANO,                   cc(91, 0)  ],
wet: [GM2_SYSTEM_ON, PIANO, gm2ReverbType(4), cc(91, 127)],
```

That measures the level CC and can say nothing about type. **Any future effect
probe must hold level constant and vary only the algorithm** — a tail/decay
metric cannot otherwise tell a type change from a level change.

GM2 numbering, kept for a device that does honour type: reverb 0 Small Room,
1 Medium Room, 2 Large Room, 3 Medium Hall, 4 Large Hall, 8 Plate (5–7 do not
exist); chorus 0–3 Chorus 1–4, 4 FB Chorus, 5 Flanger.

The APK heartbeat already carries the verdict, once a minute.

```bash
# When did OUT last work?
curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=context.app:piano-bridge AND "data.linkVerdict":VERIFIED AND _time:7d | sort by (_time desc) | limit 1'

# Chronic or new?
curl -s https://logs.{env.domain}/select/logsql/query \
  -d 'query=context.app:piano-bridge AND _time:7d | stats by ("data.linkVerdict") count() as n'
```

Fields: `data.linkVerdict` (`VERIFIED`/`ZOMBIE`/`DOWN`), `data.outVerified`,
`data.loopMisses`, `data.loopRttMs`, `data.bleUptimeS`, `data.bleReconnects`.

**`ZOMBIE` = BLE says CONNECTED and the piano never echoed.** That is the outage,
named, in every heartbeat. Nothing alerts on it.

### Two LogsQL traps that cost real time

- **`-d 'limit=N'` truncates BEFORE the `| sort by (_time)` pipe** — you get an
  arbitrary N rows and then sort them, not the newest N. Put the limit inside the
  pipe: `| sort by (_time desc) | limit 120`.
- Quote dotted field names in `by (...)`: `by ("data.linkVerdict")`.

---

## 6. Confirmed history

| Date | Root cause | Cured by |
|---|---|---|
| 2026-08-22 | Web MIDI output handle went zombie; watchdog guarded on conditions that were false | `resetLink()` auto-escalation |
| 2026-08-23 | Same, one layer down — sends moved to the APK bridge path | `forceResetLink` (L2 radio bounce) |
| 2026-08-26 | **Chromium's Web MIDI wedging the shared Android GATT queue** | quiesce browser → L2 → reload (§4) |
| 2026-11-18 | **Phantom `CONNECTED` with no JamCorder client** (§4a), trigger unknown | Tablet reboot |

**2026-08-26 timeline.** Last `VERIFIED` beat `2026-08-25T17:49:28Z` (RTT 38ms);
`ZOMBIE` from `17:51:30` **on the same unbroken GATT connection** (`bleUptimeS` kept
climbing, `bleReconnects` unchanged) — the link never dropped, writes just stopped
landing. 1,148 probes / 0 echoes over 19h.

**Ruled out by test, in order** — every one of these returned `ble.in` delta 0:
`/connect` ×104 · `/reset` with the page live · JamCorder reboot · FKB `restartApp` ·
**full tablet reboot** · removing `speakerMac` to stop a 3,781-reconnect A2DP loop.
Ruled out by logic: stale GATT handle cache, and bond/security permission (§3).

The A2DP theory was the strongest fit and still died: BR/EDR paging starving BLE TX
would explain a Write-Command-only failure exactly, but stopping the loop
(`reconnects: 0`) changed nothing.

---

## 7. Fixed in code (2026-08-26)

1. **The browser no longer touches Web MIDI when the bridge owns OUT.**
   `useWebMidiBLE` skips `requestMIDIAccess()` entirely in bridge mode and
   *relinquishes* any ports grabbed during the boot race (`bridgeOwnsOut` /
   `relinquishWebMidi`). This removes the second GATT client — the root cause, not
   another recovery rung — and makes §4's manual quiesce unnecessary.
   Covered by `useWebMidiBLE.bridgeOwnsOut.test.js`.
2. **The escalation ladder re-arms on continued failure.** `episodeEscalated` was a
   one-shot boolean cleared only by an echo, so with no echo the strong rung fired
   once per process lifetime and degraded permanently to `connectNow()` every 10 min
   — 104 useless kicks over 19 hours. Now exponential backoff (0, 30m, 1h, 2h, 4h
   cap) that never abandons the rung. `Loopback.escalationBackoffMs()`.
   **Requires an APK payload build + `pbctl payload` deploy — NOT yet deployed.**
3. **`bridgeOutUp()` reads the body it already fetched.** `outVerified` is surfaced
   as `bridgeOutVerified()` and logged (`bridge-out.unverified`). It deliberately
   does **not** gate routing: falling back to Web MIDI on an unverified link would
   re-create the second GATT client at the worst possible moment.
4. **The e2e CLI uses the loopback echo**, not a lifetime counter thresholded at zero.

## 7a. The bridge process itself dies (2026-09-30)

**Symptom:** the kiosk banner says "Piano connection lost. Piano did not reconnect in
time." `:8770` refuses connections while FKB on `:2323` answers. The JamCorder's
`/api/bluetooth/state/get` shows `"clients": []`.

This is not the one-way outage. Nothing holds the BLE link, because the APK process
is gone.

**What happened.** The bridge last started 2026-09-27 05:00 local and stopped that
evening. The last heartbeat was 2026-09-28T00:09Z, and it showed a healthy link. The
crash log holds no `CRASH` entry, so no Java exception killed it. It stayed dead for
two days. When the tablet rebooted on 2026-09-30, it still did not come back. A
process Android merely killed comes back through `START_STICKY` and the boot
receiver. Staying down through a reboot means the app was **force-stopped**, which
cancels its alarms and blocks its broadcasts until something launches it explicitly.
The battery-optimization allowlist held FKB but not the bridge, and Samsung's
sleeping-apps feature force-stops apps outside it. That is the likely killer. The
sandbox cannot read app-ops or the Samsung sleeping list, so it is not proven.

Meanwhile the backend's MIDI-wake WebSocket logged 7,950
`piano-midi-wake.ws.reconnect` warnings, and nothing read them.

**Recover by hand** (clears the stopped state; the kiosk reconnects by itself):

```bash
FKB_PW=<from data/household/auth/fullykiosk-piano.yml> node tools/cli/fkb.cli.mjs launch net.kckern.pianobridge
curl -s http://{tablet}:8770/status      # ble.state CONNECTED, outVerified true
```

**What now restarts it without a person:**

| Layer | Where | Covers |
|---|---|---|
| Bridge supervisor | DS backend, prod container only (`PianoBridgeSupervisorService`, config `piano.bridge_supervisor`) | Everything, force-stop included. Relaunches through FKB `startApplication` after two failed 30 s checks (backoff 1, 2, 5, 10, 30 min). Pushes if still down after 5 min, and pushes "back" when it recovers. With `piano.bridge_provider: daylight-android` it watches the DaylightStation Android app instead and relaunches through that app's lifeline (`__docs/reference/integrations/adb.md`, "The piano bridge on the Android kiosk app"). |
| FKB `appToRunOnStart` | FKB setting, set 2026-09-30 | Reboots, even with the backend down. FKB launches the bridge in the background when FKB starts. |
| Keep-alive alarm (shell v31) | `ShellKeepAlive` | Kills and crash loops, every 5 min. Not force-stop. |
| Crash restart alarm (shell v31) | `PianoBridgeService` crash handler | An uncaught exception, 3 s later. |
| A11y bind (shell v31) | `PianoTouchService` | The system rebinding the accessibility service. |
| Battery exemption (shell v31) | `MainActivity` requests it; `/status` → `batteryOptExempt` | Stops Samsung's sleeping apps from force-stopping it. |

**Reading the supervisor:**

```bash
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=_msg:"piano-bridge.supervisor" AND _time:24h | stats by (_msg) count() as n'
```

Events: `started`, `healthy` (every 10 min), `check-failed`, `down` (error),
`relaunch`, `recovered`, `one-way-suspected`, `one-way` (error), `alert-sent`,
`alert-unsent` (error: no `notify_service`), `not-started` (error: bad config). A
gap in `healthy` means the supervisor itself is not running.

---

## 7b. Speaker self-healing (2026-10-23)

**Symptom:** the piano plays, the screen works, but videos, karaoke and the synth are
silent. The kiosk's audio goes out the piano's Bluetooth A2DP sink ("J2-USB
Bluetooth" is the name the piano's **built-in** Bluetooth speaker module advertises;
there is no separate dongle), and the audio guard mutes the tablet's own
speaker by design. A dropped sink means silence. `bridge.heartbeat data.speaker:false`
while `data.linkVerdict:VERIFIED` is the signature.

**Why the bridge's own retry can't fix it.** In logcat the stack pages the piano's module, then
`bt_sdp: SDP - Rcvd conn cnf with error: 0x4` → `A2DP service discovery failed`: the
module refuses the L2CAP channel. `A2dpConnector`'s 20 s `connect()` returns `true` every
time and never lands (29 attempts on 2026-10-23). A tablet Bluetooth off/on revived it
once; a piano power-on always does.

**The ladder** (DS backend, `PianoBridgeSupervisorService` + `PianoSpeakerRecoveryPolicy`).
It opens when the speaker is down with the piano on for two 30 s checks, and runs
silently whether or not anyone is at the piano:

| Rung | Action | Checked after |
|---|---|---|
| 1 | A2DP disconnect → connect (`POST :8770/speaker/reconnect`) | 15 s |
| 2 | tablet Bluetooth off → 5 s → on (`POST :8770/speaker/bt-cycle`) | 75 s |
| 3 | the same with 15 s off | 90 s |
| 4 | piano plug off 10 s → on (HA `switch.turn_off/turn_on`) | 60 s |
| 5 | piano plug off 30 s → on | 90 s |

The piano powers itself on when its plug comes back (14.9 W three seconds after
`turn_on`), so a plug cycle is a full unattended reboot of the piano and its Bluetooth module — the only way to reset it. The BT
windows are long because the one BT-cycle recovery on record took 55 s from Bluetooth-on
to A2DP up; a shorter window judges a working cycle failed and the next rung tears it
down. Before each plug rung the supervisor pins the tablet screen to its current state
(`ScreenOverrideService`, for off-time + check window). That stops the power-sync
authority from blanking the screen at 15 s of "piano off" or pulsing it at the power
edge. A person's own screen override is never replaced. Limits:

- At most 2 plug cycles per rolling hour.
- No plug cycle while piano power reads `unknown`.
- The counter only resets after 10 healthy minutes, so a flapping speaker keeps climbing.
  Switching the piano off resets it too, since that reboots the module: the next power-on
  starts at rung 1, never at a plug cycle.
- If all five fail: one push ("Piano speaker won't reconnect"; the text says so when the
  plug rungs were skipped, and why). The kiosk banner reads "Speaker needs help — a
  grown-up has been told" only once HA actually accepted that push. Until then it reads
  "— please tell a grown-up", and the push is retried every 30 s. The ladder retries from
  rung 1 an hour later.
- If the plug can't be turned back on: an immediate "Piano is unpowered" push.

**Config** (`household/piano/config.yml`, top level):

```yaml
speaker_recovery:
  enabled: true
  plug_entity: switch.<piano plug>
  max_plug_cycles_per_hour: 2
  healthy_reset_ms: 600000
  give_up_backoff_ms: 3600000
```

**Reading it:**

```bash
curl -s {env.log_store_url}/select/logsql/query -d 'query="piano.speaker" AND _time:24h'   # dropped / attempt / recovered {rung} / gave-up
curl -s {env.log_store_url}/select/logsql/query -d 'query="bridge.a2dp" OR "bridge.bt-cycle" AND _time:24h'
curl -s http://{env.piano_tablet}:8770/speaker   # speaker.connected, reconnects, guard.clampsPerMin
```

`piano.speaker.recovered {rung}` says which rung worked.

**Prevention (payload p33):**
- **A2DP only.** The module also offers the Headset (HFP) profile and Android connected it.
  A microphone open (voice feedback) reshuffles call audio onto an HFP link, and the
  speaker dropped seconds after three recordings on 2026-10-23. `HeadsetGuard` turns the
  speaker's HFP priority off and drops any HFP link. If Android refuses the priority write
  three times, it falls back to dropping HFP whenever it reappears, at most 10 times an hour
  (`bridge.a2dp.hfp-capped` when the cap is hit). The headset handle is re-requested every
  sweep, because the ladder's own Bluetooth cycle kills it. `GET :8770/speaker` shows the
  last observation: `hfpConnected` (want `false`), `hfpPriorityOff` (`null` = unreadable),
  `hfpPriorityRefused`, `hfpDisconnects`, `hfpCapped`, `hfpProxyReady`. The log store gets
  `bridge.a2dp.hfp-disabled` only when something actually changed.
- **The Bluetooth panel's Connect leaves a working link alone.** It used to rebuild every
  connector, A2DP and BLE-MIDI both, even for the device already connected (the 18:04
  drop). `ConnectPlan` now makes the same device a no-op, or a nudge if it is down. Only a
  different device reloads.

**Readiness and the weekly summary (backend):**
- Every 24 h, and hourly while anything is broken, the supervisor checks that the bridge
  has the repair endpoints, that the HA plug is answering, and that a push target exists.
  One sighting is only `not-ready-suspected`, because HA restarting reads as an unavailable
  plug. A second sighting 10 minutes later is `piano.speaker.not-ready` (warn) and a push
  ("self-repair is broken: …"). The once-a-day budget is checked against `alert-sent` in the
  log store, so a redeploy does not re-alert. A quiet "working again" card follows the fix.
  With no push target configured, the problem is logged once a day at warn instead.
- Sunday from 18:00 household time, it reads the week back from the log store
  (`context.module:piano-bridge-supervisor`) and pushes drops and what fixed them, only if
  there were any. `piano.speaker.weekly-summary` is logged either way; finding it in the
  store is also what stops a Sunday redeploy from sending it twice.
- Re-pairing by hand: the module is discoverable only for a few seconds after the piano
  boots. Switch the piano on, then pair from the kiosk's Bluetooth panel straight away.

**Measured on a live wedge (2026-10-23, piano idle, 484 failed reconnects):**
- An A2DP disconnect→connect (rung 1's action) changed nothing in 30 s.
- A tablet Bluetooth off/on (rung 2's action) changed nothing in 45 s. The Bluetooth
  process restarted (new PID) and the fresh stack still got `SDP conn cnf error 0x4`, so
  the wedge lives in the piano's module.
- A plug cycle (10 s off) brought the piano back to 17 W at +5 s and the speaker connected
  at +10 s. BLE-MIDI never dropped, because the JamCorder has its own power.

Expect most real recoveries to report rung 4.

---

## 7c. Lesson video stalls — is it the tablet's Wi-Fi? (2026-10-28)

**Symptom:** a lesson video buffers over and over while the server, Plex and the LAN
look healthy. On 2026-10-28, delivery to the tablet fell to 0.01–1.2 Mbps against a
2.4 Mbps file for seven minutes. The tablet's link could not be checked because
nothing recorded it.

Since payload p34 the bridge samples the link every 10 s (bridge README, "Wi-Fi link
telemetry"). Line up the stall window against it:

```bash
curl -s {env.log_store_url}/select/logsql/query -d 'query=context.app:piano-bridge
  AND _msg:="bridge.wifi" AND _time:1h | sort by (_time desc) | limit 400'
curl -s {env.log_store_url}/select/logsql/query -d 'query=context.app:piano-bridge
  AND _msg:="bridge.wifi.roam" AND _time:24h'
```

How to read it:

- **`data.rssi` and `data.linkSpeedMbps` stay healthy while `data.rxKbps` falls below
  the video's bitrate:** the radio link is fine, so look upstream or at airtime
  contention on the channel.
- **`data.degraded:true` (level `warn`) during the stall:** a weak signal
  (`rssi <= -75`) or a low PHY rate (`< 20` Mbps) on the tablet's side.
- **A `bridge.wifi.roam` row, or a change of `data.band`, inside the window:** a roam.
  A move from 5 GHz to 2.4 GHz also puts the video on the band that Bluetooth A2DP
  (the piano speaker) shares.
- **No `bridge.wifi` rows for the window:** check whether rows with a matching
  `_time` arrived later. Samples taken while offline are queued and sent with their
  original timestamps, so a late batch of `data.connected:false` rows means the
  tablet really lost its association.

Two blind spots:

- **Where `data.bssid` comes from.** Android 10 redacts the BSSID unless Location
  *services* are on; holding the permission is not enough. Location services stay off
  on purpose, because their scans load the link being diagnosed. Since p35 the bridge
  falls back to Fully Kiosk's `deviceInfo` BSSID, and `data.bssidSource` says which
  source was used (`wifimanager` or `fkb`). The FKB value is refreshed at most every
  30 s, so a roam can show up to about 30 s late. If `data.bssid` is null (FKB is
  unreachable or refusing the password as well), roams cannot be seen and a missing
  `bridge.wifi.roam` row proves nothing. `data.band` and `data.freqMhz` still change
  on a roam between bands.
- **Do not lean on `navigator.connection` in the WebView.** Its `downlink`/`rtt` are
  coarse and capped, so they cannot show a collapse like this one. Use `rxKbps` here.

On a stall the kiosk Player can also call `GET http://localhost:8770/wifi?fresh=1`
(CORS-open) and log the current sample together with the last 60. From a shell, run
`pbctl wifi`.

---

## 7d. A played note wakes the screen through a manual off hold (both bridges)

A grown-up turning the tablet's screen off for a while (`DeviceScreenControlService`,
"screen off for N minutes") holds it two ways: the backend's screen override, which
the screen authority enforces on each reconcile tick, and a deadline relayed to the
device's own note wake, so a key press in the meantime does not light the panel.

| Bridge (`piano.bridge_provider`) | The device's note wake | How the deadline gets there |
|---|---|---|
| `piano-bridge` (default) | the APK's `ScreenWaker`, `fkbWakeSuppressUntilEpochMs` (epoch ms) | GET `/config`, merge the key, POST the whole set back (a lone POST would erase `targetMac`) |
| `daylight-android` | the app's `screen-power` note wake, `power.wakeSuppressUntilSec` (epoch seconds) | `POST /settings` for that one key on the control port, with the token header |

Waking the panel on purpose clears the hold: the old APK gets the current time, the
app gets `0`. A hold lasts at most 24 hours. On the app, a hold left behind by a
backend restart or a failed relay is re-synced by the bridge supervisor on its next
reachable check (`piano-wake-hold.resynced`). Check it on the app with `dd settings get power.wakeSuppressUntilSec`
and in the log store with `piano-midi-wake.suppress-relayed` /
`suppress-relay-failed`.

## 8. Still open

- ~~**Nothing alerts.**~~ Closed 2026-09-30 by the backend bridge supervisor (§7a). It
  pushes when the piano is on and the echo has been missing for 10 minutes.
- **Chromium leaks MIDI device connections.** Observed 9 listeners / 6 device
  connections to a one-device list, same device listed twice; an FKB `restartApp`
  does not free them (same PID). Fix 7.1 avoids creating them on the kiosk, but the
  leak itself remains for any page that does use Web MIDI.
- **Heartbeats ship lossily** — `data.beatFailures.logStore: 271`,
  `IOException: unexpected end of stream`. Gaps are the shipper, not the device.
- **The A2DP speaker reconnect loop** (3,781 reconnects, attempt every ~3s) is real
  and unexplained. Not this bug, but worth its own look.
- **Bridge config corruption** — literal `{"tapX": "200"}` keys from the old
  config-clobber bug; `tapX/tapY/tapLen/tapDurationMs` now read `3/6/34/20` where the
  corrupt keys held `200/420/400/250`. Corrupt keys dropped 2026-08-26; the values
  were left alone.

---

## 9. Reference

- Tablet (kiosk): `<tablet-ip>` — bridge API `:8770`, FKB REST `:2323`
- JamCorder (`midi-relay-01`): web `<jamcorder-ip>` (**DHCP — it drifts**), BLE `aa:bb:cc:00:10:01`
- Piano: Roland MDG-400 / `MG-300 Grand Piano` on JamCorder USB
- Path IN:  piano →USB→ JamCorder →BLE→ APK →WebSocket→ browser
- Path OUT: browser →HTTP→ APK →BLE→ JamCorder →USB/DIN→ piano
- FKB sets `mdmDisableADB: true`, so ADB is refused until flipped via `setBooleanSetting`
- Prior investigation: `ops:docs/_wip/bugs/2026-08-22-piano-midi-one-way-outage.md`


## Read page health separately from recovery history

`GET /kiosk` keeps its legacy `verdict`, FPS aliases, counters, `lastAction`,
`lastOutcome` and `lastDecision` fields. Read the additive independent observations
alongside them: `liveness` is `alive`, `dead` or `unknown`; `responsiveness` is
`healthy`, `degraded`, `screen-off` or `unknown`. A fresh visible 3–6 FPS beat is
alive and degraded. Native recovery still requires sustained low FPS; the defaults
remain 12 FPS, 5 seconds sustained and 12 seconds of beat silence. Startup grace,
disabled recovery or an old successful action do not make current low FPS healthy.
A hidden page with fresh beats is screen-off; beat silence is dead even if its last
FPS sample was high. Without a beat or fresh presentation measurement, health is
unknown. `screenOn` is nullable cached FKB readback, expiring after the beat timeout;
unknown readback is reported explicitly without changing the existing ladder gate.

The same additive allowlist reaches `/status.watchdog` and the outbound heartbeat:
`liveness`, `responsiveness`, `decisionId`, `decisionAt`, `screenOn`, `quiet`,
`activeGame` and `recoveryStage`. `decisionAt` is UTC with a `Z` suffix. A new ID and
time identify an actual changed policy choice or recovery step; reading status or
repeating an unchanged evaluation does not refresh them. Legacy outcome/action
text is historical, including when it remains beside a newer decision. Native
edge events include measured FPS, visibility, beat age, thresholds and recovery
gates, device identity and candidate payload identity; they do not log per frame.

To diagnose a report of low FPS with a healthy legacy label, compare the installed
build/payload identity and effective `/kiosk` thresholds against the raw
`/kiosk/beat` FPS/visibility and both serialized health fields. Source regressions
exercise that boundary but cannot establish an unavailable installed build or
configuration's historical cause. Physical recovery and containment require
device acceptance independently of these diagnostics. Automatic recovery remains
blocked by unknown/stopped native safety or maintenance, protects active games
from disruptive rungs, and preserves parent Stop. Browser self restart remains
disabled (`SELF_HEAL_RESTART=false`).

## Repeated video controls and responsiveness

The video player admits skips through the existing 700 ms burst governor (at
most 60 seconds forward per burst), then sends them through one seek in flight
plus one latest target. Restart and scrub requests share that queue. A matching
`seeked` event releases the latest target; after five seconds without completion,
the queue discards pending work. Relative controls also check that deadline
before reading the queued target, so a delayed timer cannot retain an expired
cursor. Leaving the player or changing its content or
media element clears the queue. Backward seeking and sequential lesson limits
continue to apply. The queue does not grant watched credit.

A bounded queue reduces repeated browser work. It does not establish the cause
of a historical sustained slowdown. Diagnose presentation separately from native
liveness and preserve the existing bridge/ownership release gates.

Run the isolated fixture profile from the repository root (requires the existing
Playwright/Chromium tooling and `ffmpeg` on PATH):

```bash
BASE_URL=http://127.0.0.1:1 npx playwright test \
  --config tests/_infrastructure/config/playwright.config.mjs \
  tests/live/flow/piano/incident-responsiveness.runtime.test.mjs --workers=1
```

The explicit `BASE_URL` suppresses the shared test configuration's household
server startup. The test starts its own ephemeral loopback fixture server,
bundles the real piano video component/controller with mocked context and player
boundaries, and generates a 120-second 320×180, 30 fps VP8 WebM using ffmpeg's
`testsrc2` source. Its mock player seeks an actual video element. Play-log replies
carry no credit; every other request is rejected, including cross-origin traffic.
It never opens household media or writes learner history.

The attached `piano-fixture-profile.json` records three local sequences: frame
interval percentiles, long tasks, React commits, seek dispatches, media
mount/disposal counts, named media handler cleanup, and MIDI subscriptions. CSS
is omitted, so the fixture makes no layout or full-kiosk rendering claim. To
compare a committed revision, set `PIANO_PROFILE_ONLY=1` and
`PIANO_PROFILE_BASELINE_REF=<commit>`; the harness reads that revision of
`PianoVideoPlayer.jsx` without changing the checkout.

Desktop fixture success does not satisfy device acceptance. After deployment is
authorized, capture 20 complete sequences and a 30-minute on-device MIDI/video
soak with frame distributions, handler/media-instance counts, native CPU and
thermal evidence, browser/build identity and native responsiveness/liveness
edges. If sustained slowdown still reproduces, keep the repair unaccepted and
prepare a measured WebView/runtime or hardware remediation candidate.

## Requested display recovery and physical acceptance (2026-11-16 candidate)

A slow alive page asks after 60 seconds of visible degradation; “Not now” defers
for one hour. Failed or unavailable restart remains visible with retry. The existing
Fully reboot request is held when current native Stop/maintenance authority is
unavailable. `SELF_HEAL_RESTART=false` remains unchanged. A requested restart is
not a verified recovery. The source candidate uses a read-only local `/kiosk` check
before requesting, then one read on remount and explicit “Check recovery” taps.

Read `deviceId`, `payload`, `bootCount`, `bootIdentitySource`, `lastBeatAgoMs`,
`beatCount`, `lastVisibility`, `liveness`, `responsiveness` and
`nativeRecoveryAllowed` together. OS boot evidence must be known both before and
after, with a larger `settings.global.boot_count` on the same device and a fresh
visible healthy page beat. Unknown/old/wrong-device evidence stays unverified;
process uptime, an accepted command, and historical outcome text do not prove it.
The prompt’s observation is narrower than device certification: no readback can
prove the physical controls worked or the learner’s unsaved work survived.

Before release, record actual model, Android/WebView versions, installed shell and
payload identity/digest, signing lineage, owner/lock-task readback and rollback
artifact in the private incident record. No device was contacted for this change.
Native authority remains UNKNOWN and the full APK still requires trusted sfizz
vendor input. Those are blocked acceptance items, not passing tests.

After candidate review and explicitly authorized provisioning/deployment:

1. Verify learner/workout evidence, recording/game saves and durable parent Stop
   revision before and after every reboot and rollback. Stop must dominate a game,
   pending reboot and maintenance; a lost Stop ledger fails acceptance.
2. Physically try keyboard shortcuts, Home, recents, notification shade and edge
   swipes, then pairing and bounded maintenance entry/expiry. A foreground recall
   alone fails containment acceptance. Record each actual outcome.
3. Reproduce low FPS on an aged page without a reload, defer for the snooze window,
   request restart and capture before/after OS boot counts plus fresh page beats.
   Check actual touch response and MIDI/game behavior. Log rejected/unavailable
   command and readback paths separately from successful repair.
4. Apply parent Stop during the game and during requested restart. After reboot,
   confirm stopped content does not launch and the durable Stop revision remains.
5. If only physical reboot measurably recovers the display, state that result and
   leave hardware/WebView remediation open. Unit tests or command acknowledgement
   cannot close the reproduced user-visible incident.

Rollback must preserve durable Stop and learner/workout evidence. The p38 payload
remains an undeployed candidate under the shell32 loader gate; regenerated digest
and earlier rollback artifacts belong in the private rollout record.

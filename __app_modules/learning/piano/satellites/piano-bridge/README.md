# Piano Bridge (APK)


## Managed containment candidate (shell 32 / p38)

This candidate is **not deployable or physically accepted**. Version 32 increments
tracked source 31; the installed version and signing lineage have not been read.
A full APK is required for `PianoAdminReceiver`; a payload swap cannot add it.
`p38-managed-candidate` refuses shells older than 32. The shell rejects legacy or
unknown payload identities before `start`, including persisted current/rollback
candidates. Boot selects a compatible previous or distinct baked p38 asset without
rewriting current/previous pointers or deleting old data. A crash-looping current
is excluded for the entire boot even if the previous payload is incompatible. Explicit updates still
require SHA-256 verification. The exact p38 identity is a compatibility declaration,
**not authenticity of arbitrary bytes**; extending the reviewed allowlist for a
future payload requires another shell build. An incompatible explicit rollback
preserves the running candidate and both pointers. The local full build also
requires the provenance-matched vendored `app/src/main/cpp/third_party/sfizz` tree;
do not substitute a silent DSP build when it is absent.

`GET /kiosk/policy` reports actual resolved HOME, device-owner status, lock-task
mode (LOCKED, never screen pinning), exact Fully-only package allowance, and
`LOCK_TASK_FEATURE_NONE`. Android 10's public API has no getter for persistent
preferred HOME or status-bar restriction: these fields are `null`, with
`readback-unavailable`, and `enforced` remains false even after successful setters.
An absent owner reports `containment-unavailable`. A future narrow, trusted
privileged evidence adapter must supply fresh platform readback for the missing
properties; saved desired settings, setter return values and HTTP 200 are not evidence.
A committed maintenance deadline records the requested interval, not a successful
release. Authority is rechecked after persistence and platform readback, and
immediately before each Android release setter, including between clearing the
lock-task packages and enabling the status bar. Revocation withholds remaining
effects and reports refusal; it does not erase the persisted request or claim
physical release. Native UNKNOWN and Stop still deny permission.
No SystemUI hiding or broad Settings allowlist is added. Existing IME selection
and the specifically delegated Bluetooth pairing dialog remain available.

`ShellServices.nativeSafety()` is a read-only integration seam. Its default is
UNKNOWN; the candidate shell deliberately does not implement a second persistent
Stop ledger. Unknown, stopped, invalid-revision or expired snapshots do not grant
recall, wake, synth start, WebSocket play, policy application, administrative
mutation, payload recreation, or recovery. Recovery rechecks before each rung and
after sleeps; delayed accessibility/wake actions recheck current authority. Active
games and maintenance cannot grant permission over native Stop. The existing
household `NativeLeaseAuthority` and `_extensions/supervision-guard` need a reviewed
integration before this candidate can run. The standalone guard is an alternative
DPC owner: it and Piano Bridge cannot both be device owner. A device-local admin
token is **not** household run authority.

### Control API migration

The app-private `files/admin.token` is generated atomically in the installed shell.
Retrieve it only through an approved local administrative channel; never place it
in browser JavaScript, a URL, public status, logs, or shared configuration. HTTP
clients must send `X-Admin-Token` on administrative requests. Missing/wrong tokens
return 403; unavailable/stopped native authority returns 409 for mutations. No token
retrieval HTTP endpoint is provided. Legacy `pbctl` and backend clients require a
separate reviewed credential-storage/header migration before rollout.

| Surface | Candidate contract |
| --- | --- |
| Read-only GET `/`, `/help`, `/status`, `/diagnostics`, `/kiosk`, `/kiosk/foreground`, `/kiosk/policy`, `/kiosk/settings`, `/midi/tap`, `/wifi`, `/beat`, `/speaker`, `/bluetooth`, `/payload` | No admin credential; status only |
| POST `/beat`, `/kiosk/beat`; OPTIONS | Telemetry/preflight only; cannot grant native authority |
| GET `/config`, `/log`, `/crashlog`, `/cpu`, `/ps`, `/info`, `/a11y/screen` | Admin token required; available while stopped |
| All other payload HTTP routes/methods, including legacy GET `/exec`, `/connect`, `/forget`, `/scan`, `/panic`, `/setsetting`, `/update`, `/midi/send`, `/props`, `/logcat`, Bluetooth actions and all config/payload mutations | Admin token and current native run authority required |
| Shell lifeline POST `/payload`, `/payload/rollback`, `/restart` | Same token and current native run authority required |
| WebSocket synth/MIDI | Existing browser protocol; all active operations require native authority, while stop/panic/note-off/status remain available. This is not authenticated per-user MIDI authorization |

With both owner and native authority provisioned, authenticated
`POST /kiosk/policy` applies Fully persistent HOME, a Fully-only lock-task list,
no lock-task features, and status-bar disable. It returns measured state, not a
success claim. Authenticated `POST /kiosk/maintenance?durationMs=900000` releases
this owner's lock-task list and status-bar restriction for at most 15 minutes;
`durationMs=0` revokes it and reapplies policy. The maintenance deadline is committed
in app-private preferences against elapsed realtime and boot count: it survives
process recreation on the same boot and expires on reboot. In-process deadlines
also use elapsed realtime. Settings repair rechecks native authority and maintenance
before each write, including after blocking reads; withheld repairs report `SAFETY_HOLD`
while retaining passive drift observations. Startup accessibility enablement likewise
checks native authority before each secure-setting write without suppressing reads
or passive service binding. Expiry is reconciled by the foreground monitor, which
checks policy at startup and every 30 seconds. Legacy disarm/rearm aliases use the
same managed window and a 15-minute cap. JVM tests exercise escape, expiration,
readback and refusal, but this candidate cannot conduct a physical escape drill
until the authority and missing evidence integrations exist.

### Read-only inventory and separately approved provisioning proposal

Do not run account removal, reset, uninstall, owner reassignment or enrollment as
part of inventory. From an already approved device connection, collect privately:

```sh
adb shell dumpsys device_policy
adb shell dumpsys package net.kckern.pianobridge
adb shell dumpsys package de.ozerov.fully
adb shell pm list users
adb shell dumpsys account
adb shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME
adb shell dumpsys activity activities
adb shell settings get secure default_input_method
adb shell settings get global boot_count
adb shell pm path net.kckern.pianobridge
```

The account dump contains private inventory: do not publish it. Pull only the exact
APK path returned by `pm path` to a private evidence directory, then use
`apksigner verify --print-certs` to compare installed certificate/lineage with the
candidate. Record installed versionCode, active admins/DPC, users, Fully HOME
capability, grant state, IME and pairing behavior. None is established by source
comments or local tests. If no approved connection is available, leave these
fields explicitly unverified.

Before proposing enrollment, inventory and verify recoverable copies of bridge
config/instruments, recordings, learner evidence, assignments, game saves, Fully
configuration/license and the existing household Stop revision/state. Check actual
restore paths and encryption/account dependencies, including app-private data:
`allowBackup=false` means generic Android backup is not a complete bridge backup.
Prepare an explicit owner choice and native-authority integration design, an exact
backup manifest with hashes, a restore rehearsal, account reauthentication plan,
rollback/build-signature checks and a parent-approved maintenance window. Existing
Google-account enrollment may prevent device-owner setup. Account removal or reset
requires a separate explicit approval after those prerequisites; never attempt a
silent ownership takeover. Keep recovery credentials private and available before
tightening policy. Finally drill HOME/Recents/notifications, IME, delegated pairing,
maintenance expiry, Stop during a game, process recreation, reboot, and restoration
on the physical device. Record platform readback and observed behavior separately.


> **Payload p37a (`p37a-gatt-link`, 2026-11-18) is on the tablet.** It is p37 plus the GATT
> connection check, built from git tag `piano-bridge-p37a` because `main` carries the p38
> candidate, which this tablet's shell 31 cannot run. `ble.state` reaches `CONNECTED` only with
> a real GATT link, and `/status` adds `ble.gattConnected`. See
> `__docs/runbooks/piano-kiosk-midi.md` §4a.
>
> **Payload p37 (`p37-fkb-volume-lock`, 2026-11-13)** also holds FKB `disableVolumeButtons`
> off: its revert-to-remembered-volume put the piano at 0/15 and fought the floor.
>
> **Payload p36 (`p36-a2dp-floor`, 2026-11-13).** The audio guard now holds the A2DP
> speaker's `STREAM_MUSIC` index at max once A2DP is the settled route ("connected but
> 0/15" was silent and every surface read green). `POST /audio-guard/volume-check`
> verifies it on demand; the kiosk calls it on every Media Volume press. See DESIGN.md
> "The other direction: A2DP volume floor".

> **Payload p31 (`p31-system-consent`).** Bluetooth controls now run inside the
> maintenance drawer through native APIs. The drawer does not launch Android Settings.
> Remove package-wide `com.android.settings` access from Fully. The optional protected
> pairing dialog uses a single activity exemption, described below; other Settings
> screens are recalled on every foreground sample.

### Bluetooth controls

`GET /bluetooth` returns adapter state, bonded/discovered devices, connected audio/MIDI
profiles, pending pairing and supported capabilities. Command acceptance is asynchronous:
read state again to confirm a completed change. All mutations require JSON `POST`:

| Route | Body |
|---|---|
| `/bluetooth/scan` | `{ "durationMs": 12000 }` (1000–30000) |
| `/bluetooth/scan/stop` | `{}` |
| `/bluetooth/pair`, `/bluetooth/unpair` | `{ "address": "AA:BB:CC:DD:EE:FF" }` |
| `/bluetooth/connect`, `/bluetooth/disconnect` | `{ "address": "AA:BB:CC:DD:EE:FF", "profile": "audio" }` (`audio` or `midi`) |
| `/bluetooth/power` | `{ "enabled": true }` |
| `/bluetooth/pairing` | `{ "address": "AA:BB:CC:DD:EE:FF", "accept": true, "pin": "optional" }` |

Pairing replies apply only to the explicitly requested device for 60 seconds. PINs
are never logged. Android may restrict numeric comparison/consent to privileged apps. With
`bluetoothSystemPairingDialogEnabled: true` and the accessibility helper bound,
`capabilities.confirmationMode` is `system-dialog`: Android's privileged receiver
shows the final pairing request for the device chosen in the panel. The person must
approve in Android; the bridge never clicks its approval button. `capabilities.confirm` reports direct API
privilege only. A system-dialog installation cannot confirm by API. Without the
opt-in/helper or direct privilege, confirmation is unavailable. Discovery requires Location on Android 10.

For Fully installations using delegated consent, keep `disableOtherApps: true`,
whitelist only `com.android.settings/.bluetooth.BluetoothPairingDialog`, and blacklist
`com.android.settings/.Settings*` to block general Settings aliases. Do not whitelist
the Settings package. A package-wide Settings blacklist also blocks the isolated
dialog because blacklists take precedence. The bridge independently permits only a
visible matching pairing dialog during its explicit, unexpired delegation; every
other Settings view is recalled on the next one-second sample. Android's pairing dialog has its own task affinity, so Back returns to the kiosk. Installation policy is an operator
configuration; the Bluetooth panel does not change it.
Disconnect and Forget persist role disable flags so reconnect watchdogs respect them;
Connect re-enables the selected audio or MIDI target. `pbctl bluetooth` exposes the same
commands; see `tools/cli/README.md` for syntax.


> **2026-10-14: PAYLOAD p28 (`p28-foreground-watch`).** The bridge samples the window
> list every second through its own accessibility service (`ForegroundWatch`) and logs
> every change of the app in front to the log store, at once:
> `kiosk.foreground.left` (warn: who took over, plus the trail of windows that appeared
> over the kiosk just before), `kiosk.foreground.changed` (warn), `kiosk.foreground.returned`
> (info: `awayMs`, `path`), `kiosk.window.overlay` (info, capped 20/min) and
> `kiosk.guard.note` (recalls, auth failures). Query `context.app:piano-bridge AND _msg:kiosk.*`.
> The foreground guard reads this watcher before FKB, so it no longer depends on
> `fkbPassword`, and leaving FKB triggers a recall at once (measured: Camera recalled
> in 2.2 s). Live view: `GET :8770/kiosk/foreground`.

> **2026-10-14: PAYLOAD p26 (`p26-fkb-auth`).** FKB answers a wrong `fkbPassword` with
> HTTP 200 and `{"status":"Error","statustext":"Please login"}`. Every bridge call used
> to read that as success or "unknown", so a stale password silently blinded the
> foreground guard (`UNKNOWN`), the settings guard (`OK`) and the recovery ladder
> (`loadStartUrl`/`restartApp`/reboot all no-ops). A child spent 40 minutes in the Play
> Store that way. p26 reports it: guard verdicts `AUTH_FAILED`, `fkbApp.authOk:false`
> in `/diagnostics`, one durable `KIOSKSET` note per refusal streak, and heartbeat
> `data.fkbAuthOk:false` / `data.kioskForeground` at `level:warn`. The fix for the
> condition itself is `pbctl config set fkbPassword <the tablet's FKB password>`.

> **2026-10-09: PAYLOAD p24 (`p24-foreground-launch`) is ON THE TABLET.** It adds the
> foreground guard: any app but FKB is recalled within ~10 s (Settings gets 3 min
> for Bluetooth pairing), and no disarm or install hold can last over 1 h. See
> "Foreground guard" below.

> **2026-09-30: SHELL v31 (`2.2-self-heal`) + PAYLOAD p21 (`p21-self-heal`) are ON THE
> TABLET** (installed 12:36 PDT; right after the install the a11y bind restarted the
> service by itself). Battery exemption GRANTED 12:40 PDT (`/status` → `batteryOptExempt: true`); the "Allow" tap needs kioskMode off or FKB steals the foreground first.
> Hosting gotcha: `/payloads/<file>` returns the SPA's index.html with HTTP 200 when the
> file is missing, so check the downloaded byte count, not the status code. v31 exists because the bridge
> was force-stopped on 2026-09-27 and stayed dead two days (runbook
> `__docs/runbooks/piano-kiosk-midi.md` §7a). v31 adds a 5-min keep-alive alarm, a restart
> alarm from the crash handler, a start from the a11y bind, durable BOOT notes, and a
> battery-optimization exemption request (a person taps "Allow"). p21 adds
> `batteryOptExempt` to `/status` and includes p20's note timestamps. The off-tablet
> half is the DS backend `PianoBridgeSupervisorService`.

> **STATUS (2026-08-23): SHELL v30 + HOT-SWAPPABLE PAYLOAD p10, on the SM-T590. The
> tablet is designed to run with NO physical access — it is "out to sea".**
>
> ## The five things to know
>
> **1. Deploy logic with zero taps.** The installed APK is a thin *shell*; all bridge
> logic is a payload `.jar` loaded at runtime and swapped over the LAN in ~2 s:
> ```bash
> cd _extensions/piano-bridge/app
> ./gradlew :payload:payload -PpayloadVersion=p11-whatever   # -> payload/build/payload/p11-whatever.jar + .sha256
> #   (payloadVerify gate refuses a jar missing any class — never bypass it)
> # HOSTING: https://daylightlocal.{env.domain}/payloads/* is served by the daylight-station
> # container's frontend static dir — /usr/src/app/frontend/dist/payloads/ — NOT nginx, NOT
> # the Dropbox data tree. That filesystem is EPHEMERAL: every container rebuild/redeploy
> # WIPES the dir (bit us 2026-08-23 mid-deploy; the dir vanished between two swaps).
> # After any prod deploy, re-copy the current payload jar before the next swap. Also
> # beware: a missing jar still returns HTTP 200 (the SPA index fallback) — verify with
> # Content-Length, and trust the swap's sha256 gate to refuse the imposter.
> scp payload/build/payload/p11-whatever.jar* {env.prod_host}:/tmp/ && \
>   ssh {env.prod_host} 'sudo docker exec daylight-station mkdir -p /usr/src/app/frontend/dist/payloads && \
>     sudo docker cp /tmp/p11-whatever.jar daylight-station:/usr/src/app/frontend/dist/payloads/'
> pbctl payload https://daylightlocal.{env.domain}/payloads/p11-whatever.jar $(cat payload/build/payload/p11-whatever.jar.sha256)
> pbctl payload              # active / previous / available      pbctl payload rollback
> ```
> Bump `VERSION` in `payload/.../payload/Main.java` AND `BUILT_BY` in `ControlServer.java`
> to match. sha256 is mandatory. A payload whose `start()` throws rolls back in ~1 s;
> 3 crash-boots in 10 min rolls back at the next boot; a baked copy in `assets/` means
> a fresh install is never payload-less.
>
> **2. Read `servedBy`, not just the loader.** `GET :8770/status` → `servedBy` names the
> payload whose HTTP server actually owns the port. Before p6 a swap could leave the OLD
> payload's server answering (the kiosk's WebSocket pinned the port). If the loader says
> p11 but `servedBy` says p10, bounce the process: `fkb.cli.mjs launch net.kckern.pianobridge`.
>
> **3. The lifeline — `:8771`.** A shell-owned server that stays up whatever the payload
> does. `pbctl shell [restart|rollback|log]`. Use it when `:8770` is dead but the tablet
> pings. Deliberately no `/exec`.
>
> **4. Trust DATA, not state.** `ble: CONNECTED` and `midiIn.portOpen: true` were both true
> through an hour of zero bytes flowing (a JamCorder reboot left a *zombie* BLE link).
> The only conclusive witness is the piano's own MIDI echo:
> ```bash
> pbctl loopback        # ✓ PIANO RECEIVED IT (echoed in 46ms)   — exit 1 on no echo
> ```
> Every 60 s heartbeat carries `data.linkVerdict` = `VERIFIED` | `ZOMBIE` | `DOWN` into the
> log store; the status page header is red unless VERIFIED; 3 unanswered probes force a
> BLE reconnect automatically (one kick per 10 min). Alarm query:
> `context.app:piano-bridge AND _msg:bridge.heartbeat AND data.linkVerdict:ZOMBIE AND _time:10m`
> — and ABSENCE (`…AND _time:5m` returning 0 rows) means the tablet is dark.
>
> **5. Self-reported diagnosis — `http://<tablet-ip>:8770/`** in a browser. One page,
> 30 s refresh: MIDI link verdict, BLE, FKB, page fps, a11y, speaker, heartbeat, payload +
> rollback slot, IP, uptime, battery, thermal, last death, recent events.
> `GET /midi/tap` = the raw bytes the read port delivered (the ground truth when the
> parser is suspect). `GET|POST /beat`, `GET|POST /loopback`.
>
> **Game guardrail.** While the browser heartbeat says a game route is open, the watchdog
> may try its non-disruptive touch burst but will not reload the SPA, restart FKB, or reboot
> the tablet. `GET /kiosk` exposes `activeGame`, `midGameRecoveryProtected`,
> `lastDecision`, and `lastOutcome`; the bridge's Victoria Logs heartbeat also carries those
> as `data.kioskGame*` / `data.kioskRecovery*` for after-the-fact diagnosis.
>
> ## Physical facts that software cannot fix
> - **The JamCorder's reboot drops the piano off USB** — twice on 2026-08-23. Its
>   3-hour auto-reboot is now DISABLED (`autoRebootTime: -1` via `/api/auto-reboot/settings/set`).
>   If `activeInputs` lacks `usb`, reseat the piano→JamCorder cable.
> - **The piano's own volume** can be at 0 (it reports `B0 07 00` on its read port). 18
>   test tones were received and silent for exactly this. `pbctl midi "B0 07 7F"` pushes it up.
> - **The SM-T590 frame throttle** (~5 fps without real touch) is not lifted by the a11y
>   `TouchPulser` — measured; the "OPEN QUESTION" in performance.md is closed.
>
> ## When you DO need an APK install (manifest change only)
> Follow the deploy checklist below exactly. Two traps from 2026-08-22, both now covered:
> (1) the OLD watchdog L4-rebooted the confirm dialog away — `pbctl config set
> watchdogRebootEnabled false` first, never `watchdogRecoverEnabled`; (2) FKB's
> `runInForeground` reclaims the screen — set it false for the install, restore after.
> Verify the dialog with `deviceInfo.foregroundApp == com.google.android.packageinstaller`,
> not a screenshot. v29+ handles `MY_PACKAGE_REPLACED`, so the service self-restarts.
> Shell v30 pre-declares every permission a payload plausibly needs (23 total) and the
> a11y capability flags — another install should be rare.
>
> **Build JDK:** openjdk@17 (used for v26–v30; the "JDK 11 only" note below is stale).
>
> ## Architecture: `ops:docs/superpowers/plans/2026-08-23-piano-bridge-hotswap-payload.md`
> Shell = manifest entry points, permissions, a11y xml, native `.so`, `PianoEngine`
> (in `shell-api`), `PayloadLoader`/`PayloadStore` (13 JVM tests), `ShellServer`.
> Payload = everything else (`BridgeCore` is the old service body). Verified with dexdump:
> zero class leakage either way.

A native multi-engine synth host for an Android tablet, driven over WebSocket by
the browser kiosk. It reads the BLE-MIDI piano directly via Android
`MidiManager`, synthesizes audio with a chosen engine (sfizz SFZ-sampler or
Dexed/MSFA DX7 FM), and outputs through Oboe (low-latency). Package
`net.kckern.pianobridge`, app label **"Piano Bridge"**.

This mirrors the sibling `_extensions/audio-bridge/` APK's Gradle wrapper layout
and build conventions, but **diverges on the service lifecycle**: Piano Bridge
runs as a real **foreground service** (`startForegroundService` + `startForeground`,
`foregroundServiceType=mediaPlayback`) to keep the Oboe stream alive when the
WebView is backgrounded. audio-bridge deliberately avoids `startForeground()`
because on Android 11 a foreground service started from a background context loses
mic access — Piano Bridge uses no mic, so that restriction does not apply. See
`__docs/reference/integrations/audio-bridge.md` for the audio-bridge rationale and this
project's `DESIGN.md` "Service lifecycle" for the divergence.

---

## Operate this WITHOUT ADB (the `:8770` control plane)

**Design goal (2026-07-02): the SM-T590 never needs USB/ADB again.** Everything you
used to reach over `adb` is exposed over plain HTTP on `:8770` (NanoHTTPD binds all
interfaces → reachable on the LAN). Drive it with `pbctl.mjs`
(`PB_DEVICE=<tablet device id> node pbctl.mjs …` reads the address from the household
device registry through the app API; `PB_HOST=<host>:8770` overrides it; with neither it
stops and says so — there is no built-in address). No auth — same LAN-only trust model as
the Fully REST API (and this plane already exposes `/exec`, an in-sandbox shell).

The privileged perms this relies on are **granted once over USB and then persist**
across reboots *and* across same-signature self-updates (lost only on a full
uninstall). Currently granted on the device: `WRITE_SECURE_SETTINGS`, `READ_LOGS`,
`DUMP`, `ACCESS_FINE_LOCATION`, and the `REQUEST_INSTALL_PACKAGES` appop.

### Household values come from the backend, not the APK

The payload compiles in no household values. What it dials and where it reports are
pushed by the backend's bridge supervisor from household config, on each reachable
tick, and only when a value differs:

| Bridge key | Source |
|---|---|
| `targetName` / `targetMac` | `bluetooth.name` / `bluetooth.address` of the devices.yml entry named by `bridge_supervisor.midi_device_id` in the piano config |
| `heartbeatDeviceId` | the tablet's device id (`bridge_supervisor.device_id`, else `midi_wake.device_id`) |
| any other flat key, e.g. `heartbeatLogStoreUrl` | `bridge_supervisor.device_config` in the piano config |

A push is a read-merge-write `POST /config`, which rebuilds the Bluetooth links, so it
waits for an idle kiosk (the same check the link repair uses: no game, no human
activity) and never repeats within 10 minutes. It logs
`piano-bridge.config-sync.pushed` with the key names only. An empty
`heartbeatLogStoreUrl` ships no heartbeat.

**Recovery without a compiled-in name.** On every confirmed connect the bridge writes
the target it reached to `files/piano-devices.last-good.yml`, a file `POST /config`
never touches. When a config arrives with no `targetName` / `targetMac` (the
2026-07-15 truncation outage), load fills the gap from that file and the name scan
finds the instrument; the backend re-pushes the configured values on its next tick.

### Speaker repair endpoints (payload p32, 2026-10-23)

The DS backend's speaker ladder (`__docs/runbooks/piano-kiosk-midi.md` §7b) drives two
endpoints. Both answer at once and are safe to call by hand:

| Endpoint | Does |
|---|---|
| `POST /speaker/reconnect` | A2DP disconnect, then connect after 2 s (clears a half-open link) |
| `POST /speaker/bt-cycle?settleMs=5000` | tablet Bluetooth off → `settleMs` (0–30000) → on, on its own thread; keeps asking for `enable()` for 30 s so a dropped HTTP client can't strand Bluetooth off. `{"ok":false,"error":"busy"}` while one runs. BLE-MIDI drops for the duration and reconnects on its own. |

Since p33, `GET /speaker` also reports `hfpConnected` / `hfpPriorityOff` / `hfpDisconnects`.
The speaker is kept A2DP-only (`HeadsetGuard`), and a panel Connect to the already-configured
device no longer rebuilds the connectors (`ConnectPlan`).

Both log to the log store: `bridge.a2dp.{disconnected,connected,reconnect-requested,error,hfp-disabled}`
and `bridge.bt-cycle.{start,done}` (`context.app:piano-bridge`).

### Wi-Fi link telemetry (payload p34 `p34-wifi-link`, p35 `p35-wifi-bssid`, 2026-10-28)

**Why.** On 2026-10-28 lesson videos stalled on the tablet for seven minutes. The
server, Plex and the LAN were all ruled out, and delivery to the tablet had fallen to
0.01–1.2 Mbps against a 2.4 Mbps file. Interference, a roam, or Bluetooth A2DP sharing
the 2.4 GHz radio were all plausible, and none could be shown, because nothing recorded
the tablet's link. `WifiLink` records it now.

Every `wifiSampleIntervalMs` (default 10000, minimum 2000) the payload reads
`WifiManager.getConnectionInfo()` and the `TrafficStats` total byte counters. The rules
(rates, band, roam, degraded) are pure code in `WifiLinkPolicy` and covered by
`WifiLinkPolicyTest`.

| Event (`context.app:piano-bridge`) | Level | When | Fields (`data.*`) |
|---|---|---|---|
| `bridge.wifi` | `info`, or `warn` when degraded | every sample | `connected rssi linkSpeedMbps rxLinkSpeedMbps txLinkSpeedMbps freqMhz band bssid bssidSource rxKbps txKbps degraded degradedReason roamed roamFrom seq epochMs intervalMs backlog failures` |
| `bridge.wifi.roam` | `info` | the first sample on a new BSSID, even across a disconnected gap | `from to fromFreqMhz toFreqMhz fromBand toBand fromRssi toRssi roams` |
| `bridge.heartbeat` | (unchanged) | every beat | adds `data.wifi.{rssi,linkSpeedMbps,freqMhz,band,bssid,rxKbps,degraded,ageMs}` |

- `band` is `2.4GHz` \| `5GHz` \| `6GHz` \| `unknown`. `rxKbps`/`txKbps` are whole-device
  throughput over the last interval. `-1` means unknown: the first sample, a counter
  reset, or unsupported counters. It is never a negative rate.
- **Degraded** means `rssi <= -75` dBm (`wifiDegradedRssiDbm`), or a negotiated link rate
  below 20 Mbps (`wifiDegradedLinkMbps`), or no association at all. `degradedReason` is a
  comma list of `rssi`, `linkSpeed` or `disconnected`. Invalid readings (rssi -127, rate
  -1) never count as degraded on their own.
- The SSID is never read, logged or served: the network name identifies the household.
  The BSSID is kept, because roam detection needs it.
- **BSSID source (p35).** Android 10 redacts WifiInfo's BSSID (`02:00:00:00:00:00`)
  whenever Location *services* are off, even with the permission granted. They stay
  off on purpose, because location scanning adds Wi-Fi scans to the very link being
  diagnosed. The bridge then uses the `BSSID` from Fully Kiosk's `deviceInfo`, with the
  configured `fkbPassword`. That value is fetched on the sampler's own thread at most
  every 30 s and trusted for 90 s. `/wifi` only ever reads the cache.
  `bssidSource` is `wifimanager`, `fkb` or `null`. Roam detection works on either
  source, and a change of source on the same access point is not a roam. Failed FKB
  fetches are counted in `/wifi` as `failures.fkbBssid`, with the cache age in
  `fkbBssidAgeMs`. If both sources fail, `bssid` is `null` and roams cannot be seen.
- **Samples taken while the link is down are not lost.** Unsent lines wait in a backlog
  of up to 180 (about 30 min), stamped with the time they were *measured*, and go out
  with the next post that succeeds. Sent lines leave the queue by id, so a line added
  or evicted while a post is in flight can never take an unsent line with it. Failures are counted (`failures`, `/wifi`), not logged
  on every tick.
- `wifiTelemetryEnabled: false` turns it off. All four keys change live with `pbctl config set`.

`GET /wifi[?fresh=1]` returns `{ok, current, recent:[up to 60, oldest first], enabled,
running, intervalMs, thresholds, roams, backlog, dropped, failures:{logStore,fkbBssid},
fkbBssidAgeMs, lastOkAgoMs, lastError}`.
`fresh=1` takes a sample first. That is the call the kiosk Player makes on a stall, from
its https page to `http://localhost:8770`, so the response carries the same CORS headers
as every route (`Access-Control-Allow-Origin: *`), and an `OPTIONS` preflight answers
`{ok:true}`. Read it by hand with `pbctl wifi [n]`.

```
context.app:piano-bridge AND _msg:="bridge.wifi" AND _time:1h
context.app:piano-bridge AND _msg:="bridge.wifi" AND data.degraded:true AND _time:24h
context.app:piano-bridge AND _msg:="bridge.wifi.roam" AND _time:7d
```
(`_msg:="…"` is an exact match. A bare `_msg:bridge.wifi` also matches the roam rows.)

### Screen-wake on a played note (`ScreenWaker`)

A BLE-MIDI note-on pokes Fully Kiosk's `screenOn` REST endpoint on `127.0.0.1:2323`,
so playing the piano wakes a dark tablet even when the WebView is backgrounded (its
Web-MIDI/timers are throttled and can't self-wake). Debounced to one poke per
`cooldownMs`. The DS backend runs an equivalent WS-driven wake; either revives it.

> **Cleartext fix (essential, 2026-07-02):** targetSdk 29 blocks cleartext HTTP by
> default, which silently killed the poke (`Cleartext HTTP traffic to 127.0.0.1 not
> permitted`). Fixed with `android:usesCleartextTraffic="true"`. Verify a real note
> logs `screenOn poke -> HTTP 200` (via `pbctl log` / `pbctl logcat`).

**Wake policy is 100% runtime-configurable over the LAN — no rebuild, no reinstall.**
`POST /config` hot-reloads and rebuilds the `ScreenWaker` live. Keys:

| key | meaning |
|-----|---------|
| `fkbWakeEnabled` | master on/off (default true) |
| `fkbWakeCooldownMs` | min ms between pokes (default 8000) |
| `fkbWakeQuietStart` / `fkbWakeQuietEnd` | `"HH:mm"` **local** daily quiet window (wraps midnight; empty = none) |
| `fkbWakeSuppressUntilEpochMs` | absolute epoch-ms; notes before it don't wake |
| `fkbPassword` / `fkbHost` / `fkbPort` | FKB target (set `fkbPassword` once via pbctl) |

```bash
pbctl config set fkbWakeEnabled false     # kill wake entirely
pbctl quiet 22:00 07:00                    # nightly quiet window   (pbctl quiet off to clear)
pbctl suppress 7200000                     # mute wake for 2h from now (0 = clear)
```

`fkbWakeSuppressUntilEpochMs` is the **generic hook for arbitrary future policy**:
the DS backend can implement *any* rule it likes (guests present, movie playing,
whatever) by computing a deadline and `POST`ing that one key — the APK never changes.

**Screen power (always-on, no dozing).** The tablet is on permanent wired power, so
`stay_on_while_plugged_in=7` keeps the display awake — the `screen_off_timeout` (2 min)
is overridden while plugged, and no ambient/AOD doze is configured (`doze_enabled`,
`doze_always_on`, `aod_mode` are all null → screen is only ever fully **Awake** or
**Off**, never a half-on "Dozing" state). The **only** thing that darkens it is the
piano's own idle screensaver (FKB `screenOff`, 3-min) — exactly the dark-tablet case
`ScreenWaker` wakes from. To make it stay on 24/7 instead, disable that screensaver
(piano.yml `timeoutMinutes: 0`); the wake then becomes a pure safety net.

### Foreground guard (payload p24, 2026-10-09)

**Why it exists.** On 2026-10-09 the kids got out of the kiosk while `kioskMode` stayed
`true` the whole time. The former **Bluetooth pairing** tile opened Android
Settings (FKB `startIntent`), and from Settings they reached other apps. The drift
guard below saw nothing wrong, because nothing in FKB's settings had changed.

So the same guard also asks, every 10 s, **is FKB actually in front?**
(`KioskSettingsGuard.foregroundTick`). Since p28 it reads the answer from the bridge's
own 1 Hz `ForegroundWatch` first (no FKB password involved) and falls back to FKB
`deviceInfo.foregroundApp`; the watch also runs a pass the moment FKB loses the screen,
so a recall lands in ~1–2 s rather than on the next tick:

| In front | Action |
|---|---|
| `de.ozerov.fully` | nothing; the away clock resets |
| `com.android.settings` | recalled immediately by default (`watchdogKioskForegroundSettingsGraceMs: 0`) |
| `net.kckern.pianobridge` | allowed 2 min (the bounce-the-process launch) |
| anything else | recalled on the tick it is seen |

Any explicitly configured grace counts from **first leaving FKB**, so hopping Settings → app → Settings does
not restart it. A recall that does not take is retried every tick (noted once, then
every 30th retry).

**How a recall works, and what does NOT work.** FKB's own `toForeground` answers OK
and does nothing: Android's background-activity-start rule refuses it (measured
against Chrome). A HOME global action did not bring FKB back either. What works is the
bridge starting FKB's launch intent **from its bound AccessibilityService context**,
which Android exempts from that rule (`A11y.launch`). The recall sends all three:
HOME, then the a11y launch, then `toForeground`. Measured on p24: Chrome was in front
for 6.6 s before the page was visible again.

**Stand-down ceiling.** Disarm and install hold both silence the foreground recall
too, so neither may outlast **1 hour** (`MAX_STAND_DOWN_MS`). `POST
/kiosk/settings/disarm` clamps to 60 min, and a longer deadline already in config
(e.g. set with `pbctl config set`) is cut back to now + 1 h on the next tick.

**A refused password is not "unknown".** If FKB rejects `fkbPassword`, both passes
report `AUTH_FAILED` (not `UNKNOWN` / `OK`) and nothing is recalled or repaired, because
nothing can be read. The heartbeat goes to `level:warn` with `data.fkbAuthOk:false`, so
`context.app:piano-bridge AND level:warn` in the log store finds it.

Config: `watchdogKioskForegroundEnabled` (true), `watchdogKioskForegroundIntervalMs`
(10000), `watchdogKioskForegroundSettingsGraceMs` (0). Status: `pbctl
kiosk-settings` (the `foreground:` and `recalls:` lines).

**Building on {env.prod_host}** (no Mac needed): JDK 17 and the Android SDK live under
`~/toolchains/`. Put `sdk.dir=$HOME/toolchains/android-sdk` in `app/local.properties`
and export `JAVA_HOME=$(ls -d ~/toolchains/jdk-17*)`. Serve the jar to the tablet with
`python3 -m http.server 8799 --bind <this-host-ip>` from `payload/build/payload/`; the sha256
gate makes the source irrelevant to safety.

### FKB kiosk-settings drift guard (`KioskSettingsGuard`, versionCode 22)

**Why it exists.** On 2026-07-21 the tablet was found with `kioskMode = false`. It had
been switched off during an earlier debugging session and never switched back, and
**nothing detected it** — the kiosk sat unlocked for days while looking perfectly
healthy from every other angle. The page was rendering, FKB was alive, the piano
worked. The one thing nobody was watching was whether FKB was still *configured* to
be a kiosk.

This guard watches that. It is a **separate concern from `KioskWatchdog`**: that one
asks "is the WebView presenting frames?" every 2 s and can reboot the device; this one
asks "is FKB still configured as a kiosk?" every 60 s and only ever writes settings.
Different question, different urgency, different blast radius — so it has its own
timer, its own config keys, and touches nothing in the self-heal ladder.

**Desired settings** (`KioskSettings.java` — the single source of truth):

| Key | Desired | Type | Why |
|---|---|---|---|
| `kioskMode` | `true` | bool | The kiosk must actually be locked. **The trigger for this feature.** |
| `keepScreenOn` | `true` | bool | Stay lit on permanent wired power |
| `setWifiWakelock` | `true` | bool | Survive WiFi doze |
| `preventSleepWhileScreenOff` | `true` | bool | The real CPU-side keep-awake control |
| `reloadOnWifiOn` | `true` | bool | Reload when WiFi returns |
| `reloadOnInternet` | `true` | bool | Reload when connectivity returns |
| `waitInternetOnReload` | `true` | bool | Wait for net rather than hammer while offline |
| `restartOnCrash` | `true` | bool | Relaunch FKB if its process dies |
| `reloadPageFailure` | `"30"` | string | Retry a **failed** page load after 30 s |
| `reloadOnIdle` | `"0"` | string | **OFF on purpose — see below** |
| `reloadEachSeconds` | `"0"` | string | **OFF on purpose — see below** |

> ⚠️ **`reloadOnIdle` and `reloadEachSeconds` are asserted OFF deliberately. Do not
> "fix" them to a non-zero value.** Both reload a page that is working fine, which
> interrupts idle video watching. Only `reloadPageFailure` is wanted, because it fires
> solely on an actual load failure. Same reasoning as `tools/cli/fkb.cli.mjs:248-249`.

**How a tick behaves.** Every 60 s the guard reads FKB's live settings
(`cmd=listSettings&type=json`), compares, and **writes only the keys that have
drifted** — never the whole desired set, and always with the setter matching the
value's type (`setBooleanSetting` / `setStringSetting`). It is deliberately timid:

- A **read failure** (FKB unreachable, wrong password → HTML login page, malformed
  body) yields an empty map, which means *unknown*, **not** "all 11 settings drifted".
  No writes. Verdict `UNREACHABLE`.
- A key **absent** from FKB's live settings is **not** drift. FKB builds differ in
  which knobs they expose; writing one FKB doesn't have would repeat every tick
  forever because FKB would never report it back.
- Empty `fkbPassword` → verdict `NO_PASSWORD`, and the warning is logged **once per
  process**, not per tick (`CrashLog` is head-truncated at 128 KB — a per-tick note on
  a permanently unconfigured device would evict the real history).

Every repair writes a `KIOSKSET` line to the durable log naming each key with its
before → after value. **That line is the whole point of the feature** — it is how a
kiosk found switched off becomes visible after the fact. Read it with `pbctl crashlog`.

**Install hold — why the guard does not break its own deploy.** Installing a bridge
APK *requires* kiosk mode to be **off**: FKB's kiosk mode auto-dismisses Android's
install dialog and the install dies with `INSTALL_FAILED_ABORTED` (deploy step 4
below). A guard that blindly re-asserted `kioskMode=true` would kill the confirm tap.
So `POST /update` computes a hold **deadline** (`now + watchdogKioskSettingsInstallHoldMs`,
15 min by default) *before* the download begins, and until it lapses the guard stands
down (verdict `INSTALL_HOLD`) — it will not even *read*, let alone write. The
suppression is inferred from install activity, so the deploy needs no extra manual step.

> **The deadline is persisted, and that is essential.** The install this guards against
> **stops the service**, and deploy step 7 relaunches it — "repeat until `pbctl status`
> answers", so more than once is normal. In v22 the hold lived only in a
> `PianoBridgeService` field, so every one of those restarts reset it to 0 and the
> suppression silently evaporated; a retried or second install then ran with **no hold
> at all**. Since v23 the deadline is written through the merging `writeOverride` to
> `kioskSettingsInstallHoldUntilEpochMs` and the guard honours the **later** of the
> in-memory and persisted values, so the hold survives its own install.
>
> It stores the *deadline*, not the request timestamp, so shortening
> `watchdogKioskSettingsInstallHoldMs` later cannot retroactively cut short a hold that
> is already running. Like the disarm, it deliberately does not trigger
> `reloadConfigAndReconnect` — tearing down BLE-MIDI and A2DP during an install is
> exactly wrong.

**Force a check.** `pbctl kiosk-check` runs one pass immediately and reports what it
found and fixed, **bypassing the install hold**. This is how you verify the guard after
a deploy without waiting out the 15-minute hold — and it exists precisely so nobody has
to temporarily zero `watchdogKioskSettingsInstallHoldMs` and risk forgetting to restore
it, which would break the next install.

> A forced check bypasses the install hold but is **still refused while disarmed or
> disabled**. The asymmetry is deliberate: the install hold is something the guard
> *inferred* from a recent `/update`, and an operator asking for a check right now
> knows better than the inference. Disarm and disable are explicit human instructions
> to leave things alone, and "check now" is not "override my instruction". Same
> reasoning is recorded at `KioskSettingsGuard.runPass`.

**Disarm — the hands-on escape hatch.** For deliberate fiddling with FKB's settings:

```bash
PB_HOST=$PB node pbctl.mjs kiosk-settings        # verdict, drift, repairs, desired table
PB_HOST=$PB node pbctl.mjs kiosk-check           # force one pass NOW (ignores install hold)
PB_HOST=$PB node pbctl.mjs kiosk-disarm          # pause repair for 60 min (the default)
PB_HOST=$PB node pbctl.mjs kiosk-disarm 15       # …or an explicit number of minutes
PB_HOST=$PB node pbctl.mjs kiosk-rearm           # resume repair immediately
```

Underlying routes: `GET /kiosk/settings`, `POST /kiosk/settings/check`,
`POST /kiosk/settings/disarm?minutes=60`, `POST /kiosk/settings/rearm`. `minutes` defaults to **60** and is clamped to **1 …
1440 (24 h)** so a fat-fingered `6000` can't disarm the guard until next year. The
deadline takes effect in memory immediately **and** is persisted to
`kioskSettingsDisarmUntilEpochMs` via the merging `writeOverride`, so it **survives a
bridge restart** — someone fiddling with the tablet will restart things, and a disarm
that evaporated on restart would be worse than useless. It deliberately does *not*
trigger `reloadConfigAndReconnect`: dropping BLE-MIDI and A2DP mid-fiddle is exactly
the annoyance the disarm exists to avoid.

> **`rearm` clears both halves, and says so if it can't** (fixed in v24). Setting a
> deadline writes memory *and* disk, so clearing one must clear both. In v23 `rearm`
> zeroed only the in-memory half while the guard combined the two with `max()` — which
> cannot express a clear — so a stale persisted deadline kept winning and
> `pbctl kiosk-rearm` printed `✓ re-armed` while the guard stayed completely inert.
> That was observed on the tablet: disarm 30 min → restart → rearm → still disarmed,
> and it took a hand-written `pbctl config set kioskSettingsDisarmUntilEpochMs 0` to
> recover.
>
> Two changes prevent the whole class. The guard now treats **this process's latest
> explicit instruction as authoritative**, falling back to the persisted value only
> when it has issued none — so a clear can never be outvoted. And `disarm`/`rearm`
> report the two halves separately: if the persisted write fails they return
> `ok:false` with a warning and `pbctl` prints `⚠ PARTIALLY APPLIED` rather than a
> tick, because a half-applied change silently reverts at the next restart.

A `kiosk.settings` node also appears in `GET /diagnostics` (`pbctl diag`), alongside
the existing `kiosk.webview` and `kiosk.fkbApp` views — a tablet can be rendering fine
from a healthy FKB and still be sitting unlocked.

**Config keys** (all live-tunable via `pbctl config set`, no rebuild):

| Key | Default | Meaning |
|---|---|---|
| `watchdogKioskSettingsEnabled` | `true` | Master switch for the guard |
| `watchdogKioskSettingsIntervalMs` | `60000` | Tick cadence. Floored at 5 s at start-up so a typo can't hot-loop FKB's REST API |
| `watchdogKioskSettingsInstallHoldMs` | `900000` | Stand-down **duration** after a `POST /update` (15 min). Used to compute the deadline below |
| `kioskSettingsInstallHoldUntilEpochMs` | `0` | The computed hold **deadline**, epoch ms. Written by `/update`; persisted so the hold survives the service restart the install causes. `0` = no hold |
| `kioskSettingsDisarmUntilEpochMs` | `0` | Disarm deadline, epoch ms. Set by the disarm API; `0` = armed |

> ⚠️ **`kioskMode` is NOT in `tools/cli/fkb.cli.mjs`'s `keepawake` or `recovery` sets.**
> Ten of the eleven keys above mirror those two host-CLI commands exactly; `kioskMode`
> is a net-new assertion that **only the APK makes**. Consequence: running
> `fkb.cli.mjs keepawake && fkb.cli.mjs recovery` by hand will **not** restore kiosk
> mode. After versionCode 22, **the APK guard is the only automatic restorer of kiosk
> mode.** If you turn it off by hand, either turn it back on by hand
> (`fkb.cli.mjs set kioskMode true`) or let the guard do it within ~60 s.
>
> **This asymmetry is deliberate — please don't "fix" it by copying the desired set
> into `fkb.cli.mjs`.** That would create a second hardcoded copy of the table, free to
> drift from `KioskSettings.java`, and the two would silently disagree about what a
> healthy kiosk looks like. One source of truth, on the device that enforces it.

### Self-update (ADB-free upgrades)

New APK must be **same-signed** (debug keystore) and have **versionCode ≥ installed**.
This device has a Google account, so it can't be a device owner → installs are **not
silent**; each shows a one-tap Android confirm. But **never ADB again**:

> **One-time prerequisite — disable Play Protect (ADB-free, persists).** Google Play
> Protect blocks the sideloaded debug APK with `INSTALL_FAILED_VERIFICATION_FAILURE`
> *after* you tap confirm (seen 2026-07-02). Turn the package verifier off once over
> the `:8770` control plane (`WRITE_SECURE_SETTINGS`); it survives reboots + updates:
> ```bash
> pbctl setsetting global package_verifier_enable 0
> pbctl setsetting global verifier_verify_adb_installs 0
> ```
> Verify a subsequent install logs `self-update result status=0` (SUCCESS) in
> `pbctl log`, not `status=3`.

Then, to update (confirm dialog surfaces reliably if you foreground the app first):

- **Primary (native, verified 2026-07-02):**
  ```bash
  node tools/cli/fkb.cli.mjs launch net.kckern.pianobridge      # foreground the app first
  pbctl update http://<host>/piano-bridge.apk             # bridge downloads + PackageInstaller
  ```
  Foregrounding the app first is what lets the confirm dialog win the race against
  Fully's kiosk foreground-reclaim (`InstallReceiver` `startActivity`s it). Watch
  `pbctl log` for `launching install confirm dialog` → tap **Update** → `status=0`.
- **Fallback:** Fully's own installer, `node tools/cli/fkb.cli.mjs install http://<host>/x.apk`.
  It surfaces the dialog too, but its `mdmApkToInstall` fetch proved **flaky** (often
  never downloads on the `restartApp` nudge; use a **unique filename** each time so FKB
  doesn't dedupe a URL it already processed).

Host the APK anywhere the tablet can reach (a LAN HTTP server, or drop it in the DS
prod container's served `frontend/dist/`). **Post-update the service is stopped** (the
in-place update kills the process) — relaunch it ADB-free with
`node tools/cli/fkb.cli.mjs launch net.kckern.pianobridge`.

### 🚀 The no-fumble deploy checklist (copy-paste, verified 2026-07-15)

Every wasted-time trap is a step here. Do them **in order**. `PB=<tablet-ip>:8770`.

```bash
cd _extensions/piano-bridge/app

# 1. BUMP the version (self-update rejects versionCode ≤ installed). Edit app/build.gradle:
#      versionCode 19  →  20 ;  versionName "1.11-config-merge" → "1.12-..."

# 2. BUILD
export JAVA_HOME=/opt/homebrew/opt/openjdk@11/libexec/openjdk.jdk/Contents/Home
./gradlew :app:assembleDebug          # → app/build/outputs/apk/debug/app-debug.apk

# 3. SERVE it on the LAN (the tablet PULLs it; there is no upload endpoint).
IP=$(ipconfig getifaddr en0)          # your Mac's LAN IP, e.g. 192.0.2.68
( cd app/build/outputs/apk/debug && python3 -m http.server 8799 --bind 0.0.0.0 ) &
# verify the TABLET can reach it (not just your Mac):
PB_HOST=$PB node ../pbctl.mjs exec "curl -sI http://$IP:8799/app-debug.apk | head -1"   # want 200

# 4. ⚠️ MAKE THE CONFIRM TAPPABLE — the two traps that eat your walk:
#    (a) FKB kiosk mode AUTO-DISMISSES the install dialog (logs
#        'INSTALL_FAILED_ABORTED: User rejected permissions'). Turn it OFF.
#    (b) A screen-OFF tablet shows the dialog to nobody. Force it ON + keep it lit,
#        and blank the SPA so its own screensaver can't screenOff mid-install.
#    NOTE (versionCode 22+): the kiosk-settings guard will NOT fight this. Step 5's
#    /update stamps an install hold and the guard stands down for 15 min — it won't
#    re-arm kioskMode under your confirm tap. Turning it off here is still REQUIRED.
node ../../../cli/fkb.cli.mjs set kioskMode false
node ../../../cli/fkb.cli.mjs screen on
node ../../../cli/fkb.cli.mjs set keepScreenOn true
node ../../../cli/fkb.cli.mjs url about:blank        # stop the SPA screensaver (MIDI link is unaffected — it's the APK)

# 5. TRIGGER the install
PB_HOST=$PB node ../pbctl.mjs update "http://$IP:8799/app-debug.apk"

# 6. ✅ VERIFY the dialog is REALLY up BEFORE you walk over. FKB's screenshot CANNOT
#    see system dialogs, so trust the system window log, not a screenshot:
PB_HOST=$PB node ../pbctl.mjs logcat 400 | grep -i "Gaining focus.*PackageInstaller"
node ../../../cli/fkb.cli.mjs info screenOn     # must say: screenOn: true
#    → only when you see BOTH (focus on PackageInstallerActivity + screenOn true) go tap **Update/Install**.

# 7. AFTER the tap: the service does NOT auto-restart, and the confirm race can leave it
#    stopped. Relaunch it (repeat until pbctl status answers):
node ../../../cli/fkb.cli.mjs launch net.kckern.pianobridge
PB_HOST=$PB node ../pbctl.mjs status            # want state=CONNECTED on the new build

# 8. RESTORE the kiosk
#    Still do this — but as of versionCode 22 it is BELT-AND-BRACES, not the only
#    net: if you forget the kioskMode line, the settings guard repairs it within
#    ~60s of the install hold expiring (15 min after step 5) and logs a KIOSKSET
#    line. Doing it here just skips that wait. The url line has no such backstop.
node ../../../cli/fkb.cli.mjs url https://daylightlocal.{env.domain}/piano
node ../../../cli/fkb.cli.mjs set kioskMode true
pkill -f "http.server 8799"                     # stop the temp server

# 9. VERIFY the guard is live (new in versionCode 22) — break it, prove it heals.
#    `kiosk-check` forces one pass immediately, bypassing the 15-min install hold
#    step 5 just stamped, so there is nothing to edit and nothing to restore.
node ../../../cli/fkb.cli.mjs set kioskMode false     # break it on purpose
PB_HOST=$PB node ../pbctl.mjs kiosk-check             # want: verdict REPAIRED, repaired: kioskMode
node ../../../cli/fkb.cli.mjs get kioskMode           # want: true
```

This is the real acceptance test — everything before it is unit-tested scaffolding.
`pbctl kiosk-settings` afterwards should show `repairs: kioskMode×1`, and the repair
is in the durable log (`pbctl crashlog | grep KIOSKSET`).

**Config note:** a replace-install used to wipe the on-device override — as of
versionCode 19 (`1.11-config-merge`) `POST /config` **merges** and the baked
`assets/piano-devices.yml` is the floor, so `targetMac` survives. Still fine to
re-push the full config in step 7 (`pbctl config push piano-devices.yml`) as a belt.
**Verify the merge fix live:** `curl -X POST $PB/config -d 'fkbWakeSuppressUntilEpochMs: 1'`
then `pbctl config` — `targetMac` must still be there.

### Deploying the audio-guard build (gotchas, verified 2026-07-09)

The audio guard shipped as versionCode **18** / `1.10-audio-guard`. What the deploy
actually required:

- **Deploy is a PULL, not a push.** `GET|POST /update?url=<apk-url>` makes the bridge
  fetch the APK over HTTP, so the APK **must be served on the LAN** (there is no
  upload endpoint). `versionCode` must strictly increase or the install is rejected.
- **Install needs one physical tap.** FKB is not device owner, so the Android confirm
  dialog appears. The `/update` endpoint **blocks past a 25 s curl timeout** while
  waiting on that dialog — a client-side timeout does **NOT** mean the install failed.
- **ADB over WiFi was unavailable.** After the reboot the port was refused;
  `setprop service.adb.tcp.port` is denied to `untrusted_app`, and although
  `adb_enabled=1`, it was USB-only. Plan for the `/update` (pull) path, not ADB.
- **The service does not auto-start after a replace-install** (fresh-install stopped
  state). Relaunch ADB-free: `node tools/cli/fkb.cli.mjs launch net.kckern.pianobridge`.
- **✅ Config-clobber bug — FIXED in versionCode 19 (`1.11-config-merge`, 2026-07-15).**
  Root cause was NOT the install: `DeviceConfig.writeOverride` did a *truncating* write,
  so any partial `POST /config` replaced the whole override. The backend's MIDI-wake
  relay (`PianoMidiWakeService`) POSTs a lone `fkbWakeSuppressUntilEpochMs`, which
  therefore erased `targetMac` and stranded the BLE-MIDI link ("no piano found") every
  time it fired. Fix is three layers: `writeOverride` now **merges** (partial POSTs are
  safe for any caller); `BleMidiConnector` no longer terminal-`FAILED`s on an empty MAC
  (falls back to a name scan for `targetName` + always retries); and the backend does
  read-merge-write + fails safe. See `reference_piano_bridge_config_clobber_root_cause`.
- **Reassuring:** with `speakerMac` empty after the clobber, the guard correctly
  refused to clamp (an A2DP output was present → `speakerIsRoute` false) — it gated
  but never wrote a wrongful volume. The fail-closed policy held under a config it
  never anticipated.

### Lifecycle / recovery (no ADB)

- **Reboot:** `BootReceiver` → `startForegroundService` auto-starts the service
  (verified 2026-07-02: bridge back on `:8770` ~60 s after boot, no launch needed).
- **Mid-run OS kill:** the service is `START_STICKY` (revives itself).
- **Manual restart:** `node tools/cli/fkb.cli.mjs launch net.kckern.pianobridge` (FKB
  `startApplication` → MainActivity → service). No ADB.
- Config override + granted perms **persist** across reboots and self-updates.

### Diagnostics (`pbctl`)

`status | log | logcat [lines] [tag] | exec <cmd…> | cpu [ms] | info | props [key]`
plus `diag | kiosk | crashlog` and the settings-guard trio
`kiosk-settings | kiosk-disarm [min] | kiosk-rearm` —
see the header of `pbctl.mjs`. `/exec` runs `sh -c` as the app uid; other-process CPU
is impossible under the Knox untrusted-app SELinux ceiling (needs adb's shell uid).

---

## Target device & performance caveat

The real device is a **Samsung SM-T590 (Galaxy Tab A 10.5, 2018)**:
**Snapdragon 450, 32-bit `armeabi-v7a`**. `abiFilters` includes both
`armeabi-v7a` (the device) and `arm64-v8a` (emulators / newer hardware).

> **Perf caveat:** The SM-T590's Cortex-A53 cores are weak. A heavy
> multi-velocity sampled grand piano (many layers, long release tails, high
> polyphony) may be **CPU-marginal or cause Oboe xruns** at low-latency buffer
> sizes on armv7. Mitigations: ship a **trimmed SFZ** (fewer velocity layers,
> shorter releases, mono or reduced round-robins), raise the Oboe buffer to
> 3-4 bursts, or lean on the lighter Dexed FM engine for some voices. Measure
> `status.cpu` / `status.xruns` from the WS heartbeat before committing to a
> patch set.

---

## Prerequisites (none installed on the authoring machine)

| Component | Needed | Install |
|-----------|--------|---------|
| Java | OpenJDK 17 | `brew install openjdk@17` (not symlinked to PATH; use `JAVA_HOME`) |
| Android SDK | Platform 33 | Android Studio, or `sdkmanager "platforms;android-33"` |
| Android NDK | **NOT installed** | `sdkmanager "ndk;26.1.10909125"` (then match `ndkVersion` in `app/build.gradle`) |
| cmake | **NOT installed** | `sdkmanager "cmake;3.22.1"` |

Set `sdk.dir` in `app/local.properties` to your SDK path
(e.g. `/Users/<you>/Library/Android/sdk`).

> **Future builder must:** (1) install the NDK + cmake above, (2) set
> `ndk.dir`/`sdk.dir` correctly, (3) set `android.ndkVersion` in
> `app/build.gradle` to the NDK version actually installed, (4) vendor
> sfizz/dexed (see below) before audio will be anything but silence.

---

## Build

**The verified recipe (re-confirmed 2026-07-21, versionCode 22):**

```bash
cd _extensions/piano-bridge/app
echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties   # gitignored; must exist
export JAVA_HOME=/opt/homebrew/opt/openjdk@11/libexec/openjdk.jdk/Contents/Home
./gradlew :app:testDebugUnitTest      # unit tests — no NDK, no third_party needed
./gradlew :app:assembleDebug          # → app/build/outputs/apk/debug/app-debug.apk
```

Output: `app/app/build/outputs/apk/debug/app-debug.apk`.

> **Use `./gradlew`, NOT the `gradle` on your PATH.** A modern Homebrew `gradle`
> refuses this build outright — *"Gradle requires JVM 17 or later"* — while the module
> targets `JavaVersion.VERSION_11`. The wrapper pins Gradle 7.5.1, which is correct
> with JDK 11. `JAVA_HOME` must point at **openjdk@11**; JDK 17 is not
> interchangeable here despite what older revisions of this section claimed.

> **`local.properties` must exist and is gitignored** (`app/.gitignore`). It carries
> only `sdk.dir`. A fresh clone or worktree has no such file and the build fails
> before it starts. Never commit it.

> ⚠️ **A fresh git worktree cannot run `assembleDebug`.** `third_party/` is gitignored
> (`app/src/main/cpp/.gitignore:1`), so the vendored ~445 MB sfizz tree exists **only
> in the main checkout**. In a worktree CMake fails at
> `add_subdirectory(third_party/sfizz)` (`CMakeLists.txt:44`) with
> `[CXX1429] … Configuring incomplete`. Symlink it from the main checkout:
> ```bash
> ln -s /path/to/main/checkout/_extensions/piano-bridge/app/app/src/main/cpp/third_party \
>       app/src/main/cpp/third_party
> ```
> **`:app:testDebugUnitTest` is unaffected** — the JVM unit tests need no NDK and no
> `third_party`, and run fine in a bare worktree. Only the APK build needs the symlink.
>
> The symlink is gitignored and safe to leave in place. (`cpp/.gitignore` carries both
> `third_party/` and a bare `third_party` — the directory-only form does **not** match
> a symlink, so the bare entry is what covers the worktree case. Keep both.)

> **Historical note (superseded):** a 2026-07-02 revision of this section claimed the
> checked-in `gradle-wrapper.jar` was "truncated (46 KB)" and told you to invoke the
> extracted Gradle distribution directly. That was a misdiagnosis — 46,175 bytes is
> the *normal* size for this jar, and `./gradlew` works. Use the wrapper.

> **Always bump `versionCode` in `app/app/build.gradle` on every build** — the
> self-update path (below) rejects an APK whose `versionCode` is not strictly greater
> than the installed one. Current shipped build: **versionCode 24 / versionName
> `1.16-rearm-clears-persisted`** (SM-T590, 2026-07-21).

### Unit tests

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@11/libexec/openjdk.jdk/Contents/Home
./gradlew :app:testDebugUnitTest                        # all
./gradlew :app:testDebugUnitTest --tests '*KioskSettingsTest*'   # one class
```

> **`org.json` is a STUB on the unit-test classpath.** `android.jar`'s `org.json` is
> stubbed, and this module sets `unitTests.returnDefaultValues = true`, so those stubs
> silently return defaults instead of throwing — `new JSONObject("{\"a\":1}").length()`
> evaluates to `0`. Any JSON-parsing test would "pass" against a no-op. The module
> therefore carries a **test-only** `org.json:json` dependency; AGP appends the
> mockable `android.jar` last, so the real implementation wins in tests while the APK
> keeps using Android's own `org.json`. Don't remove it.

## Install

```bash
adb -s <ip:5555> install -r app/app/build/outputs/apk/debug/app-debug.apk
adb -s <ip:5555> shell am start -n net.kckern.pianobridge/.MainActivity
```

`MainActivity` starts `PianoBridgeService` (a regular started service) and shows
a status screen with a "Restart service" button for debugging.

**After a *fresh* install** the app sits in Android's "stopped state" and will NOT
receive `BOOT_COMPLETED` until it is launched once — so always run the
`am start …MainActivity` line above after installing, or the bridge won't auto-start
on the *next* reboot. (Once launched, boot-survival is permanent — see below.)

Future upgrades **do not need ADB at all** — see *Self-update* below.

## Push instrument assets

Samples (SFZ + wavs) and DX7 `.syx` banks live on-device under
`/sdcard/piano-instruments/<id>/`. The WS `preset.load.spec.asset` path is
resolved relative to this root (with a `..` / absolute-path guard):

```bash
adb -s <ip:5555> push ./my-grand /sdcard/piano-instruments/grand
# then a spec with { "asset": "grand/grand.sfz", "engine": "sfizz" } resolves to
# /sdcard/piano-instruments/grand/grand.sfz
```

---

## Vendoring sfizz / dexed (turning on real audio)

The engines compile to silence until their libraries are present:

1. **sfizz** — clone into `app/src/main/cpp/third_party/sfizz`, then in
   `app/src/main/cpp/CMakeLists.txt` uncomment the `add_subdirectory(third_party/sfizz)`,
   `target_link_libraries(... sfizz::sfizz)`, and
   `target_compile_definitions(... HAVE_SFIZZ)` block. `SfizzEngine.cpp`'s real
   path (`#ifdef HAVE_SFIZZ`) calls `loadSfzFile`, `renderBlock`, `noteOn`, etc.
2. **dexed / MSFA** — vendor the MSFA sources into
   `app/src/main/cpp/third_party/dexed/msfa`, uncomment the `msfa` static-lib
   block + `HAVE_DEXED`. `DexedEngine.cpp` reads the `.syx` bank and (once
   enabled) unpacks the selected `patch` voice.

Both guards default OFF so the `.so` links cleanly today.

---

## WebSocket control protocol (port 8770)

This MUST stay byte-for-byte compatible with the already-shipped frontend
(`frontend/src/modules/Piano/PianoKiosk/usePianoVoiceBridge.js` +
`instrumentSpec.js`). The browser is the config authority; `preset.load` ships a
fully-resolved spec.

### Inbound (browser → APK)

| `type` | Fields | Action |
|--------|--------|--------|
| `engine.start` | — | open Oboe stream / start engine |
| `engine.stop` | — | stop Oboe stream |
| `preset.load` | `spec` (see below) | build + load engine, resolve `asset` under instruments dir |
| `param.set` | `path`, `value` | generic dotted-path param (e.g. `reverb.mix`) |
| `panic` | — | all-notes-off |
| `note.on` | `note`, `velocity` | **relay fallback** → engine noteOn |
| `note.off` | `note` | **relay fallback** → engine noteOff |

`preset.load.spec` fields (exact names from `instrumentSpec.js`):
`id, name, engine, asset, patch, gain_db, transpose, tune, velocity_curve, reverb, eq, chorus`.
(`reverb`/`eq`/`chorus` may be `null` or objects; the APK currently consumes
`reverb.mix`, and flattens the rest into `param.set` territory.)

### Outbound (APK → browser)

| `type` | Fields | When |
|--------|--------|------|
| `ready` | — | on client connect |
| `status` | `engine` (`running`\|`stopped`), `preset` (id\|null), `cpu`, `xruns` | ~1 s heartbeat |
| `error` | `code`, `msg` | on any failure |
| `note.on` | `note`, `velocity`, `t` | live MIDI fan-out (for browser visualizers and grading) |
| `note.off` | `note`, `t` | live MIDI fan-out |

`t` (payload **p20+**) is the epoch ms of the MIDI event, converted from the
`MidiReceiver.onSend` timestamp (`System.nanoTime()` base) as
`currentTimeMillis() - (nanoTime() - ts)/1e6`; a zero timestamp yields receipt
time. The kiosk stores a note under `t` when it is within 1 s of receipt, else
under receipt time with a sampled `piano.input.untimed` warn
(`frontend/src/modules/Piano/PianoKiosk/noteTime.js`). Payloads before p20 omit
`t` and behave as before. Delivery lag (receipt - `t`) is logged as sampled
`piano.input.bridge-lag`.

Rich transport logging at every transition uses `Log` tag **`PianoBridge-WS`**
(client connect/disconnect, each inbound message type, parse errors). Core
service/engine logs use tag **`PianoBridge`**.

---

## Fan-out risk (open question — must verify on hardware)

The APK reads the BLE-MIDI piano via `MidiManager`. **Can Chromium (the kiosk
browser) AND this APK both open the same BLE-MIDI device simultaneously?** BLE
GATT connections and Android's MIDI device ownership may not permit two
consumers. Two strategies are scaffolded:

1. **APK-reads-MIDI (preferred):** the APK owns the BLE-MIDI input and fans
   notes out to the browser as `note.on`/`note.off` for visualizers. The browser
   does NOT open Web MIDI for the piano.
2. **Relay fallback:** if the APK can't get the BLE device (browser already owns
   it, or vice versa), the browser reads Web MIDI and relays notes to the APK via
   inbound `note.on`/`note.off`. The synth still runs natively.

Decide which after testing whether the two can coexist on the BLE stack. The
default `midi_name` filter is empty (first available input); override via the
`midi_name` string extra on the service start Intent.

---

## Files

```
_extensions/piano-bridge/
├── README.md                  (this file — UNBUILT banner)
├── DESIGN.md                  (architecture)
└── app/
    ├── build.gradle           (root: AGP 7.4.2)
    ├── settings.gradle
    ├── gradle.properties
    ├── local.properties       (sdk.dir placeholder)
    ├── gradlew                (copied from audio-bridge)
    ├── gradle/wrapper/        (copied from audio-bridge)
    └── app/
        ├── build.gradle       (module: applicationId, NDK abiFilters, cmake)
        └── src/main/
            ├── AndroidManifest.xml
            ├── java/net/kckern/pianobridge/
            │   ├── MainActivity.java
            │   ├── PianoBridgeService.java    (core: notify(), MidiManager, WS, START_STICKY)
            │   ├── BootReceiver.java          (BOOT_COMPLETED → startForegroundService)
            │   ├── ScreenWaker.java           (note → FKB screenOn poke; quiet/suppress gating)
            │   ├── Updater.java               (self-update: PackageInstaller session)
            │   ├── InstallReceiver.java       (self-update: launches the confirm dialog)
            │   ├── DeviceConfig.java          (runtime override; wake-policy keys)
            │   ├── KioskWatchdog.java         (page-health: 2s beat/fps + self-heal ladder)
            │   ├── KioskSettings.java         (DESIRED FKB settings table + pure drift detect)
            │   ├── KioskSettingsGuard.java    (60s drift repair; install-hold + disarm)
            │   ├── FkbRest.java               (FKB REST: command/params, listSettings, deviceInfo)
            │   ├── ControlServer.java         (NanoWSD :8770 — WS + /config /update /exec …)
            │   └── PianoEngine.java           (JNI facade)
            └── cpp/
                ├── CMakeLists.txt             (guarded sfizz/dexed blocks)
                ├── Engine.h                   (abstract + VoiceSpec)
                ├── VoiceHost.h/.cpp           (active-engine owner, render src)
                ├── OboeOutput.h/.cpp          (Oboe stream + callback)
                ├── SfizzEngine.h/.cpp         (#ifdef HAVE_SFIZZ, else silence)
                ├── DexedEngine.h/.cpp         (#ifdef HAVE_DEXED, else silence)
                └── native-lib.cpp             (JNI bindings)
```

### Requested display recovery (undeployed p38 candidate, 2026-11-16)

A visible page below 12 FPS for 60 seconds offers a user restart; ordinary renders
cannot reset that observation. Hidden time resets degradation. “Not now” snoozes
for one hour, with monotonic live deadlines and a persisted wall deadline for reload.
`SELF_HEAL_RESTART` remains false. Slow-but-alive pages never get automatic
reload/restart/reboot; genuine dead-page recovery retains its existing reboot caps.
Each disruptive native rung rechecks screen-on, quiet time, game and native
Stop/maintenance permission. Unknown screen or native authority suppresses it.

The existing read-only `GET /kiosk`, compact `/status.watchdog`, and outbound
heartbeat projection expose `deviceId`, `payload`, nullable `bootCount` and
`bootIdentitySource`, native `lastBeatAgoMs`, `beatCount`, `lastVisibility` and
`nativeRecoveryAllowed`. `bootCount` comes from Android `Settings.Global.BOOT_COUNT`;
a denied/missing read yields null, never a process identity. These fields are
observations and cannot grant permission. No browser credential is distributed.

The prompt reads the existing local bridge endpoint before the existing Fully JS
reboot call. Native unknown/Stop or unavailable readback gives a visible failure
and retry; false/throwing/missing reboot also fails visibly. A non-throwing call is
only **requested**. A local correlation record survives page death and contains
only device/boot identity and request time. On remount one read checks recovery;
subsequent checks require a user tap, with no automatic command retries. Verification
requires the same device, a larger known OS boot count, and a visible healthy native
page beat no older than five seconds, within ten minutes of the request. A changed
payload/process or old “recovered” outcome cannot substitute. Failed/CORS-blocked
readback stays unverified while the correlation remains valid. Expired or invalid
correlation is cleared on check or remount and offers an explicit **Retry reboot**.
That state means failed proof, not proof the earlier reboot failed. A fresh attempt
is always user-triggered and re-reads native safety; expiry never reboots a device.
Learner/game persistence remains with its existing owners;
the prompt never resumes content, resets work, or promises unsaved work was saved.

This is source/build evidence only. Native safety remains intentionally UNKNOWN
until reviewed authority integration exists; no recovery permission is provisioned.
Physical Stop durability, device ownership, escape containment, reboot effectiveness,
WebView identity and signing lineage still require the runbook acceptance drill.

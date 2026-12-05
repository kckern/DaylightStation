# playback-hub — Bluetooth Auto-Play for headsets + BT speakers

**Status:** Running on `{env.playback_hub_host}` (Ubuntu mini-PC)
**Last reviewed:** 2026-11-11

---

## Overview

When a configured Bluetooth headset/speaker connects to the hub, the daemon fetches its assigned Plex playlist queue, caches the audio locally, and plays it on loop via mpv into a dedicated per-device PipeWire bluez sink. Saves playback position on disconnect, resumes on reconnect. Supports config-defined independent slots, time-of-day alternate queues, scheduled "fire" events, REST control, and AVRCP headset-button forwarding to mpv.

Renamed from `headset-hub` to `playback-hub` on 2026-05-27 to reflect that the rig now drives non-headset BT outputs too (10-SYNC speaker bulb in slot 5).

---

## Architecture

```
Bluetooth device connects (configured headbands, players, or speakers)
        |
        v
playback-hub.sh (monitor loop, gdbus-based BT watcher)
  - on connect: fetch_and_cache → start_playback
  - on disconnect: end_session in FAST mode → SIGKILL mpv first (no IPC) so the sinkless stream can't migrate onto another headset; resume point comes from watchdog-persisted state.json
  - watchdog persists state.json every 5s (quiet save_position) for fast-kill resume accuracy
  - watchdog respawns mpv if it dies while BT is up
  - scheduled_loop fires queues at configured times
        |
        v
mpv (headless, one per slot, IPC socket)
  - --loop-playlist=inf, --pause=no, --volume=<configured>
  - --audio-device=pipewire/bluez_output.<MAC>.1
  - IPC socket at slots/<N>/mpv-socket for control + position
        |
        v
avrcp_dispatch.py (one per slot)
  - reads evdev from BlueZ's per-device AVRCP input node
  - forwards play/pause/next/prev/volume to mpv via JSON IPC
        |
        v
PipeWire bluez5 sink → BT chip → headset speaker
```

External:
- `web.py` (port 8080): dashboard + REST API for slot control, BT pair/unpair, device config edits, peak-meter audio verification
- `sync_config.sh` (cron): pulls `devices.yml` from DaylightStation Dropbox SSOT every 60s

---

## Just works: one word per slot, auto-reconnect, one Fix button

The owner's contract: switch a speaker on and it plays; glance at the hub and
read one true word; press **Fix** and get one plain line back. All three read
BlueZ's ObjectManager over D-Bus (every `Device1` on every adapter — the same
source as `/api/bt/paired`) through `slot_link.py`.

**Status word** (`status` in `/api/status`, coloured on the dashboard, shown on
the DaylightStation admin card):

| Word | When |
|------|------|
| **Playing** | BlueZ says Connected **and** the slot's mpv is alive and not paused |
| **Connected – idle** | Connected, but no player / paused / nothing to play |
| **Speaker off or out of range** | BlueZ holds a bond for the MAC but no link |
| **Not paired** | BlueZ holds **no** bond for the MAC on any adapter (Trusted alone is not a bond — the Yoto) |
| Bluetooth not answering | BlueZ itself couldn't be read — never reported as "Not paired" |

`status_code` is the machine key (`playing|idle|absent|unpaired|unknown`),
`status_detail` one line of why ("reconnecting — 3 tries failed, next in 30 s",
"handed back to other devices — press Fix to take it back", a Fix result).
`reconnect` carries `{wants, reason, misses, next_at}` and `bt_adapter` the
adapter that holds the bond.

**Auto-reconnect** — the daemon starts `slot_link.py keep` (the link keeper;
it replaced the bash `connectivity_loop`). Every 4 s it reads BlueZ once and,
for each slot that **has something to play**, pages its bonded speaker with
`Device1.Connect` on the adapter that holds the bond: every 12 s for the first
minute, then 30 s, then 60 s while it stays away. When the link comes up the
gdbus connect handler resumes the slot's armed override / scheduled queue /
static queue exactly as before. It never pairs, unpairs or removes.

| Slot shape | Chased? |
|------------|---------|
| static `queue`, active schedule window, or a live override | yes |
| `class: public` | only while armed |
| `wind_down` profile | only to resume an **open** session inside `reconnect_seconds` — never to restart a finished one |
| no queue, no schedule (ad-hoc, e.g. the Yoto) | no |
| handed back with `disconnect` (`slots/<N>/.released`) | no — until Fix, a `play`, or the speaker connecting by itself |

Escalation: a missing PSCAN is healed, and after **3 min** of outage the
adapter is power-cycled — at most every 3 min, at most 4 times per outage, and
**only when no other speaker is connected on that adapter** (hci0 hosts two)
and no Fix pairing scan is running on it. One `bt_reconnect_fail` alert per
outage, only when a schedule / override / open session wants the slot.
`InProgress`/`NoReply` from Connect is not a failure: BlueZ is still
connecting, so the caller polls `Connected` for 15 s.

Logs: every attempt is one `bt.reconnect` line in the journal (`result`,
`attempt`, `adapter`, `reason`, `error`, `took_sec`, `next_in`); the 5 MB
`slots/<N>/events.jsonl` ledger keeps the onset, every 30th failure, every
success, `bt.adapter_reset` and `bt.reconnect_recovered` (`misses`,
`outage_sec`) — the per-attempt rate is what used to rotate real events out.
Per-slot keeper state: `slots/<N>/.link.json`. A daemon restart kills any
stale keeper before starting one. Any override (`play`, scheduled fire) clears
a hand-back.

**Fix** — `POST /api/fix/<color|slot>` (dashboard button; DaylightStation's
`POST /api/v1/playback-hub/fix/:color` and the admin card's Fix button call
it). Returns `{ok, code, result, status, status_code, status_detail}`:

1. Clears a hand-back, resets the keeper's backoff and holds the keeper off
   while Fix owns the link (no racing Connects).
2. **No bond** → `"Hold the speaker's pairing button — I'll pair it the moment
   it shows up (watching for 2 min)."` and a background job scans that slot's
   adapter (the one already holding an object for the MAC, else a free one),
   and the moment the speaker is seen in the scan: `Pair` (if BlueZ refuses a
   bare `Device1.Pair`, retried through `bluetoothctl --agent NoInputNoOutput`
   with stdin held open) → `Trusted` → `Connect`. The outcome lands in `status_detail` (`slots/<N>/.fix.json`).
3. **Bonded, not connected** → `Connect`; if the speaker didn't answer,
   power-cycle the adapter (if it has no other live speaker) and try once
   more; still nothing → `"Couldn't reach the speaker (speaker didn't answer)
   — switch it on…"`. A speaker that lost its link key says so instead
   ("forgotten the hub — needs re-pairing").
4. **Connected** → waits up to 25 s for audio to move: unpauses a paused
   player, re-connects the A2DP profile and restarts mpv if its sink is gone,
   restarts a stalled mpv once (the watchdog respawns it and resumes from
   `state.json`). `"Playing: <title>"` only when playback-time advances.

Fix events: `fix.start`, `bt.reconnect` (`attempt=fix`), `fix.unpause`,
`fix.audio_profile`, `fix.player_restart`, `fix.pair_scan`, `fix.pair_found`,
`fix.pair_result`, `fix.result`. web.py is a threaded server, so status keeps
answering while a Fix runs. Tests: `tests/test_slot_link.py` (fixture BlueZ
states, backoff, keeper, Fix, pairing).

---

## Network recovery

An independent root timer can recover IPv4 lease loss and local network failures
without depending on the playback daemon. It checks the LAN, reconnects Wi-Fi
after repeated failures, and escalates to restarting NetworkManager with bounded
commands and cooldown. See [network recovery setup and limits](../../__docs/reference/player/network-recovery.md).

## Cache self-heal tiers

The central cache (`cache/<plex_id>.mp3`, single-writer via `cache_manager.sh`) is kept correct by several background loops, each staggered so they never fire simultaneously:

| Tier | Loop (interval) | What it does |
|------|-----------------|--------------|
| Membership reconcile | `membership_loop` (60s) | Detects when a slot's server-side queue membership/order drifted from what mpv is playing and rebuilds + reloads the playlist (Unit E). |
| HEAD content-change | `head_loop` (60s tick, +30s stagger) | Rolling, **round-robin** HTTP HEAD over the *live* cache set. A bounded batch per tick (`ceil(live / (HEAD_FULL_PASS/MEMBERSHIP_INTERVAL))`, hard-clamped to 12 so it never bursts) spans a full pass in ~`HEAD_FULL_PASS` (900s). If the server's `Content-Length` for a still-cached id changed, the stale file+meta are dropped and re-fetched (`cache.content_changed`). Cursor persists in `.head_cursor` and wraps. |
| Revalidate-on-stall | inside `mpv_watchdog` (5s) | When mpv is alive but `time-pos` has not advanced across two consecutive ticks (~10s) **and is not paused**, the current track is treated as a bad/partial cache file: drop it, `get_cached_path` re-downloads, then `loadlist_replace_preserving_pos` reloads in place (`track.stall` → `cache.revalidate`). Per-id cooldown (`STALL_REVALIDATE_COOLDOWN`, 120s) prevents thrash. Never touches mpv.pid/state.json/respawn — purely additive to the watchdog. |
| Orphan sweep | `sweep_loop` (3600s, +45s stagger) | Ref-counted GC. A file is *live* iff some slot's current `playlist.m3u` references it. Non-live orphans older than `ORPHAN_TTL_DAYS` (7) are deleted; if total cache exceeds `CACHE_MAX_BYTES` (2 GB), non-live files are evicted oldest-atime-first until under cap. The live guard (`grep -qx`) means a referenced file is **never** deleted regardless of age/size. |

---

## Files

| File | Purpose |
|------|---------|
| `playback-hub.sh` | Main daemon — BT monitoring, queue fetch/cache, mpv lifecycle, position save/restore, scheduled fires |
| `web.py` | HTTP server (stdlib only) — dashboard + REST API on port 8080 |
| `avrcp_dispatch.py` | Per-slot evdev → mpv IPC bridge; translates AVRCP button events to mpv commands with volume clamping |
| `slot_link.py` | Status words, the link keeper (`keep`, auto-reconnect), Fix + bounded pairing — see "Just works" above |
| `telemetry_ship.py` | Sends the telemetry spool to the household log store every 5 s (run by the daemon) — see "Observability" |
| `peak_meter.py` | `/api/verify/<color>` peak-meter helper — samples pipewire sink monitor port via `pw-cat` |
| `validate_config.py` | Pre-flight validation of `devices.yml` (schema, MAC format, queue URLs) — called from `playback-hub.sh` on every load |
| `sync_config.sh` | Cron-driven rsync of `devices.yml` from DaylightStation SSOT in Dropbox |
| `test_peak_meter.py` | Unit tests for `peak_meter.py` |
| `devices.json` | Old legacy-format example config (made-up addresses); `devices.yml` itself is gitignored and lives on the box and in the Dropbox SSOT |

### Runtime files (on the hub, gitignored)

```
~/playback-hub/
├── devices.yml             # synced from Dropbox SSOT
├── .devices.runtime.json   # jq-friendly cache of devices.yml
├── .scheduled-state.json   # last-fired timestamps per schedule entry
├── telemetry/
│   ├── spool.jsonl         # events waiting to go to the log store (capped at 2 MB)
│   ├── spool.sending.*     # a batch being sent (a leftover = a run that crashed; sent first next time)
│   ├── dropped.count       # events dropped by the cap or refused, reported as playback-hub.telemetry.dropped
│   └── ship.state.json     # journal throttle while sending fails
└── slots/<N>/
    ├── cache/<plex_id>.mp3
    ├── playlist.m3u        # current playback list, paths point at cache/
    ├── state.json          # {"track": 0, "position": 1234.5}
    ├── mpv-socket          # mpv JSON IPC socket
    ├── mpv.pid             # mpv pid (used by stop_playback)
    ├── mpv.log             # mpv stderr
    ├── avrcp.log           # AVRCP dispatcher events
    ├── playback.lock       # per-slot flock guard for start_playback
    ├── armed.json          # set by scheduled fire / /api/play — drives is_armed_for_play
    ├── .armed.lock         # flock for every armed.json update and disarm
    ├── .cast_reconnect.lock # flock: one cast reconnect ladder or drop hold per slot
    ├── .cast_reconnect.pid # pid of that ladder / hold (read by the cast check)
    ├── .cast_unbonded      # a cast re-pair removed the bond and has not paired it again
    └── cast.log            # output of that ladder / hold
```

---

## Configuration

Production config lives at `data/household/playback-hub/config.yml` in the DaylightStation Dropbox SSOT — the path the household config registry (`shared/contracts/householdConfig.mjs`) declares for this app. `sync_config.sh` rsyncs it to the box every 60s via a systemd timer, reading its rsync source from `SYNC_SRC` in `~/playback-hub/sync.env` on the hub. There is no committed `devices.yml`: that name is gitignored, so a copy in this folder is a local working file only. The committed `devices.json` is an old example in the legacy JSON format (made-up MAC addresses); the daemon and `web.py` still fall back to a `devices.json` on the box when no `devices.yml` exists, but the schema below is the current one.

### Device schema (per slot)

```yaml
devices:
  - slot: 1                              # 1..5
    color: red                           # human label, used in /api/play targets
    mac: AA:BB:CC:00:30:07
    class: private                       # private | public — gates the speaker bulb
    name: musiCozy
    queue: '674397'                      # fallback queue (Plex ratingKey or url)
    shuffle: false
    resume_queue: false                  # default true
    resume_track: false                  # default true
    volume:                              # optional volume clamps
      default: 50
      min: 0
      max: 60                            # ceiling for ambient play: schedules, casts with no --volume, buttons
      explicit_max: 100                  # optional: ceiling for a play that asks for its volume (else max)
    schedules:                           # ordered; first matching window wins
      - start: '07:00'
        end: '21:00'
        queue: plex:675465
        shuffle: true
    label: Bedroom Bulb Speaker          # optional name people see (status `label`); defaults to `name`
    # For class:public slots only:
    ha_entity_id: switch.1_bedroom_main_lights
    cast_volume: 30                      # start volume for a cast that names no --volume (else volume.default)
    cast_max_min: 120                    # a cast that names no --duration ends after this many minutes (else 120)
    cast_reconnect_sec: 60               # a cast whose speaker drops is held open this many seconds for it (else 60)
```

Notes:
- `queue` accepts a bare Plex ratingKey, a `plex:<id>` prefix, or a full URL. The bare form is expanded to `https://daylightlocal.{env.domain}/api/v1/queue/plex/<id>`.
- `class: public` gates playback on a separate "public class enabled" toggle and turns on the linked HA entity when audio is firing.
- A cast (`cmd play`) to a `class: public` slot first reads its `ha_entity_id` through DaylightStation. If the light is off, the hub turns it on and records `lit_by_play: true` in the slot's `.armed.json`; when the session ends (`end_session`: stop, a Bluetooth drop the speaker did not come back from, auto-stop) the hub turns it off again. A hand-back (`cmd disconnect`) leaves it on, because the light powers the speaker the phone is taking back (`cast.light_kept`). A light that was already on is left on, before and after. If the state cannot be read, the hub still turns the light on for a disconnected speaker but does not claim it, so the end of the cast leaves it alone. Each decision is logged as `cast.light` (and `cast.light_restored` at the end).
- A cast to a `class: public` slot ends when its override expires (`cast_max_min`, or the play's `--duration`): the self-check stops mpv, disarms, and restores the light (`cast.expired`), instead of the looping playlist running until Bluetooth drops. A private slot's expired override only disarms.
- A cast to a `class: public` slot whose speaker does not connect, or drops mid-cast, goes through the cast reconnect ladder below.
- `daylight_station` (top level) points the hub at DaylightStation for Home Assistant: `base_url` (required), `ha_call_path` (optional, default `/api/v1/home-automation/ha/call`), `ha_state_path` (optional, default `/api/v1/home-automation/ha/state`; the hub GETs `<ha_state_path>/<entity_id>`), `request_timeout_sec` (optional, default 10).
- A slot can have zero `schedules` (always-on with the fallback `queue`) or any number; the daemon iterates them in order on each refresh and uses the first window currently active.

### Cast reconnect ladder

A public speaker that will not connect after a play, or that drops while a cast is playing, is chased in a fixed order and then given up on. The daemon owns this work: every 5 s (`CAST_CHECK_INTERVAL`) its cast check starts a connect ladder for an armed public slot with no link whose cast has not played yet, and a drop hold for one whose cast has played. A play (`cmd play`, under the web service) only arms. Each arm first gets a wake window (`wake_until` in `.armed.json`) to connect by itself: 20 s for a play (`CAST_PLAY_WAKE_SEC`), `BT_WAKE_TIMEOUT` (60 s) for a scheduled wake, so a cold bulb that boots slowly still plays its alarm. A scheduled wake to a public slot follows the play's light rule (switch on a light that is not on, claim it only if it read off) and hands its wait to the cast check; if the bulb is still not connected after the window, the ladder runs and its one alert ends the wake. One ladder or hold runs per slot, under `flock` on `slots/<N>/.cast_reconnect.lock`, which the kernel releases if the process dies; the holder's pid is in `.cast_reconnect.pid`, which the cast check reads without touching the lock. Output goes to `slots/<N>/cast.log`. A wait for a link polls the Connected flag and runs the settle check only on a live link, cut to the time left, so it ends within a second of its deadline. After a restart the cast check starts the work again, and the counters in `.armed.json` keep it from power-cycling or re-pairing twice. A run stops as soon as its cast ends (stop, expiry) or is replaced (a new play writes a new `cast_id`), or the speaker holds a link (`bt_link_stable`, the connect handler's own gate).

**When a cast has not played yet:**

1. **Page.** The link keeper already pages an armed public slot; the hub also sends one Connect. Wait up to 20 s.
2. **Power-cycle.** Light off, 4 s, on, 15 s to boot, then wait up to 20 s.
3. **Re-pair.** Remove the bond on the speaker's controller, power-cycle it (the 10-SYNC has no pairing button; it only enters pairing mode when it boots with no bond to go back to), then scan, pair, trust and connect on that same controller in one `bluetoothctl` session. The link keeper is held off the slot meanwhile (`.link.json` `hold_until`, which `slot_link.py` keeps and obeys). Wait up to 30 s.
4. **Give up.** Alert `cast_connect_fail` ("<label>: did not connect after page, power-cycle and re-pair") and end the session, which puts a light the cast switched on back off.

**When a playing cast drops**, mpv is killed at once as for any drop, but the cast stays armed:

- If the light reads off, the owner switched it off at the wall: the cast ends and the light is left off (`cast.ended reason=light_off`, `cast.light_kept reason=light_off`).
- Otherwise the cast is held for `cast_reconnect_sec` (default 60) while the speaker is paged. When it comes back, the connect handler restarts the armed queue at the song and position the watchdog last saved (`state.json`, every 5 s, with the song's plex id as `track_id` while the slot is armed). On a public slot inside a cast that has played, this resume happens whatever `resume_queue` / `resume_track` say (those flags only govern a fresh start; private slots always follow them), and the song is found by its id in the rebuilt playlist, so a reshuffled cold reconnect resumes the same song; a song no longer in the list starts the new order from its first track.
- If not, one power-cycle and 20 s more. Still nothing: the session ends, light restored (`cast.ended reason=no_reconnect`). A drop never re-pairs.

A private slot, or a public slot whose cast never played, ends its session on a drop as before.

**The light rule.** The light is read again right before every power-cycle (and so before a re-pair). It is cycled only when the cast switched it on (`lit_by_play`) and it still reads on. If it reads off, its owner switched it off: the cast ends and no Home Assistant call is made; only the cast's first decision, at play time, may switch on a light that reads off. A light someone had on before the cast, or one that cannot be read, is never cycled; that speaker is only paged. If stop is pressed while the light is off mid-cycle, it is not switched back on; if the stop lands with the switch-on, the light is put back off (only if it reads on). A ladder whose cast was replaced by a newer play never switches the light off: the new cast owns it (an off its own cycle had just sent is undone). `end_session` with `keep` touches no light at all, `ha_turn_off_on_stop` included.

**Re-pair safety.** `slots/<N>/.cast_unbonded` is written before the bond is removed and cleared by a successful pair (or by the speaker connecting later). Once the bond is gone the pair attempt always runs, even if the cast is stopped or replaced meanwhile, so a stop never leaves the speaker without a bond. After a stop, a light that reads off is switched on for the pair alone (`cast.light_on_for_repair`) and back off afterwards if it still reads on; a light someone switched on after the stop is left alone. A replaced cast's light is left to the new cast. A failed pair alerts `cast_unpaired` ("<label>: unpaired after a failed re-pair; press Fix on the hub to pair it again"). A marker still there on daemon start or at a self-check, with no ladder running (a re-pair cut short by a restart), raises that alert once.

**Limits.** At most one power-cycle and one re-pair per cast (`cast_power_cycles`, `cast_repairs` in `.armed.json`), so a drop after a ladder has already power-cycled only pages. The re-pair's own power-cycle is part of the re-pair. Every `.armed.json` update and every disarm runs under `flock` on `slots/<N>/.armed.lock`, and an update writes only if the file still exists, so a stop is never undone.

**Logs.** Each step is `cast.reconnect step=page|power_cycle|repair result=ok|fail|skipped took_sec=<n>` (a skip carries `why=done_once|light_off|not_our_light|no_bond`); a hold is `cast.hold`, a run cut short `cast.reconnect_stopped`, the bond steps `cast.unbonded`, `cast.light_on_for_repair`, `cast.repaired result=ok|fail`, `cast.unpaired`, a resume inside a cast `resume.mid_cast`, the end `cast.ended reason=no_connect|light_off|no_reconnect`. Tests: `tests/test_cast_reconnect.sh`, `tests/test_slot_link.py` (hold).

### Wind-down sessions

An optional device profile plays its primary `queue` in order once, then stops
and releases Bluetooth after natural completion. Pressing **Next** on the final
primary track switches to the shuffled fallback instead. All Next controls
(headband, dashboard, remote API) use the same transition.

```yaml
queue: '100001'              # ordered primary playlist
shuffle: false
resume_queue: false
resume_track: false
wind_down:
  fallback_queue: '100002'   # shuffled and looped after manual skip past primary
  max_session_seconds: 18000 # wall-clock maximum across both phases, including pause
  reconnect_seconds: 120    # shorter dropouts resume the same session
```

The first connection starts primary track 1 at position zero. A dropout of at
most `reconnect_seconds` resumes the phase/position and original deadline; a
longer disconnection starts a fresh primary session. Intentional completion,
manual stop, and timeout latch the session off: a new connection after the
reconnect window is required to start again. Restarting services cannot clear
that latch or extend the deadline. A remote Play resumes an active profile; it
does not replace its queues or reset the deadline.

Profile playlists are cached as complete phase snapshots; primary download
failure refuses playback rather than silently removing a wind-down track.
Periodic queue refresh does not reorder or replace an active profile snapshot.
Do not combine profiles with continuous schedules, alternate queues, or bumpers.
Devices without a profile retain their existing looping and recovery behavior.

`session_policy.py` owns locked, atomically replaced `slots/<N>/session.json`.
`wind_down.lua` distinguishes natural EOF from manual Next and checks the
fixed deadline while mpv is running. A separate daemon loop releases Bluetooth
on terminal sessions even if mpv has exited. Status includes the session phase,
start, deadline, and terminal reason; phase transitions enter `events.jsonl`.
Deploy **both new files** alongside the updated daemon, dispatcher, validator,
and web server before enabling the profile in household config.

Stopping and Bluetooth disconnection are software actions. Physical headband
power-off depends on its firmware's inactivity behavior and must be checked on
the actual device; no direct hardware power-off command is assumed.

Verification: `python3 -m unittest discover -s _extensions/playback-hub -p 'test_*.py'`
and, from this module directory, `lua test_wind_down.lua`.

### Adding a new device

Web UI: `http://{env.playback_hub_host}:8080` → Bluetooth tab → Scan → Pair → Add → set queue.

Manually:
```bash
ssh {env.playback_hub_host}
# Pair via bluetoothctl using the right controller (each headset bonds to one)
echo -e "select <CTRL>\nscan on\npair <MAC>\ntrust <MAC>\nconnect <MAC>\nquit" | bluetoothctl
# Edit devices.yml in Dropbox; sync_config.sh will pull it to the box
```

---

## Bluetooth controllers

The hub has multiple BT controllers (one Intel onboard + several Realtek/Edimax dongles) because Intel + this driver can't sustain more than one A2DP sink. Each headset is bonded to a specific controller; rebinding to a different one requires unpair + re-pair. The daemon doesn't care which controller, but `bluetoothctl` operations must `select <CTRL>` first.

---

## Queue API Contract

The `queue` URL must return JSON in this format:

```json
{
  "items": [
    { "contentId": "plex:595102", "title": "Felix Lullabye", "mediaUrl": "/api/v1/proxy/plex/stream/595102" }
  ]
}
```

The daemon strips the `plex:` prefix to derive the cache filename, prepends the API base URL to `mediaUrl`, and downloads the stream. Files are validated (size + audio content) before being added to `playlist.m3u`.

If the API is unreachable, the daemon falls back to the existing cached `playlist.m3u` — fully functional offline after first cache.

---

## REST API (web.py on :8080)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `GET` | `/api/status` | Per-slot connected/playing/title/position/duration/volume |
| `GET` | `/api/devices` | List configured devices |
| `POST` | `/api/devices` | Add device |
| `PUT` | `/api/devices/<slot>` | Update device config |
| `DELETE` | `/api/devices/<slot>` | Remove device |
| `POST` | `/api/playback/<slot>/<action>` | `toggle` / `play` / `pause` / `next` / `prev` |
| `POST` | `/api/playback/<slot>/seek` | `{seconds}` (a number ≥ 0): jump to that point in the current track. 409 when nothing is playing |
| `POST` | `/api/playback/<slot>/jump` | `{index}` (0 up to the playlist length − 1): play that queue entry |
| `POST` | `/api/playback/<slot>/volume` | `{volume}`: set the volume, held inside the slot's `volume.min`/`volume.max` (0–100 when unset); answers the volume actually set |
| `POST` | `/api/playback/<slot>/stop` | No body. Ends the session through the daemon (`playback-hub.sh cmd stop <color>`), same as `/api/play` with `action: stop` |
| `GET` | `/api/queue/<slot>` | `{ok, slot, current, items: [{index, plex_id, title}]}` from mpv's playlist; `current` is the playing entry's index or null, `plex_id` null for non-Plex files. 409 when nothing is playing |
| `POST` | `/api/play` | Remote dispatch from DaylightStation — `{action,target,content_id,volume,duration_min,resume_previous,shuffle,start}` (target = color, comma list, "all", "all-private", "all-public"). Answers at once with what applied and why each speaker skipped: see **Play answers** below |
| `GET` | `/api/features` | `{features: ["shuffle","start","skip_reasons","fast_play"]}`: what this hub's `/api/play` understands, for a caller deployed separately |
| `GET` | `/api/verify/<color>` | Peak-meter audio-flow check (sink monitor sample) |
| `GET` | `/api/bt/scan` / `/api/bt/paired` | BT discovery / known-device list — see below |
| `POST` | `/api/bt/pair` / `/api/bt/unpair` | `{mac}` |
| `POST` | `/api/service/restart` | Restart the playback-hub daemon |
| `POST` | `/api/fix/<color\|slot>` | Fix: reconnect → restart player → replay, or bounded pairing; `{ok, code, result}` |

The DaylightStation backend drives `/api/playback/<slot>/*` and `/api/queue/<slot>`
for remote control: a phone or Media-app remote pressing pause, next, previous,
seek, volume, a queue jump or stop on a `speaker-<colour>` device goes through
the device session API to these routes (`HubSessionControl`), and the backend
reads `/api/queue/<slot>` (at most every 15 s, and on each track change) to list
the speaker's tracks in its session. `/api/status` carries `track_id`, the playing
file's Plex id (its cache name `<id>.mp3`; null for anything else). `slot_status` reports `now_playing` as soon
as a file is loaded, with `title` only once mpv has one, and `mpv_command` skips
mpv event lines that arrive ahead of a reply.

**Explicit volume.** A `play` sent with `volume` (a phone dial, a cast that
names its level) is explicit intent to listen: that session's ceiling is
`volume.explicit_max`, for the start volume, the speaker's buttons and the
`volume` command, so it stays where it was asked. Everything else stops at
`volume.max`, and a cast that names no volume starts at `cast_volume`. The
armed play records which it was (`volume_explicit` in `.armed.json`).

**`/api/play` timing and volume.** A `play` returns once the slot is armed (well under a second); the speaker is paged, its light switched on through Home Assistant when it is a `public` slot with no link, and mpv starts after the first `LAZY_PRIME_COUNT` tracks are cached. Measured 2026-12-01 on the 10-SYNC bulb with a 350-track playlist: first sound 12 s after the request (it was about 4 minutes while the queue was read with one `jq` per field per track). The rest of the queue streams in behind. `volume` is the start volume whether or not mpv is already running, clamped to the slot's `volume.min`/`volume.max`; with no `volume` the slot's `volume.default` applies. Tests: `tests/test_rebuild_playlist.sh`, `tests/test_armed_start_volume.sh`.

### Play answers

`playback-hub.sh cmd` prints one JSON line and exits 0 whenever it ran:

```json
{"ok": true, "action": "pause", "applied": ["grey"],
 "skipped": [{"color": "red", "reason": "not_playing",
              "message": "Red band isn't playing anything to pause."}],
 "applied_count": 1, "skipped_count": 1}
```

`message` is a plain sentence naming the speaker by its `label` (else `name`).

| `reason` | When |
|----------|------|
| `unknown_target` | No device has that color (or a group has no devices) |
| `session_ended` | A wind-down slot whose session has ended |
| `not_allowed` | A wind-down slot whose policy refuses a play now |
| `not_playing` | `pause` / `next` / `prev` / `volume` with no mpv running |
| `failed` | mpv would not take the command, BlueZ refused a `disconnect`, or the wind-down policy errored |
| `bad_request` | `play` with no `content_id`, `volume` with no number |
| `unknown_action` | An action the hub does not have |

There is no `released` reason: no command is refused because a speaker was handed back (a `play` takes it back).

`web.py` answers **200** when anything applied, **404** when every target was `unknown_target`, **409** otherwise, all with that body; **504** when the command ran past 70 s, **500** only when it crashed or printed no JSON. `applied` means the command was accepted (a `play` armed the slot), not that sound is coming out: `/api/verify/<color>` is the audio check.

**A play answers at once.** It arms the slot in one locked write and returns. A light claim (`lit_by_play`, with its pending marker) held by the live cast it replaces carries over inside that same write (`_arm_write_unlocked`), so a claim landing a moment before the arm is never lost. The rest runs in one detached job per slot (`play_job`, started by `cmd_detach`): stdin, stdout and stderr on the slot's `cast.log` and every inherited descriptor closed, so the web request's pipe closes when `cmd` exits. A newer play kills the slot's older job first (`cast.play_job result=replaced`), and each step re-checks the `cast_id`.

- **Light, claim first** (`cast_light_claim_first`). A session end's light-off in flight (`.light_off_pending`, below) reads as off: the job claims the light, waits for the off to land (up to `CAST_LIGHT_OFF_WAIT_SEC`, 40 s) and turns it back on. A light that reads off is claimed under the armed lock (`lit_by_play: true`, `light_pending`, `light_pending_at`) before `turn_on` is called; no claim (the cast was stopped or replaced meanwhile) means no `turn_on`. A failed `turn_on` puts the claim back as it was (`cast.light_failed`). A stop during the `turn_on` ends with the light off. A job killed mid-way errs toward "off at the end", right for a light that read off.
- **Pending light vs the ladder.** While `light_pending_at` is under `CAST_LIGHT_PENDING_MAX_SEC` (90 s) old, the cast check starts no ladder or hold for the slot (the wait runs past `wake_until`) and `cast_light_check` does not read "off" as the owner switching it off. An older marker is cleared and logged as `cast.light_pending_expired`.
- **Reload only the player live at the tap.** `cmd play` passes the mpv pid it saw. The job re-fetches and `loadlist`s only while that same mpv runs (`mpv.pid` unchanged), under the slot's `.play_job.lock`, re-checking the cast inside it. No mpv at the tap: the daemon's connect/watchdog path starts the cast and the job never reloads.

Events: `cast.armed` (cast_id, queue, shuffle, start), `cast.play_job` (result `loaded`, `superseded`, `replaced`, `ended` or `skipped`, step), `cast.light`, `cast.light_failed`, `cast.light_pending_expired`. Test: `tests/test_play_answers.sh`.

**A stop answers at once too.** `cmd stop` disarms and stops mpv, then runs the light-off (`ha_turn_off_on_stop`, or the cast's claim) detached. Every session end's light-off begins under the armed lock: if a new play has armed the slot, the off is skipped and that play inherits the claim (`cast.light_handed_over`); otherwise `.light_off_pending` is written (stale after `CAST_LIGHT_OFF_PENDING_MAX_SEC`, 60 s), the off is sent and the marker cleared. The turn_off retries on its own (`ha_turn_off_guarded`) and reads the light before each retry: off means the earlier call landed (`cast.light_off_landed`); on while the slot is armed again means the light is not the ended session's to switch off (`cast.light_off_abandoned`). `disconnect` still waits up to 25 s for BlueZ's Disconnect. Tests: `tests/test_cast_light_restore.sh`.

**`shuffle` and `start` belong to the cast.** The backend owns shuffling. `shuffle` (bool) and `start` (a content id such as `plex:582033`) are stored in `.armed.json`; the queue URL built for the armed slot (`armed_queue_url`) gets `shuffle=true` when it is true and `start=<URL-encoded id>` (`plex%3A582033`) when set. `url_add_param` joins with `?` or `&` and replaces a key already in the URL, never duplicating it. When the armed `shuffle` or `start` field is present, the hub never shuffles that playlist itself (`effective_shuffle`); with neither, the device config's `shuffle` applies as before. Shuffled, the backend puts the `start` item first; in order, it keeps the order and names it by `startIndex`, and for a URL carrying `start=` the hub primes and plays that item first (`playlist.start_rotated`), records the natural order in `.playlist_order`, and when the download finishes puts `playlist.m3u` back in that order around the playing track (`playlist_restore_order`, `playlist.order_restored`; the reconcile keeps the track and its position), so it runs on to the real end. A warm reconnect reuses the cached playlist; a cold one refetches the same URL and resumes by track id.

**Features.** `GET /api/features` lists `shuffle`, `start`, `skip_reasons` and `fast_play`. `/api/status` stays a bare per-slot list (existing readers index it), so the features are on their own route; a hub without the route answers 404, which means none of them.

**`/api/bt/paired` covers every controller.** It lists each device BlueZ knows as paired, bonded, trusted or connected on ANY adapter (BlueZ ObjectManager via `busctl`, one call), with per-device `paired`/`bonded`/`trusted`/`connected`/`adapter`/`probe`/`source`. While a scan has discovered devices, `busctl --json` GetManagedObjects exits 1 with no output (systemd 255), so it then reads each `/org/bluez/hciN/dev_*` path with `busctl get-property` (`source: "dbus-tree"`). If D-Bus is unavailable it falls back to `bluetoothctl` (default controller only), probing `info` concurrently under an overall budget; a probe that times out keeps its device with `probe: "timeout"` and `null` flags — never read a missing answer as "unpaired". `/api/bt/scan`'s `paired` flag comes from the same inventory. Tests: `tests/test_bt_inventory.py`.

---

## Observability

Every hub event reaches the household log store, so what the hub and its speakers
did can be read without logging in to the hub.

| Where | What | Kept |
|-------|------|------|
| journal (`journalctl --user -u playback-hub`) | one human line per event, plus `log` lines and the shipper's own status | journald |
| `slots/<N>/events.jsonl` | slot events as `{ts, evt, slot, k: v}` | rotated at 5 MB |
| log store, `context.source:playback-hub` | every `logev` event (slot or not), every alert, every `web.py` remote action, and a once-a-minute summary | the store's retention |

**How events get there.** `logev` and `dispatch_alert` in `playback-hub.sh`, and
`spool_event` in `web.py`, append one line per event to `telemetry/spool.jsonl`,
already in the client-log shape. The append is a single short write, so the daemon's
loops, its subshells and `web.py` never interleave, and it never fails or blocks the
caller (an unwritable spool just loses the line). The daemon's `telemetry_ship_loop`
runs `telemetry_ship.py --once` every 5 s: it renames the spool away and POSTs it to
`{daylight_station.base_url}/api/v1/client-log` with `source: "playback-hub"` and
`X-Daylight-Device: playback-hub`, in batches of at most 200 events and 120 KB. When
the base does not answer, it tries the LAN fallback (`PLAYBACK_HUB_API_FALLBACK`) once
and keeps using it for that run.

**Event shape.**

```json
{"event": "playback-hub.cast.reconnect", "level": "info", "ts": "2026-12-01T09:30:00-07:00",
 "data": {"step": "page", "result": "ok", "took_sec": "6", "slot": "3"},
 "context": {"app": "playback-hub", "component": "slot-3", "slot": "3",
             "color": "blue", "label": "Kitchen"}}
```

- `event` is `playback-hub.<evt>`: the `logev` name (`cast.light`, `cast.reconnect`,
  `bt.connect`, `track.start`, `playback.heartbeat`, …), `alert.<event>` for an alert
  (`data.severity`, `data.message`), `web.seek|jump|volume|stop|play|fix` for `web.py`
  (`data.status`, `ok`, `ms`, `error`, and for `/api/play` `action`, `target`,
  `content_id`, `shuffle`, `start`, `applied`, `skipped`, `applied_colors` and
  `skip_reasons` as `color:reason,...`).
- `data` values are strings; a value over 500 characters is cut and ends in `...`.
- `level`: an alert's severity (`critical` → `error`, `warning` → `warn`); a `logev`
  event whose name holds `fail`, `error` or `unpaired`, or with `result=fail` (a failed
  `cast.reconnect` step) → `warn`; a `web.py` answer
  4xx → `warn`, 5xx → `error`; everything else `info`.
- `context.component` is `slot-<N>` for a slot event, else the tag (`alert`, `web`,
  `window`, `sweep`, …). `color` and `label` (the device's `label`, else its `name`)
  are read from the config once per slot per process.

**The window.** Once a minute the daemon logs `playback-hub.window`: `uptime_sec`,
`slots`, and per configured slot `s<N>_color`, `s<N>_label`, `s<N>_bt`, `s<N>_playing`
(mpv alive), `s<N>_paused`, `s<N>_armed`, `s<N>_volume` (one mpv IPC round trip per
live slot). Events are stamped when they happen, so an outage of the link home fills
in late once it is back; a gap in the windows that never fills means the daemon was
down, or the spool cap dropped them (see below).

**Highest-rate events.** `playback.heartbeat` (one per live slot every 3 min),
`track.start` (one per track per playing slot), `playback-hub.window` (one a minute),
the `bt.*` events during a flapping link, and `cast.reconnect` steps during a ladder.
In steady state with every slot playing that is a few events a minute per slot.

**Cap and drops.** While the log store cannot be reached the events wait in the
spool. Past 2 MB the oldest are dropped; the count goes to `telemetry/dropped.count`,
and the next successful send begins with one `playback-hub.telemetry.dropped`
`{count}` (warn), after which the count resets. A request the backend refuses as too
large (413) is split; a single event still refused is dropped and counted the same
way. Events that were not sent go back ahead of anything written meanwhile, so order
is kept. The backend's ingest rate limiter (per client, component and event name)
applies as for any client; a long backlog of one event name sent at once can lose
part of it there.

**Reading them** (`{env.log_store_url}` as in the repo's CLAUDE.md):

```bash
# What the hub did in the last hour, by event
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=context.source:playback-hub AND _time:1h | stats by (_msg) count()'

# Every cast reconnect step (page, power-cycle, re-pair) and its result
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=context.source:playback-hub AND "playback-hub.cast.reconnect"'

# Per-slot state, once a minute
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="playback-hub.window" AND _time:15m'
```

Tests: `tests/test_telemetry_spool.sh`, `tests/test_telemetry_ship.py`,
`tests/test_web_remote.py`.

---

## AVRCP (headset buttons)

Per-slot `avrcp_dispatch.py` listens on the evdev node BlueZ creates for each connected headset (`/dev/input/eventN`) and forwards play/pause/next/prev/volume key events to mpv via the per-slot JSON IPC socket. Volume up/down is clamped to the slot's `volume.min`/`volume.max` from `devices.yml`.

This replaces an earlier `mpv-mpris` D-Bus approach which was unreliable across mpv versions.

---

## Audio flow troubleshooting

### #1 cause of "connects but plays nothing": WirePlumber's BlueZ monitor is seat-gated OFF

**Symptom:** headset shows `bt_connected: true` in `/api/status` but `playing: false`,
no mpv process, and `events.jsonl` shows only the priming loop (`cache.repair` /
`playlist.primed`) with **no `mpv.start`**. `busctl … Device1 Connect` fails with
`br-connection-profile-unavailable`; `bluetoothd` logs `a2dp-sink profile connect
failed: Protocol not available`. `mpv --audio-device=help` lists **no `bluez_output`
sink**. This is what broke playback for 8 silent days after the 2026-07-06 reboot.

**Root cause:** WirePlumber 0.4's `scripts/monitors/bluez.lua` only starts the BlueZ
monitor when the user's **logind seat state is `active`** (property
`["with-logind"] = true` in `bluetooth.lua.d/50-bluez-config.lua`). The hub runs as
the **lingering, seatless** `kckern` user (`loginctl show-user kckern` → `State=lingering`,
`Sessions=` empty), so the monitor logs `Seat state changed: lingering` and **never
registers an A2DP MediaEndpoint** → BlueZ has no sink to offer → `start_playback`'s
`resolve_audio_device()` never finds `bluez_output.<MAC>.1` and bails *before* spawning
mpv. If a `gdm` greeter session is up it grabs seat0 and *its* wireplumber makes the
sinks — in gdm's graph, invisible to the kckern-run hub.

**Fix (applied 2026-07-14, durable):**
```bash
# 1. Disable the seat gate. System file (immediate); a .bak is kept.
sudo sed -i 's/\["with-logind"\] = true/["with-logind"] = false/' \
  /usr/share/wireplumber/bluetooth.lua.d/50-bluez-config.lua
# 2. Package-update-proof backstop, owned by kckern. MUST be prefixed 51- (after
#    50-bluez-config sets the table, BEFORE 90-enable-all reads it — a 99- prefix
#    loads too late and does nothing).
cat > ~kckern/.config/wireplumber/bluetooth.lua.d/51-disable-logind-gate.lua <<'EOF'
bluez_monitor.properties["with-logind"] = false
EOF
# 3. No display manager on a headless audio box — stop gdm grabbing the seat.
sudo systemctl disable --now gdm
# 4. Reload and reconnect.
sudo -u kckern XDG_RUNTIME_DIR=/run/user/1000 systemctl --user restart wireplumber
busctl --system call org.bluez /org/bluez/hciN/dev_<MAC_UNDER> org.bluez.Device1 Connect
```
Verify the sink exists: `sudo -u kckern XDG_RUNTIME_DIR=/run/user/1000 mpv --audio-device=help | grep bluez`.

### Watchdog audio-stack recovery

The monitor watchdog does more than respawn mpv. When a connected, scheduled
slot fails to launch repeatedly **and** its expected `bluez_output.<MAC>.1` sink
is absent, it records the failure and, after three failures in two minutes,
restarts the kckern user services `wireplumber`, `pipewire-pulse`, and
`pipewire`. It then probes for the triggering headset's sink for up to eight
seconds. Recovery is serialized across slots and rate-limited to one attempt
per five minutes, so a normal Bluetooth renegotiation or a bad media file does
not cause a service storm.

If two audio-stack recovery attempts fail, the watchdog asks systemd to restart
`playback-hub.service`, with a 30-minute cooldown. The events
`audio.start_failed`, `audio.stack_recovery`, `audio.stack_recovered`, and
`hub.self_recovery` show the escalation path in the slot event ledger and hub
log. Pairing is not changed by this recovery path.

### Critical: don't add `--audio-fallback-to-null=yes` or `PIPEWIRE_PROPS=node.dont-reconnect`

This combination silently silences mpv. On any transient pipewire sink hiccup (which happens normally during BT transport setup), mpv falls back to the null AO and stays silent forever. Status will keep reporting `playing=1` and time-pos will advance because mpv is decoding into the void. The TX bytes on the BT controller will still climb at ~47 KB/s but the actual SBC payload is silence.

A "LANE GUARDRAIL" cleanup added these flags + a disconnect-time `ao-mute=true` IPC write to prevent a sub-second audio bleed window between BT teardown and mpv kill. The cure was worse than the disease — all four headsets went silent. Reverted on 2026-05-28.

### The bleed window: now closed by fast-kill, not by muting

Accepting the bleed window turned out to be wrong — the window is **not** sub-second. On disconnect, `stop_playback` used to run `save_position` (a live mpv IPC round-trip) and then a *graceful* SIGTERM, and orphaned mpvs were observed surviving for minutes. With the bluez sink gone but mpv still alive, PipeWire migrates the orphaned stream onto whatever sink remains — so a disconnecting headset's audio piles onto another *connected* headset (observed: green + blue piling onto yellow).

Fix (2026-05-28, no flags, no IPC mute): the BT-disconnect path calls `end_session … fast` → `stop_playback … fast`, which **SIGKILLs mpv first, before any IPC**, slamming the migration window shut. Resume accuracy is preserved by the `mpv_watchdog` loop, which now persists `state.json` every `WATCHDOG_INTERVAL` (5s) via a quiet `save_position`; the fast path reads that instead of doing a live IPC save against a dead sink. Graceful stops (scheduled window-end, `/play stop`, shutdown) keep the accurate live IPC save since their sink is still alive.

### Cross-bleed detector + narrower reap window (2026-07-17)

The fast-kill above only fires on a *detected BT disconnect*. But the migration also
happens on a **sink-only drop** — the ACL link stays up (`Device1.Connected: true`)
while the A2DP `bluez_output.<mac>` sink flaps out of PipeWire. The gdbus disconnect
handler never fires, so containment falls to the watchdog's per-slot orphan-sink
reaper (`mpv_check_orphan_sink`), which SIGKILLs a slot's mpv once its own sink has
been absent for `ORPHAN_SINK_TICKS` watchdog ticks. Observed live 2026-07-17: a
MusiCozy dropped, its orphaned mpv migrated onto the *surviving* headset, and that
headset played **two overlapping streams** while the dropped one went silent — for up
to `ORPHAN_SINK_TICKS × WATCHDOG_INTERVAL` seconds per flap.

Three changes, all zero-audio-path-risk (no PipeWire routing flags — this deliberately
does NOT repeat the `dont-reconnect`/`audio-fallback-to-null` mistake above):

1. **`ORPHAN_SINK_TICKS` 2 → 1.** Halves the watchdog's per-slot reap window (~10s → ~5s).
   `present=0` already comes from PipeWire's live device list (via mpv IPC), so a single
   absent sample is a real drop, not a stale cache; the worst spurious case (a <5s A2DP
   renegotiation) costs only a brief self-respawn on that one headset, never cross-bleed.
2. **`check_cross_bleed()` — a ground-truth detector.** Parses the actual `pw-link -l`
   graph and, if **any** bluez sink is fed by more than one mpv stream (always a bug — a
   sink has one legit owner), logs `audio.cross_bleed` attributed to the victim slot and
   dispatches a `cross_bleed` **warning alert** once per streak (cleared when the graph
   goes clean). Before this, cross-bleed was inaudible to the daemon — only a human
   wearing both headsets could catch it. Route it to a phone push with
   `alerts.on_cross_bleed: notify` in `devices.yml` (defaults to `log`).
3. **`cross_bleed_guard()` — a fast (1s) active reaper**, a loop SEPARATE from the 5s
   watchdog. Each `CROSS_BLEED_INTERVAL` (1s) it runs the detector, and **only when a
   doubling is actually measured** calls `reap_migrated_orphans()`, which SIGKILLs the
   migrated orphan — the slot whose OWN sink is absent from the live graph while its mpv
   is alive. This shrinks the audible cross-bleed window from ~5s (a full watchdog tick)
   to **~1s**. SAFE BY CONSTRUCTION: a legitimately-playing slot's own sink IS present in
   the graph, so it is never reaped; and the reaper fires only on a measured doubling, so
   a benign sub-second sink blip (no doubling) cannot trigger a spurious reap. The 5s
   watchdog orphan reaper remains as the backstop. Verified live: the 1s guard ran ~30
   ticks with the one connected headset playing and never false-reaped it.

**Phase 2 attempt — null-sink default: TESTED & REJECTED (2026-07-17).** The idea was to
eliminate cross-bleed by making a persistent null "void" sink the PipeWire *default*, so an
orphaned stream (whose bluez target vanished) would migrate to the void (silence) instead of
onto another headset. It was validated live with instrumentation (peak-meter + `pw-link`) and
**failed the same way as the forbidden `dont-reconnect` combo above:** the null default is a
*trap*. A migrated stream parks on the void sink and never returns to its headset — because the
void is a perfectly "valid" sink it's happy to sit on, WirePlumber has no reason to move it
back when the real sink reappears. Within seconds, streams drifted onto the void and all audio
went silent. Rolled back fully (destroy void node, restore default to a real sink, restart
daemon). **Lesson: do not make any always-present sink (null or otherwise) the default as a
migration sink — homeless streams get stuck on it.** The ground-truth takeaway confirmed here:
orphans migrate to *whatever the default sink is* (the original bug landed cross-bleed on
yellow precisely because yellow was the default). The only remaining viable path to *zero*
cross-bleed is a **WirePlumber routing rule** that makes each `bluez_output` sink accept **only
the stream that explicitly targeted it** (reject default/auto-routed links) — leaving mpv and
the default untouched. That is more involved and MUST be developed + tested in a controlled
maintenance window when the headsets are NOT in active household use (live testing during use
proved disruptive and unreliable — headsets get toggled mid-test). Until then, the Phase 1
guardrails (cross-bleed detector + 1s active reaper, ~1s residual window) are the shipped
containment — a rare, ~1s, now-alerted artifact rather than a silent multi-second one.

### Zero-cross-bleed WirePlumber hook — window activation (STAGED, not enabled)

The turnkey literal-zero fix is written and staged at
`contrib/wireplumber/51-bluez-sink-pin.lua` (see its header for the full mechanism and
why the two simpler options fail). It makes each `bluez_output` sink accept **only** the
mpv stream that explicitly targeted it, destroying any foreign migrated link the instant
it forms — leaving mpv and the default sink untouched (so it avoids both the
`dont-reconnect` and null-default traps). It is **not** deployed: enabling it needs a
WirePlumber reload (a brief blip on every connected headset) and a wrong rule can misroute
all headsets, and there is **no offline Lua validation on the hub** — so it must be
validated live. Do this in a window when the headsets are free, not during household use.

```bash
# ACTIVATE (in a maintenance window, headsets available for testing)
scp contrib/wireplumber/51-bluez-sink-pin.lua \
  {user}@{env.playback_hub_host}:~/.config/wireplumber/main.lua.d/51-bluez-sink-pin.lua
ssh {env.playback_hub_host} 'sudo -u kckern XDG_RUNTIME_DIR=/run/user/1000 \
  systemctl --user restart wireplumber'   # ~2-3s blip on connected headsets

# VALIDATE (all must hold before leaving it enabled)
#  a. each connected headset still plays:  curl localhost:8080/api/verify/<color>
#     (or pw-cat monitor peak > 0 on each bluez_output.<mac>.1:monitor_FL)
#  b. reconnect-to-own works: disconnect+reconnect one headset -> it resumes on ITS sink
#  c. no cross-bleed on a drop: with 2+ headsets, drop one -> the others' sink input
#     count stays 1 (pw-link -l), and journalctl shows "bluez-sink-pin: rejecting ..."
#  d. journal has no Lua errors from wireplumber

# ROLLBACK (if any of a-d fails, or audio misroutes)
ssh {env.playback_hub_host} 'rm ~/.config/wireplumber/main.lua.d/51-bluez-sink-pin.lua; \
  sudo -u kckern XDG_RUNTIME_DIR=/run/user/1000 systemctl --user restart wireplumber'
```

Note: `main.lua.d/` files can be clobbered by package updates; the `51-` prefix loads after
`50-*-config`. Re-verify after any `apt upgrade` (same caveat as the seat-gate fix). Until
this is validated + enabled, the shipped 1s active reaper is the containment.

### The mute IPC also persists into fresh mpvs

Sending `ao-mute=true` via mpv IPC just before killing mpv can race the *new* mpv's socket on reconnect. The new mpv comes up already muted with no log indication. If you ever bring back any disconnect-time IPC, make sure the OLD socket is gone *before* the new mpv is spawned.

### `/api/verify` peak-meter — FIXED 2026-07-14 (was a silent false-negative)

`peak_meter.py` used to call `pw-cat --record … --raw`. The `--raw` flag doesn't exist
in `pw-cat` on this PipeWire (1.0.x), so it errored out immediately and `/api/verify`
**always** returned `audio_flowing: false` — a blind sensor that helped the seat-gate
outage above go unnoticed. It now records a short WAV to a temp file (`--format=s16`, no
`--raw`) and parses it with the stdlib `wave` module (see `_wav_peak_amplitude`, unit-
tested in `test_peak_meter.py`). `curl localhost:8080/api/verify/<color>` now returns a
real `peak_dbfs` and a trustworthy `audio_flowing`.

Manual equivalent (ground truth):
```bash
timeout 3 pw-cat --record --target bluez_output.<MAC_UNDER>.1:monitor_FL /tmp/mon.wav
python3 -c "
import wave, struct
with wave.open('/tmp/mon.wav') as w:
    f = w.readframes(w.getnframes())
    s = struct.unpack('<'+'h'*(len(f)//2), f)
    print(f'peak={max(abs(x) for x in s) if s else 0}')"
```

### Guardrail: silent-slot alert (so this never decays unnoticed again)

The outage was invisible for 8 days because nothing *actively* checked for it: a slot
with no mpv emits no heartbeat, and `bt.reconnect_fail` never fires while BT *is*
connected. The `mpv_watchdog` now runs a **silent-slot detector**: any slot that is
BT-connected and should be playing (armed, or a private device in an active schedule
window) but has **no live mpv** for more than `SILENT_SLOT_ALERT_SEC` (300 s) emits a
`playback.silent_slot` event and dispatches a `slot_silent` **warning alert** (once per
outage streak; cleared the instant mpv is alive). Route it to a phone push by setting
`alerts.on_slot_silent: notify` in `devices.yml` (defaults to `log`). This catches the
seat-gate failure mode — and any future "connected but start_playback keeps bailing" —
within minutes instead of days.

### What to check when a slot is silent

1. `curl localhost:8080/api/status` — `bt_connected: true`?
2. `pgrep -af "mpv.*slots/<N>"` — mpv process alive?
3. `echo '{"command":["get_property","time-pos"]}' | socat - ~/playback-hub/slots/<N>/mpv-socket` — time advancing?
4. `echo '{"command":["get_property","ao-mute"]}' | socat - ~/playback-hub/slots/<N>/mpv-socket` — should be `False`
5. `echo '{"command":["get_property","audio-device"]}' | socat - ~/playback-hub/slots/<N>/mpv-socket` — should match `pipewire/bluez_output.<MAC>.1`, not `null`
6. `busctl --system get-property org.bluez /org/bluez/hci<X>/dev_<MAC>/sep1/fdN org.bluez.MediaTransport1 State` — should be `"active"` (transport path varies; find it via `busctl --system tree org.bluez`)
7. `hciconfig hci<X>` — TX bytes climbing at ~40–50 KB/s
8. RSSI: `hcitool rssi <MAC>` — anything worse than ~-65 dBm and through-floor BT may be dropping payloads

If 1–7 look good and you still hear nothing, check the headset's hardware volume button. Some MusiCozy models start at vol 0 after re-pair and the AVRCP absolute-volume sync is one-way (transport `Volume` property is read-only from BlueZ's perspective on these devices).

---

## Playbook

Symptom → what it actually is → what to do. Every entry below was a real
misdiagnosis at least once; the "looks like" column is what it wastes your time
pretending to be.

| Symptom | Looks like | Actually is |
|---|---|---|
| Plays, position advances, no sound | dead headset | stale PipeWire bluez node (§1) |
| Explicit request reverts to the scheduled queue | override ignored | reaper cleared it, or an arm race (§2) |
| A slot never reconnects for days | lost pairing | its dongle is unplugged (§3) |
| A speaker won't take a phone | hub is greedy | hub never disconnects (§4) |
| `/api/status` returns nothing | web service down | one bad ledger line (§6) |

### §1 — "Playing" with position advancing, but silence

The single most misleading failure on this rig. mpv is healthy, `time-pos`
climbs, `ao-mute` is false, `audio-device` is right, the file is fine — and the
speaker is silent. **This is a stale PipeWire node, not hardware.**

**The authoritative signal is the peak meter**, sampled more than once —
`audio_flowing: false` pinned at a floor value like `-80.8` that barely moves
between samples, while `time-pos` keeps climbing:

```bash
for i in 1 2 3; do curl -s localhost:8080/api/verify/<color>; echo; done
```

A healthy slot reads roughly −15 to −35 dBFS and **varies with the music**. One
sample is not enough: a single low reading can just be a quiet passage.

Corroborate against the two layers underneath, and mind the path shape:

```bash
# PipeWire node — exists and mpv is feeding it:
XDG_RUNTIME_DIR=/run/user/1000 pw-dump | \
  python3 -c 'import json,sys;[print((o.get("info") or {}).get("props",{}).get("node.name"),(o.get("info") or {}).get("state")) for o in json.load(sys.stdin) if o.get("type","").endswith("Node") and ((o.get("info") or {}).get("props") or {}).get("media.class")=="Audio/Sink"]'

# BlueZ transport — note the sepN component, it is NOT dev_<MAC>/fdN:
for p in $(busctl --system tree org.bluez |
           grep -oE "/org/bluez/hci[0-9]+/dev_<MAC>/sep[0-9]+/fd[0-9]+"); do
  busctl --system get-property org.bluez "$p" org.bluez.MediaTransport1 State
done
# healthy: s "active"
```

> **Do not grep `dev_<MAC>/fd[0-9]+`.** The transport lives one level deeper, at
> `dev_<MAC>/sep1/fd7`. That pattern matches nothing even on a perfectly healthy
> slot, and the empty result reads as "the transport is gone" — it cost a wrong
> diagnosis of failing hardware on 2026-08-31. A missing transport is only
> meaningful when you looked for it at the right path.

**Fix — release and reconnect.** The `disconnect` action tears the stale node
down (a plain `stop` will not: it kills mpv and keeps the link, so the dead node
survives):

```bash
curl -s -X POST localhost:8080/api/play -H 'Content-Type: application/json' \
  -d '{"action":"disconnect","target":"<color>"}'
# confirm the node is gone — sinks should drop to just auto_null
busctl --system call org.bluez /org/bluez/hci<X>/dev_<MAC> org.bluez.Device1 Connect
curl -s -X POST localhost:8080/api/play -H 'Content-Type: application/json' \
  -d '{"action":"play","target":"<color>","content_id":"<id>"}'
```

Recovery is seconds, and the peak meter should jump to roughly −15 to −20 dBFS
with `audio_flowing: true`.

**Constant flapping is a symptom, not a second fault.** The same slot logged 28
connect/disconnect cycles in 10 minutes, with `bt.connect_unstable` →
`bt.connect_aborted` inside a second, which looks exactly like a dying headset.
After the release-and-reconnect it ran **150 s with zero flaps**. Fix the audio
path before concluding anything about the hardware.

**Two dead ends to skip.** `ConnectProfile` on the A2DP sink UUID returns
`br-connection-unknown` in this state — that is the profile being half-attached,
**not** proof the headset stopped offering A2DP, and it tempts you into
condemning good hardware. And ruling out the audio file is cheap, so do it
before blaming the device:

```bash
ffmpeg -hide_banner -nostats -i ~/playback-hub/cache/<id>.mp3 -af volumedetect -f null - 2>&1 | grep mean_volume
# healthy content is around -15 dB; compare against a track you know plays
```

### §2 — An explicit request reverts to the scheduled queue

Two distinct causes; check which one applies before changing anything.

**Cause A — the reaper cleared the override.** Historic: `selfcheck_loop` deleted
any `.armed.json` older than 5 min whose mpv wasn't running. During a BT flap mpv
is *always* momentarily gone, so a 30-second dropout cancelled the request and the
next reconnect fell back to the schedule. Fixed — an override is now temporary but
**time**-bounded:

```jsonc
{ "queue": "675431", "armed_at": …, "expires_at": …, "played": true }
```

`expires_at` comes from `--duration`, else `OVERRIDE_TTL_MIN` (120 min). Once
`played` is true, **only expiry** ends it. The never-played sweep additionally
requires the headset to be disconnected, so a genuinely failed wake is still
cleaned up. Files with no `expires_at` (legacy) never expire on age alone.

**Cause B — an arm/reconnect race.** If the slot reconnects and starts mpv
*before* your arm lands, it comes up on the scheduled queue and the membership
reconcile pins it there. Seen live: connect at `21:33:00`, `mpv.start` at
`21:33:09`, arm at `21:33:21` → ambient queue won.

**Tell them apart, then fix:**

```bash
cat ~/playback-hub/slots/<N>/.armed.json     # empty => Cause A; right queue => Cause B
grep -E "mpv.start|bt.connect" ~/playback-hub/slots/<N>/events.jsonl | tail -5
```

For Cause B just re-issue the play against the now-live mpv — it takes the
`loadlist` override path and applies instantly. Confirm by the playlist, never by
the API's `applied:1`, which only means the command dispatched:

```bash
grep '^#EXTINF' ~/playback-hub/slots/<N>/playlist.m3u | head -3
```

### §3 — A slot that never reconnects (check the dongle before re-pairing)

**One BT controller per slot.** A slot that has failed to reconnect for days is
usually an **unplugged dongle**, not a lost bond. Slot 2 sat dark for 35 days and
17,280 `bt.reconnect_fail` events with its pairing perfectly intact — its adapter
simply wasn't attached. It resumed playing the instant the dongle enumerated, with
no pairing step. **Count adapters against slots first:**

```bash
lsusb | grep -c 7392:c611          # Edimax dongles present
hciconfig | grep -cE '^hci[0-9]+'  # controllers the kernel sees
```

**`bluetoothctl select` does not persist across invocations.** Each run is a fresh
session, so `bluetoothctl -- select X` followed by a separate `bluetoothctl devices`
reports the **default** controller every time — which makes four paired headsets
look like one. Use the per-adapter check instead:

```bash
for h in $(hciconfig | grep -oE '^hci[0-9]+'); do
  printf '%-6s ' $h; hcitool -i $h con | tail -n +2; echo
done
```

Depth in the USB tree is not the problem — a dongle two hubs deep runs as reliably
as one on a root port.

### §4 — Handing a shared speaker back (`stop` ≠ `disconnect`)

The daemon has **no** `Device1 Disconnect` anywhere except the `disconnect` action.
`stop` kills mpv and **keeps the A2DP link**, so any speaker the hub has played to
stays locked to the hub until the device itself drops — a phone can't take it.
That's right for single-purpose headbands and wrong for a shared speaker.

`disconnect` = stop + **disarm** + release. Disarming matters: an override left
armed would re-grab the speaker the moment it reconnects.

**Is the hub greedy about *taking* a device?** Only when the slot has something
to play — a static `queue`, an active schedule window or a live override (see
"Just works" above). A device configured `class: private` with `queue: ''` and
no schedules is **adhoc-only** — the hub touches it exclusively on an explicit
`/play` or Fix. `disconnect` also writes `slots/<N>/.released`, so the link
keeper leaves a handed-back speaker alone until Fix, a `play`, or the speaker
connecting to the hub by itself.

Prefer that shape over `class: public` for a share-with-a-phone speaker: public is
validator-required to carry an `ha_entity_id`, and the daemon calls it as
`ha_call_service switch turn_on`, hardcoded to the `switch` domain. A device with
no HA power switch cannot satisfy it.

The hub reaches Home Assistant only through the backend: `POST
/api/v1/home-automation/ha/call` (body `{domain, service, data}`) switches
things, and `GET /api/v1/home-automation/ha/state/:entityId` reads one entity,
answering `{ok: true, entityId, state}` (`state: null` for an unknown entity, 400
for an id that is not `domain.object_id`, 503 when Home Assistant is not
configured). The read lets a cast learn whether a speaker's light was already on
before switching it on, so it switches the light off afterwards only when the
cast turned it on.

### §5 — Pairing a new device

```bash
# 1. Pick a FREE adapter (one device per adapter — cycle_adapter assumes it)
for h in $(hciconfig | grep -oE '^hci[0-9]+'); do
  n=$(hcitool -i $h con | tail -n +2 | grep -c ACL); [ "$n" -eq 0 ] && echo "FREE $h"
done

# 2. Discover on THAT adapter
hcitool -i hci<X> scan --flush

# 3. Bond — use busctl, not piped bluetoothctl
busctl --system call org.bluez /org/bluez/hci<X>/dev_<MAC_UNDERSCORED> org.bluez.Device1 Pair

# 4. Verify — Paired must be true; Trusted alone is NOT a bond
for p in Paired Trusted Connected; do
  busctl --system get-property org.bluez /org/bluez/hci<X>/dev_<MAC_UNDERSCORED> org.bluez.Device1 $p
done
```

**Piped `bluetoothctl pair` silently fails**: it exits when stdin closes, before the
exchange finishes, leaving `Trusted: true` and `Paired: false` — which reads like
success. `busctl … Device1 Pair` blocks until the bond completes and returns a real
error otherwise. If you must use `bluetoothctl`, hold stdin open with a trailing
`sleep`.

Some devices (the Yoto) **drop the bond when powered off** and need re-pairing each
time. `Trusted` survives; the link key doesn't.

### §6 — `/api/status` returns nothing (connection reset)

One malformed line in a slot's `events.jsonl` used to take the whole endpoint down,
blanking the dashboard while playback continued fine. A value containing a newline
split one record across physical lines, and an orphaned fragment that happened to be
a bare `0` parsed as valid JSON — so `ev.get(...)` was called on an int.

Both halves are fixed (`kv_to_json` flattens CR/LF/TAB; `_tail_events` returns only
dicts), but the shape generalizes: **"it parsed" is not "it's a mapping."** Check
ledger integrity with:

```bash
python3 - <<'EOF'
import json, os
for s in (1,2,3,4,5,6):
    bad=0
    for L in open(os.path.expanduser(f"~/playback-hub/slots/{s}/events.jsonl"),errors="replace").read().splitlines()[-400:]:
        if not L.strip(): continue
        try: bad += not isinstance(json.loads(L), dict)
        except Exception: bad += 1
    print(s, "malformed:", bad)
EOF
```

The daemon's stderr goes to the journal, which is where a handler traceback shows up:
`journalctl --user -u playback-hub-web -n 40`.

### §7 — Config edits that silently vanish

The hub's `devices.yml` is **overwritten from the SSOT every 60 s**. Editing it on the
box — or via `POST /api/devices`, which writes the same file — survives at most one
sync tick. The SSOT is `data/household/playback-hub/config.yml` in the data volume
(the registry path; the retired `household/config/` location broke this sync silently
for two weeks). Edit there, then confirm it landed:

```bash
systemctl --user start playback-hub-config-sync.service
md5sum ~/playback-hub/devices.yml     # must equal the SSOT's
```

`sync_config.sh` validates before swapping, so a malformed config is refused rather
than deployed — a failed unit means the hub is still running the last good file.
Slot count is config-driven throughout (`configured_slots()`), so adding a slot needs
no code change.

### §8 — Tooling notes

- **`pactl` is not installed.** It returns "command not found", whose empty output
  reads exactly like "zero sinks" and invents an audio outage that isn't there. Use
  `pw-dump`, `pw-cli`, `wpctl`, and always with `XDG_RUNTIME_DIR=/run/user/1000`.
- **`resolve_queue_url` does not strip a `plex:` prefix.** Pass **bare** ids to
  `/api/play` (`675431`), or you get `…/queue/plex/plex:675431`. The `plex:` form in
  `schedules` is handled on a different path.
- **Check the Plex item `Type` before playing.** `Mario Kart Double Dash!!` matches
  both a 33-track **album** and a video **episode** in Game Cycling; the episode
  loads as a single 54-minute item on an audio rig.
- **`/api/play` listing a color in `applied` only means the command dispatched.** Confirm
  real audio with `/api/verify/<color>` (`audio_flowing`), not with the HTTP status.

---

## Dependencies

System packages:
```
mpv jq socat curl python3 python3-yaml python3-dbus gstreamer1.0-tools
pipewire wireplumber pipewire-pulse bluez
```

`pipewire-pulse` is required because the daemon uses `pipewire/bluez_output.X.1` as mpv's audio-device target; this name is resolved via mpv's pipewire AO (no Pulse compat needed at runtime, but it's installed by default with PipeWire on Ubuntu).

---

## Deployment

Source of truth is this repo (`_extensions/playback-hub/`). Deploy via `scp`/rsync to
`{user}@{env.playback_hub_host}:~/playback-hub/`, then restart the affected service.

Both processes run as **`systemd --user` units** (owned by `kckern`, `enabled`, auto-start
on boot via linger — `loginctl enable-linger kckern`):

| Unit | Role | Restart after changing |
|------|------|------------------------|
| `playback-hub.service` | the `playback-hub.sh monitor` daemon (+ its `slot_link.py keep` child and the `telemetry_ship.py` runs) | `playback-hub.sh`, `slot_link.py` (`telemetry_ship.py` is read fresh every run) |
| `playback-hub-web.service` | `web.py` REST API on :8080 | `web.py`, `peak_meter.py`, `slot_link.py` |

Restarting `playback-hub.service` stops every slot's mpv — deploy it only when
`/api/status` shows no slot `Playing`.

```bash
# deploy + reload (run the systemctl as kckern with the user bus)
scp peak_meter.py playback-hub.sh web.py slot_link.py telemetry_ship.py {user}@{env.playback_hub_host}:~/playback-hub/
ssh {env.playback_hub_host} 'sudo -u kckern XDG_RUNTIME_DIR=/run/user/1000 \
  systemctl --user restart playback-hub-web.service playback-hub.service'
```

The monitor is restart-safe: on start it re-enumerates devices and resumes any already-
connected slot. **This box must NOT run a display manager** — `gdm` is disabled because a
graphical seat session steals the BlueZ media role from the hub (see the seat-gate section
above). Don't re-enable it.

---

## Memory notes (for future you)

- See `~/.claude/projects/-Users-kckern-Documents-GitHub-DaylightStation/memory/reference_playback_hub_extension.md` for the deployment overview.
- See `~/.claude/projects/.../memory/reference_playback_hub_admin.md` for the DaylightStation admin UI bounded context.
- Audio bug story (silent mpv after the "lane guardrail" refactor) is captured in this README's troubleshooting section above. Don't repeat that mistake.

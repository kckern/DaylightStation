# Barcode Scanning (BLE relay → scan vocabulary → domain)

How a physical scan reaches the DaylightStation backend and reaches the domain that owns it.

The ingest path is a **Zebra DS2278 bridged over Bluetooth LE by an ESP32**
(`_extensions/content-barcode-relay`, firmware shared with `_extensions/kitchen-relay`) that streams scans into the **WebSocket event bus**. The previous
**USB HID → MQTT** path (`_extensions/barcode-scanner` + `scanner.py` + Mosquitto) has been
**retired** (commit `f9418c018`). The old integration docs are kept but marked superseded:
[`integrations/barcode-scanner.md`](../integrations/barcode-scanner.md),
[`integrations/barcode-processing.md`](../integrations/barcode-processing.md),
[`integrations/barcode-screen-pipeline.md`](../integrations/barcode-screen-pipeline.md).

**Any reader can be handed any sticker.** What a code means is decided by the CODE, through a
house-wide scan vocabulary, not by which reader read it. The reader's configured `route` is now a
last resort for codes that say nothing about themselves. Design rationale and the forks that were
settled to get here: `ops:docs/superpowers/specs/2026-07-28-universal-scan-vocabulary-design.md`.

---

## End-to-end flow

```
Zebra DS2278  (HID Bluetooth Low Energy, Discoverable)
     │  BLE HID keyboard reports (service 0x1812)
     ▼
ESP32  M5Stack ATOM Lite  — NimBLE HID *central*        [_extensions/kitchen-relay/firmware]
     │  claims the HID service, bonds, decodes keystrokes, flushes on a 150ms idle gap
     │  WS: { source:'kitchen-relay', type:'scan', device, route:'content|nutribot', code, eventId, ts, delayed_ms? }
     │  ◄── { type:'scan-ack', eventId }   (held in the relay's outbox until then; see Outage queue and replay)
     ▼
WebSocketEventBus  (/ws)  .onClientMessage
     ▼
createBarcodeRelay()                       [3_applications/hardware/barcodeRelay.mjs]
     ├─ broadcast('barcode-relay', payload)  → live subscribers
     ├─ PERSIST → household/history/barcode/<device>/<YYYY-MM-DD>.yml
     └─ onScan(payload)                      (wired in app.mjs)
            ▼
        scanDispatch.handleScan(relay)     [5_composition/modules/scanDispatch.mjs]
            ▼
        parseScanCode(code, { urlRules }) → { namespace, body, raw, form }   [2_domains/scan/ScanCode.mjs]
            ▼
        ScanDispatcher.dispatch()          [3_applications/scan/ScanDispatcher.mjs]
            │  namespace, or the reader's route, or `unknown`
            ├─ content ─┐
            ├─ command ─┴→ TriggerEvent(source:'barcode') → TriggerDispatchService.handleEvent()
            │                  → BarcodeResolver → BarcodePayload.parse → Response
            │                  → ContentDispatcher: broadcast to the screen topic,
            │                    HA display on_script, 2s ack, else loadFallback
            ├─ school ────→ schoolLifecycle.handleScan({ code: raw })   (raw, not body)
            ├─ nutrition ─→ routeNutribotScan → ApplyScanToComposition, then an ACK
            │                  edit on the live scale prompt
            ├─ product ───→ LogFoodFromUPC (nutribot Telegram reply)
            ├─ worksheet ─→ schoolLifecycle.handleWorksheetScan({ platform, externalId: body })
            └─ (no handler / nothing claimed) → an Outcome saying so
```

`BarcodeScanService` and `BarcodeGatekeeper` are **retired** — content now goes through the
trigger pipeline (`TriggerDispatchService` + `ContentDispatcher`), which is where the gatekeeper,
the screen broadcast, the ack timeout and the TV-wake `on_script` live.

A scan whose `device` id is not registered in `devices.yml` as `type: barcode-scanner` is
broadcast on the `barcode-relay` topic but dropped by the pipeline.

---

## The scan vocabulary

Four grammars (content, playback commands, nutrition, school) share one physical namespace. A
prefix names the OWNER and then gets out of the way — the body stays in the owning domain's own
grammar, unchanged and unvalidated by the registry.

| Prefix | Owner | Body | Example |
|---|---|---|---|
| `go:` | Content | `[screen:][action:]source:id[+opts]` | `go:living-room:plex:594036+shuffle` |
| `cmd:` | Playback control | `[screen:]command[:arg]` | `cmd:office:volume:30` |
| `nut:` | Nutrition (fridge sheet) | `dl:` / `ct:` / `rs:` | `nut:dl:4` |
| `sch:` | School | opaque token | `sch:a7f3k2` |

The registry is **closed and case-sensitive**: `NUT:dl:4` is not a nutrition code. The encoders
control every printed string, so nothing needs to be lenient and case folding would only widen the
collision surface. A tag must be non-empty and contain no colon — the parse is a single split at
the first colon.

### Resolution order

First match wins.

| Step | Form | Claims | Where |
|---|---|---|---|
| 0 | `url-rule` | an `http(s)://` URL matching a household `url_rules` entry → that rule's namespace, `body` = its `(?<id>…)` capture; any other URL → `unknown` | `ScanCode` |
| 1 | `prefixed` | a registered tag above | `ScanCode` |
| 2 | `legacy-prefixed` | bare `dl:` `ct:` `rs:` → nutrition | `ScanCode` |
| 3 | `legacy-positional` | anything else with a non-empty segment before its first colon → content | `ScanCode` |
| 4 | `shape` | **ISBN-13 only** — 13 digits behind `978`/`979` → book | `ScanCode` |
| 5 | reader `route` | `nutribot` → product, `content` → content | `ScanDispatcher` |
| 6 | `unknown` | an explicit outcome, never a fall-through | `ScanDispatcher` |

**Steps 2 and 3 are a deprecation shelf.** Printed artifacts still in circulation carry
un-prefixed forms, so they stay recognised; the whole shelf is deleted once those are reprinted.
Nothing in steps 1, 4 or 6 depends on it. Prefer the prefixed grammar for anything printed from
now on.

**Step 0 decides every URL.** A scheme is never a tag: before step 0, `https` fell to step 3 and
every printed web link in the house went to content, which refused it as a typo. An unmatched URL
is `unknown` on every reader; the dispatcher does not apply the step-5 route to a URL. A
`url-rule` result also carries `rule` (the rule id) and `platform`, which the handler receives.

**Step 5 is the only thing the reader's route still decides,** and it is consumed before any
handler runs. `ScanCode` deliberately knows nothing about readers — it imports nothing and cannot
read config — so step 5 lives in the dispatcher.

**A bare UPC/EAN is deliberately unclaimed.** A product barcode does not say what it is for: the
same tin at the fridge means "log this food" and at a content reader means nothing. So it means
whatever its reader is configured for, which is a step-5 question. `product` is a route-fallback
target and never a parse result. ISBN is different because 978/979 makes a book identifiable from
the code itself.

### Claim is not success

Once a handler is reached, dispatch is over — the route fallback is **not** retried behind a
refusal. A typo'd `ct:teapot` is unmistakably a fridge-sheet code, so it is refused rather than
passed to a product lookup that would answer a typo with a nonsense food. One printed code means
one thing on every reader in the house.

The visible consequence: a malformed fridge code (`dl:99`) dead-ends in nutrition instead of
falling through to the UPC lookup, which is what it used to do.

### Body convention

`body` is the payload in the owning domain's grammar, whichever form carried it — `nut:dl:4` and
bare `dl:4` both hand nutrition `dl:4`. It is **not trimmed**, because trimming in the parser
would change what `go:` means for every domain at once: `go: living-room:plex:1` yields a body
with a leading space. A handler that splits on `:` trims its own segments. (School gets `raw`, not
`body` — its token registry looks tokens up by the full `sch:<token>` string.)

### One naming constraint, checked at boot

A legacy positional code splits at its first colon, so **no screen name and no command name may
equal a scan tag** — `go`, `cmd`, `nut`, `sch`, `dl`, `ct`, `rs`. A screen named `dl` would have
`dl:plex:1` claimed by nutrition at step 2 and swallowed.

Composition is the first place both lists exist at once, so it checks them there and logs
`scan.leading_segment.shadows_tag` at **error** level. It reports rather than throws: the
collision breaks barcodes for one screen, and refusing to boot the house over a name in
`devices.yml` would cost everything else. There is no collision today. The constraint expires with
the deprecation shelf.

---

## Content body grammar

Behind `go:` (and in the legacy positional form) the content string is parsed by
`BarcodePayload.parse`, reached through `BarcodeResolver` in the trigger pipeline. Delimiters are
forgiving — **colon, semicolon, or space** all work; **dashes are NOT delimiters** (they appear in
screen names like `living-room`). Options are appended with `+`.

**Command bodies** (1–3 segments, checked first against `KNOWN_COMMANDS`):

| Form | Example | Effect |
|------|---------|--------|
| `command` | `pause` | bare command |
| `command:arg` | `volume:30` | parameterized command |
| `screen:command` | `living-room:pause` | command on a specific screen |
| `screen:command:arg` | `living-room:volume:30` | parameterized, specific screen |

Known commands (`BarcodeCommandMap.mjs`): `pause`, `play`, `next`, `prev`, `ffw`, `rew`, `stop`,
`off`, `blackout`, `volume:<n>`, `speed:<n>`.

**Content bodies** (2–4 segments, if no command match):

| Form | Example |
|------|---------|
| `source:id` | `plex:594036` |
| `action:source:id` | `play:plex:594036` |
| `screen:source:id` | `living-room:plex:594036` |
| `screen:action:source:id` | `living-room:play:plex:594036` |

**Content options** (appended with `+`): `plex:594036+shuffle` → `{ shuffle: true }`;
`plex:594036+shader=dark` → `{ shader: 'dark' }`; combine with more `+`.
Actions come from `barcode.yml` (`actions`, default `queue`/`play`/`open`; `default_action`
when none is given).

Note that `go:` and `cmd:` share one handler. The two legacy grammars share one parser, so
splitting them would mean two copies of a grammar with one implementation; the content/command
distinction exists only in the prefixed forms.

---

## History persistence

Every scan is appended to an append-only day log — same shape as the food-scale history under
`household/history/nutrition/<scale>/`:

```
{dataDir}/household/history/barcode/<device>/<YYYY-MM-DD>.yml
```

```yaml
- ts: '2026-07-12T01:02:38.704Z'
  code: living-room:plex:594036+shuffle
- ts: '2026-07-12T01:03:12.115Z'
  code: kitchen:menu:breakfast
```

- Written by the PERSIST subscriber in `barcodeRelay.mjs` (subscribes to the `barcode-relay`
  topic). Appends are **serialized** through one promise chain (read-modify-write safety).
- `<device>` is the relay's `device` field. Day boundary is **UTC**.
- Persistence is active only when the relay is given a `dataDir` (unit tests omit it → no disk).
- Root dir override: `barcode.yml` → `persistence.dir` (default `household/history/barcode`).

Persistence records what was scanned, before any routing. It is unaffected by the vocabulary.

---

## Outage queue and replay

A scan made while the backend is down (a deploy, a crash) or while the relay's WebSocket is
flapping is **held on the relay and replayed** — it is not lost. Three parts, one per layer.

**Relay outbox** (`_extensions/kitchen-relay/firmware/include/ScanOutbox.h`, host test
`firmware/test/scan_outbox.cpp`):

- Every scan goes into a bounded outbox (24 scans; on overflow the **oldest** is dropped and
  counted as `barcode.dropped_scans` on `/status`) with its capture time and a stable
  `eventId` of the form `<bootCount>-<salt>-<seq>`.
- It leaves the outbox only when the backend answers `{"type":"scan-ack","eventId":…}`. A write
  into a socket the backend had already dropped is therefore **not** a delivery: on the next
  connect everything unacked is sent again, oldest first, with `delayed_ms`. On a live link a scan
  still unacked after 15 s is re-sent.
- The outbox lives in RTC memory: it survives a **software** reset (the `/reboot` endpoint, an OTA
  reboot, a panic, the task watchdog) but **not a power cut**. It is validated by magic, layout
  version and CRC; anything else starts empty.
- **Ack negotiation.** On each connect the relay sends its `hello`; a backend that acks answers
  `{"type":"hello-ack","scanAck":1}`. With no answer inside 8 s the link runs **legacy**:
  send-and-forget, exactly the old behaviour, so an old backend is never fed replays. Once a
  backend has acked during this boot, later links start in ack mode without waiting.
- **Crash loop guard.** The outbox survives one panic or watchdog reset; a second crash before
  the board has run a minute discards it, so a scan whose replay crashes the board cannot loop
  it forever. A clean software reset (`/reboot`, OTA) clears the streak.
  `/status` shows `barcode.ack_mode` (`ack` | `legacy` | `probing`), `pending_scans`,
  `unacked_sent`, `acked_scans`, `resent_scans`, `restored_scans`; the hello frame carries
  `pending_scans` too.

**Backend dedupe** (`BarcodeFirmwareGateway` + `createBarcodeRelay`):

- A scan carrying a firmware-made `eventId` is marked `eventIdOrigin: 'device'` and acked back
  to the socket it came on — duplicate or not, or the relay would replay it forever.
- `createBarcodeRelay` remembers `device + eventId` for **15 minutes** (longer than any replay may
  still act) and drops a repeat: no dispatch, no day-log line, no broadcast;
  `barcode_relay.scan.duplicate` is logged instead. Ids the server mints (old firmware, legacy
  boards) are never deduped — two real scans of the same book are two scans.

**Replay age, per action** (`3_applications/scan/scanReplayPolicy.mjs`). A replayed scan carries
`delayedMs`. Whether it may still act depends on what it does:

| Namespace | Acts if it waited at most | Why |
|---|---|---|
| `book`, `worksheet`, `product`, and `sch:r1:` result records (class `school-record`) | 10 min | A record: the book read, the sheet done, the food eaten, the SchoolCalc result is still true minutes later. Ten minutes covers a deploy with a wide margin without letting a long outage surface into another session. |
| `school` (every other `sch:` token: select a unit, lesson media, next subject, learning actions, print a document) | 30 s | Console actions that start media, launches or prints for someone at the screen. |
| `nutrition` (scale composition cards) | 2 min | Tied to the live weight on the pan; the scale's own outage limit. |
| `economy` (bank redemption) | 1 min | Someone is standing at the bank screen. |
| `content`, `command` (play / queue / screen commands) | 30 s | A film that starts by itself minutes later is a fault, not a delivery. |
| anything else | 30 s | Unknown actions are presumed live. |

The policy key is the scan's replay class: its namespace, except that `school` splits by
prefix (`replayClassOf`). A scan past its limit is logged as `scan.replay.stale` (with
`namespace`, `replayClass`, `delayedMs`,
`maxAgeMs`) and its handler is skipped; it is still logged as `barcode_relay.scan` and still
written to the day log. A fresh scan (no `delayedMs`) is never stale.

**Deploy order.** Either order is safe. New backend + old firmware: no `eventId`, so nothing is
deduped or acked, and the hello-ack is ignored by the old firmware — only the replay-age rule is
new (an old relay's held `content` scan older than 30 s no longer plays). Old backend + new
firmware: no hello-ack, so the relay runs legacy send-and-forget; the old backend keeps the
firmware's `eventId` as the scan's id.

**Relay watchdog.** After a backend restart the watchdog has no record of the board's boot
counter, so the first hello is logged as `relay_watchdog.first_seen`, not `relay_watchdog.boot`,
unless the board's `uptime_s` shows it booted after the backend started. (Before 2026-12-02
every deploy logged a "boot" for a board that had been up for days.) The watchdog never
power-cycles the relay; it only alerts after 12 h of silence.

---

## Configuration

| File | Keys | Purpose |
|------|------|---------|
| `data/household/config/devices.yml` | `type: barcode-scanner`, `target_screen`, `policy_group`, `content_control.topic`, `device_control.displays.*.on_script` | Registers the scanner **by device id** (must match the relay's `device`) → pipeline acts on it. `on_script` wakes the TV via Home Assistant on approved content. Screen-path slugs and `content_control.topic` values are also the screen-name list the collision check runs against. The `loadFallback` screen→device map takes each declared `screen_path` first; a content device without one claims its fuzzy-matched screen (`office-tv` → `office`, see `ScreenAddressResolver`) if no device declared it. |
| `data/household/hardware/barcode/config.yml` | `default_action`, `actions`, `persistence.dir`, `url_rules` | Content actions + history root. `url_rules` is a list of `{ id, match, namespace, platform }`: `match` is a regex with an `(?<id>…)` capture, anchored with `^…$` (a missing `^` is refused); `namespace` must be a scan namespace with a registered handler (e.g. `worksheet`); `platform`, when given, is a non-empty string, and a `worksheet` rule must give one. Rules match case-sensitively (only the http/https scheme test ignores case), the first matching rule wins, and URLs over 2048 characters are not matched. Compiled at boot by `compileUrlRulesLenient`: a bad rule is logged (`scan.url-rules.invalid`) and skipped; the boot continues. A rule whose namespace has no registered handler is logged (`scan.url-rules.unhandled`) and dropped the same way. `tools/cli/barcode-scan-sim.cli.mjs scan` reads the same rules with `compileUrlRules` and refuses a bad one. |
| `data/household/hardware/barcode/relay.yml` | `relays.<device>.route` (`content`\|`nutribot`), `relays.<device>.scale_id`, `relays.<device>.nutribot.*`, `nutribot.*` | Per-reader step-5 route, the scale a fridge-sheet scan applies to, and the nutribot user/conversation used for UPC lookups. |

The relay coerces anything other than `content` or `nutribot` to its default route, so step 5 is
total over the routes that can actually arrive.

> Household app config is loaded once at startup and cached — edit + restart the backend for
> changes to take effect (see `__docs/reference/core/configuration.md`).

---

## Hardware / firmware

Full detail: [`_extensions/content-barcode-relay/`](../../../_extensions/content-barcode-relay/README.md)
and its `DEV-STATUS.md`. **The firmware itself lives in
[`_extensions/kitchen-relay/firmware`](../../../_extensions/kitchen-relay/firmware)** — one
M5Stack ATOM Lite maintains both the scanner's HID link and the kitchen scale's BLE link, because
both radios are LE and do not contend the way the retired Classic-SPP path did.

- **One-time scanner setup:** scan the **"HID Bluetooth Low Energy (Discoverable)"** barcode from
  the DS2278 Product Reference Guide (p.6-6 — the *Low Energy* one, not Classic). The scanner then
  advertises as a BLE HID keyboard: name `DS2278 <serial>`, appearance `0x03C1`, service `0x1812`.
- **Matching** is by HID service `0x1812`, by advertised name (`BARCODE_NAME`), or by an optional
  pinned `BARCODE_MAC` — so a replacement scanner is found without a firmware edit. Holding the
  ATOM's button for 3 s clears BLE bonds so a replacement can pair with no laptop.
- **ESP32** runs a NimBLE HID central: bonds (LE SC, Just Works), reads keyboard reports, and
  relays each barcode over WiFi/WS. Fill real WiFi creds before flashing (committed with
  placeholders); repoint `WS_HOST`/`WS_PORT`/`WS_PATH` at the real backend for production.
- **Coexistence:** the scanner also charges in its USB cradle and stays USB-enumerated; the BLE
  and USB interfaces run simultaneously. Do **not** unplug the cradle to "force BLE" — BLE works
  while cabled.

### Firmware decode gotchas (why it "connected but got nothing" for hours)
- The DS2278 streams on the **BOOT keyboard input report `0x2A22`**, not the Report characteristic
  `0x2A4D`, even in Report protocol mode → **subscribe to both**.
- **No CR/Enter terminator** over BLE HID → flush on a **~150 ms idle gap** (matches the old USB
  service's `timeout=150ms`), not on Enter.

---

## Component reference

| Concern | File |
|---------|------|
| Relay ingest + broadcast + persist | `__backend/src/3_applications/hardware/barcodeRelay.mjs` |
| Prefix registry + resolution order (pure, imports nothing) | `__backend/src/2_domains/scan/ScanCode.mjs` |
| Handler registry, step 5, Outcome, never-reject invariant | `__backend/src/3_applications/scan/ScanDispatcher.mjs` |
| Handler wiring + boot-time checks | `__backend/src/5_composition/modules/scanDispatch.mjs` |
| Pipeline wiring (`onScan` → `scanDispatch.handleScan`) | `__backend/src/app.mjs` |
| Content/command body grammar | `__backend/src/2_domains/barcode/BarcodePayload.mjs` |
| Command map | `__backend/src/2_domains/barcode/BarcodeCommandMap.mjs` |
| Content grammar → trigger Response | `__backend/src/2_domains/trigger/services/BarcodeResolver.mjs` |
| Content dispatch (screen broadcast, ack, fallback) | `__backend/src/3_applications/trigger/ContentDispatcher.mjs` |
| Nutrition routing decision | `__backend/src/3_applications/nutribot/lib/routeNutribotScan.mjs` |
| Event bus | `__backend/src/0_system/eventbus/` |
| Firmware (shared with the food scale) | `_extensions/kitchen-relay/firmware/src/main.cpp` |

Tests: `tests/unit/domains/scan/ScanCode.test.mjs`,
`tests/unit/applications/scan/ScanDispatcher.test.mjs`,
`tests/unit/composition/scanDispatch.test.mjs`.

---

## Publisher ISBN scans → School Portal

The book handler owns 13-digit `978`/`979` publisher barcodes on both content and nutrition-default readers. It checks the ISBN checksum before metadata lookup. A bad checksum displays invalid-book feedback on Portal and never falls through to nutrition. Ordinary UPC/EAN and explicit content, School, and nutrition tokens keep their existing routes. ISBN10 remains supported in the typed shelf flow; it is not automatically routed as a book.

`school.bookScan.targetDeviceId` optionally selects the device. Otherwise composition requires exactly one configured device whose `screen_path` resolves to a School screen (`/screen/<id>` or `/screens/<id>`). Missing or ambiguous targets refuse with a structured `school.book-scan.refused` diagnostic; no arbitrary screen is guessed.

Receipt creates a bounded five-minute pending intention, wakes/foregrounds the existing Portal without reload, and broadcasts only `{type:'school.book-scan',screenId,intentId}` on `school`. Portal reads retained state on mount/reconnect and never interrupts active work. The idle preview offers the current learner roster; selection obtains the existing learner-scoped reading grant. Scan and selection perform no reading-credit write. The child must explicitly add, update, or finish in the existing shelf flow.

Source event identities are replay-deduplicated for ten minutes (bounded to 2,048 events); repeated ISBN scans coalesce while pending without extending expiry. At most 32 intention records and one current plus one latest deferred intention are retained. Dismissal and claim retry operate on the exact intention, not a newer scan. Metadata/wake failures preserve retained feedback and invite rescanning. This is the existing household LAN kiosk trust model, not strong scanner or device authentication.

Other unclaimed codes may still produce an Outcome that relay ingress does not render.

---

## Troubleshooting

| Symptom | Check |
|---------|-------|
| Scan beeps (good decode) but nothing happens | Is the relay's `device` id registered in `devices.yml` as `type: barcode-scanner`? Unknown ids are dropped after broadcast. Then check for `scan-unclaimed` / `scan-no-handler` on the `scan-dispatch` logger — the code may have resolved to a namespace with nothing behind it. |
| One screen's barcodes stopped working, everything else is fine | Look for `scan.leading_segment.shadows_tag` at boot. A screen or command named `go`/`cmd`/`nut`/`sch`/`dl`/`ct`/`rs` loses its leading segment to the tag. Rename it. |
| A fridge-sheet code reaches a product lookup, or vice versa | It should not: claim is not success. Check `form` in the `scan-handled` debug event to see which resolution step claimed the code. |
| A UPC does nothing on a content reader | Working as designed — a bare UPC is unclaimed by shape and falls to the reader's route. Set that reader's `route: nutribot` in `barcode-relay.yml`, or print a prefixed code. |
| Backend refuses to boot with `scanDispatch: bad dependencies` | A wiring bug in `app.mjs`'s `createScanDispatch({...})` call, not a config problem. The message names every missing, malformed and unrecognised argument. |
| Scans made during a deploy never arrived | Relay `/status` → `barcode.pending_scans`, `ack_mode`, `dropped_scans`, `recent_logs` (`held (ws down)`, `sent held … late`). In the log store: `barcode_relay.scan` with `delayedMs`, `scan.replay.stale`, `barcode_relay.scan.duplicate`. A power cut on the relay clears the outbox. |
| No scans reach the backend at all | ESP UDP log on `:9999` — is `ble=1` (bonded) and `ws=1` (bus connected)? Is `WS_HOST` pointed at the backend? |
| History file not written | Persistence needs `dataDir` (it's passed in `app.mjs`); check `barcode_relay.persist.failed` logs and dir permissions. |
| Content approved but screen doesn't change | TV off / FKB down → the 2 s ack times out and `loadFallback` runs; verify the screen's `on_script` in `devices.yml`. |

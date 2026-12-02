// kitchen-relay — one M5Stack ATOM Lite (ESP32-PICO-D4) for the whole kitchen.
//
// TWO BLE peripherals on one board, both LE:
//   - a KitchenIQ 50797 (SENSSUN FOOD) scale: decode its weight notifications and
//     stream them, plus button presses, to the DaylightStation event bus (/ws)
//   - a Zebra DS2278 in "HID Bluetooth Low Energy (Discoverable)" mode (PRG
//     p.6-6): a standard BLE HID keyboard we host as central, decoded to barcodes
//
// Both being LE is the point. The DS6878 this replaced was Classic BT, and one
// ESP32 cannot run BLE discovery while holding a Classic link — it dies with HCI
// 0x08 (supervision timeout), measured repeatedly, which is what forced the scale
// and the scanner onto separate boards from 2026-07-23 to 2026-07-28. Two LE
// links share the LE scheduler and that contention does not arise. Do not
// reintroduce Classic BT here: NimBLE has no Classic support at all, and the
// Bluedroid stack that does is mutually exclusive with it (one BLE stack per
// binary). The retired Classic board is recorded in
// ops:docs/_archive/deleted-extensions.md.
//
// Message shapes sent to the bus — ONE source, dispatched backend-side by `type`:
//   {"source":"kitchen-relay","type":"scale","id":"kitchen-food-scale","grams":240,"stable":true,"unit":"g","ts":<ms>}
//   {"source":"kitchen-relay","type":"button","id":"kitchen-food-scale","press":"short"|"long","ts":<ms>}
//   {"source":"kitchen-relay","type":"scan","device":"nutribot-upc","route":"nutribot","code":"…","ts":<ms>}
// See ../README.md.

#include <Arduino.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <WebServer.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <NimBLEDevice.h>
#include <FastLED.h>
#include <Preferences.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <esp_core_dump.h>
#include "config.h"
#include "ScanOutbox.h"
// A config.h generated before OTA existed does not define these; default OFF so
// an old config can never produce an unauthenticated flash endpoint.
#ifndef OTA_ENABLED
#define OTA_ENABLED 0
#endif
#if OTA_ENABLED
#include <ArduinoOTA.h>
#endif

// ---- post-mortem --------------------------------------------------------
// This board went dark 2026-07-31 and stayed dark 12 days, and afterwards there
// was NOTHING to read: the log ring below is RAM-only, so the power-cycle that
// revived it also erased the evidence. Two candidates -- lost power vs. a wedged
// loop() -- and no way to tell them apart, because a human pulling the plug on a
// hung board produces the same POWERON reset as a board that was unplugged all
// along.
//
// The task watchdog is what separates them. With it, a wedge is no longer
// terminal: the board reboots itself and the next boot reports TASK_WDT. If it
// instead sits dark until someone walks over, that was power. The reset reason
// is only diagnostic BECAUSE the WDT supplies the other outcome.
//
// The counters live in NVS so they survive the reboot they describe.
#define WDT_TIMEOUT_S 30           // generous: loop() does BLE work and short delays
static Preferences g_prefs;
static uint32_t    g_bootCount = 0;
static esp_reset_reason_t g_resetReason = ESP_RST_UNKNOWN;
static uint32_t    g_wifiDrops = 0;    // WiFi (not WS) link losses since boot
// The last crash, read back from the coredump partition. A PANIC reset wipes
// the in-RAM log ring, so `last_reset: PANIC` alone says only THAT it died;
// the framework already writes an ELF core dump to flash on every panic, and
// this is where the WHERE comes from. Decode the PCs against the crashing
// build's firmware.elf (xtensa-esp32-elf-addr2line -pfiaC -e firmware.elf ...).
static bool g_haveCrash = false;
static esp_core_dump_summary_t g_crash;
// Set for the duration of an OTA write. loop() does nothing else while it is
// true: any stall past espota's timeout aborts the transfer (see setup()).
static volatile bool g_otaActive = false;

/** Human-readable esp_reset_reason. BROWNOUT is the one that fingers a bad supply. */
static const char* resetReasonStr(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:  return "POWERON";    // plug pulled, or a human power-cycling a wedge
    case ESP_RST_EXT:      return "EXT";
    case ESP_RST_SW:       return "SW";         // our own /reboot endpoint
    case ESP_RST_PANIC:    return "PANIC";      // crash — check recent_logs before it
    case ESP_RST_INT_WDT:  return "INT_WDT";
    case ESP_RST_TASK_WDT: return "TASK_WDT";   // loop() wedged; the WDT saved it
    case ESP_RST_WDT:      return "WDT";
    case ESP_RST_DEEPSLEEP:return "DEEPSLEEP";
    case ESP_RST_BROWNOUT: return "BROWNOUT";   // supply sagged — suspect the USB brick
    case ESP_RST_SDIO:     return "SDIO";
    default:               return "UNKNOWN";
  }
}

// ---- onboard RGB status LED (SK6812 on GPIO27) --------------------------
#define LED_PIN     27
#define BTN_PIN     39
static CRGB led[1];
// Event-only lighting: the LED remains dark between events.
static void setLed(const CRGB& c) { led[0] = c; FastLED.show(); }
static void flashLed(const CRGB& c, uint16_t ms = 60) {
  setLed(c); delay(ms); setLed(CRGB::Black);
}

// ---- WebSocket ----------------------------------------------------------
static WebSocketsClient webSocket;
static bool wsConnected = false;
static uint32_t g_wsDownSinceMs = 0;   // when the live link actually dropped
static uint32_t g_wsRetries = 0;       // failed reconnects since that drop
static uint32_t g_wsDropCount = 0;     // real drops since boot (not retries)
static WebServer http(80);

// Ring sized 48: at 128 B of text per slot this is ~6 KB on a chip with 520 KB,
// and the extra depth is what lets a barcode/auth event survive a quiet night.
#define RECENT_LOG_MAX 48
struct RecentLog { uint32_t ms; uint16_t repeat; char text[128]; };
static RecentLog g_recentLogs[RECENT_LOG_MAX];
static uint8_t g_recentLogNext = 0;
static uint8_t g_recentLogCount = 0;
static void relayLogLine(const char* text) {
  // Coalesce consecutive duplicates rather than consuming a slot each time.
  // The BLE scan watchdog fires every ~45 s whenever the scale is switched off,
  // which is most of the day. Observed on the live unit: all 24 slots holding
  // that one line, so every Classic-BT auth/ACL event -- the only evidence of a
  // scanner that is trying and failing -- was evicted within ~18 minutes. A
  // repeat counter keeps the flood visible AS a flood without hiding anything.
  if (g_recentLogCount) {
    uint8_t newest = (uint8_t)((g_recentLogNext + RECENT_LOG_MAX - 1) % RECENT_LOG_MAX);
    if (strncmp(g_recentLogs[newest].text, text, sizeof(g_recentLogs[0].text)) == 0) {
      if (g_recentLogs[newest].repeat < 0xFFFF) g_recentLogs[newest].repeat++;
      g_recentLogs[newest].ms = millis();   // age tracks the LATEST occurrence
      Serial.println(text);
      return;
    }
  }
  strncpy(g_recentLogs[g_recentLogNext].text, text, sizeof(g_recentLogs[0].text)-1);
  g_recentLogs[g_recentLogNext].text[sizeof(g_recentLogs[0].text)-1] = 0;
  g_recentLogs[g_recentLogNext].ms = millis();
  g_recentLogs[g_recentLogNext].repeat = 1;
  g_recentLogNext = (g_recentLogNext + 1) % RECENT_LOG_MAX;
  if (g_recentLogCount < RECENT_LOG_MAX) g_recentLogCount++;
  Serial.println(text);
}
static void relayLogf(const char* fmt, ...) {
  char text[128]; va_list ap; va_start(ap, fmt); vsnprintf(text, sizeof(text), fmt, ap); va_end(ap);
  relayLogLine(text);
}


// ---- BLE state ----------------------------------------------------------
static NimBLEAdvertisedDevice* g_advDevice = nullptr;
static volatile bool g_doConnect = false;
static bool g_bleConnected = false;
static NimBLEClient* g_client = nullptr;
// ONE client object per peer, created once and reused for every reconnect
// (connect() drops the previous attribute tree by default). These used to be
// createClient()'d per attempt and never deleted: each gun or scale reconnect
// leaked the client plus its discovered services, ~1.5-4 KB measured. After
// ~12 h the internal heap was gone, the WiFi driver failed to allocate a timer
// on a beacon timeout (cnx_beacon_timeout_process -> ets_timer_setfn ->
// ESP_ERROR_CHECK), and the board panicked -- twice a day, every day.
static NimBLEClient* g_scaleConn = nullptr;
#if BARCODE_ENABLED
static NimBLEClient* g_hidClient = nullptr;   // DS2278 BLE-HID central
static NimBLEClient* g_hidConn = nullptr;     // the reused object (see g_scaleConn)
#endif
static bool g_scanActive = false;
// When the scale was last seen. Nonzero at boot because there is no scale yet;
// drives the scan backoff so an absent scale stops monopolising the antenna.
static uint32_t g_scaleAbsentSinceMs = 1;
#if BARCODE_ENABLED
static NimBLEAdvertisedDevice* g_hidTarget = nullptr;
static volatile bool g_doHidConnect = false;
static int  g_hidStreams = 0;              // subscribed report characteristics

// ---- barcode plumbing (transport-agnostic) ------------------------------
// Survived the Classic-SPP removal unchanged: the queues, the assembly buffer
// and the counters never cared how the bytes arrived. Only the decode differs —
// a BLE HID keyboard sends keycodes, Classic SPP sent the decoded symbol.
struct RawRep { uint16_t handle; uint8_t len; uint8_t d[40]; };
static QueueHandle_t g_bcQueue  = nullptr;   // completed barcode strings
static QueueHandle_t g_rawQueue = nullptr;   // raw reports, BLE task -> loop()
static String   g_code;                      // barcode being assembled
static uint32_t g_lastKeyMs = 0;             // when its last character arrived
static char     g_lastBarcode[128] = "";
static uint32_t g_lastBarcodeMs = 0;
static uint32_t g_scanCount = 0;
#endif


// ---- latest decoded reading (set in notify cb, read in loop) ------------
static volatile int   g_grams = 0;
static volatile bool  g_stable = false;
static volatile uint8_t g_unit = 0x00;
static volatile bool  g_haveReading = false;
static char g_lastButton[12] = "";
static uint32_t g_lastButtonMs = 0;

// ---- emit throttle state ------------------------------------------------
static int  g_lastSentGrams = INT32_MIN;
static bool g_lastSentStable = false;
static uint32_t g_lastSentMs = 0;

// ---- durability / hysteresis -------------------------------------------
// Which settled readings are worth PERSISTING, as opposed to streaming.
//
// The live stream is intentionally chatty (EMIT_MIN_DELTA_G=1 plus a 10 s
// heartbeat) because the nutribot prompt follows the weight up in real time.
// Persistence wants the opposite: one event per real placement. That filter
// used to live only backend-side (persistence.emptyThresholdG / dedupDeltaG in
// scales.yml), which is why a pan resting at 4 g yields dozens of emissions and
// exactly one history row.
//
// Keeping the filter only on the backend is what made the relay fragile: with
// no on-device notion of "durable", a WS outage could only queue raw emissions
// -- six identical heartbeats for one cup -- or nothing at all. Deciding
// durability here means the outage queue holds one event per placement.
//
// Defaults mirror config.example.yml. They are #ifndef so a future
// gen-config.mjs can promote them to the scales.yml SSOT without touching this.
#ifndef EMPTY_THRESHOLD_G
#define EMPTY_THRESHOLD_G 2      // at/below this the pan counts as empty
#endif
#ifndef DEDUP_DELTA_G
#define DEDUP_DELTA_G 2          // min change from the last durable value
#endif
static int  g_lastDurableGrams = INT32_MIN;
static bool g_panEmpty = true;

/**
 * Classify a reading, updating hysteresis state. Called for EVERY settled
 * reading regardless of link state -- if it only ran while the socket was down
 * the baseline would be stale the moment an outage began.
 */
static bool markDurable(int grams, bool stable) {
  if (!stable) return false;                 // mid-placement noise is never durable
  if (grams <= EMPTY_THRESHOLD_G) {
    // Emit the empty TRANSITION once: it ends a placement backend-side. Emitting
    // every resting frame would be the heartbeat problem in a new costume.
    bool transition = !g_panEmpty;
    g_panEmpty = true;
    g_lastDurableGrams = INT32_MIN;
    return transition;
  }
  if (g_panEmpty || g_lastDurableGrams == INT32_MIN ||
      abs(grams - g_lastDurableGrams) >= DEDUP_DELTA_G) {
    g_panEmpty = false;
    g_lastDurableGrams = grams;
    return true;
  }
  return false;
}

static const char* unitStr(uint8_t u) {
  switch (u) { case 0x00: return "g"; case 0x02: return "ml"; default: return "?"; }
}

// ---- durable event queue (scale settled + button) -----------------------
// Barcode scans already survive a WS outage via the scan outbox. Scale
// readings and button presses did NOT: sendReading/sendButton returned early on
// !wsConnected, so the event was dropped with no queue, no counter, and no log
// line -- the relayLogf sat AFTER the early return. Worse, flashLed fired
// BEFORE it, so the LED blinked "sent" for something that never left the chip.
//
// TTL is the one asymmetry with scans. A late scan is harmless -- a UPC means
// the same thing five minutes on. A late WEIGHT is actively wrong: the bridge
// would read it as a fresh placement and prompt for food already eaten. So a
// reading past its TTL is discarded and counted rather than replayed.
#define PENDING_EVENT_MAX  16
#define PENDING_EVENT_TTL_MS 120000UL     // 2 min; past this a weight is a lie
#define PEV_READING 0
#define PEV_BUTTON  1
struct PendingEvent { uint8_t kind; int32_t grams; uint8_t unit; char press[12]; uint32_t ms; };
static PendingEvent g_pev[PENDING_EVENT_MAX];
static uint8_t  g_pevHead = 0;
static uint8_t  g_pevCount = 0;
static uint32_t g_pevDropped = 0;      // lost to queue overflow
static uint32_t g_pevExpired = 0;      // dropped by TTL on flush
static uint32_t g_droppedReadings = 0; // settled-but-not-durable, lost offline
static uint32_t g_droppedButtons = 0;  // should stay 0; buttons always queue

static void queueEvent(const PendingEvent& e) {
  if (g_pevCount == PENDING_EVENT_MAX) {
    g_pevHead = (g_pevHead + 1) % PENDING_EVENT_MAX;   // drop OLDEST: staler is worth less
    g_pevCount--;
    g_pevDropped++;
  }
  g_pev[(g_pevHead + g_pevCount) % PENDING_EVENT_MAX] = e;
  g_pevCount++;
}

// ---- send helpers -------------------------------------------------------
// One board, one wire source, three message types. The backend discriminates on
// `type`: foodScaleRelay.mjs claims `scale`/`button`, barcodeRelay.mjs claims
// `scan`, and each ignores what the other owns. Both accept the legacy per-board
// sources (`food-scale-relay`, `barcode-relay`) as well, which is what keeps
// ../../content-barcode-relay working unchanged.
//
// DEPLOY THE BACKEND FIRST. That legacy acceptance makes the backend safe to
// deploy early, but it does nothing the other way round: a board running this
// firmware against a backend that predates the change matches no handler, and
// every reading and scan is dropped SILENTLY -- the socket connects, /status
// looks healthy, and nothing reaches the bus.
//
// This is NOT the source apps see. Both handlers re-broadcast under their own
// topic-level identity (`ble-relay` on `food-scale`, `barcode-relay` on
// `barcode-relay`); School's VirtualScannerAdapter emits that same broadcast
// identity with no hardware behind it. Which board a message came from is
// carried by `id`/`device`, not by this string.
#define RELAY_SOURCE "kitchen-relay"

/** Wire-format a reading. `capturedMs` is capture time, not send time. */
static bool txReading(int grams, bool stable, uint8_t unit, uint32_t capturedMs) {
  if (!wsConnected) return false;
  JsonDocument doc;
  doc["source"] = RELAY_SOURCE;
  doc["type"]   = "scale";
  doc["id"]     = SCALE_ID;
  doc["grams"]  = grams;
  doc["stable"] = stable;
  doc["unit"]   = unitStr(unit);
  doc["ts"]     = capturedMs;
  uint32_t delayed = millis() - capturedMs;
  if (delayed > 1000) doc["delayed_ms"] = delayed;   // present only if it waited
  String out; serializeJson(doc, out);
  return webSocket.sendTXT(out);
}

/**
 * Liveness frame. The backend's relay watchdog
 * (3_applications/hardware/relayWatchdog.mjs) can only see frames, and until now
 * this board sent NONE when idle -- the scale stops advertising when it is
 * switched off, so a healthy board looked exactly like a dead one. That forced
 * the watchdog to a coarse 12 h threshold and kept the other relays out of it
 * entirely. A hello every 60 s makes "no frames" mean "no board".
 *
 * It carries the post-mortem too, so a reboot is reported to the backend the
 * moment it reconnects rather than waiting for someone to curl /status.
 *
 * NEVER queued: a hello is only true at the instant it is sent, and a flushed
 * one would tell the watchdog the board was alive minutes ago.
 */
#if BARCODE_ENABLED
static uint32_t pendingScanCount();   // the scan outbox, defined below
#endif
static bool txHello() {
  if (!wsConnected) return false;
  JsonDocument doc;
  doc["source"]     = RELAY_SOURCE;
  doc["type"]       = "hello";
  doc["id"]         = SCALE_ID;
  doc["uptime_s"]   = (uint32_t)(millis() / 1000);
  doc["boot_count"] = g_bootCount;
  doc["last_reset"] = resetReasonStr(g_resetReason);
  doc["free_heap"]  = ESP.getFreeHeap();
  doc["min_heap"]   = ESP.getMinFreeHeap();
  doc["rssi"]       = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
#if BARCODE_ENABLED
  doc["pending_scans"] = pendingScanCount();
#endif
  doc["ts"]         = millis();
  String out; serializeJson(doc, out);
  return webSocket.sendTXT(out);
}

static void sendReading(int grams, bool stable, uint8_t unit, bool durable) {
  if (!wsConnected) {
    // Offline. Persist only what a placement actually means; the live stream is
    // worthless once stale. LED tells the truth: amber = held, red = dropped.
    if (durable) {
      PendingEvent e{}; e.kind = PEV_READING; e.grams = grams; e.unit = unit; e.ms = millis();
      queueEvent(e);
      relayLogf("[scale] OFFLINE queued %d g (%u held)", grams, (unsigned)g_pevCount);
      flashLed(CRGB::Orange);
    } else {
      g_droppedReadings++;
      flashLed(CRGB::Red, 30);
    }
    return;
  }
  txReading(grams, stable, unit, millis());
  flashLed(CRGB::Green);
  relayLogf("[scale] %d g %s unit=%s", grams, stable ? "stable" : "changing", unitStr(unit));
  g_lastSentGrams = grams; g_lastSentStable = stable; g_lastSentMs = millis();
}

static bool txButton(const char* press, uint32_t capturedMs) {
  if (!wsConnected) return false;
  JsonDocument doc;
  doc["source"] = RELAY_SOURCE;
  doc["type"]   = "button";
  doc["id"]     = SCALE_ID;
  doc["press"]  = press;
  doc["ts"]     = capturedMs;
  uint32_t delayed = millis() - capturedMs;
  if (delayed > 1000) doc["delayed_ms"] = delayed;
  String out; serializeJson(doc, out);
  return webSocket.sendTXT(out);
}

static void sendButton(const char* press) {
  // Buttons queue UNCONDITIONALLY and are exempt from the reading TTL. The
  // button is the force-capture -- a deliberate "log this now", used precisely
  // when the auto heuristic would miss the measurement. Dropping one silently
  // (which is what the old early return did, behind a purple "sent" flash) is
  // the worst failure this relay had.
  strncpy(g_lastButton, press, sizeof(g_lastButton)-1); g_lastButton[sizeof(g_lastButton)-1]=0;
  g_lastButtonMs = millis();
  if (!wsConnected) {
    PendingEvent e{}; e.kind = PEV_BUTTON; e.ms = millis();
    strncpy(e.press, press, sizeof(e.press)-1);
    queueEvent(e);
    relayLogf("[btn] OFFLINE queued %s (%u held)", press, (unsigned)g_pevCount);
    flashLed(CRGB::Orange);
    return;
  }
  txButton(press, millis());
  flashLed(CRGB::Purple);
  relayLogf("[btn] %s", press);
}

// ---- BLE notify callback ------------------------------------------------
static void onNotify(NimBLERemoteCharacteristic* chr, uint8_t* data, size_t len, bool isNotify) {
  if (len < 10 || data[0] != 0xFF || data[1] != 0xA5) return;
  uint8_t sum = 0;
  for (int i = 2; i < 9; i++) sum += data[i];
  if (sum != data[9]) return; // checksum mismatch — drop
  uint16_t raw = ((uint16_t)data[WEIGHT_OFFSET] << 8) | data[WEIGHT_OFFSET + 1];
  g_grams  = raw / WEIGHT_DIVISOR;
  g_stable = (data[STABLE_BYTE] == STABLE_VALUE);
  g_unit   = data[UNIT_BYTE];
  g_haveReading = true;
}

#if BARCODE_ENABLED
static void flushBarcode() {
  if (!g_code.length()) return;
  char buf[128]; strncpy(buf, g_code.c_str(), sizeof(buf)-1); buf[sizeof(buf)-1]=0;
  xQueueSend(g_bcQueue, buf, 0); g_code="";
}

// ---- scan outbox: held until the backend acknowledges ---------------------
// A dropped scan is a missing food-log entry or a child's book that nobody can
// notice after the fact, so scans are the one event worth holding. The logic
// lives in include/ScanOutbox.h (host-tested by test/scan_outbox.cpp); this is
// the glue to the socket, the log ring and the LED.
//
// UNTIL 2026-12-02 a scan left the queue the moment webSocket.sendTXT()
// returned true. That only means the bytes reached lwIP: a socket the backend
// had already dropped (a deploy, a flap -- this link reconnects several times
// an hour) still accepts the write, and the scan was gone. Now every scan sits
// in the outbox until the backend acks it, and anything unacked is replayed in
// order on the next link, carrying its original `eventId` so the backend can
// drop a replay of a scan that did land (barcodeRelay.mjs). A backend that
// never answers our hello with a hello-ack is an old build: the link then runs
// send-and-forget, exactly as before.
//
// RTC_NOINIT: the outbox survives a SOFTWARE reset (/reboot, OTA, panic, task
// watchdog), not a power cut.
RTC_NOINIT_ATTR static scan_outbox::Store g_scanStore;
static scan_outbox::Outbox g_outbox(g_scanStore);
static uint32_t g_pendingDropped = 0;   // lost to overflow
static uint32_t g_scansRestored = 0;    // carried across the last software reset
static uint16_t g_bootSalt = 0;         // keeps ids unique if NVS is ever erased
static uint32_t g_scansAcked = 0;
static uint32_t g_scansResent = 0;
static uint32_t pendingScanCount() { return g_outbox.count(); }

static bool sendScan(const scan_outbox::Entry& p, uint32_t delayedMs) {
  if (!wsConnected) return false;
  JsonDocument d;
  d["source"] = RELAY_SOURCE; d["type"] = "scan";
  d["device"] = BARCODE_ID; d["route"] = BARCODE_ROUTE; d["code"] = p.code;
  d["eventId"] = p.id;                      // stable across replays: the dedupe key
  d["ts"] = p.ms;                           // capture time, not send time
  if (delayedMs > 1000) d["delayed_ms"] = delayedMs;   // only present if it waited
  String out; serializeJson(d, out);
  bool ok = webSocket.sendTXT(out);
  if (ok && delayedMs > 1000) relayLogf("[barcode] sent held %s (%lus late)", p.code, (unsigned long)(delayedMs / 1000));
  return ok;
}

static void queueScan(const char* code, uint32_t capturedMs) {
  if (g_outbox.add(code, capturedMs, g_bootCount, g_bootSalt)) {
    g_pendingDropped++;
    relayLogLine("[barcode] outbox full -- dropped the oldest scan");
  }
}

static void onScanAck(const char* id) {
  int64_t age = g_outbox.ack(id, millis());
  if (age < 0) return;                      // a duplicate ack, already gone
  g_scansAcked++;
  if (age > 2000) relayLogf("[barcode] acked %s (%lus after capture)", id, (unsigned long)(age / 1000));
}

static void serviceScanOutbox() {
  scan_outbox::ServiceResult r = g_outbox.service(wsConnected, millis(), sendScan);
  if (r.wentLegacy) relayLogLine("[barcode] backend sent no hello-ack -- legacy send-and-forget");
  g_scansResent += r.resent;
}

#endif  // BARCODE_ENABLED

// Scale-side outage queue — NOT barcode code. It sat inside the BARCODE_ENABLED
// block by accident, which stayed invisible until the first scale-only board was
// built (2026-07-22) and loop() lost the symbol entirely.
static void flushPendingEvents() {
  while (g_pevCount && wsConnected) {
    PendingEvent& e = g_pev[g_pevHead];
    uint32_t lateMs = millis() - e.ms;

    // Readings expire; buttons never do. Replaying a two-minute-old weight would
    // post a prompt for food already eaten -- a wrong entry is worse than a
    // missing one. A button is a human decision and stays valid.
    if (e.kind == PEV_READING && lateMs > PENDING_EVENT_TTL_MS) {
      relayLogf("[scale] dropped stale queued %ld g (%lus late)",
                (long)e.grams, (unsigned long)(lateMs / 1000));
      g_pevExpired++;
      g_pevHead = (g_pevHead + 1) % PENDING_EVENT_MAX;
      g_pevCount--;
      continue;
    }

    bool sent = (e.kind == PEV_BUTTON) ? txButton(e.press, e.ms)
                                       : txReading(e.grams, true, e.unit, e.ms);
    if (!sent) break;                     // socket refused — keep it queued
    if (e.kind == PEV_BUTTON) {
      relayLogf("[btn] flushed queued %s (%lus late)", e.press, (unsigned long)(lateMs / 1000));
    } else {
      relayLogf("[scale] flushed queued %ld g (%lus late)", (long)e.grams, (unsigned long)(lateMs / 1000));
    }
    g_pevHead = (g_pevHead + 1) % PENDING_EVENT_MAX;
    g_pevCount--;
  }
}



#if BARCODE_ENABLED
// ---- DS2278 BLE HID central ---------------------------------------------
// Ported from _extensions/content-barcode-relay, which ran this end-to-end on
// 2026-07-11. The scanner must be set to "HID Bluetooth Low Energy
// (Discoverable)" (DS2278 PRG p.6-6); it then advertises as a standard BLE HID
// keyboard (service 0x1812) and streams boot/report keyboard input reports.
//
// This replaces the Classic-SPP DS6878 path. Both radios here are LE, which is
// why the scale and the scanner can share one ESP: the contention that made a
// Classic link die (HCI 0x08) does not arise between two LE connections.
static char hidToChar(uint8_t k, bool shift) {
  if (k >= 0x04 && k <= 0x1d) { char c = 'a' + (k - 0x04); return shift ? (char)(c - 32) : c; }
  if (k >= 0x1e && k <= 0x26) { const char* n = "123456789"; const char* sh = "!@#$%^&*("; return shift ? sh[k-0x1e] : n[k-0x1e]; }
  if (k == 0x27) return shift ? ')' : '0';
  switch (k) {
    case 0x2c: return ' ';
    case 0x2d: return shift ? '_' : '-';
    case 0x2e: return shift ? '+' : '=';
    case 0x2f: return shift ? '{' : '[';
    case 0x30: return shift ? '}' : ']';
    case 0x31: return shift ? '|' : '\\';
    case 0x33: return shift ? ':' : ';';
    case 0x34: return shift ? '"' : '\'';
    case 0x35: return shift ? '~' : '`';
    case 0x36: return shift ? '<' : ',';
    case 0x37: return shift ? '>' : '.';
    case 0x38: return shift ? '?' : '/';
    case 0x28: case 0x58: return '\n';       // Enter / keypad Enter
    default: return 0;
  }
}

// HID boot keyboard input report: [modifiers, reserved, k0..k5]. Only NEW
// key-downs count: a held key repeats in every report and would double letters.
static uint8_t g_hidPrev[6] = {0};
static void onHidReport(const uint8_t* data, size_t len) {
  if (len < 3) return;
  bool shift = (data[0] & 0x22) != 0;              // left/right shift
  const uint8_t* keys = data + 2;
  size_t nk = len - 2; if (nk > 6) nk = 6;
  for (size_t i = 0; i < nk; i++) {
    uint8_t k = keys[i];
    if (k == 0 || k == 1) continue;
    bool wasDown = false;
    for (size_t j = 0; j < 6; j++) if (g_hidPrev[j] == k) { wasDown = true; break; }
    if (wasDown) continue;
    char c = hidToChar(k, shift);
    if (c == '\n') flushBarcode();
    else if (c) { if (g_code.length() < 120) g_code += c; g_lastKeyMs = millis(); }
  }
  for (size_t j = 0; j < 6; j++) g_hidPrev[j] = (j < nk) ? keys[j] : 0;
}

static void hidNotifyCB(NimBLERemoteCharacteristic* ch, uint8_t* data, size_t len, bool) {
  RawRep r; r.handle = ch->getHandle();
  r.len = (uint8_t)(len > sizeof(r.d) ? sizeof(r.d) : len);
  memcpy(r.d, data, r.len);
  xQueueSend(g_rawQueue, &r, 0);
}

class HidClientCallbacks : public NimBLEClientCallbacks {
  void onConnect(NimBLEClient*) override { relayLogLine("[hid] connected"); }
  void onDisconnect(NimBLEClient* c) override {
    if (c == g_hidClient) {
      relayLogLine("[hid] disconnected");
      g_hidClient = nullptr; g_hidStreams = 0;
    }
  }
};
static HidClientCallbacks g_hidCb;

static bool connectHidScanner() {
  if (!g_hidConn) {
    g_hidConn = NimBLEDevice::createClient();
    g_hidConn->setClientCallbacks(&g_hidCb, false);
    g_hidConn->setConnectionParams(12, 12, 0, 150);
    g_hidConn->setConnectTimeout(10);
  }
  NimBLEClient* c = g_hidConn;
  if (!c->connect(g_hidTarget)) { relayLogLine("[hid] connect failed"); return false; }
  if (!c->secureConnection()) { relayLogLine("[hid] bond failed"); c->disconnect(); return false; }
  NimBLERemoteService* hid = c->getService(NimBLEUUID((uint16_t)0x1812));
  if (!hid) { relayLogLine("[hid] no HID service"); c->disconnect(); return false; }
  // Some HID devices withhold reports until the host reads the Report Map, and
  // will not use the Report characteristic until Protocol Mode is set to Report.
  NimBLERemoteCharacteristic* rmap = hid->getCharacteristic(NimBLEUUID((uint16_t)0x2A4B));
  if (rmap) rmap->readValue();
  NimBLERemoteCharacteristic* pmode = hid->getCharacteristic(NimBLEUUID((uint16_t)0x2A4E));
  if (pmode) { uint8_t one = 1; pmode->writeValue(&one, 1, false); }
  int subs = 0;
  for (auto ch : *hid->getCharacteristics(true)) {
    bool isReport  = ch->getUUID() == NimBLEUUID((uint16_t)0x2A4D);
    bool isBootKbd = ch->getUUID() == NimBLEUUID((uint16_t)0x2A22);
    if ((isReport || isBootKbd) && ch->canNotify() && ch->subscribe(true, hidNotifyCB)) subs++;
  }
  if (!subs) { relayLogLine("[hid] no notifiable report characteristics"); c->disconnect(); return false; }
  g_hidClient = c; g_hidStreams = subs;
  relayLogf("[hid] READY — %d report stream(s)", subs);
  return true;
}
#endif  // BARCODE_ENABLED

// ---- BLE scan callback --------------------------------------------------
class ScanCallbacks : public NimBLEAdvertisedDeviceCallbacks {
  void onResult(NimBLEAdvertisedDevice* d) override {
    NimBLEAdvertisedDevice& dev = *d;
#if BARCODE_ENABLED
    // The DS2278 advertises the standard HID service (0x1812). Claim it here so
    // one scan feeds both connections; the scale and the scanner are found by
    // the same sweep instead of competing for the radio.
    //
    // A CONFIGURED MAC IS AUTHORITATIVE — it is the whole match, not one clause of
    // an OR. This used to fall through to "…|| advertises 0x1812 || name contains
    // BARCODE_NAME", which meant pinning the address bought nothing: the first
    // BLE HID keyboard to advertise anywhere near the kitchen was adopted and the
    // real scanner was then locked out by the `!g_hidClient` guard. Only with
    // `mac: ""` (adopt-by-name, for bring-up before the LE address is known) do
    // the loose clauses apply.
    const bool macPinned = BARCODE_MAC[0] != 0;
    bool hidMatch = macPinned
      ? (dev.getAddress().toString() == BARCODE_MAC)
      : (dev.isAdvertisingService(NimBLEUUID((uint16_t)0x1812))
         || (dev.haveName() && String(dev.getName().c_str()).indexOf(BARCODE_NAME) >= 0));
    if (!g_hidClient && hidMatch) {
      relayLogf("[hid] found %s", dev.getAddress().toString().c_str());
      NimBLEDevice::getScan()->stop();
      g_scanActive = false;
      delete g_hidTarget;
      g_hidTarget = new NimBLEAdvertisedDevice(dev);
      g_doHidConnect = true;
      return;
    }
#endif
    bool nameMatch = dev.haveName() && dev.getName() == SCALE_MATCH_NAME;
    bool svcMatch  = dev.isAdvertisingService(NimBLEUUID(SCALE_SERVICE_UUID));
    if (!g_bleConnected && !g_doConnect && (nameMatch || svcMatch)) {
      relayLogf("[ble] found %s (%s)", dev.getName().c_str(), dev.getAddress().toString().c_str());
      NimBLEDevice::getScan()->stop();
      g_scanActive = false;
      delete g_advDevice;
      g_advDevice = new NimBLEAdvertisedDevice(dev);
      g_doConnect = true;
      return;
    }
  }
};
// One instance for the life of the board: NimBLE never frees the callbacks
// object it is handed, so the old per-startScan() `new` leaked on every restart.
static ScanCallbacks g_scanCb;

class ClientCallbacks : public NimBLEClientCallbacks {
  void onConnect(NimBLEClient*) override {}
  void onDisconnect(NimBLEClient* c) override {
    if (c == g_client) {
      relayLogLine("[ble] scale disconnected");
      g_bleConnected=false; g_client=nullptr;
      g_scaleAbsentSinceMs = millis() ? millis() : 1;   // starts the backoff clock
    }
  }
};
static ClientCallbacks g_clientCb;

static bool connectToScale() {
  if (!g_scaleConn) {
    g_scaleConn = NimBLEDevice::createClient();
    g_scaleConn->setClientCallbacks(&g_clientCb, false);
  }
  // A link we lost track of: drop it and let the next sweep find the scale
  // again. Connecting over it would race its onDisconnect against g_client.
  if (g_scaleConn->isConnected()) { g_scaleConn->disconnect(); return false; }
  g_client = g_scaleConn;
  if (!g_client->connect(g_advDevice)) { relayLogLine("[ble] scale connect failed"); return false; }
  NimBLERemoteService* svc = g_client->getService(SCALE_SERVICE_UUID);
  if (!svc) { relayLogLine("[ble] scale service missing"); g_client->disconnect(); return false; }
  NimBLERemoteCharacteristic* chr = svc->getCharacteristic(SCALE_NOTIFY_UUID);
  if (!chr || !chr->canNotify()) { relayLogLine("[ble] scale notify char missing"); g_client->disconnect(); return false; }
  chr->subscribe(true, onNotify);
  // Relax the BLE connection interval before declaring success. The default
  // fast interval (7.5-30 ms) keeps the BLE radio busy enough to starve the
  // Classic-BT barcode link on this shared antenna — the scanner then drops
  // with ACL reason 0x08 and beeps on every reconnect. A kitchen scale does not
  // need sub-100 ms latency: 100-160 ms still feels instant on the display and
  // frees a large slice of radio time for Classic.
  //   min/max in 1.25 ms units, timeout in 10 ms units.
  // NimBLE's updateConnParams() returns void — the peer's answer arrives later as
  // a connection-update event, so there is nothing to branch on here.
  g_client->updateConnParams(80, 128, 0, 600);
  relayLogLine("[ble] scale conn interval requested 100-160 ms");
  relayLogLine("[ble] subscribed to scale");
  g_bleConnected = true;
  g_scaleAbsentSinceMs = 0;      // present again: leave backoff
  return true;
}

// Kill switch for the BLE scale scan. A continuous BLE scan shares the single
// 2.4 GHz radio with the Classic HID link; when the scale is absent the scan
// gate below opens the instant the HID link connects and never closes. The
// DS6878 works fine against macOS (dedicated radio), so coexistence starvation
// is a live suspect for the ~16 ms HID teardown. Toggle: /ble/scan?on=0|1
// Scanner-only boards never scan for a scale. This is the whole point of the
// split: BLE discovery and a live Classic-BT SPP link cannot share this radio.
#ifndef SCALE_ENABLED
#define SCALE_ENABLED 1
#endif
static bool g_bleScanEnabled = SCALE_ENABLED;

static uint32_t g_scanStartedMs = 0;
static uint32_t g_scanIdleSinceMs = 0;

// Radio arbitration is GONE, deliberately. It existed because a Classic-BT SPP
// link cannot survive a concurrent BLE scan (HCI 0x08, supervision timeout) --
// measured repeatedly on 2026-07-22. Both radios here are now BLE: the scale
// client and the DS2278 HID central share the LE scheduler, which is exactly the
// arrangement content-barcode-relay ran without trouble. If a Classic link ever
// returns to this firmware, the arbitration has to return with it.
//
// An established SPP session no longer counts. It used to: `g_barcodeConnected`
// returned true here for the entire session, which was harmless only because the
// session never survived. Once the scanner actually stayed connected (2026-07-22,
// after a scanner factory reset fixed the bonding failure) it became a hard
// conflict — startScan() and serviceScanWatchdog() both gate on this, so a
// connected scanner suppressed the scale scan permanently. The kitchen scale
// powers itself off between uses and must be re-discovered by scanning, so that
// meant the scale half of the relay could never come back.
//
// Holding the antenna through the ACL/pairing window is kept: that is the window
// a20f1bac0 and 5c753d6c7 recorded BLE scanning wrecking. Holding it for hours
// afterwards was a workaround for a pairing failure that has since been fixed at
// its actual source, and the bond now persists in NVS, so a link that does drop
// re-establishes without operator involvement.
static void startScan() {
  if (g_scanActive || !g_bleScanEnabled) return;
  NimBLEScan* scan = NimBLEDevice::getScan();
  scan->setAdvertisedDeviceCallbacks(&g_scanCb, false);
  scan->setActiveScan(true);
  // Low duty cycle (30/400 = 7.5%) on purpose. The previous 15/45 (33% in very
  // tight slices) starved Classic page scanning on the shared radio: the
  // scanner's connection attempts never reached us at all until the BLE scan
  // was switched off entirely. Finding the scale a second or two later is a
  // fine trade for the barcode link staying reachable.
  scan->setInterval(400);
  scan->setWindow(30);
  scan->start(0, nullptr, false); // continuous until a match stops it
  g_scanActive = true;
  g_scanStartedMs = millis();
}

// A Bluedroid duration-0 scan can stop delivering results without telling us.
// g_scanActive is only ever cleared when a device is FOUND, so once that
// happens the ESP is permanently deaf: startScan() early-returns forever and
// the scale can never be re-acquired. Observed live — the scale dropped and
// stayed gone for 56 minutes with scanning "enabled", and came back instantly
// when the scan was toggled off/on by hand. Restart it periodically while we
// have no scale, which costs nothing when the scan is genuinely healthy.
#define SCAN_RESTART_MS 45000
// After this long with no scale in sight, stop hammering the radio. The scale is
// routinely switched off for hours; the old code restarted a continuous scan
// every 45 s forever, which produced 300+ restarts in one observed 3.8 h stretch
// and is exactly the contention the Classic link cannot survive. Once we are in
// backoff, scan in short bursts instead.
#define SCALE_ABSENT_BACKOFF_MS   180000UL   // 3 min of absence -> back off
#define SCAN_BURST_MS              10000UL   // listen this long...
#define SCAN_BACKOFF_PERIOD_MS     60000UL   // ...once per this long

// The Classic duty-cycle constants that used to live here (SCAN_BURST_CLASSIC_MS
// and friends) are gone with the SPP path — nothing referenced them any more.
// What they encoded, kept because it is the reason this board can exist at all:
// a continuous 7.5%-duty BLE scan alongside an established Classic link killed it
// with HCI 0x08 within ~2 min, and even 3 s bursts every 20 s timed it out after
// ~50 s (both measured 2026-07-22). Discovery was the only thing that hurt — once
// CONNECTED the links coexisted indefinitely. None of it applies between two LE
// connections. It applies again the day Classic BT returns.

// A barcode scan means someone is standing at the counter, and a scale-card scan
// (ct:/dl:/rs:) means a weighing is about to happen. On 2026-09-25 two cards were
// scanned and the weight never arrived; the relay was in backoff at the time.
// Backoff turned out not to be the cause there (see the note in loop()), but
// "scale absent for 3+ minutes" is exactly the state a counter visit ends, so a
// scan resets the absence clock -- the next 3 min run on the responsive
// continuous scan with its stall watchdog -- and starts a FRESH scan now rather
// than trusting whichever burst happens to be in flight.
static void wakeScaleScan(const char* why) {
  if (!g_bleScanEnabled || g_bleConnected || g_doConnect) return;
  if (g_scaleAbsentSinceMs) g_scaleAbsentSinceMs = millis() ? millis() : 1;
  if (g_scanActive) { NimBLEDevice::getScan()->stop(); g_scanActive = false; }
  startScan();
  relayLogf("[ble] scale scan woken by %s", why);
}

static void serviceScanWatchdog() {
  if (!g_bleScanEnabled || g_bleConnected || g_doConnect) return;
  uint32_t now = millis();

  bool longAbsent = g_scaleAbsentSinceMs && (now - g_scaleAbsentSinceMs > SCALE_ABSENT_BACKOFF_MS);

  const uint32_t burstMs  = SCAN_BURST_MS;
  const uint32_t periodMs = SCAN_BACKOFF_PERIOD_MS;

  if (!longAbsent) {
    // Scale recently present: keep the responsive continuous scan, with the
    // stall watchdog that a duration-0 Bluedroid scan needs.
    if (!g_scanActive) { startScan(); return; }
    if (now - g_scanStartedMs < SCAN_RESTART_MS) return;
    relayLogLine("[ble] scan watchdog — restarting a stalled scan");
    NimBLEDevice::getScan()->stop();
    g_scanActive = false;
    startScan();
    return;
  }

  // Backoff duty cycle. Logged once per transition, not once per restart, so the
  // 48-entry ring keeps holding Classic diagnostics instead of scan chatter.
  if (g_scanActive) {
    if (now - g_scanStartedMs >= burstMs) {
      NimBLEDevice::getScan()->stop();
      g_scanActive = false;
      g_scanIdleSinceMs = now;
    }
  } else if (now - g_scanIdleSinceMs >= periodMs) {
    startScan();
  }
}

// ---- WebSocket events ---------------------------------------------------
static void wsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    // Log only STATE TRANSITIONS, not every failed reconnect. arduinoWebSockets
    // raises DISCONNECTED on each retry, so a backend restart used to emit one
    // line every 5 s and flush the 24-entry ring buffer — during one outage it
    // evicted every classic-spp diagnostic, which made a scanner fault
    // impossible to diagnose from /status. Diagnostics must survive routine
    // noise, so the noise is what gets suppressed.
    case WStype_CONNECTED:
      if (!wsConnected) {
        if (g_wsDownSinceMs) {
          relayLogf("[ws] connected (down %lus, %lu attempts)",
                    (unsigned long)((millis() - g_wsDownSinceMs) / 1000),
                    (unsigned long)g_wsRetries);
        } else {
          relayLogLine("[ws] connected");
        }
      }
      wsConnected = true;
      g_wsDownSinceMs = 0;
      g_wsRetries = 0;
#if BARCODE_ENABLED
      g_outbox.linkUp(millis());             // ask afresh: this may be a different backend build
#endif
      break;
    case WStype_DISCONNECTED:
      if (wsConnected) {                       // the real disconnect
        relayLogLine("[ws] disconnected");
        g_wsDownSinceMs = millis();
        g_wsRetries = 0;
        g_wsDropCount++;
      } else {
        g_wsRetries++;                         // a retry that failed — count only
      }
      wsConnected = false;
#if BARCODE_ENABLED
      g_outbox.linkDown();                   // in flight = unacked: send again next link
#endif
      break;
#if BARCODE_ENABLED
    case WStype_TEXT: {
      // The only inbound frames we act on are the backend's scan acks. Anything
      // else (bus heartbeats etc.) is ignored — we're a producer.
      JsonDocument in;
      if (deserializeJson(in, payload, length)) break;
      const char* t = in["type"] | "";
      if (strcmp(t, "hello-ack") == 0 && (in["scanAck"] | 0) == 1) {
        if (g_outbox.mode() != scan_outbox::kAcks) relayLogLine("[barcode] backend acks scans");
        g_outbox.helloAck();
      } else if (strcmp(t, "scan-ack") == 0) {
        const char* id = in["eventId"] | "";
        if (*id) onScanAck(id);
      }
      break;
    }
#endif
    default: break; // inbound bus messages (heartbeat etc.) ignored — we're a producer
  }
}

static void handleStatus() {
  JsonDocument doc;
  doc["device"] = "kitchen-relay";
  doc["firmware"] = "kitchen-scale-and-barcode";
  doc["uptime_s"] = (uint32_t)(millis() / 1000);
  doc["identity"]["scale_id"] = SCALE_ID;
  doc["identity"]["barcode_id"] = BARCODE_ID;

  // Post-mortem of the PREVIOUS life. `last_reset` is the whole point: TASK_WDT
  // means loop() wedged and the watchdog recovered it, BROWNOUT means the supply
  // sagged, POWERON means the plug (or a human power-cycling a hang).
  JsonObject boot = doc["boot"].to<JsonObject>();
  boot["count"] = g_bootCount;
  boot["last_reset"] = resetReasonStr(g_resetReason);
  boot["wdt_s"] = WDT_TIMEOUT_S;
  if (g_haveCrash) {
    char hex[11];
    JsonObject crash = boot["crash"].to<JsonObject>();
    crash["task"] = g_crash.exc_task;
    snprintf(hex, sizeof(hex), "0x%08x", (unsigned)g_crash.exc_pc);   crash["pc"] = hex;
    crash["cause"] = g_crash.ex_info.exc_cause;
    snprintf(hex, sizeof(hex), "0x%08x", (unsigned)g_crash.ex_info.exc_vaddr); crash["vaddr"] = hex;
    crash["elf_sha256"] = (const char*)g_crash.app_elf_sha256;
    crash["bt_corrupted"] = g_crash.exc_bt_info.corrupted;
    JsonArray bt = crash["backtrace"].to<JsonArray>();
    for (uint32_t i = 0; i < g_crash.exc_bt_info.depth && i < 16; i++) {
      snprintf(hex, sizeof(hex), "0x%08x", (unsigned)g_crash.exc_bt_info.bt[i]); bt.add(hex);
    }
  }
  // Which image is running. After an OTA this is the only way to confirm the
  // new build actually took, short of a serial cable.
  doc["build"] = __DATE__ " " __TIME__;
  doc["ota"] = (bool)OTA_ENABLED;

  // Heap: a leak is the most likely wedge mechanism, and it was invisible before
  // this. `min_free` is the low-water mark — the number that matters, since the
  // current value recovers between allocations right up until it doesn't.
  JsonObject heap = doc["heap"].to<JsonObject>();
  heap["free"] = ESP.getFreeHeap();
  heap["min_free"] = ESP.getMinFreeHeap();

  JsonObject wifi = doc["wifi"].to<JsonObject>();
  wifi["connected"] = WiFi.status() == WL_CONNECTED;
  wifi["ip"] = WiFi.localIP().toString();
  wifi["rssi"] = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
  wifi["drops"] = g_wifiDrops;

  JsonObject ws = doc["websocket"].to<JsonObject>();
  ws["connected"] = wsConnected;
  ws["host"] = WS_HOST; ws["port"] = WS_PORT; ws["path"] = WS_PATH;
  ws["drops"] = g_wsDropCount;              // real drops since boot
  if (!wsConnected && g_wsDownSinceMs) {
    ws["down_s"] = (uint32_t)((millis() - g_wsDownSinceMs) / 1000);
    ws["retries"] = g_wsRetries;
  }

  JsonObject scale = doc["scale"].to<JsonObject>();
  scale["connected"] = g_bleConnected;
  scale["target_name"] = SCALE_MATCH_NAME;
  scale["have_reading"] = g_haveReading;
  scale["grams"] = g_grams; scale["stable"] = g_stable; scale["unit"] = unitStr(g_unit);
  // Scan state is not cosmetic: a stalled scan is invisible from the outside
  // and looks identical to "the scale is switched off".
  scale["scan_enabled"] = g_bleScanEnabled;
  scale["scan_active"] = g_scanActive;
  // Backoff state: an absent scale must stop monopolising the shared antenna.
  if (g_scaleAbsentSinceMs) {
    uint32_t absent = (millis() - g_scaleAbsentSinceMs) / 1000;
    scale["absent_s"] = absent;
    scale["scan_backoff"] = (millis() - g_scaleAbsentSinceMs) > SCALE_ABSENT_BACKOFF_MS;
  }
  // Offline durability. Previously a weight or a button press during a WS outage
  // vanished with no counter and no log line, behind a green "sent" LED.
  scale["pending_events"] = g_pevCount;
  scale["queue_dropped"] = g_pevDropped;      // overflowed the 16-slot queue
  scale["queue_expired"] = g_pevExpired;      // past TTL on flush; a late weight lies
  scale["dropped_readings"] = g_droppedReadings;  // non-durable, lost offline (expected)
  scale["dropped_buttons"] = g_droppedButtons;    // should always be 0
  scale["pan_empty"] = g_panEmpty;
  if (g_lastDurableGrams != INT32_MIN) scale["last_durable_g"] = g_lastDurableGrams;
  if (g_scanActive) scale["scan_age_s"] = (uint32_t)((millis() - g_scanStartedMs) / 1000);

  // Everything below touches Classic-BT state that only exists when the barcode
  // role is compiled in. A scale-only board (kitchen-food-scale: no `barcode:`
  // block in the SSOT) reports `enabled: false` and nothing else — consumers key
  // off `enabled` rather than assuming the fields are present.
  JsonObject barcode = doc["barcode"].to<JsonObject>();
  barcode["enabled"] = BARCODE_ENABLED ? true : false;
#if BARCODE_ENABLED
  barcode["transport"]  = "ble-hid";
  barcode["connected"]  = (bool)(g_hidClient != nullptr);
  barcode["streams"]    = g_hidStreams;        // 0 while connected = subscribed to nothing
  barcode["id"]         = BARCODE_ID;
  barcode["route"]      = BARCODE_ROUTE;
  barcode["target_name"]= BARCODE_NAME;
  barcode["mac"]        = BARCODE_MAC;
  barcode["bonded"]     = NimBLEDevice::getNumBonds() > 0;
  barcode["scan_count"]    = g_scanCount;
  barcode["pending_scans"] = g_outbox.count();   // held until the backend acks
  barcode["unacked_sent"] = g_outbox.inFlight(); // written to the socket, no ack yet
  barcode["ack_mode"] = g_outbox.mode() == scan_outbox::kAcks ? "ack"
                      : g_outbox.mode() == scan_outbox::kLegacy ? "legacy" : "probing";
  barcode["acked_scans"] = g_scansAcked;
  barcode["resent_scans"] = g_scansResent;
  barcode["restored_scans"] = g_scansRestored; // carried across the last software reset
  barcode["dropped_scans"] = g_pendingDropped; // lost to outbox overflow
  if (g_lastBarcodeMs) {
    barcode["last_scan"] = g_lastBarcode;
    barcode["last_scan_age_s"] = (uint32_t)((millis() - g_lastBarcodeMs) / 1000);
  }
#endif

  JsonObject button = doc["button"].to<JsonObject>();
  if (g_lastButtonMs) { button["last_press"] = g_lastButton; button["last_press_age_s"] = (uint32_t)((millis()-g_lastButtonMs)/1000); }

  JsonArray logs = doc["recent_logs"].to<JsonArray>();
  uint8_t start = (uint8_t)((g_recentLogNext + RECENT_LOG_MAX - g_recentLogCount) % RECENT_LOG_MAX);
  for (uint8_t i=0; i<g_recentLogCount; i++) {
    const RecentLog& entry = g_recentLogs[(start+i)%RECENT_LOG_MAX];
    JsonObject item = logs.add<JsonObject>();
    item["age_s"] = (uint32_t)((millis()-entry.ms)/1000);   // age of the LATEST occurrence
    item["message"] = entry.text;
    if (entry.repeat > 1) item["repeat"] = entry.repeat;
  }

  String out; serializeJsonPretty(doc, out);
  http.sendHeader("Access-Control-Allow-Origin", "*");
  http.send(200, "application/json", out);
}

// ---- button (GPIO39, active-low) ----------------------------------------
// Physical re-pair gesture: hold ~3 s. This is the only control that works with
// nobody at a keyboard, so it does the whole ceremony — clear our half of the
// bond (an asymmetric link key is indistinguishable from a rejection), drop back
// to the pairing profile that is known to have worked, and hand the radio to
// Classic so the scanner's next attempt lands in a quiet band.
#define BTN_REPAIR_MS 3000UL
// Hold-to-repair: forget the scanner bond so a replacement DS2278 can pair
// without a laptop. Cheap now -- a BLE HID bond re-forms on the next connect
// with no operator ceremony, unlike the Classic link key this used to clear.
static void barcodeRepairGesture() {
#if BARCODE_ENABLED
  relayLogLine("[hid] REPAIR gesture — clearing BLE bonds");
  if (g_hidClient) g_hidClient->disconnect();
  NimBLEDevice::deleteAllBonds();
  for (int i = 0; i < 3; i++) { setLed(CRGB::White); delay(120); setLed(CRGB::Black); delay(120); }
#endif
}

static bool     g_btnDown = false;
static uint32_t g_btnDownMs = 0;
static bool     g_btnRepairArmed = false;
static void serviceButton() {
  bool down = digitalRead(BTN_PIN) == LOW;
  uint32_t now = millis();
  if (down && !g_btnDown) { g_btnDown = true; g_btnDownMs = now; g_btnRepairArmed = false; }
  else if (down && g_btnDown) {
    // Light up white once the hold is long enough to count, so the gesture is
    // confirmable without a screen: let go while it is white and it fires.
    if (!g_btnRepairArmed && now - g_btnDownMs >= BTN_REPAIR_MS) {
      g_btnRepairArmed = true;
      setLed(CRGB::White);
    }
  }
  else if (!down && g_btnDown) {
    g_btnDown = false;
    uint32_t held = now - g_btnDownMs;
    if (held < 40) return; // debounce
    if (held >= BTN_REPAIR_MS) {          // re-pair, NOT a food-log press
      g_btnRepairArmed = false;
      barcodeRepairGesture();
      return;
    }
    sendButton(held >= 800 ? "long" : "short");
    setLed(CRGB::Purple); delay(60);
  }
}

void setup() {
  Serial.begin(115200);
  delay(200);

  // Post-mortem FIRST, before anything can crash: read why the last life ended
  // and bump the boot counter. Both go out on the wire at WS connect and sit in
  // /status, so the answer survives even if nobody looks for days.
  g_resetReason = esp_reset_reason();
  g_prefs.begin("kitchen-relay", false);
  g_bootCount = g_prefs.getUInt("boots", 0) + 1;
  g_prefs.putUInt("boots", g_bootCount);
  g_prefs.putUChar("last_reset", (uint8_t)g_resetReason);
  g_prefs.end();
  relayLogf("[kitchen-relay] boot #%u (last reset: %s)",
            (unsigned)g_bootCount, resetReasonStr(g_resetReason));
#if BARCODE_ENABLED
  g_bootSalt = (uint16_t)(esp_random() & 0xFFFF);
  {
    // SW = our own restart (/reboot, OTA). PANIC / watchdogs = a crash: the
    // outbox survives one, not two in a row (a scan whose replay crashes the
    // board must not loop it forever). Anything else cleared RTC RAM.
    esp_reset_reason_t r = g_resetReason;
    scan_outbox::ResetKind why =
        r == ESP_RST_SW ? scan_outbox::kSoftware
      : (r == ESP_RST_PANIC || r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT) ? scan_outbox::kCrash
      : scan_outbox::kPowerOn;
    g_scansRestored = g_outbox.restore(why, millis());
    if (g_scansRestored) relayLogf("[barcode] restored %u unacked scan(s) across the reset", (unsigned)g_scansRestored);
    else if (why == scan_outbox::kCrash) relayLogLine("[barcode] outbox not restored (empty, or a second crash in a row)");
  }
#endif
  if (esp_core_dump_image_check() == ESP_OK && esp_core_dump_get_summary(&g_crash) == ESP_OK) {
    g_haveCrash = true;
    g_crash.exc_task[sizeof(g_crash.exc_task) - 1] = 0;
    relayLogf("[coredump] task=%s pc=0x%08x cause=%u vaddr=0x%08x",
              g_crash.exc_task, (unsigned)g_crash.exc_pc,
              (unsigned)g_crash.ex_info.exc_cause, (unsigned)g_crash.ex_info.exc_vaddr);
  }

  FastLED.addLeds<SK6812, LED_PIN, GRB>(led, 1);
  FastLED.setBrightness(60);
  setLed(CRGB::Black);
  pinMode(BTN_PIN, INPUT);
#if BARCODE_ENABLED
  g_bcQueue=xQueueCreate(8,128);
  g_rawQueue=xQueueCreate(32,sizeof(RawRep));
#endif

  // Init the BLE controller BEFORE WiFi so WiFi/BLE coexistence registers
  // cleanly. Enabling the BT controller after WiFi is already up aborts in
  // coex_core_enable. Also: leave WiFi modem-sleep at its default (ON) — coex
  // time-shares the radio, so WiFi.setSleep(false) would break BLE.
  relayLogLine("[ble] init begin");
  NimBLEDevice::init("");
  relayLogLine("[ble] init ready");
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);
#if BARCODE_ENABLED
  // The DS2278 is a HID keyboard: it will not stream reports without an
  // encrypted, bonded link. Just Works is what content-barcode-relay bonded
  // with successfully on 2026-07-11.
  NimBLEDevice::setSecurityAuth(true, false, true);   // bond, no MITM, SC
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);
#endif

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  relayLogf("[wifi] connecting to %s", WIFI_SSID);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) { delay(300); }
  relayLogf("[wifi] %s", WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "FAILED (will retry)");

  // mDNS: <scale_id>.local. The IP is a DHCP lease with no reservation, and it
  // previously lived only as prose in a README -- a lease change silently broke
  // every tool pointed at it. Same pattern as the ir-blaster firmware.
  if (WiFi.status() == WL_CONNECTED) {
    if (MDNS.begin(SCALE_ID)) {
      MDNS.addService("http", "tcp", 80);
      relayLogf("[mdns] %s.local", SCALE_ID);
    } else {
      relayLogLine("[mdns] begin FAILED (IP still works)");
    }
  }

  webSocket.begin(WS_HOST, WS_PORT, WS_PATH);
  webSocket.onEvent(wsEvent);
  webSocket.setReconnectInterval(5000);
  // Tolerant heartbeat: ping 20 s, allow 8 s for the pong, 3 strikes before
  // tearing the link down (~60 s to notice a genuinely dead backend). The old
  // 3 s / 2-strike setting was too tight for this board — three radios share
  // one antenna and esp_coex_preference_set(ESP_COEX_PREFER_BT) deliberately
  // gives WiFi the smaller share, so a pong can legitimately arrive late while
  // Classic or BLE holds the radio. Losing the socket over that costs more than
  // noticing a dead backend 30 s later, especially now that scans are queued
  // across an outage rather than dropped.
  webSocket.enableHeartbeat(20000, 8000, 3);

  http.on("/", handleStatus);
  http.on("/status", handleStatus);
#if BARCODE_ENABLED
  // Barcode control plane. The DS2278 is a BLE HID keyboard and the ESP is the
  // central, so there is no pairing profile, no SDP record and no link-key
  // ceremony to expose -- all of that belonged to the Classic-SPP DS6878 and now
  // belonged to the retired DS6878 board (see
  // ops:docs/_archive/deleted-extensions.md).
  http.on("/barcode/disconnect", [](){
    if (g_hidClient) g_hidClient->disconnect();
    http.send(200, "application/json", "{\"ok\":true,\"action\":\"disconnect\"}");
  });
  http.on("/barcode/unbond", [](){       // forget the BLE bond, force fresh pairing
    NimBLEDevice::deleteAllBonds();
    relayLogLine("[hid] bonds cleared");
    http.send(200, "application/json", "{\"ok\":true,\"action\":\"unbond\"}");
  });
#endif
  // Remote reboot. Its absence used to mean a walk to the kitchen with a USB
  // cable for anything that only resets at boot.
  http.on("/reboot", [](){
    http.send(200, "application/json", "{\"ok\":true,\"action\":\"reboot\"}");
    delay(150);                      // let the response flush before the reset
    ESP.restart();
  });
  http.on("/ble/scan", [](){                 // ?on=0|1
    if (http.hasArg("on")) {
      g_bleScanEnabled = http.arg("on") != "0";
      if (!g_bleScanEnabled && g_scanActive) { NimBLEDevice::getScan()->stop(); g_scanActive = false; }
      relayLogf("[ble] scale scan %s", g_bleScanEnabled ? "enabled" : "DISABLED");
    }
    http.send(200, "application/json",
      g_bleScanEnabled ? "{\"ok\":true,\"ble_scan\":true}" : "{\"ok\":true,\"ble_scan\":false}");
  });
  // ---- simulation endpoints ---------------------------------------------
  // Exercise the backend pipeline without the physical scale or scanner (and
  // without eating a real food-log entry by accident — these emit exactly the
  // same messages, so whatever consumes them cannot tell the difference).
  // Accepts query args or a JSON body:
  //   curl -X POST "http://<ip>/simulate/scale?grams=250&stable=1&unit=g"
  //   curl -X POST "http://<ip>/simulate/barcode?code=041260010682"
  //   curl -X POST http://<ip>/simulate/barcode -d '{"code":"041260010682"}'
  auto simArg = [](const char* key) -> String {
    if (http.hasArg(key)) return http.arg(key);
    if (http.hasArg("plain")) {                     // JSON body fallback
      JsonDocument body;
      if (!deserializeJson(body, http.arg("plain")) && body[key].is<JsonVariant>()) {
        return body[key].as<String>();
      }
    }
    return String();
  };

  http.on("/simulate/scale", HTTP_POST, [simArg](){
    String gramsArg = simArg("grams");
    if (!gramsArg.length()) {
      http.send(400, "application/json", "{\"ok\":false,\"error\":\"grams required\"}");
      return;
    }
    int grams = gramsArg.toInt();
    String stableArg = simArg("stable");
    bool stable = !stableArg.length() || (stableArg != "0" && stableArg != "false");
    String unitArg = simArg("unit");
    uint8_t unit = unitArg == "ml" ? 0x02 : 0x00;
    // Emit directly rather than faking the notify state: this deliberately
    // bypasses the g_bleConnected gate so it works with no scale present.
    sendReading(grams, stable, unit, markDurable(grams, stable));
    char out[96];
    snprintf(out, sizeof(out), "{\"ok\":true,\"simulated\":\"scale\",\"grams\":%d,\"stable\":%s}",
             grams, stable ? "true" : "false");
    http.send(200, "application/json", out);
  });

#if BARCODE_ENABLED
  http.on("/simulate/barcode", HTTP_POST, [simArg](){
    String code = simArg("code");
    if (!code.length()) {
      http.send(400, "application/json", "{\"ok\":false,\"error\":\"code required\"}");
      return;
    }
    // Push onto the same queue a real decode feeds, so the scan goes through
    // the identical loop() path: scan_count, last_scan, LED, and the offline
    // queue if the WebSocket happens to be down.
    char buf[128];
    strncpy(buf, code.c_str(), sizeof(buf) - 1); buf[sizeof(buf) - 1] = 0;
    if (xQueueSend(g_bcQueue, buf, 0) != pdTRUE) {
      http.send(503, "application/json", "{\"ok\":false,\"error\":\"scan queue full\"}");
      return;
    }
    char out[160];
    snprintf(out, sizeof(out), "{\"ok\":true,\"simulated\":\"barcode\",\"code\":\"%s\",\"route\":\"%s\"}",
             buf, BARCODE_ROUTE);
    http.send(200, "application/json", out);
  });
#endif

  http.onNotFound([](){ http.send(404, "text/plain", "kitchen-relay: GET /status\\n"); });
  http.begin();
  relayLogLine("[http] status server listening on :80");

  startScan();

#if OTA_ENABLED
  // Over-the-air updates (ArduinoOTA / espota, UDP invitation on :3232). Needs
  // the dual-slot partition table in platformio.ini; this board ran huge_app.csv
  // (one slot, no OTA) until 2026-09-25, so every fix meant a USB cable.
  // Password-gated: gen-config.mjs refuses to enable OTA without one, because
  // the :80 control plane beside it is unauthenticated by design.
  ArduinoOTA.setHostname(SCALE_ID);
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.setMdnsEnabled(false);   // MDNS.begin(SCALE_ID) already ran above
  ArduinoOTA.onStart([]() {
    // Give the flash writer the board to itself: stop producing radio work
    // before tearing down what consumes it. Same pattern as omr-relay.
    g_otaActive = true;
    g_bleScanEnabled = false;
    if (g_scanActive) { NimBLEDevice::getScan()->stop(); g_scanActive = false; }
    if (g_client) g_client->disconnect();
#if BARCODE_ENABLED
    if (g_hidClient) g_hidClient->disconnect();
#endif
    webSocket.disconnect();
    http.stop();
    relayLogLine("[ota] update starting; ble+ws+http quiesced");
  });
  // The one place the watchdog is fed outside loop(): the whole image arrives
  // inside a single handle() call. Fed per chunk, so a STALLED transfer still
  // reboots -- onto the old image, since a failed OTA never switches slots.
  ArduinoOTA.onProgress([](unsigned int, unsigned int) { esp_task_wdt_reset(); });
  ArduinoOTA.onEnd([]() { relayLogLine("[ota] update complete, rebooting"); });
  ArduinoOTA.onError([](ota_error_t e) {
    // Half-quiesced (no BLE, no WS, no HTTP) looks alive and does nothing.
    // Reboot into the old image instead.
    relayLogf("[ota] FAILED, error %u -- restarting", (unsigned)e);
    delay(200);
    ESP.restart();
  });
  ArduinoOTA.begin();
  relayLogLine("[ota] listening (espota :3232)");
#endif

  // Arm the task watchdog LAST. setup() blocks up to 20 s waiting for WiFi and
  // must not be watched, or a slow AP would reboot the board before it ever
  // reached loop(). panic=true so a wedge becomes a logged TASK_WDT reset
  // instead of a board that hangs silently until someone walks to the kitchen.
  if (esp_task_wdt_init(WDT_TIMEOUT_S, true) == ESP_OK && esp_task_wdt_add(NULL) == ESP_OK) {
    relayLogf("[wdt] armed (%ds)", WDT_TIMEOUT_S);
  } else {
    relayLogLine("[wdt] arm FAILED — a wedge will hang, not reboot");
  }
}

void loop() {
  // Feed first: everything below can block, and a fed-late watchdog reboots a
  // board that was merely busy.
  esp_task_wdt_reset();

#if OTA_ENABLED
  ArduinoOTA.handle();
  if (g_otaActive) return;   // the writer owns the board until it reboots
#endif
  webSocket.loop();
  http.handleClient();
  serviceButton();

  // Wi-Fi self-heal. The link here is marginal (rssi ~-78 measured 2026-08-12),
  // so count the drops: a board that reconnects ten times an hour is a different
  // problem from one that never drops, and /status is where that shows up.
  static uint32_t lastWifiTry = 0;
  static bool wifiWasUp = true;
  bool wifiUp = WiFi.status() == WL_CONNECTED;
  if (wifiWasUp && !wifiUp) {
    g_wifiDrops++;
    relayLogf("[wifi] disconnected (drop #%u)", (unsigned)g_wifiDrops);
  } else if (!wifiWasUp && wifiUp) {
    relayLogf("[wifi] reconnected %s rssi=%d", WiFi.localIP().toString().c_str(), (int)WiFi.RSSI());
  }
  wifiWasUp = wifiUp;
  if (!wifiUp && millis() - lastWifiTry > 10000) {
    lastWifiTry = millis();
    WiFi.disconnect(); WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }

  // Liveness heartbeat: first one immediately on a fresh WS link (so a reboot is
  // reported at once), then every 60 s.
  static uint32_t lastHelloMs = 0;
  static bool wsWasUp = false;
  if (wsConnected && (!wsWasUp || millis() - lastHelloMs > 60000)) {
    if (txHello()) lastHelloMs = millis();
  }
  wsWasUp = wsConnected;

  // BLE connect / reconnect
  if (g_doConnect) {
    g_doConnect = false;
    if (!connectToScale()) { delay(500); startScan(); }
  }
#if BARCODE_ENABLED
  if (g_doHidConnect) {
    g_doHidConnect = false;
    // Either way, resume scanning: the same sweep looks for the scale, and the
    // scale is the one that comes and goes as it powers itself off.
    connectHidScanner();
    startScan();
  }

  // Drain HID reports -> assemble -> send. Identical to the pipeline the Classic
  // path used; only the decode changed, because a BLE HID keyboard delivers
  // keycodes rather than the decoded symbol as bytes.
  RawRep r;
  while (xQueueReceive(g_rawQueue, &r, 0) == pdTRUE) {
    char hex[72]; size_t shown = min((size_t)12, (size_t)r.len); size_t at = 0;
    for (size_t i = 0; i < shown && at + 4 < sizeof(hex); i++) at += snprintf(hex+at, sizeof(hex)-at, "%02x ", r.d[i]);
    relayLogf("[hid] h=%u len=%u %s", r.handle, r.len, hex);
    onHidReport(r.d, r.len);
  }
  // The DS2278 sends no terminator over BLE HID, so an idle gap ends the code.
  if (g_code.length() && millis() - g_lastKeyMs > 150) flushBarcode();
  char code[128];
  while (xQueueReceive(g_bcQueue, code, 0) == pdTRUE) {
    g_scanCount++;
    strncpy(g_lastBarcode, code, sizeof(g_lastBarcode)-1); g_lastBarcode[sizeof(g_lastBarcode)-1] = 0;
    g_lastBarcodeMs = millis();
    relayLogf("[barcode] %s", code);
    flashLed(CRGB::Blue);
    wakeScaleScan("barcode scan");
    // Every scan goes through the outbox and stays there until acked (or, on
    // an old backend, until written). serviceScanOutbox() sends it at once
    // when the link is up.
    queueScan(code, millis());
    if (!wsConnected) relayLogf("[barcode] held (ws down) — %u pending", (unsigned)g_outbox.count());
  }
  serviceScanOutbox();
  g_outbox.tick(millis());   // ages the outbox if a software reset follows
#endif  // BARCODE_ENABLED

  // Note: this restarts a scan the moment serviceScanWatchdog() ends a backoff
  // burst, so in practice the "10 s per 60 s" backoff is a 10 s restart cadence,
  // not an idle duty cycle. Left that way on purpose: an idle radio would make
  // the scale up to a minute slower to find, and between two LE links there is
  // no Classic contention left for the idling to relieve.
  if (!g_bleConnected && !g_doConnect && !g_scanActive) startScan();
  serviceScanWatchdog();

  if (g_pevCount && wsConnected) flushPendingEvents();

  // Emit decoded readings: on meaningful change / stable-flag flip / heartbeat.
  // Gated on a live BLE link: g_haveReading latches, so without this the
  // heartbeat keeps re-publishing the last known weight after the scale has
  // gone away, which is both wrong (stale data presented as current) and pure
  // WiFi noise competing with the Classic barcode link.
  if (g_haveReading && g_bleConnected) {
    int grams = g_grams; bool stable = g_stable; uint8_t unit = g_unit;
    bool changed   = abs(grams - g_lastSentGrams) >= EMIT_MIN_DELTA_G;
    bool flip      = stable != g_lastSentStable;
    bool heartbeat = millis() - g_lastSentMs >= HEARTBEAT_MS;
    // markDurable runs on EVERY settled reading, not only when we transmit, so
    // the hysteresis baseline cannot go stale while the socket is healthy.
    bool durable   = markDurable(grams, stable);
    if (changed || flip || heartbeat || durable) sendReading(grams, stable, unit, durable);
  }

}

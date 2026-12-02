// ScanOutbox — the kitchen relay's barcode outbox, as plain C++ so it can be
// tested on the host (test/scan_outbox.cpp) as well as run on the ESP32.
//
// Every scan sits here until the backend acknowledges it with
// {"type":"scan-ack","eventId":...}; whatever is unacknowledged is sent again,
// in order, on the next link. See ../README.md "Scan outbox".
//
// Why acks: webSocket.sendTXT() returning true only means lwIP took the bytes.
// A socket the backend has already dropped (a deploy, a flap) still accepts the
// write, and before 2026-12-02 the scan left the queue right there and was lost.
//
// Old backends never ack. The backend announces acks by answering the relay's
// hello with {"type":"hello-ack","scanAck":1}; with no answer inside
// kAckProbeMs the link runs LEGACY (send and forget, the old behaviour), so an
// old backend is never fed replays it cannot dedupe.
//
// The store is a plain struct so main.cpp can place it in RTC memory
// (RTC_NOINIT_ATTR): it then survives a software reset (reboot endpoint, OTA,
// panic, watchdog) but not a power cut. `restore()` validates it with a magic,
// a layout version and a CRC, and re-bases capture times onto the new clock.
#pragma once
#include <stdint.h>
#include <string.h>
#include <stdio.h>

namespace scan_outbox {

constexpr uint32_t kMax = 24;              // scans held at most; oldest dropped beyond
constexpr uint32_t kCodeMax = 128;         // matches the decode queue's slot size
constexpr uint32_t kIdMax = 28;
// Wait this long after connect for hello-ack. Generous: the hello and its
// answer share a marginal Wi-Fi link with BLE, and once a backend has acked in
// this boot the relay stays in ack mode anyway (see linkUp).
constexpr uint32_t kAckProbeMs = 8000;
constexpr uint32_t kAckResendMs = 15000;   // re-send a scan still unacked after this long
constexpr uint32_t kMagic = 0x5343414EUL;  // "SCAN"
constexpr uint32_t kVersion = 2;           // bump whenever Entry/Store change shape

constexpr uint32_t kCrashStableMs = 60000;  // a crash after this much uptime is not "consecutive"

enum AckMode : uint8_t { kProbing = 0, kAcks = 1, kLegacy = 2 };
// What ended the previous life, as far as the outbox cares.
enum ResetKind : uint8_t { kPowerOn = 0, kSoftware = 1, kCrash = 2 };

struct Entry {
  char     code[kCodeMax];
  char     id[kIdMax];
  uint32_t ms;       // capture time on THIS boot's clock
  uint32_t sentMs;   // last send, meaningful only while `sent`
  uint8_t  sent;     // written on the current link, awaiting its ack
};

struct Store {
  uint32_t magic;
  uint32_t version;
  uint32_t uptimeMs;  // clock at the last tick() -- ages restored entries
  uint32_t count;
  uint32_t crashStreak;  // consecutive crash resets the outbox has survived
  Entry    items[kMax];
  uint32_t crc;       // over count + items
};

inline uint32_t crc32(uint32_t crc, const uint8_t* p, uint32_t n) {
  crc = ~crc;
  while (n--) {
    crc ^= *p++;
    for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320UL & (0u - (crc & 1u)));
  }
  return ~crc;
}

/** What one service() pass did, for logging and counters. */
struct ServiceResult { uint32_t sent = 0, resent = 0; bool wentLegacy = false; };

class Outbox {
 public:
  explicit Outbox(Store& s) : s_(s) {}

  /** At boot. Keeps the store only after a software reset that left it intact. */
  //
  // CRASH LOOP GUARD. A scan whose replay crashes the board would otherwise be
  // restored and replayed forever. The outbox survives ONE crash reset (panic
  // or watchdog); a second crash before the board has run kCrashStableMs
  // discards it. A clean software reset clears the streak.
  uint32_t restore(ResetKind why, uint32_t now) {
    bool intact = s_.magic == kMagic && s_.version == kVersion && s_.count <= kMax && s_.crc == checksum();
    if (why == kPowerOn || !intact) { reset(0); return 0; }
    uint32_t streak = why == kCrash ? s_.crashStreak + 1 : 0;
    if (streak >= 2) { reset(streak); return 0; }
    s_.crashStreak = streak;
    for (uint32_t i = 0; i < s_.count; i++) {
      Entry& e = s_.items[i];
      e.code[kCodeMax - 1] = 0; e.id[kIdMax - 1] = 0;
      uint32_t age = s_.uptimeMs - e.ms;   // unsigned wrap keeps now - ms == age
      e.ms = now - age;
      e.sent = 0;
    }
    seal();
    return s_.count;
  }

  void reset(uint32_t crashStreak = 0) {
    memset(&s_, 0, sizeof(s_));
    s_.magic = kMagic; s_.version = kVersion; s_.crashStreak = crashStreak;
    seal();
  }

  /** Every loop: lets restore() age entries if a software reset follows. */
  void tick(uint32_t now) {
    s_.uptimeMs = now;
    if (s_.crashStreak && now > kCrashStableMs) { s_.crashStreak = 0; seal(); }
  }

  /** Hold a new scan. Returns true when it pushed the oldest one out. */
  bool add(const char* code, uint32_t now, uint32_t bootCount, uint16_t salt) {
    bool dropped = false;
    if (s_.count == kMax) { dropAt(0); dropped = true; }
    Entry& e = s_.items[s_.count];
    memset(&e, 0, sizeof(e));
    strncpy(e.code, code, kCodeMax - 1);
    snprintf(e.id, kIdMax, "%lu-%04x-%lu", (unsigned long)bootCount, (unsigned)salt, (unsigned long)++seq_);
    e.ms = now;
    s_.count++;
    seal();
    return dropped;
  }

  // Once a backend has acked in this boot, later links start in ack mode:
  // a hello-ack that arrives late (or is lost) must not drop a reconnect into
  // legacy send-and-forget. (A rollback to a backend that never acks then
  // costs replays it cannot dedupe -- far rarer than a slow answer.)
  void linkUp(uint32_t now) { mode_ = ackedThisBoot_ ? kAcks : kProbing; linkUpAt_ = now; }
  void linkDown() {
    for (uint32_t i = 0; i < s_.count; i++) s_.items[i].sent = 0;
    mode_ = ackedThisBoot_ ? kAcks : kProbing;
    seal();
  }
  void helloAck() { mode_ = kAcks; ackedThisBoot_ = true; }

  /** The backend has this scan. Returns its age in ms, or -1 if unknown. */
  int64_t ack(const char* id, uint32_t now) {
    for (uint32_t i = 0; i < s_.count; i++) {
      if (strncmp(s_.items[i].id, id, kIdMax) == 0) {
        int64_t age = (int64_t)(uint32_t)(now - s_.items[i].ms);
        dropAt(i);
        seal();
        return age;
      }
    }
    return -1;
  }

  /**
   * Send what is due, oldest first. `send(entry, delayedMs)` returns false when
   * the socket refuses the write; the pass stops there so order is kept.
   */
  template <class Send>
  ServiceResult service(bool connected, uint32_t now, Send send) {
    ServiceResult r;
    if (!connected || !s_.count) return r;
    if (mode_ == kProbing) {
      if (now - linkUpAt_ < kAckProbeMs) return r;
      mode_ = kLegacy; r.wentLegacy = true;
    }
    bool changed = false;
    for (uint32_t i = 0; i < s_.count;) {
      Entry& e = s_.items[i];
      bool due = !e.sent || (mode_ == kAcks && now - e.sentMs > kAckResendMs);
      if (!due) { i++; continue; }
      bool again = e.sent;
      if (!send(e, now - e.ms)) break;
      changed = true;
      if (again) r.resent++; else r.sent++;
      if (mode_ == kLegacy) { dropAt(i); continue; }   // old backend: gone once written
      e.sent = 1; e.sentMs = now;
      i++;
    }
    if (changed) seal();
    return r;
  }

  uint32_t count() const { return s_.count; }
  uint32_t inFlight() const {
    uint32_t n = 0;
    for (uint32_t i = 0; i < s_.count; i++) n += s_.items[i].sent ? 1 : 0;
    return n;
  }
  AckMode mode() const { return mode_; }
  const Entry& at(uint32_t i) const { return s_.items[i]; }

 private:
  uint32_t checksum() const {
    uint32_t c = crc32(0, (const uint8_t*)&s_.count, sizeof(s_.count));
    uint32_t n = s_.count <= kMax ? s_.count : kMax;
    return crc32(c, (const uint8_t*)s_.items, sizeof(Entry) * n);
  }
  void seal() { s_.crc = checksum(); }
  void dropAt(uint32_t i) {
    memmove(&s_.items[i], &s_.items[i + 1], sizeof(Entry) * (s_.count - i - 1));
    s_.count--;
  }

  Store&   s_;
  uint32_t seq_ = 0;
  uint32_t linkUpAt_ = 0;
  AckMode  mode_ = kProbing;
  bool     ackedThisBoot_ = false;
};

}  // namespace scan_outbox

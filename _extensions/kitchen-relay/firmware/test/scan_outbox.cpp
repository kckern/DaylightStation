// Host test for the kitchen relay's scan outbox (include/ScanOutbox.h).
//   g++ -std=c++17 -Wall -Iinclude test/scan_outbox.cpp -o /tmp/scan_outbox && /tmp/scan_outbox
#include "ScanOutbox.h"
#include <cassert>
#include <iostream>
#include <string>
#include <vector>

using namespace scan_outbox;

struct Wire {
  bool up = true;          // does sendTXT accept the write
  std::vector<std::pair<std::string, std::string>> frames;   // (code, id)
  std::vector<uint32_t> delays;
  bool operator()(const Entry& e, uint32_t delayedMs) {
    if (!up) return false;
    frames.emplace_back(e.code, e.id); delays.push_back(delayedMs);
    return true;
  }
};

static Store freshStore() { Store s; memset(&s, 0xA5, sizeof(s)); return s; }   // RTC garbage

int main() {
  // 1. Backend that acks: a scan stays until acked, even though the write "succeeded".
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; uint32_t t = 1000;
    o.linkUp(t); o.helloAck();
    o.add("9780064400558", t, 164, 0xa1b2);
    o.service(true, t, std::ref(w));
    assert(w.frames.size() == 1 && o.count() == 1 && o.inFlight() == 1);
    assert(w.frames[0].second == "164-a1b2-1");
    assert(o.ack("164-a1b2-1", t + 50) >= 0 && o.count() == 0);
  }
  // 2. Written into a dead socket, never acked: replayed on the next link, in order.
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; uint32_t t = 1000;
    o.linkUp(t); o.helloAck();
    o.add("A", t, 1, 1); o.add("B", t + 10, 1, 1);
    o.service(true, t + 10, std::ref(w));
    assert(w.frames.size() == 2 && o.inFlight() == 2);
    o.linkDown();                              // the socket was already dead
    assert(o.inFlight() == 0 && o.count() == 2);
    // Down for a minute; a third scan is held meanwhile.
    o.add("C", t + 30000, 1, 1);
    o.service(false, t + 30000, std::ref(w));
    assert(w.frames.size() == 2);
    t += 60000;
    o.linkUp(t); o.helloAck();
    o.service(true, t, std::ref(w));
    assert(w.frames.size() == 5);
    assert(w.frames[2].first == "A" && w.frames[3].first == "B" && w.frames[4].first == "C");
    assert(w.frames[2].second == w.frames[0].second);   // same id: the backend dedupes it
    assert(w.delays[2] == 60000 && w.delays[4] == 30000);
  }
  // 3. Old backend (no hello-ack): wait the probe, then send and forget -- never replay.
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; uint32_t t = 1000;
    o.linkUp(t);
    o.add("A", t, 1, 1);
    o.service(true, t + kAckProbeMs - 1, std::ref(w));
    assert(w.frames.empty());                  // still probing
    ServiceResult r = o.service(true, t + kAckProbeMs, std::ref(w));
    assert(r.wentLegacy && w.frames.size() == 1 && o.count() == 0 && o.mode() == kLegacy);
    o.linkDown(); o.linkUp(t + 10000);
    o.service(true, t + 20000, std::ref(w));
    assert(w.frames.size() == 1);              // nothing to replay
  }
  // 4. A refused write stops the pass and keeps order.
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; w.up = false;
    o.linkUp(0); o.helloAck();
    o.add("A", 0, 1, 1); o.add("B", 0, 1, 1);
    o.service(true, 0, std::ref(w));
    assert(o.inFlight() == 0 && o.count() == 2);
    w.up = true; o.service(true, 1, std::ref(w));
    assert(w.frames.size() == 2 && w.frames[0].first == "A");
  }
  // 5. Unacked on a live link: re-sent after kAckResendMs, not before.
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; o.linkUp(0); o.helloAck();
    o.add("A", 0, 1, 1);
    o.service(true, 0, std::ref(w));
    o.service(true, kAckResendMs, std::ref(w));
    assert(w.frames.size() == 1);
    ServiceResult r = o.service(true, kAckResendMs + 1, std::ref(w));
    assert(r.resent == 1 && w.frames.size() == 2);
  }
  // 6. Overflow drops the OLDEST.
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    for (uint32_t i = 0; i < kMax; i++) assert(!o.add(std::to_string(i).c_str(), i, 1, 1));
    assert(o.add("new", 99, 1, 1));
    assert(o.count() == kMax && std::string(o.at(0).code) == "1" && std::string(o.at(kMax - 1).code) == "new");
  }
  // 7. Software reset: the store survives, ages carry over, ids are kept.
  {
    Store s = freshStore();
    { Outbox o(s); o.restore(kPowerOn, 0); o.add("A", 5000, 164, 0xa1b2); o.tick(65000); }
    Outbox again(s);
    assert(again.restore(kSoftware, 300) == 1);
    Wire w; again.linkUp(300); again.helloAck();
    again.service(true, 300, std::ref(w));
    assert(w.frames.size() == 1 && w.frames[0].second == "164-a1b2-1");
    assert(w.delays[0] == 60000);              // waited 60 s before the reset
  }
  // 8. Power-on (or a corrupted store): start empty.
  {
    Store s = freshStore();
    { Outbox o(s); o.restore(kPowerOn, 0); o.add("A", 0, 1, 1); }
    Outbox cold(s); assert(cold.restore(kPowerOn, 0) == 0 && cold.count() == 0);
    Store t = freshStore();
    { Outbox o(t); o.restore(kPowerOn, 0); o.add("A", 0, 1, 1); }
    t.items[0].code[0] = 'Z';                  // bit rot
    Outbox rotted(t); assert(rotted.restore(kSoftware, 0) == 0);
    Store g = freshStore(); Outbox garbage(g); assert(garbage.restore(kSoftware, 0) == 0);
  }
  // 9. Review: an ack seen once this boot keeps the link in ack mode on later
  //    connects -- a slow hello-ack must not drop a reconnect into legacy.
  {
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; o.linkUp(0); o.helloAck();
    o.linkDown(); o.linkUp(100000);
    assert(o.mode() == kAcks);
    o.add("A", 100000, 1, 1);
    o.service(true, 100000, std::ref(w));       // no probe wait
    assert(w.frames.size() == 1 && o.inFlight() == 1);
  }
  // 10. The probe waits ~8 s for a hello-ack before going legacy.
  {
    assert(kAckProbeMs >= 8000);
    Store s = freshStore(); Outbox o(s); o.restore(kPowerOn, 0);
    Wire w; o.linkUp(0); o.add("A", 0, 1, 1);
    o.service(true, 5000, std::ref(w));
    assert(w.frames.empty());
    o.helloAck();                              // a slow answer still lands in time
    o.service(true, 5001, std::ref(w));
    assert(w.frames.size() == 1 && o.mode() == kAcks && o.count() == 1);
  }
  // 11. Crash loop: the first crash restores, a second consecutive crash does not.
  {
    Store s = freshStore();
    { Outbox o(s); o.restore(kPowerOn, 0); o.add("A", 0, 1, 1); o.tick(1000); }
    { Outbox o(s); assert(o.restore(kCrash, 0) == 1); o.tick(1000); }        // crashed again within a second
    { Outbox o(s); assert(o.restore(kCrash, 0) == 0 && o.count() == 0); }
  }
  // 12. A crash after a long healthy run is not "consecutive"; a software reset clears the streak.
  {
    Store s = freshStore();
    { Outbox o(s); o.restore(kPowerOn, 0); o.add("A", 0, 1, 1); o.tick(1000); }
    { Outbox o(s); assert(o.restore(kCrash, 0) == 1); o.tick(kCrashStableMs + 1); }
    { Outbox o(s); assert(o.restore(kCrash, 0) == 1); o.tick(1000); }
    { Outbox o(s); assert(o.restore(kSoftware, 0) == 1); o.tick(1000); }
    { Outbox o(s); assert(o.restore(kCrash, 0) == 1); }
  }
  std::cout << "scan_outbox: all cases passed\n";
  return 0;
}

#!/usr/bin/env python3
"""telemetry_ship.py: batching, success, failure put-back, fallback, cap,
413 split, crash leftovers, invalid lines, and the real HTTP request shape.

Stdlib only; no network: the sender is injected, and the one urllib check
stubs urllib.request.urlopen.

Run: python3 tests/test_telemetry_ship.py
"""
import io
import json
import os
import sys
import tempfile
import urllib.error
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import telemetry_ship as ts  # noqa: E402

FAILED = 0
RAN = 0


def check(cond, msg):
    global FAILED, RAN
    RAN += 1
    if not cond:
        FAILED += 1
        print(f"  FAIL: {msg}")


def ev(i, pad=0):
    return {"event": f"playback-hub.t{i}", "level": "info", "ts": "2026-12-01T00:00:00-07:00",
            "data": {"i": str(i), **({"pad": "x" * pad} if pad else {})},
            "context": {"app": "playback-hub"}}


def setup(td, events=(), base_url="http://primary", raw_lines=()):
    base = Path(td)
    (base / "telemetry").mkdir(parents=True, exist_ok=True)
    if base_url is not None:
        (base / ".devices.runtime.json").write_text(json.dumps({"daylight_station": {"base_url": base_url}}))
    with open(base / "telemetry" / "spool.jsonl", "w") as f:
        for e in events:
            f.write(json.dumps(e) + "\n")
        for line in raw_lines:
            f.write(line + "\n")
    return base


def spooled(base):
    p = base / "telemetry" / "spool.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()] if p.exists() else []


def leftovers(base):
    return sorted(p.name for p in (base / "telemetry").glob("spool.sending.*"))


class Sender:
    """Scripted sender: `script` maps a call index or base to a behaviour."""

    def __init__(self, fail_at=None, fail_base=None, status_fn=None, on_send=None):
        self.calls = []
        self.fail_at = fail_at
        self.fail_base = fail_base
        self.status_fn = status_fn
        self.on_send = on_send

    def __call__(self, base, events):
        n = len(self.calls)
        self.calls.append((base, list(events)))
        if self.on_send:
            self.on_send(n)
        if self.fail_base and base == self.fail_base:
            raise ts.ConnectError("refused")
        if self.fail_at is not None and n >= self.fail_at:
            raise ts.SendError("HTTP 503")
        return self.status_fn(events) if self.status_fn else 202


def sent_events(sender):
    return [e for _, evs in sender.calls for e in evs]


# --- batching ---------------------------------------------------------------
b = ts.batches([ev(i) for i in range(450)])
check([len(x) for x in b] == [200, 200, 50], f"200-event batches {[len(x) for x in b]}")
big = [ev(i, pad=10_000) for i in range(30)]
b = ts.batches(big)
check(all(len(json.dumps({"source": "playback-hub", "events": x})) <= ts.MAX_BATCH_BYTES for x in b),
      "every batch body <= 120 KB")
check(sum(len(x) for x in b) == 30 and len(b) >= 3, f"byte-split batches {[len(x) for x in b]}")

# --- success deletes, order kept --------------------------------------------
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(i) for i in range(250)])
    s = Sender()
    r = ts.Shipper(base, send=s, env={}).run_once()
    check(r["status"] == "ok" and r["sent"] == 250, f"sent all {r}")
    check([e["data"]["i"] for e in sent_events(s)] == [str(i) for i in range(250)], "order preserved")
    check(len(s.calls) == 2 and all(b == "http://primary" for b, _ in s.calls), "two batches to primary")
    check(not (base / "telemetry" / "spool.jsonl").exists() and leftovers(base) == [], "spool consumed")
    r = ts.Shipper(base, send=s, env={}).run_once()
    check(r["status"] == "idle" and len(s.calls) == 2, "empty spool -> idle, no request")

# --- network failure puts events back ahead of new ones ----------------------
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(i) for i in range(300)])
    live = base / "telemetry" / "spool.jsonl"

    def append_meanwhile(n):
        if n == 1:  # while the 2nd batch is in flight, the daemon writes more
            with open(live, "a") as f:
                f.write(json.dumps(ev(1000)) + "\n" + json.dumps(ev(1001)) + "\n")

    s = Sender(fail_at=1, on_send=append_meanwhile)
    r = ts.Shipper(base, send=s, env={}).run_once()
    check(r["status"] == "failed" and r["sent"] == 200 and r["requeued"] == 100, f"partial then fail {r}")
    order = [e["data"]["i"] for e in spooled(base)]
    check(order == [str(i) for i in range(200, 300)] + ["1000", "1001"],
          f"unsent first, then events written meanwhile ({order[:2]}..{order[-3:]})")
    check(leftovers(base) == [], "no sending files left after put-back")
    s2 = Sender()
    r = ts.Shipper(base, send=s2, env={}).run_once()
    check(r["status"] == "ok" and [e["data"]["i"] for e in sent_events(s2)] == order, "next run sends them in order")

# --- connection failure -> LAN fallback ---------------------------------------
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(i) for i in range(250)])
    s = Sender(fail_base="http://primary")
    r = ts.Shipper(base, send=s, env={"PLAYBACK_HUB_API_FALLBACK": "http://lan:3111/"}).run_once()
    check(r["status"] == "ok" and r["base"] == "fallback", f"fallback used {r}")
    check([b for b, _ in s.calls] == ["http://primary", "http://lan:3111", "http://lan:3111"],
          f"primary once, then fallback for the rest {[b for b, _ in s.calls]}")
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(i) for i in range(5)])
    s = Sender(fail_base="http://primary")
    r = ts.Shipper(base, send=s, env={}).run_once()
    check(r["status"] == "failed" and len(spooled(base)) == 5, "no fallback configured -> kept")
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(1)], base_url=None)
    s = Sender()
    r = ts.Shipper(base, send=s, env={"PLAYBACK_HUB_API_FALLBACK": "http://lan:3111"}).run_once()
    check(r["status"] == "ok" and s.calls[0][0] == "http://lan:3111", "no base_url -> fallback is primary")
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(1)], base_url=None)
    r = ts.Shipper(base, send=Sender(), env={}).run_once()
    check(r["status"] == "no-base" and len(spooled(base)) == 1, "nowhere to send -> kept")

# --- 2 MB cap drops oldest, then telemetry.dropped goes first ----------------
with tempfile.TemporaryDirectory() as td:
    events = [ev(i, pad=1000) for i in range(2500)]  # ~2.6 MB
    base = setup(td, events)
    r = ts.Shipper(base, send=Sender(fail_at=0), env={}).run_once()
    kept = spooled(base)
    size = sum(len(json.dumps(e, separators=(",", ":"))) + 1 for e in kept)
    check(r["capped"] > 0 and size <= ts.MAX_SPOOL_BYTES, f"capped under 2 MB ({r['capped']} dropped, {size} B)")
    check(kept[-1]["data"]["i"] == "2499" and kept[0]["data"]["i"] == str(r["capped"]), "oldest dropped, newest kept")
    check((base / "telemetry" / "dropped.count").read_text().strip() == str(r["capped"]), "dropped.count recorded")
    s = Sender()
    r2 = ts.Shipper(base, send=s, env={}).run_once()
    first = s.calls[0][1]
    check(len(first) == 1 and first[0]["event"] == "playback-hub.telemetry.dropped"
          and first[0]["level"] == "warn" and first[0]["data"]["count"] == str(r["capped"]),
          f"dropped event sent first {first[:1]}")
    check(not (base / "telemetry" / "dropped.count").exists(), "count reset after it was sent")
    check(r2["sent"] == len(kept), "then the kept events")

# --- 413 splits; a lone refused event is dropped and counted -----------------
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(i) for i in range(8)])

    def status(events):
        if len(events) > 2:
            return 413
        if any(e["data"]["i"] == "5" for e in events):
            return 413
        return 202

    s = Sender(status_fn=status)
    r = ts.Shipper(base, send=s, env={}).run_once()
    got = [e["data"]["i"] for _, evs in s.calls for e in evs if status(evs) == 202]
    check(got == ["0", "1", "2", "3", "4", "6", "7"], f"split delivers all but the refused one {got}")
    check(r["status"] == "ok" and r["refused"] == 1, f"refused counted {r}")
    check((base / "telemetry" / "dropped.count").read_text().strip() == "1", "refused event in dropped.count")

# --- crash leftovers first; invalid lines skipped -----------------------------
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(10)], raw_lines=["{not json", "", '"a string"', '{"no_event":1}'])
    left = base / "telemetry" / "spool.sending.999.1"
    left.write_text(json.dumps(ev(1)) + "\n" + json.dumps(ev(2)) + "\n")
    os.utime(left, (1, 1))
    s = Sender()
    r = ts.Shipper(base, send=s, env={}).run_once()
    check([e["data"]["i"] for e in sent_events(s)] == ["1", "2", "10"], f"leftover first {sent_events(s)}")
    check(r["invalid"] == 3, f"3 invalid lines counted {r}")
    check(leftovers(base) == [], "leftover removed after send")

# --- real http_send: request shape, statuses, connect errors -----------------
captured = {}


class Resp(io.BytesIO):
    status = 202

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake_urlopen(req, timeout=None):
    captured.update(url=req.full_url, body=json.loads(req.data), headers=dict(req.header_items()),
                    timeout=timeout, method=req.get_method())
    mode = captured.get("mode")
    if mode == "503":
        raise urllib.error.HTTPError(req.full_url, 503, "x", {}, None)
    if mode == "413":
        raise urllib.error.HTTPError(req.full_url, 413, "x", {}, None)
    if mode == "down":
        raise urllib.error.URLError("Connection refused")
    return Resp(b'{"accepted":1}')


saved = ts.urllib.request.urlopen
ts.urllib.request.urlopen = fake_urlopen
try:
    check(ts.http_send("http://h", [ev(1)]) == 202, "2xx status returned")
    check(captured["url"] == "http://h/api/v1/client-log" and captured["method"] == "POST", f"url {captured['url']}")
    check(captured["body"]["source"] == "playback-hub" and len(captured["body"]["events"]) == 1, "body shape")
    hdr = {k.lower(): v for k, v in captured["headers"].items()}
    check(hdr.get("x-daylight-device") == "playback-hub", f"device header {hdr}")
    check(captured["timeout"] == 5, "5 s timeout")
    captured["mode"] = "413"
    check(ts.http_send("http://h", [ev(1)]) == 413, "413 returned, not raised")
    for mode, exc in (("503", ts.SendError), ("down", ts.ConnectError)):
        captured["mode"] = mode
        try:
            ts.http_send("http://h", [ev(1)])
            check(False, f"{mode} should raise")
        except exc:
            check(True, mode)
        except Exception as e:
            check(False, f"{mode} raised {type(e).__name__}")
    check(not issubclass(ts.SendError, ts.ConnectError), "a 5xx does not trigger the fallback")
finally:
    ts.urllib.request.urlopen = saved

# --- main() never raises -----------------------------------------------------
with tempfile.TemporaryDirectory() as td:
    base = setup(td, [ev(1)], base_url="http://127.0.0.1:9")  # nothing listens; failure path
    ts.urllib.request.urlopen = lambda *a, **k: (_ for _ in ()).throw(urllib.error.URLError("refused"))
    try:
        rc = ts.main(["--once", "--base-dir", str(base)])
        check(rc == 0 and len(spooled(base)) == 1, "main: failure keeps the event, exit 0")
        state = json.loads((base / "telemetry" / "ship.state.json").read_text())
        check(state.get("failing_since"), "failing state recorded for journal throttle")
    finally:
        ts.urllib.request.urlopen = saved

print(f"Ran {RAN}, failed {FAILED}")
sys.exit(1 if FAILED else 0)

#!/usr/bin/env python3
"""Ship the playback hub's telemetry spool to the household log store.

The daemon (`logev`, `dispatch_alert`, the window loop) and web.py append one
client-log event per line to <base>/telemetry/spool.jsonl. This script, run
every few seconds with --once, sends those lines to the backend's
`POST {base_url}/api/v1/client-log` as source "playback-hub".

  1. Leftover spool.sending.* files (a run that crashed) are picked up first,
     then spool.jsonl is renamed to spool.sending.<pid>. Writers that append
     meanwhile create a fresh spool.jsonl, so nothing is written into a file
     this run is reading.
  2. Invalid lines are skipped and counted. If the pending events exceed
     MAX_SPOOL_BYTES, the OLDEST are dropped and the count added to
     telemetry/dropped.count.
  3. A non-zero dropped count is sent first, as one `playback-hub.telemetry.dropped`
     warn event; the count resets when it is accepted.
  4. Events go out in batches of at most MAX_EVENTS events and MAX_BATCH_BYTES
     bytes. A connection failure retries the batch once against the LAN
     fallback base (PLAYBACK_HUB_API_FALLBACK); once the fallback answers it is
     used for the rest of the run. 413 splits the batch; a single event still
     refused is dropped and counted.
  5. Everything sent: the sending files are deleted. A network failure, a 5xx
     or a 429: the unsent events go back AHEAD of anything appended to the live
     spool meanwhile (new file + hard-link, so no concurrent append is lost),
     and the run stops.

Stdlib only. Never raises out of main(); prints one line to the journal only
when something changed (sent, failed, recovered), not every 5 s.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

SOURCE = "playback-hub"
DEVICE = "playback-hub"
PATH = "/api/v1/client-log"
MAX_EVENTS = 200
MAX_BATCH_BYTES = 120 * 1024
MAX_SPOOL_BYTES = 2 * 1024 * 1024
TIMEOUT_SEC = 5
FAIL_REPEAT_SEC = 300   # while failing, say so in the journal at most this often
SETTLE_SEC = 0.05       # after a rename, let an append already in flight land


class SendError(Exception):
    """Retry later: the network, a 5xx or a 429."""


class ConnectError(SendError):
    """The base did not answer at all (worth trying the fallback)."""


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()) + _offset()


def _offset():
    off = time.strftime("%z", time.localtime())
    return f"{off[:3]}:{off[3:]}" if len(off) == 5 else off


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] [telemetry] {msg}", flush=True)


# --------------------------------------------------------------------- config

def load_bases(base_dir, env=None):
    """(primary, fallback) API bases. Primary from the runtime config's
    daylight_station.base_url; fallback from PLAYBACK_HUB_API_FALLBACK."""
    env = os.environ if env is None else env
    primary = ""
    try:
        doc = json.loads((Path(base_dir) / ".devices.runtime.json").read_text())
        primary = str(((doc or {}).get("daylight_station") or {}).get("base_url") or "")
    except Exception:
        primary = ""
    fallback = str(env.get("PLAYBACK_HUB_API_FALLBACK", "") or "")
    primary, fallback = primary.rstrip("/"), fallback.rstrip("/")
    if not primary:
        primary, fallback = fallback, ""
    if fallback == primary:
        fallback = ""
    return primary, fallback


# ---------------------------------------------------------------------- HTTP

def http_send(base, events, timeout=TIMEOUT_SEC):
    """POST one batch. Returns the HTTP status for 2xx/4xx. Raises
    ConnectError when nothing answered, SendError on 5xx/429."""
    body = json.dumps({"source": SOURCE, "events": events}, separators=(",", ":")).encode()
    req = urllib.request.Request(
        base + PATH, data=body, method="POST",
        headers={"Content-Type": "application/json",
                 "X-Daylight-Device": DEVICE,
                 "User-Agent": "playback-hub-telemetry/1"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status
    except urllib.error.HTTPError as e:
        if e.code >= 500 or e.code == 429:
            raise SendError(f"HTTP {e.code}")
        return e.code
    except Exception as e:  # URLError, timeout, connection reset, DNS
        raise ConnectError(str(getattr(e, "reason", e))[:120])


# ---------------------------------------------------------------------- spool

class Spool:
    def __init__(self, base_dir):
        self.dir = Path(base_dir) / "telemetry"
        self.live = self.dir / "spool.jsonl"
        self.dropped_file = self.dir / "dropped.count"
        self.state_file = self.dir / "ship.state.json"

    # dropped counter
    def dropped(self):
        try:
            return max(0, int(self.dropped_file.read_text().strip() or 0))
        except Exception:
            return 0

    def set_dropped(self, n):
        if n <= 0:
            self.dropped_file.unlink(missing_ok=True)
            return
        tmp = self.dir / f"dropped.count.{os.getpid()}"
        tmp.write_text(str(n))
        os.replace(tmp, self.dropped_file)

    def add_dropped(self, n):
        if n > 0:
            self.set_dropped(self.dropped() + n)

    # files
    def claim(self):
        """Leftover sending files (oldest first), then the live spool renamed."""
        files = sorted(self.dir.glob("spool.sending.*"), key=lambda p: (p.stat().st_mtime, p.name))
        try:
            if self.live.stat().st_size > 0:
                mine = self.dir / f"spool.sending.{os.getpid()}.{time.time_ns()}"
                os.rename(self.live, mine)
                time.sleep(SETTLE_SEC)
                files.append(mine)
        except FileNotFoundError:
            pass
        return files

    @staticmethod
    def read_lines(files):
        """Valid event lines in order (raw text kept), and the invalid count."""
        good, bad = [], 0
        for f in files:
            try:
                text = f.read_bytes().decode("utf-8", errors="replace")
            except FileNotFoundError:
                continue
            for line in text.splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    bad += 1
                    continue
                if not isinstance(ev, dict) or not isinstance(ev.get("event"), str) or not ev["event"]:
                    bad += 1
                    continue
                good.append((ev, len(line) + 1))
        return good, bad

    def put_back(self, events):
        """Prepend `events` to the live spool without losing a concurrent
        append: build a new file with our events plus whatever the live spool
        holds, then hard-link it in (fails if a writer created a new spool
        meanwhile, in which case that one is folded in too)."""
        tmp = self.dir / f"spool.requeue.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as out:
            for ev in events:
                out.write(json.dumps(ev, separators=(",", ":"), ensure_ascii=False) + "\n")
        try:
            for _ in range(50):
                grabbed = self.dir / f"spool.merge.{os.getpid()}"
                try:
                    os.rename(self.live, grabbed)
                    time.sleep(SETTLE_SEC)
                    with open(tmp, "ab") as out:
                        out.write(grabbed.read_bytes())
                    grabbed.unlink()
                except FileNotFoundError:
                    pass
                try:
                    os.link(tmp, self.live)
                    return True
                except FileExistsError:
                    continue
            # Writers kept winning the race: park the merged events as a
            # leftover sending file, which the next run reads first.
            os.rename(tmp, self.dir / f"spool.sending.0-requeue.{os.getpid()}.{time.time_ns()}")
            return True
        finally:
            tmp.unlink(missing_ok=True)

    # journal throttle
    def state(self):
        try:
            return json.loads(self.state_file.read_text())
        except Exception:
            return {}

    def set_state(self, st):
        try:
            tmp = self.dir / f"ship.state.{os.getpid()}"
            tmp.write_text(json.dumps(st))
            os.replace(tmp, self.state_file)
        except Exception:
            pass


def cap_events(items, limit=MAX_SPOOL_BYTES):
    """Drop the oldest events until the total line bytes fit `limit`."""
    total = sum(size for _, size in items)
    drop = 0
    while drop < len(items) and total > limit:
        total -= items[drop][1]
        drop += 1
    return items[drop:], drop


def batches(events, max_events=MAX_EVENTS, max_bytes=MAX_BATCH_BYTES):
    """Greedy batches by count and by serialized size (envelope included)."""
    out, cur, size = [], [], 40
    for ev in events:
        n = len(json.dumps(ev, separators=(",", ":"))) + 1
        if cur and (len(cur) >= max_events or size + n > max_bytes):
            out.append(cur)
            cur, size = [], 40
        cur.append(ev)
        size += n
    if cur:
        out.append(cur)
    return out


# ---------------------------------------------------------------------- run

class Shipper:
    def __init__(self, base_dir, send=http_send, env=None):
        self.spool = Spool(base_dir)
        self.send = send
        self.primary, self.fallback = load_bases(base_dir, env)
        self.base = self.primary
        self.fallback_tried = False
        self.refused = 0   # single events a 413 would not take

    def _post(self, events):
        """Send one request, trying the LAN fallback once on a connect error."""
        try:
            return self.send(self.base, events)
        except ConnectError:
            if not self.fallback or self.fallback_tried or self.base == self.fallback:
                raise
            self.fallback_tried = True
            status = self.send(self.fallback, events)
            self.base = self.fallback   # it answered: use it for the rest of the run
            return status

    def _deliver(self, events):
        """Deliver a batch, splitting on 413. Raises SendError to stop."""
        status = self._post(events)
        if status == 413:
            if len(events) == 1:
                self.refused += 1
                return
            mid = len(events) // 2
            self._deliver(events[:mid])
            self._deliver(events[mid:])
            return
        if 200 <= status < 300:
            return
        # Another 4xx: retrying would refuse it forever. Drop and count it.
        self.refused += len(events)

    def run_once(self):
        sp = self.spool
        sp.dir.mkdir(parents=True, exist_ok=True)
        files = sp.claim()
        if not files and sp.dropped() == 0:
            return {"sent": 0, "status": "idle"}
        items, invalid = sp.read_lines(files)
        items, capped = cap_events(items)
        if capped:
            sp.add_dropped(capped)
        events = [ev for ev, _ in items]

        if not self.base:
            # Nowhere to send: keep them (capped) for when a base appears.
            if files:
                sp.put_back(events)
                for f in files:
                    f.unlink(missing_ok=True)
            return {"sent": 0, "status": "no-base", "invalid": invalid, "capped": capped}

        sent = 0
        pending = batches(events)
        try:
            dropped = sp.dropped()
            if dropped:
                self._deliver([{"event": "playback-hub.telemetry.dropped", "level": "warn",
                                "ts": now_iso(), "data": {"count": str(dropped)},
                                "context": {"app": "playback-hub", "component": "telemetry"}}])
                sp.set_dropped(sp.dropped() - dropped)
            while pending:
                self._deliver(pending[0])
                sent += len(pending[0])
                pending.pop(0)
        except SendError as e:
            unsent = [ev for b in pending for ev in b]
            if sp.put_back(unsent):
                for f in files:
                    f.unlink(missing_ok=True)
            # put_back failing leaves the sending files for the next run.
            sp.add_dropped(self.refused)
            return {"sent": sent, "status": "failed", "error": str(e), "invalid": invalid,
                    "capped": capped, "requeued": len(unsent)}
        for f in files:
            f.unlink(missing_ok=True)
        sp.add_dropped(self.refused)
        return {"sent": sent, "status": "ok", "invalid": invalid, "capped": capped,
                "refused": self.refused, "base": "fallback" if self.base == self.fallback and self.fallback else "primary"}


def report(spool, result, now=None):
    """One journal line when something worth reading happened."""
    now = time.time() if now is None else now
    st = spool.state()
    status = result.get("status")
    extra = "".join(f" {k}={result[k]}" for k in ("invalid", "capped", "refused")
                    if result.get(k))
    if status == "failed":
        since = st.get("failing_since") or now
        if not st.get("failing_since") or now - st.get("last_print", 0) >= FAIL_REPEAT_SEC:
            log(f"send failed ({result.get('error')}), {result.get('requeued', 0)} events kept "
                f"in the spool, failing for {int(now - since)}s{extra}")
            st["last_print"] = now
        st["failing_since"] = since
        spool.set_state(st)
        return
    if status == "ok":
        if st.get("failing_since"):
            log(f"sending again after {int(now - st['failing_since'])}s: sent {result['sent']} "
                f"via {result.get('base')}{extra}")
            spool.set_state({})
        elif result.get("sent") and (extra or result.get("base") == "fallback"):
            log(f"sent {result['sent']} via {result.get('base')}{extra}")
        return
    if status == "no-base" and now - st.get("last_print", 0) >= FAIL_REPEAT_SEC:
        log("no daylight_station.base_url and no PLAYBACK_HUB_API_FALLBACK: events stay in the spool")
        spool.set_state({**st, "last_print": now})


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--once", action="store_true", help="ship what is spooled now, then exit")
    ap.add_argument("--base-dir", default=os.environ.get("PLAYBACK_HUB_DIR")
                    or str(Path.home() / "playback-hub"))
    args = ap.parse_args(argv)
    try:
        shipper = Shipper(args.base_dir)
        result = shipper.run_once()
        report(shipper.spool, result)
    except Exception as e:  # never crash the daemon's loop with a traceback storm
        log(f"shipper error: {type(e).__name__}: {str(e)[:200]}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

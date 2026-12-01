#!/usr/bin/env python3
"""web.py remote-control API: seek, jump, volume, stop and the queue.

Stdlib + the project's own web module only. No HTTP server is started: the
handler is built with Handler.__new__ and its I/O methods are replaced, so the
tests call the route methods directly. One block runs against tests/fake_mpv.py
on a temp socket to prove the real IPC path.

Run: python3 tests/test_web_remote.py
"""
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import web  # noqa: E402

FAILED = 0
RAN = 0


def check(cond, msg):
    global FAILED, RAN
    RAN += 1
    if not cond:
        FAILED += 1
        print(f"  FAIL: {msg}")


# --- queue_from_mpv_playlist -------------------------------------------------
items, cur = web.queue_from_mpv_playlist([
    {"filename": "/home/hub/playback-hub/cache/461309.mp3", "title": "Silent Night"},
    {"filename": "/home/hub/playback-hub/cache/461310.mp3", "title": "Joy",
     "current": True, "playing": True},
])
check(cur == 1, "current index from current flag")
check(items == [
    {"index": 0, "plex_id": "461309", "title": "Silent Night"},
    {"index": 1, "plex_id": "461310", "title": "Joy"},
], f"normal list -> items {items}")

items, cur = web.queue_from_mpv_playlist([{"filename": "/c/12.mp3"}])
check(items[0]["title"] is None and items[0]["plex_id"] == "12", "missing title -> None")
check(cur is None, "no current -> None")

items, _ = web.queue_from_mpv_playlist([{"filename": "/c/bumper-a.mp3", "title": "B"}])
check(items[0]["plex_id"] is None, "non-numeric basename -> plex_id None")

items, cur = web.queue_from_mpv_playlist(["junk", {"title": "x"}, {"filename": "/c/7.mp3", "playing": True}])
check([i["index"] for i in items] == [0, 1, 2], "non-dict and filename-less entries keep an index")
check(items[0]["plex_id"] is None and items[1]["plex_id"] is None, "bad entries -> plex_id None")
check(items[1]["title"] == "x", "filename-less entry keeps its title")
check(cur == 2, "playing flag counts as current")

check(web.queue_from_mpv_playlist(None) == ([], None), "non-list -> empty")


# --- handler harness ---------------------------------------------------------
class Harness:
    def __init__(self, slots_dir, devices, playlist_count=3, mpv_up=True, body=None):
        self.sent = []          # mpv commands
        self.answers = []       # (data, status)
        self.runs = []          # subprocess argv
        self.playlist_count = playlist_count
        self.slots_dir = slots_dir
        self.devices = devices
        self.mpv_up = mpv_up
        self.body = body or {}

        h = web.Handler.__new__(web.Handler)
        h._read_body = lambda: self.body
        h._json = lambda data, status=200: self.answers.append((data, status))
        self.h = h

    def mpv(self, sock, cmd):
        if not self.mpv_up:
            return None
        self.sent.append(cmd)
        if cmd == ["get_property", "playlist-count"]:
            return {"data": self.playlist_count, "error": "success"}
        if cmd == ["get_property", "playlist"]:
            return {"data": [{"filename": "/c/5.mp3", "current": True}], "error": "success"}
        return {"error": "success"}

    def run(self, argv, **kw):
        self.runs.append((argv, kw))
        return subprocess.CompletedProcess(argv, 0, stdout='{"ok":true,"stopped":"grey"}\n', stderr="")

    def __enter__(self):
        self._saved = (web.mpv_command, web.read_devices, web.subprocess.run, web.SLOTS_DIR)
        web.mpv_command = self.mpv
        web.read_devices = lambda: self.devices
        web.subprocess.run = self.run
        web.SLOTS_DIR = self.slots_dir
        return self

    def __exit__(self, *a):
        web.mpv_command, web.read_devices, web.subprocess.run, web.SLOTS_DIR = self._saved

    def last(self):
        return self.answers[-1]

    def mutating(self):
        """mpv commands other than the liveness / count reads."""
        return [c for c in self.sent if c[0] != "get_property"]


DEVICES = [{"slot": 4, "color": "grey", "volume": {"min": 10, "max": 70}},
           {"slot": 5, "color": "blue"}]

with tempfile.TemporaryDirectory() as td:
    slots = Path(td)
    for n in (4, 5):
        (slots / str(n)).mkdir()
        (slots / str(n) / "mpv-socket").write_text("")  # existence only; mpv is stubbed

    # seek
    with Harness(slots, DEVICES, body={"seconds": 42.5}) as t:
        t.h._playback(4, "seek")
        check(t.last()[1] == 200 and t.last()[0]["ok"] is True, f"seek ok {t.last()}")
        check(t.mutating() == [["seek", 42.5, "absolute"]], f"seek IPC {t.mutating()}")
    for bad in ("5", -1, True, float("nan"), float("inf"), None):
        with Harness(slots, DEVICES, body={"seconds": bad}) as t:
            t.h._playback(4, "seek")
            check(t.last()[1] == 400 and t.mutating() == [], f"seek rejects {bad!r}: {t.last()}")
    with Harness(slots, DEVICES, body={"seconds": 3}, mpv_up=False) as t:
        t.h._playback(4, "seek")
        check(t.last() == ({"ok": False, "error": "not playing"}, 409), f"seek mpv down 409 {t.last()}")
    with Harness(slots, DEVICES, body={"seconds": 3}) as t:
        t.h._playback(9, "seek")
        check(t.last()[1] == 409, "seek with no socket -> 409")

    # jump
    with Harness(slots, DEVICES, body={"index": 2}, playlist_count=3) as t:
        t.h._playback(4, "jump")
        check(t.last()[1] == 200, f"jump in range ok {t.last()}")
        check(t.mutating() == [["playlist-play-index", 2]], f"jump IPC {t.mutating()}")
    for bad in (3, -1, True, "1", 1.0):
        with Harness(slots, DEVICES, body={"index": bad}, playlist_count=3) as t:
            t.h._playback(4, "jump")
            check(t.last()[1] == 400 and t.mutating() == [], f"jump rejects {bad!r}: {t.last()}")

    # volume
    with Harness(slots, DEVICES, body={"volume": 95}) as t:
        t.h._playback(4, "volume")
        check(t.last() == ({"ok": True, "volume": 70}, 200), f"volume clamps to max 70 {t.last()}")
        check(t.mutating() == [["set_property", "volume", 70]], f"volume IPC {t.mutating()}")
    with Harness(slots, DEVICES, body={"volume": 2}) as t:
        t.h._playback(4, "volume")
        check(t.last()[0].get("volume") == 10, f"volume clamps to min 10 {t.last()}")
    with Harness(slots, DEVICES, body={"volume": 33.6}) as t:
        t.h._playback(5, "volume")
        check(t.last()[0].get("volume") == 34, f"volume rounds, default limits {t.last()}")
    with Harness(slots, DEVICES, body={"volume": 150}) as t:
        t.h._playback(5, "volume")
        check(t.last()[0].get("volume") == 100, f"volume default max 100 {t.last()}")
    with Harness(slots, DEVICES, body={"volume": "50"}) as t:
        t.h._playback(4, "volume")
        check(t.last()[1] == 400, "volume rejects a string")
    with Harness(slots, DEVICES, body={"volume": 50}) as t:
        t.h._playback(9, "volume")
        check(t.last()[1] == 404, "volume unknown slot -> 404")

    # stop
    with Harness(slots, DEVICES) as t:
        t.h._playback(4, "stop")
        argv, kw = t.runs[0]
        check(argv == [str(web.BASE / "playback-hub.sh"), "cmd", "stop", "grey"], f"stop argv {argv}")
        check(kw.get("timeout") == 30, f"stop timeout 30 {kw}")
        check(t.last() == ({"ok": True, "stopped": "grey"}, 200), f"stop answer {t.last()}")
        check(t.sent == [], "stop does not talk to mpv directly")
    with Harness(slots, DEVICES) as t:
        t.h._playback(9, "stop")
        check(t.last()[1] == 404 and t.runs == [], "stop unknown slot -> 404")

    # existing actions untouched
    with Harness(slots, DEVICES) as t:
        t.h._playback(4, "toggle")
        check(t.sent == [["cycle", "pause"]] and t.last() == ({"ok": True, "response": {"error": "success"}}, 200),
              f"toggle unchanged {t.sent} {t.last()}")
    with Harness(slots, DEVICES) as t:
        t.h._playback(4, "bogus")
        check(t.last()[1] == 400, "unknown action still 400")

    # queue route
    with Harness(slots, DEVICES) as t:
        t.h._get_queue("4")
        check(t.last() == ({"ok": True, "slot": 4, "current": 0,
                            "items": [{"index": 0, "plex_id": "5", "title": None}]}, 200),
              f"queue answer {t.last()}")
    with Harness(slots, DEVICES, mpv_up=False) as t:
        t.h._get_queue("4")
        check(t.last() == ({"ok": False, "error": "not playing"}, 409), f"queue mpv down 409 {t.last()}")
    (slots / "5" / "mpv-socket").unlink()
    with Harness(slots, DEVICES) as t:
        t.h._get_queue("5")
        check(t.last()[1] == 409 and t.sent == [], "queue no socket -> 409")
    with Harness(slots, DEVICES) as t:
        t.h._get_queue("9")
        check(t.last()[1] == 404, "queue unknown slot -> 404")
    with Harness(slots, DEVICES) as t:
        t.h._get_queue("abc")
        check(t.last()[1] == 400, "queue non-integer slot -> 400")


# --- real IPC against fake_mpv -------------------------------------------------
with tempfile.TemporaryDirectory(dir="/tmp") as td:  # short path: AF_UNIX limit
    slots = Path(td)
    (slots / "4").mkdir()
    sock = slots / "4" / "mpv-socket"
    proc = subprocess.Popen([sys.executable, str(HERE / "fake_mpv.py"), str(sock),
                             "--playlist", "/c/1.mp3,/c/2.mp3"])
    try:
        for _ in range(50):
            if sock.exists():
                break
            time.sleep(0.05)
        check(sock.exists(), "fake_mpv socket came up")
        saved = (web.read_devices, web.SLOTS_DIR)
        web.read_devices = lambda: DEVICES
        web.SLOTS_DIR = slots
        try:
            answers = []
            h = web.Handler.__new__(web.Handler)
            h._json = lambda data, status=200: answers.append((data, status))
            h._read_body = lambda: {"index": 1}
            h._playback(4, "jump")
            check(answers[-1][1] == 200 and answers[-1][0]["ok"], f"fake mpv jump 1 ok {answers[-1]}")
            h._read_body = lambda: {"index": 2}
            h._playback(4, "jump")
            check(answers[-1][1] == 400, f"fake mpv jump 2 out of range {answers[-1]}")
        finally:
            web.read_devices, web.SLOTS_DIR = saved
    finally:
        proc.terminate()
        proc.wait(timeout=5)


print(f"Ran {RAN}, failed {FAILED}")
sys.exit(1 if FAILED else 0)

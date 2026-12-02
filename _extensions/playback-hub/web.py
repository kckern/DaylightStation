#!/usr/bin/env python3
"""MusiCozy Web Interface — lightweight stdlib HTTP server for managing
Bluetooth auto-play on a Raspberry Pi."""

import http.server
import json
import os
import random
import re
import signal
import socket
import subprocess
import threading
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import yaml

import slot_link

PORT = 8080
BASE = Path(os.environ.get("PLAYBACK_HUB_DIR") or Path.home() / "playback-hub")
DEVICES_YAML = BASE / "devices.yml"
DEVICES_JSON_LEGACY = BASE / "devices.json"
SLOTS_DIR = BASE / "slots"
DEFAULT_QUEUE_BASE = "https://daylightlocal.kckern.net/api/v1/queue/plex/"
REMOTE_ACTIONS = ("seek", "jump", "volume", "stop")
# Telemetry spool shared with the daemon; telemetry_ship.py sends it to the
# household log store (see README "Observability").
TELEMETRY_DIR = BASE / "telemetry"
TELEMETRY_VALUE_MAX = 500
TIME_RE = re.compile(r"^(?:[01]?\d|2[0-3]):[0-5]\d$")

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def normalize_bool(value, default=True):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() not in {"0", "false", "no", "off", ""}
    return bool(value)

def normalize_schedule_entry(entry):
    item = dict(entry or {})
    return {
        "queue": str(item.get("queue", "") or "").strip(),
        "shuffle": normalize_bool(item.get("shuffle"), False),
        "start": str(item.get("start", "") or "").strip(),
        "end": str(item.get("end", "") or "").strip(),
    }

def normalize_device(device):
    item = dict(device)
    item["queue"] = str(item.get("queue", "") or "").strip()
    item["shuffle"] = normalize_bool(item.get("shuffle"), False)
    item["schedules"] = [
        normalize_schedule_entry(entry)
        for entry in (item.get("schedules") or [])
        if isinstance(entry, dict)
    ]
    item["alternate_queue"] = str(item.get("alternate_queue", "") or "").strip()
    item["alternate_shuffle"] = normalize_bool(item.get("alternate_shuffle"), False)
    item["alternate_start"] = str(item.get("alternate_start", "") or "").strip()
    item["alternate_end"] = str(item.get("alternate_end", "") or "").strip()
    item["resume_queue"] = normalize_bool(item.get("resume_queue"), True)
    item["resume_track"] = normalize_bool(item.get("resume_track"), True)
    return item

def _load_config_doc():
    """Load the full config document (yml preferred, legacy json fallback)."""
    if DEVICES_YAML.exists():
        with open(DEVICES_YAML) as f:
            data = yaml.safe_load(f) or {}
    elif DEVICES_JSON_LEGACY.exists():
        with open(DEVICES_JSON_LEGACY) as f:
            data = json.load(f)
    else:
        return {}
    # Support both new {queue_base, devices: [...]} and legacy bare list.
    if isinstance(data, list):
        return {"queue_base": "", "devices": data}
    return data

def queue_base():
    doc = _load_config_doc()
    return str(doc.get("queue_base") or DEFAULT_QUEUE_BASE)

def resolve_queue_url(value):
    """Bare IDs get queue_base prepended; values already containing
    a scheme pass through unchanged."""
    if not value:
        return ""
    if value.startswith("http://") or value.startswith("https://"):
        return value
    return queue_base() + value

def read_devices():
    doc = _load_config_doc()
    return [normalize_device(d) for d in doc.get("devices", [])]

_DEVICES_LOCK = threading.Lock()


def write_devices(devices):
    with _DEVICES_LOCK:
        _write_devices(devices)


def _write_devices(devices):
    """Persist devices back to devices.yml, preserving queue_base and
    top-level keys. Falls back to writing JSON if yaml isn't available
    (won't happen in practice since we import yaml)."""
    doc = _load_config_doc()
    doc["devices"] = devices
    doc.setdefault("queue_base", DEFAULT_QUEUE_BASE)
    if DEVICES_YAML.exists() or not DEVICES_JSON_LEGACY.exists():
        with open(DEVICES_YAML, "w") as f:
            yaml.safe_dump(doc, f, sort_keys=False, default_flow_style=False, allow_unicode=True)
    else:
        # Legacy mode — keep the bare-list format intact.
        with open(DEVICES_JSON_LEGACY, "w") as f:
            json.dump(devices, f, indent=2)

def next_slot(devices):
    used = {d["slot"] for d in devices}
    n = 1
    while n in used:
        n += 1
    return n

def is_connected(mac):
    """Check Connected via busctl on each /sys/class/bluetooth/hciN, so
    devices bonded to non-default adapters are detected too."""
    dbus_id = mac.replace(":", "_")
    try:
        adapters = sorted(
            entry for entry in os.listdir("/sys/class/bluetooth")
            if entry.startswith("hci") and ":" not in entry
        )
    except FileNotFoundError:
        return False

    for hci in adapters:
        path = f"/org/bluez/{hci}/dev_{dbus_id}"
        try:
            out = subprocess.check_output(
                ["busctl", "--system", "get-property", "org.bluez",
                 path, "org.bluez.Device1", "Connected"],
                stderr=subprocess.DEVNULL, timeout=2
            ).decode().strip()
            if out == "b true":
                return True
        except Exception:
            continue
    return False

def pid_alive(pid_file):
    try:
        pid = int(Path(pid_file).read_text().strip())
        os.kill(pid, 0)
        return True
    except Exception:
        return False

def mpv_command(sock_path, cmd):
    """Send a JSON command to mpv's IPC socket and return parsed response."""
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(2)
        s.connect(str(sock_path))
        payload = json.dumps({"command": cmd}) + "\n"
        s.sendall(payload.encode())
        # mpv sends events (`{"event": ...}`) to every client, so the first
        # line on a fresh connection can be an event rather than the reply.
        # Reading that line as the answer made a property look unset at random
        # (a slot reporting nothing playing while it played). The reply is the
        # first line without an "event" key.
        data = b""
        while True:
            while b"\n" in data:
                line, data = data.split(b"\n", 1)
                if not line.strip():
                    continue
                msg = json.loads(line)
                if isinstance(msg, dict) and "event" in msg:
                    continue
                s.close()
                return msg
            chunk = s.recv(4096)
            if not chunk:
                break
            data += chunk
        s.close()
        msg = json.loads(data) if data.strip() else None
        return None if isinstance(msg, dict) and "event" in msg else msg
    except Exception:
        return None

def plex_id_from_path(path):
    """The Plex id of a cache file (`<plex_id>.mp3`), or None for any other path."""
    if not isinstance(path, str) or not path:
        return None
    stem = os.path.splitext(os.path.basename(path))[0]
    return stem if stem.isdigit() else None


def queue_from_mpv_playlist(entries):
    """Turn mpv's `playlist` property into the remote's queue.

    Returns (items, current) where items is a list of
    {"index", "plex_id", "title"} and current is the index of the entry mpv
    marks `current` (or `playing`), or None. Cache files are named
    `<plex_id>.mp3`, so plex_id is the basename without its extension when
    that is all digits, else None. Entries that are not dicts or have no
    filename still keep their index."""
    items = []
    current = None
    for i, entry in enumerate(entries if isinstance(entries, list) else []):
        plex_id = None
        title = None
        if isinstance(entry, dict):
            plex_id = plex_id_from_path(entry.get("filename"))
            t = entry.get("title")
            if isinstance(t, str) and t:
                title = t
            if current is None and (entry.get("current") is True or entry.get("playing") is True):
                current = i
        items.append({"index": i, "plex_id": plex_id, "title": title})
    return items, current


def _is_number(value):
    """A real finite number: not bool, NaN, inf or a string."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return value == value and value not in (float("inf"), float("-inf"))


def time_to_minutes(value):
    if not isinstance(value, str) or not TIME_RE.match(value):
        return None
    hour, minute = value.split(":")
    return int(hour) * 60 + int(minute)

def in_time_window(start, end):
    start_minutes = time_to_minutes(start)
    end_minutes = time_to_minutes(end)
    now_minutes = time_to_minutes(time.strftime("%H:%M"))
    if start_minutes is None or end_minutes is None or now_minutes is None:
        return False
    if start_minutes == end_minutes:
        return True
    if start_minutes < end_minutes:
        return start_minutes <= now_minutes < end_minutes
    return now_minutes >= start_minutes or now_minutes < end_minutes

def profile_session(device):
    if not device.get("wind_down"):
        return None
    from session_policy import read_state
    try:
        return read_state(SLOTS_DIR / str(device["slot"]) / "session.json") or {}
    except (OSError, ValueError, TypeError):
        return {"phase": "ended", "reason": "invalid_state"}


def selected_queue(device):
    session = profile_session(device)
    if session is not None:
        raw = (device["wind_down"]["fallback_queue"] if session.get("phase") == "fallback"
               else device.get("queue", ""))
        return resolve_queue_url(raw)
    for entry in device.get("schedules", []):
        start = entry.get("start", "")
        end = entry.get("end", "")
        if not start and not end:
            return resolve_queue_url(entry.get("queue", ""))
        if start and end and in_time_window(start, end):
            return resolve_queue_url(entry.get("queue", ""))

    alternate_queue = device.get("alternate_queue", "")
    alternate_start = device.get("alternate_start", "")
    alternate_end = device.get("alternate_end", "")
    if alternate_queue and alternate_start and alternate_end and in_time_window(alternate_start, alternate_end):
        return resolve_queue_url(alternate_queue)
    return resolve_queue_url(device.get("queue", ""))

def selected_shuffle(device):
    session = profile_session(device)
    if session is not None:
        return session.get("phase") == "fallback"
    for entry in device.get("schedules", []):
        start = entry.get("start", "")
        end = entry.get("end", "")
        if not start and not end:
            return normalize_bool(entry.get("shuffle"), False)
        if start and end and in_time_window(start, end):
            return normalize_bool(entry.get("shuffle"), False)

    alternate_queue = device.get("alternate_queue", "")
    alternate_start = device.get("alternate_start", "")
    alternate_end = device.get("alternate_end", "")
    if alternate_queue and alternate_start and alternate_end and in_time_window(alternate_start, alternate_end):
        return normalize_bool(device.get("alternate_shuffle"), False)
    return normalize_bool(device.get("shuffle"), False)

def validate_device_settings(device):
    schedules = device.get("schedules", [])
    if schedules:
        for idx, entry in enumerate(schedules, start=1):
            if not entry.get("queue"):
                return f"schedules[{idx}] requires queue"
            start = entry.get("start", "")
            end = entry.get("end", "")
            if bool(start) != bool(end):
                return f"schedules[{idx}] must set both start and end or neither"
            if start and (not TIME_RE.match(start) or not TIME_RE.match(end)):
                return f"schedules[{idx}] start/end must use HH:MM (24-hour) format"
        return None

    if not device.get("alternate_queue"):
        device["alternate_start"] = ""
        device["alternate_end"] = ""
        device["alternate_shuffle"] = False
        return None
    if not device.get("alternate_start") or not device.get("alternate_end"):
        return "alternate_start and alternate_end are required when alternate_queue is set"
    if not TIME_RE.match(device["alternate_start"]) or not TIME_RE.match(device["alternate_end"]):
        return "alternate_start and alternate_end must use HH:MM (24-hour) format"
    return None

def expected_audio_devices(mac):
    normalized = str(mac or "").replace(":", "_")
    if not normalized:
        return []
    return [
        f"pipewire/bluez_output.{normalized}.1",
        f"pulse/bluez_output.{normalized}.1",
    ]

# ---------------------------------------------------------------------------
# Postmortem observability helpers (Unit G). Pure, defensive, stdlib-only —
# extracted so they're unit-testable without standing up the HTTP server.
# Every one returns a sane default (0 / None) on any missing file or parse
# error and NEVER raises.
# ---------------------------------------------------------------------------

def file_playlist_count(playlist_path):
    """Count media lines in a playlist.m3u — lines starting with '/' (cache
    paths). This is the ON-DISK count; comparing it to mpv's in-memory
    playlist_count (via IPC) reveals a subset-loop at a glance. 0 if missing."""
    try:
        n = 0
        with open(playlist_path) as f:
            for line in f:
                if line.startswith("/"):
                    n += 1
        return n
    except Exception:
        return 0

def _tail_events(events_path, max_bytes=256 * 1024):
    """Yield parsed JSON event dicts from the tail of events.jsonl (cheap —
    only the last max_bytes are read). Silently skips unparseable lines and
    returns nothing if the file is missing.

    Only dicts are returned. A record split across physical lines (an emitter
    that let a newline into a value) leaves fragments behind, and a fragment
    that is a bare number parses as valid JSON — so "parsed OK" is not enough
    to assume a mapping. Callers do ev.get(...) and would crash on an int."""
    try:
        size = os.path.getsize(events_path)
        with open(events_path, "rb") as f:
            if size > max_bytes:
                f.seek(size - max_bytes)
                f.readline()  # discard the partial first line
            raw = f.read().decode("utf-8", "replace")
    except Exception:
        return []
    out = []
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except Exception:
            continue
        if isinstance(ev, dict):
            out.append(ev)
    return out

def last_reconcile(events_path):
    """ts of the most recent playlist.reconciled or playback.reconciled event
    in events.jsonl, or None. Tails the file so it stays cheap on big logs."""
    latest = None
    for ev in _tail_events(events_path):
        if ev.get("evt") in ("playlist.reconciled", "playback.reconciled"):
            ts = ev.get("ts")
            if ts and (latest is None or ts > latest):
                latest = ts
    return latest

def integrity_failures(events_path, now=None, window_sec=3600):
    """Count cache.integrity_fail events in events.jsonl within the last hour.
    Parses each event's ISO-8601 ts; events without a parseable ts (or outside
    the window) are not counted. 0 if no file / none."""
    if now is None:
        now = time.time()
    count = 0
    for ev in _tail_events(events_path):
        if ev.get("evt") != "cache.integrity_fail":
            continue
        ts = ev.get("ts")
        if not ts:
            continue
        epoch = _iso_to_epoch(ts)
        if epoch is None:
            continue
        if 0 <= (now - epoch) <= window_sec:
            count += 1
    return count

def _iso_to_epoch(ts):
    """Parse an ISO-8601 timestamp (as emitted by `date -Is`, e.g.
    '2026-05-29T13:04:05+00:00' or with no offset) into epoch seconds.
    Returns None on any failure — never raises."""
    if not isinstance(ts, str):
        return None
    s = ts.strip()
    # Normalize a trailing 'Z' to a explicit UTC offset for fromisoformat
    # (Python <3.11 fromisoformat doesn't accept 'Z').
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        import datetime
        return datetime.datetime.fromisoformat(s).timestamp()
    except Exception:
        return None


def slot_status(device, bt_records=None, bt_ok=False):
    """Per-slot status. `bt_records` is one BlueZ read shared by every slot
    (slot_link.read_records); without it, fall back to the per-adapter probe."""
    slot = device["slot"]
    color = device.get("color")
    slot_dir = SLOTS_DIR / str(slot)
    sock_path = slot_dir / "mpv-socket"
    pid_file = slot_dir / "mpv.pid"
    armed_file = slot_dir / ".armed.json"

    rec = slot_link.slot_record(bt_records, device["mac"]) if bt_ok else None
    connected = bool(rec and rec.get("connected")) if bt_ok else is_connected(device["mac"])
    words_ok = bt_ok
    if not bt_ok and connected:
        # The one-call read failed but the per-adapter probe sees the link:
        # a connected slot's word doesn't depend on the bond, so say it.
        rec, words_ok = {"connected": True, "paired": True}, True
    playing = pid_alive(pid_file)

    # Legacy fields (consumed by this hub's own /admin web UI):
    title = None
    position = None       # playback time in seconds (legacy meaning)
    duration = None
    playlist_pos = None
    audio_device = None
    # New fields (consumed by DaylightStation's SlotStatus value object):
    volume = None
    playlist_count = None
    paused = False
    track_id = None       # the playing file's Plex id (cache files are <id>.mp3)

    if playing and sock_path.exists():
        r = mpv_command(sock_path, ["get_property", "media-title"])
        if r and "data" in r:
            title = r["data"]
        r = mpv_command(sock_path, ["get_property", "playback-time"])
        if r and "data" in r:
            position = r["data"]
        r = mpv_command(sock_path, ["get_property", "duration"])
        if r and "data" in r:
            duration = r["data"]
        r = mpv_command(sock_path, ["get_property", "playlist-pos"])
        if r and "data" in r:
            playlist_pos = r["data"]
        r = mpv_command(sock_path, ["get_property", "playlist-count"])
        if r and "data" in r:
            playlist_count = r["data"]
        r = mpv_command(sock_path, ["get_property", "audio-device"])
        if r and "data" in r:
            audio_device = r["data"]
        r = mpv_command(sock_path, ["get_property", "volume"])
        if r and "data" in r:
            volume = r["data"]
        r = mpv_command(sock_path, ["get_property", "pause"])
        if r and "data" in r:
            paused = bool(r["data"])
        r = mpv_command(sock_path, ["get_property", "path"])
        if r and isinstance(r.get("data"), str):
            track_id = plex_id_from_path(r["data"])

    # Armed state — set by scheduled fires + /api/play. Drives the
    # public-class auto-play gate.
    armed_source = None
    armed_queue_id = None
    if armed_file.exists():
        try:
            with open(armed_file) as f:
                armed = json.load(f)
            armed_source = armed.get("source")
            armed_queue_id = armed.get("queue")
        except Exception:
            pass

    # now_playing follows the domain's QueueRef shape. The queue id comes
    # from the armed sentinel (set by /api/play or scheduled fire) when
    # available; otherwise from the device's static `queue` field. Null
    # when nothing is playing.
    session = profile_session(device)
    current_queue_id = armed_queue_id or device.get("queue") or None
    if session is not None:
        current_queue_id = (device["wind_down"]["fallback_queue"] if session.get("phase") == "fallback"
                            else device.get("queue"))
    # A loaded file is enough: mpv's `media-title` is unset between files and
    # while one loads, and requiring it made a playing slot read as idle for
    # those moments. `title` rides along only when mpv has one.
    now_playing = None
    loaded = bool(title) or (isinstance(playlist_pos, int) and not isinstance(playlist_pos, bool)
                             and playlist_pos >= 0)
    if playing and loaded and current_queue_id:
        now_playing = {"queue": {"source": "plex", "id": str(current_queue_id)}}
        if title:
            now_playing["title"] = title

    # ── Postmortem observability fields (Unit G). All defensive: missing
    # files yield 0 / None, never an exception. ──
    # ── The one word the owner reads (slot_link owns the mapping) ──
    ctx = slot_link.slot_context(BASE, device)
    wants = slot_link.wants_link(device, armed=ctx["armed"], released=ctx["released"],
                                 session=ctx["session"])
    words = slot_link.describe_slot(
        device, rec, words_ok, player_alive=playing, paused=paused, title=title,
        link=ctx["link"], note=ctx["note"], wants=wants)

    events_path = slot_dir / "events.jsonl"
    file_count = file_playlist_count(slot_dir / "playlist.m3u")
    reconcile_ts = last_reconcile(events_path)
    integrity_fails = integrity_failures(events_path)

    return {
        # ── Legacy keys (this hub's own /admin UI in this file consumes them) ──
        "slot": slot,
        "session": session,
        "name": device.get("name", ""),
        # What a person calls the speaker (device `label`, else its name),
        # and a public speaker's cast defaults (None when not configured).
        "label": device.get("label") or device.get("name", ""),
        "cast_volume": device.get("cast_volume"),
        "cast_max_min": device.get("cast_max_min"),
        "mac": device.get("mac", ""),
        "connected": connected,
        "playing": playing,
        "title": title,
        "position": position,
        "duration": duration,
        "playlist_pos": playlist_pos,
        "audio_device": audio_device,
        "expected_audio_devices": expected_audio_devices(device.get("mac", "")),
        # ── New keys (DaylightStation SlotStatus VO consumes them) ──
        "color": color,
        "bt_connected": connected,
        "paused": paused,
        "now_playing": now_playing,
        "volume": volume,
        "playlist_count": playlist_count,
        "track_id": track_id,
        "armed_source": armed_source,
        # ── Postmortem observability (Unit G) ──
        "file_playlist_count": file_count,
        "last_reconcile": reconcile_ts,
        "integrity_failures": integrity_fails,
        # ── Plain status (Playing / Connected – idle / Speaker off or out of
        # range / Not paired) + one line of why, and what the hub is doing ──
        "status": words["status"],
        "status_code": words["status_code"],
        "status_detail": words["status_detail"],
        "bt_adapter": rec.get("adapter") if rec else None,
        "reconnect": {"wants": wants[0], "reason": wants[1],
                      "misses": int(ctx["link"].get("misses") or 0),
                      "next_at": ctx["link"].get("next_at")},
    }

API_BASE = "https://daylightlocal.kckern.net"
# LAN fallback when the public name fails, from the environment
# (PLAYBACK_HUB_API_FALLBACK=http://<host>:<port>). Empty = no fallback.
API_FALLBACK_BASE = os.environ.get("PLAYBACK_HUB_API_FALLBACK", "")
MIN_AUDIO_BYTES = 2048

def with_api_fallback(url):
    if not API_FALLBACK_BASE:
        return url
    return url.replace(API_BASE, API_FALLBACK_BASE, 1)

def api_open(url, timeout=5):
    try:
        req = urllib.request.Request(url)
        return urllib.request.urlopen(req, timeout=timeout)
    except Exception:
        fallback_url = with_api_fallback(url)
        if fallback_url == url:
            raise
        req = urllib.request.Request(fallback_url)
        return urllib.request.urlopen(req, timeout=timeout)

def api_download(url, dest_path, timeout=5):
    try:
        with api_open(url, timeout=timeout) as resp:
            Path(dest_path).write_bytes(resp.read())
        return is_valid_audio_file(dest_path)
    except Exception:
        Path(dest_path).unlink(missing_ok=True)
        return False

def file_size_bytes(path):
    try:
        return Path(path).stat().st_size
    except FileNotFoundError:
        return 0

def is_valid_audio_file(path):
    file_path = Path(path)
    size = file_size_bytes(file_path)
    if size < MIN_AUDIO_BYTES:
        file_path.unlink(missing_ok=True)
        return False

    try:
        mime = subprocess.check_output(
            ["file", "--brief", "--mime-type", str(file_path)],
            stderr=subprocess.DEVNULL,
            timeout=3,
            text=True,
        ).strip()
    except Exception:
        return True

    if mime.startswith("audio/") or mime == "application/octet-stream":
        return True

    file_path.unlink(missing_ok=True)
    return False

def is_valid_queue_payload(data):
    return isinstance(data, dict) and isinstance(data.get("items"), list)

def refresh_queue(slot, queue_url, shuffle=False):
    """Re-fetch queue from API, update cache and playlist.m3u. Returns True on success."""
    if not queue_url:
        return False
    slot_dir = SLOTS_DIR / str(slot)
    cache_dir = slot_dir / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    playlist_file = slot_dir / "playlist.m3u"

    try:
        with api_open(queue_url, timeout=5) as resp:
            queue_data = json.loads(resp.read())
    except Exception:
        return False

    if not is_valid_queue_payload(queue_data):
        return False

    items = queue_data.get("items", [])
    if not items:
        return False

    lines = []
    for item in items:
        content_id = item.get("contentId", "")
        plex_id = re.sub(r"^plex:", "", content_id)
        media_path = item.get("mediaUrl", "")
        cached_file = cache_dir / f"{plex_id}.mp3"

        if cached_file.exists() and not is_valid_audio_file(cached_file):
            cached_file.unlink(missing_ok=True)

        if not cached_file.exists() and media_path:
            url = f"{API_BASE}{media_path}"
            if not api_download(url, cached_file, timeout=10):
                continue

        if cached_file.exists():
            lines.append(str(cached_file))

    if lines:
        if shuffle:
            random.shuffle(lines)
        playlist_file.write_text("\n".join(lines) + "\n")
        return True
    return False

# ---------------------------------------------------------------------------
# Bluetooth inventory — every device the hub knows, across ALL controllers
# ---------------------------------------------------------------------------
#
# The hub runs one controller per slot. `bluetoothctl devices` / `info` only
# see the DEFAULT controller, so a speaker bonded to hci2 vanished from
# /api/bt/paired while it was connected and playing (2026-11-10, GREEN slot 3).
# The primary source is BlueZ's ObjectManager over D-Bus, which reports every
# Device1 on every adapter with its flags in one ~50 ms call. bluetoothctl is
# the fallback, probed concurrently; a probe that times out keeps its device
# (probe: "timeout") — absence of an answer is never "unpaired".

BT_FLAGS = ("paired", "bonded", "trusted", "connected")
BT_INFO_TIMEOUT = 3      # per `bluetoothctl info` call (fallback path)
BT_INFO_BUDGET = 6       # overall budget for all fallback info probes
_MAC_RE = re.compile(r"^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$")


def _dbus_val(v):
    return v.get("data") if isinstance(v, dict) and "type" in v else v


def parse_bluez_objects(text):
    """busctl --json=short GetManagedObjects output -> {MAC: entry}."""
    doc = json.loads(text)
    data = doc.get("data", doc) if isinstance(doc, dict) else doc
    objs = data[0] if isinstance(data, list) else data
    out = {}
    for path, ifaces in (objs or {}).items():
        dev = (ifaces or {}).get("org.bluez.Device1")
        if not dev:
            continue
        mac = str(_dbus_val(dev.get("Address")) or "").upper()
        if not _MAC_RE.match(mac):
            continue
        adapter = str(_dbus_val(dev.get("Adapter")) or "").rsplit("/", 1)[-1] or None
        name = _dbus_val(dev.get("Alias")) or _dbus_val(dev.get("Name")) or mac
        entry = {"mac": mac, "name": name, "adapter": adapter, "probe": "ok"}
        for flag in BT_FLAGS:
            entry[flag] = bool(_dbus_val(dev.get(flag.capitalize())))
        prev = out.get(mac)
        if prev:  # same MAC on two adapters: OR the flags, keep both adapters
            for flag in BT_FLAGS:
                entry[flag] = entry[flag] or prev[flag]
            entry["adapter"] = ",".join(a for a in (prev["adapter"], adapter) if a)
        out[mac] = entry
    return out


def parse_bt_devices(text):
    """`bluetoothctl devices [Filter]` output -> [(MAC, name)]."""
    found = []
    for line in (text or "").splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) >= 2 and parts[0] == "Device" and _MAC_RE.match(parts[1]):
            found.append((parts[1].upper(), parts[2] if len(parts) > 2 else parts[1]))
    return found


def parse_bt_info(text):
    """`bluetoothctl info MAC` output -> {flag: bool}, or None when the
    controller does not know the device ("Device X not available")."""
    flags = {}
    for line in (text or "").splitlines():
        key, sep, val = line.strip().partition(":")
        if sep and key.lower() in BT_FLAGS:
            flags[key.lower()] = val.strip().lower() == "yes"
    if not flags:
        return None
    for flag in BT_FLAGS:
        flags.setdefault(flag, False)
    return flags


def _run_text(argv, timeout):
    return subprocess.run(argv, capture_output=True, timeout=timeout).stdout.decode(errors="replace")


def _inventory_dbus(run):
    return parse_bluez_objects(run(
        ["busctl", "--system", "--json=short", "call", "org.bluez", "/",
         "org.freedesktop.DBus.ObjectManager", "GetManagedObjects"], 5))


_DEV_PATH_RE = re.compile(r"^/org/bluez/(hci\d+)/dev_([0-9A-F]{2}(?:_[0-9A-F]{2}){5})$")
_TREE_PROPS = ("Address", "Alias", "Paired", "Trusted", "Connected", "Bonded")


def parse_busctl_props(text, props):
    """`busctl get-property ... P1 P2 ...` text -> {prop: value}, or None
    unless every requested property came back (one line each, in order)."""
    lines = [l for l in (text or "").splitlines() if l.strip()]
    if len(lines) != len(props):
        return None
    out = {}
    for prop, line in zip(props, lines):
        sig, _, val = line.strip().partition(" ")
        if sig == "b":
            out[prop] = val.strip() == "true"
        elif sig in ("s", "o"):
            val = val.strip()
            out[prop] = json.loads(val) if val.startswith('"') else val
        else:
            return None
    return out


def _inventory_dbus_tree(run):
    """Per-device D-Bus reads. Used when `busctl --json` GetManagedObjects
    fails — it exits 1 with no output while a scan has discovered devices
    (seen on the hub, systemd 255) — so a scan can't blind the inventory."""
    paths = []
    for line in run(["busctl", "--system", "tree", "org.bluez", "--list"], 5).splitlines():
        m = _DEV_PATH_RE.match(line.strip())
        if m:
            paths.append((line.strip(), m.group(1), m.group(2).replace("_", ":")))
    if not paths:
        raise RuntimeError("busctl tree listed no devices")

    def read(item):
        path, hci, mac = item
        base = ["busctl", "--system", "get-property", "org.bluez", path, "org.bluez.Device1"]
        try:
            props = parse_busctl_props(run(base + list(_TREE_PROPS), 3), _TREE_PROPS)
            if props is None:  # older BlueZ has no Bonded: bonded == paired
                props = parse_busctl_props(run(base + list(_TREE_PROPS[:-1]), 3), _TREE_PROPS[:-1])
                if props is not None:
                    props["Bonded"] = props["Paired"]
            return item, props, "ok" if props is not None else "error"
        except subprocess.TimeoutExpired:
            return item, None, "timeout"
        except Exception:
            return item, None, "error"

    from concurrent.futures import ThreadPoolExecutor, wait
    pool = ThreadPoolExecutor(max_workers=min(8, len(paths)))
    futures = [pool.submit(read, item) for item in paths]
    done, _ = wait(futures, timeout=BT_INFO_BUDGET)
    pool.shutdown(wait=False, cancel_futures=True)
    got = {f.result()[0]: f.result()[1:] for f in done}
    out = {}
    for item in paths:
        _, hci, mac = item
        props, state = got.get(item, (None, "timeout"))
        entry = {"mac": mac, "name": (props or {}).get("Alias") or mac,
                 "adapter": hci, "probe": state}
        for flag in BT_FLAGS:
            entry[flag] = (props or {}).get(flag.capitalize())
        prev = out.get(mac)
        if prev:
            for flag in BT_FLAGS:
                entry[flag] = (entry[flag] or prev[flag]) if (entry[flag] is not None or prev[flag] is not None) else None
            entry["adapter"] = f"{prev['adapter']},{hci}"
            if prev["probe"] == "ok":
                entry["probe"] = "ok"
        out[mac] = entry
    return out


def _inventory_bluetoothctl(run, filters=("Paired", "Bonded", "Trusted", "Connected", None)):
    names = {}
    for flt in filters:
        argv = ["bluetoothctl", "devices"] + ([flt] if flt else [])
        try:
            for mac, name in parse_bt_devices(run(argv, 5)):
                names.setdefault(mac, name)
        except Exception:
            continue
    out = {}
    if not names:
        return out

    def probe(mac):
        try:
            return mac, parse_bt_info(run(["bluetoothctl", "info", mac], BT_INFO_TIMEOUT)), "ok"
        except subprocess.TimeoutExpired:
            return mac, None, "timeout"
        except Exception:
            return mac, None, "error"

    from concurrent.futures import ThreadPoolExecutor, wait
    pool = ThreadPoolExecutor(max_workers=min(8, len(names)))
    futures = [pool.submit(probe, mac) for mac in names]
    done, _ = wait(futures, timeout=BT_INFO_BUDGET)
    pool.shutdown(wait=False, cancel_futures=True)
    results = {f.result()[0]: f.result()[1:] for f in done}
    for mac, name in names.items():
        flags, probe_state = results.get(mac, (None, "timeout"))
        entry = {"mac": mac, "name": name, "adapter": None, "probe": probe_state}
        if flags is None and probe_state == "ok":
            entry["probe"] = "unknown"  # listed, but info had no flags
        for flag in BT_FLAGS:
            entry[flag] = (flags or {}).get(flag)  # None = not determined
        out[mac] = entry
    return out


def bt_inventory(run=_run_text):
    """{MAC: entry} for every device BlueZ knows on any controller.
    entry: mac, name, adapter, paired, bonded, trusted, connected, probe,
    source. Flags are None when the probe could not determine them."""
    try:
        devs = _inventory_dbus(run)
        source = "dbus"
    except Exception:
        try:
            devs, source = _inventory_dbus_tree(run), "dbus-tree"
        except Exception:
            devs, source = _inventory_bluetoothctl(run), "bluetoothctl"
    for entry in devs.values():
        entry["source"] = source
    return devs


def bt_known(entry):
    """Paired OR bonded OR trusted OR connected — or undetermined (a probe
    that failed keeps its device; it was listed for a reason)."""
    if entry.get("probe") != "ok":
        return True
    return any(entry.get(flag) for flag in BT_FLAGS)


def with_slot_config(entry, configured):
    cfg = configured.get(entry["mac"].upper())
    entry["configured"] = bool(cfg)
    if cfg:
        entry["configured_slot"] = cfg["slot"]
    return entry


def bt_paired_list(run=_run_text, devices=None):
    configured = {d["mac"].upper(): d for d in (devices if devices is not None else read_devices())}
    inv = bt_inventory(run)
    out = [with_slot_config(e, configured) for e in inv.values() if bt_known(e)]
    out.sort(key=lambda e: (e.get("configured_slot") or 999, e["mac"]))
    return out

# ---------------------------------------------------------------------------
# HTML frontend (inlined)
# ---------------------------------------------------------------------------

HTML_PAGE = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MusiCozy</title>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg:#0d1321;--surface:#16213e;--surface-2:#1b2a49;--border:#294466;
  --text:#eef4ff;--muted:#9eb1c9;
  --green:#27d07d;--red:#ff5f6d;--accent:#67d5ff;--accent-2:#8cf0c6;
  --radius:14px;
}
body{
  font-family:"Avenir Next","Segoe UI",sans-serif;
  background:
    radial-gradient(circle at top left, rgba(103,213,255,.16), transparent 28%),
    radial-gradient(circle at top right, rgba(140,240,198,.12), transparent 24%),
    linear-gradient(180deg, #0a1220 0%, #0d1321 100%);
  color:var(--text);
  min-height:100vh;display:flex;flex-direction:column;align-items:center;
}
/* Tabs */
.tabs{
  position:sticky;top:0;z-index:10;
  width:100%;max-width:600px;display:flex;
  background:rgba(22,33,62,.9);backdrop-filter:blur(18px);
  border-bottom:1px solid rgba(103,213,255,.15);
}
.tabs button{
  flex:1;padding:14px 0;border:none;background:transparent;
  color:var(--muted);font-size:15px;font-weight:700;cursor:pointer;
  transition:color .2s,border-bottom .2s;border-bottom:3px solid transparent;
}
.tabs button.active{color:var(--accent);border-bottom-color:var(--accent)}
.container{width:100%;max-width:720px;padding:16px}
.section{display:none}
.section.active{display:block}
/* Cards */
.card{
  background:linear-gradient(180deg, rgba(27,42,73,.96), rgba(17,29,53,.96));
  border:1px solid rgba(103,213,255,.16);
  box-shadow:0 16px 36px rgba(0,0,0,.22);
  border-radius:var(--radius);padding:18px;margin-bottom:14px;
}
.card-header{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.dot{width:12px;height:12px;border-radius:50%;flex-shrink:0}
.dot.on{background:var(--green)}.dot.off{background:var(--red)}
.card-title{font-size:16px;font-weight:600}
.card-slot{color:var(--muted);font-size:13px;margin-left:auto}
.now-playing{color:var(--muted);font-size:14px;margin-bottom:10px;min-height:20px}
.controls{display:flex;justify-content:center;gap:16px}
.ctrl-btn{
  width:56px;height:56px;border-radius:50%;border:none;
  background:var(--border);color:var(--text);font-size:22px;
  cursor:pointer;display:flex;align-items:center;justify-content:center;
  transition:background .15s;
}
.ctrl-btn:active{background:var(--accent)}
.slot-status{display:flex;align-items:center;gap:12px;margin-bottom:4px}
.st-word{font-size:18px;font-weight:700}
.st-playing .st-word{color:var(--green)}
.st-idle .st-word{color:var(--accent)}
.st-absent .st-word{color:var(--muted)}
.st-unpaired .st-word,.st-unknown .st-word{color:var(--red)}
.st-detail{color:var(--muted);font-size:13px;margin-bottom:10px;min-height:18px}
.fix-btn{margin-left:auto;padding:8px 18px;border-radius:999px;border:1px solid var(--accent);
  background:transparent;color:var(--accent);font-size:15px;font-weight:600;cursor:pointer}
.fix-btn:disabled{opacity:.6;cursor:default}
/* Device list */
.dev-row{
  display:flex;align-items:center;gap:10px;padding:10px 0;
  border-bottom:1px solid rgba(103,213,255,.1);flex-wrap:wrap;
}
.dev-row:last-child{border-bottom:none}
.dev-info{flex:1;min-width:0}
.dev-name{font-weight:600;font-size:15px}
.dev-mac{font-size:12px;color:var(--muted);word-break:break-all}
.dev-queue{font-size:12px;color:var(--muted);word-break:break-all}
.device-shell{display:flex;flex-direction:column;gap:16px}
.device-section{
  border:1px solid rgba(103,213,255,.12);
  background:rgba(9,18,34,.34);
  border-radius:12px;padding:14px;
}
.section-title{
  font-size:13px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;
  color:var(--accent);margin-bottom:10px;
}
.device-grid{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;
}
.active-summary{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:10px 12px;border-radius:10px;background:rgba(103,213,255,.08);
  border:1px solid rgba(103,213,255,.12);font-size:13px;color:var(--muted);
}
.pill{
  display:inline-flex;align-items:center;gap:6px;border-radius:999px;
  padding:5px 10px;font-size:12px;font-weight:700;
  border:1px solid rgba(255,255,255,.12);color:var(--text);
  background:rgba(255,255,255,.05);
}
.pill.active{background:rgba(39,208,125,.16);border-color:rgba(39,208,125,.35);color:#d8ffea}
.pill.subtle{color:var(--muted)}
.del-btn,.pair-btn,.unpair-btn,.add-link{
  min-width:44px;min-height:44px;border:none;border-radius:8px;
  padding:8px 14px;cursor:pointer;font-size:14px;font-weight:600;
}
.del-btn{background:var(--red);color:#fff}
.pair-btn{background:var(--green);color:#fff}
.unpair-btn{background:var(--red);color:#fff}
.add-link{background:var(--accent);color:#000}
/* Forms */
.form-group{margin-bottom:12px}
.form-group label{display:block;margin-bottom:4px;font-size:14px;color:var(--muted)}
.form-group input{
  width:100%;padding:11px 12px;border-radius:10px;border:1px solid rgba(103,213,255,.14);
  background:rgba(8,15,29,.8);color:var(--text);font-size:15px;
}
.form-group textarea{
  width:100%;min-height:140px;padding:10px;border-radius:8px;border:1px solid var(--border);
  background:var(--bg);color:var(--text);font-size:13px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
}
.schedule-list{display:flex;flex-direction:column;gap:12px;margin-bottom:12px}
.schedule-row{
  border:1px solid rgba(140,240,198,.16);border-radius:12px;padding:12px;
  background:linear-gradient(180deg, rgba(10,18,32,.72), rgba(12,24,43,.58));
  position:relative;
}
.schedule-grid{
  display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;
}
.schedule-head{
  display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;
}
.schedule-name{font-size:14px;font-weight:700}
.schedule-actions{
  display:flex;justify-content:space-between;align-items:center;gap:10px;
}
.schedule-btn{
  width:100%;padding:11px;border:none;border-radius:10px;
  background:linear-gradient(90deg, rgba(103,213,255,.18), rgba(140,240,198,.18));
  color:var(--text);font-size:14px;font-weight:700;cursor:pointer;
  border:1px solid rgba(103,213,255,.16);
}
.schedule-remove{
  border:none;border-radius:8px;background:rgba(255,95,109,.18);color:#ffd9dd;
  padding:8px 12px;font-size:13px;font-weight:700;cursor:pointer;
}
.schedule-meta{font-size:12px;color:var(--muted);margin-top:8px}
.checkbox-row{
  display:flex;align-items:center;gap:10px;padding:10px 0;
}
.checkbox-row input{
  width:auto;transform:scale(1.2);
}
.toggle-grid{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;
}
.toggle-card{
  border:1px solid rgba(103,213,255,.12);border-radius:12px;padding:12px;
  background:rgba(8,15,29,.55);
}
.toggle-label{font-size:14px;font-weight:700;margin-bottom:4px}
.toggle-help{font-size:12px;color:var(--muted)}
.submit-btn{
  width:100%;padding:14px;border:none;border-radius:8px;
  background:var(--accent);color:#000;font-size:16px;font-weight:600;
  cursor:pointer;
}
.scan-btn{
  width:100%;padding:14px;border:none;border-radius:8px;
  background:var(--accent);color:#000;font-size:16px;font-weight:600;
  cursor:pointer;margin-bottom:16px;
}
.spinner{display:none;text-align:center;padding:20px;color:var(--muted)}
.spinner.show{display:block}
h3{font-size:17px;margin:18px 0 10px;color:var(--accent)}
.msg{padding:10px;border-radius:8px;margin-bottom:12px;font-size:14px;display:none}
.msg.ok{display:block;background:#1b5e20;color:#c8e6c9}
.msg.err{display:block;background:#b71c1c;color:#ffcdd2}
@media (max-width:640px){
  .device-grid,.toggle-grid,.schedule-grid{grid-template-columns:1fr}
  .schedule-actions,.active-summary{flex-direction:column;align-items:flex-start}
}
</style>
</head>
<body>

<div class="tabs">
  <button class="active" onclick="switchTab('dashboard')">Dashboard</button>
  <button onclick="switchTab('devices')">Devices</button>
  <button onclick="switchTab('bluetooth')">Bluetooth</button>
</div>

<div class="container">

<!-- Dashboard -->
<div id="tab-dashboard" class="section active">
  <div id="dash-cards"></div>
  <p id="dash-empty" style="text-align:center;color:var(--muted);padding:40px 0">No devices configured.</p>
</div>

<!-- Devices -->
<div id="tab-devices" class="section">
  <div id="dev-msg" class="msg"></div>
  <h3>Configured Devices</h3>
  <div id="dev-list"></div>
  <p id="dev-empty" style="color:var(--muted);text-align:center;padding:20px">No devices configured. Pair a headset in the Bluetooth tab first.</p>
</div>

<!-- Bluetooth -->
<div id="tab-bluetooth" class="section">
  <button class="scan-btn" onclick="btScan()">Scan for Devices</button>
  <div id="bt-spinner" class="spinner">Scanning&hellip; (up to 10s)</div>
  <div id="bt-msg" class="msg"></div>
  <h3>Paired Devices</h3>
  <div id="bt-paired" class="card"><p style="color:var(--muted)">Press Scan to refresh.</p></div>
  <h3>Nearby (Unpaired)</h3>
  <div id="bt-discovered" class="card" style="display:none"></div>
</div>

</div><!-- /container -->

<script>
function switchTab(name){
  document.querySelectorAll('.tabs button').forEach((b,i)=>{
    b.classList.toggle('active',['dashboard','devices','bluetooth'][i]===name);
  });
  document.querySelectorAll('.section').forEach(s=>s.classList.remove('active'));
  document.getElementById('tab-'+name).classList.add('active');
  if(name==='dashboard') refreshDashboard();
  if(name==='devices') refreshDevices();
}

function fmt(sec){
  if(sec==null) return '--:--';
  let m=Math.floor(sec/60), s=Math.floor(sec%60);
  return m+':'+(s<10?'0':'')+s;
}

async function refreshDashboard(){
  try{
    let r=await fetch('/api/status');let data=await r.json();
    let el=document.getElementById('dash-cards');
    let empty=document.getElementById('dash-empty');
    if(!data.length){el.innerHTML='';empty.style.display='';return}
    empty.style.display='none';
    el.innerHTML=data.map(d=>`
      <div class="card">
        <div class="card-header">
          <span class="dot ${d.connected?'on':'off'}"></span>
          <span class="card-title">${esc(d.name)}</span>
          <span class="card-slot">${esc(d.color||'')} &middot; Slot ${d.slot}</span>
        </div>
        <div class="slot-status st-${esc(d.status_code||'unknown')}">
          <span class="st-word">${esc(d.status||'')}</span>
          <button class="fix-btn" id="fix-${d.slot}" onclick="fixSlot(${d.slot})"${fixing[d.slot]?' disabled':''}>${fixing[d.slot]?'Fixing&hellip;':'Fix'}</button>
        </div>
        <div class="st-detail">${esc(fixMsg[d.slot]||d.status_detail||'')}</div>
        <div class="now-playing">${d.title?esc(d.title)+' &mdash; '+fmt(d.position)+' / '+fmt(d.duration):'Not playing'}</div>
        <div class="controls">
          <button class="ctrl-btn" onclick="pbctl(${d.slot},'prev')">&#9198;</button>
          <button class="ctrl-btn" onclick="pbctl(${d.slot},'toggle')">${d.playing?'&#9646;&#9646;':'&#9654;'}</button>
          <button class="ctrl-btn" onclick="pbctl(${d.slot},'next')">&#9197;</button>
        </div>
      </div>`).join('');
  }catch(e){console.error(e)}
}

const fixing={}, fixMsg={};
async function fixSlot(slot){
  fixing[slot]=true; fixMsg[slot]='Working on it…'; refreshDashboard();
  try{
    let r=await fetch('/api/fix/'+slot,{method:'POST'}); let j=await r.json();
    fixMsg[slot]=j.result||'Done.';
  }catch(e){fixMsg[slot]='The hub did not answer.'}
  fixing[slot]=false; refreshDashboard();
  setTimeout(()=>{delete fixMsg[slot]; refreshDashboard()},60000);
}

async function pbctl(slot,action){
  await fetch('/api/playback/'+slot+'/'+action,{method:'POST'});
  setTimeout(refreshDashboard,300);
}

async function refreshDevices(){
  let r=await fetch('/api/devices');let data=await r.json();
  let el=document.getElementById('dev-list');
  let empty=document.getElementById('dev-empty');
  if(!data.length){el.innerHTML='';empty.style.display='';return}
  empty.style.display='none';
  el.innerHTML=data.map(d=>`
    <div class="card" style="margin-bottom:10px">
      <div class="card-header">
        <span class="card-title">${esc(d.name)}</span>
        <span class="card-slot">Slot ${d.slot}</span>
      </div>
      <div class="device-shell">
        <div class="active-summary">
          <div>
            <div class="dev-mac">${esc(d.mac)}</div>
            <div class="dev-queue">Active queue: ${esc(d.active_queue||d.queue||'None')}</div>
          </div>
          <span class="pill ${d.active_queue?'active':'subtle'}">${d.active_shuffle?'Shuffled':'In order'}</span>
        </div>
        <div class="device-section">
          <div class="section-title">Fallback Queue</div>
          <div class="device-grid">
            <div class="form-group" style="margin-bottom:0">
              <label>Queue URL</label>
              <input id="queue-${d.slot}" value="${esc(d.queue||'')}" placeholder="Used when no schedule matches">
            </div>
            <div class="toggle-card">
              <label class="checkbox-row" style="padding:0">
                <input id="shuffle-${d.slot}" type="checkbox" ${d.shuffle===true?'checked':''}>
                <span class="toggle-label">Shuffle fallback queue</span>
              </label>
              <div class="toggle-help">If no schedule matches, this queue becomes the playlist source.</div>
            </div>
          </div>
        </div>
        <div class="device-section">
          <div class="section-title">Scheduled Queues</div>
          <div id="schedules-${d.slot}" class="schedule-list"></div>
          <div class="dev-queue" style="margin-bottom:8px">
            First matching schedule wins. Overnight windows like 19:00 to 07:00 work.
          </div>
          <button class="schedule-btn" type="button" onclick="addScheduleRow(${d.slot})">Add Schedule</button>
        </div>
        <div class="device-section">
          <div class="section-title">Resume Behavior</div>
          <div class="toggle-grid">
            <div class="toggle-card">
              <label class="checkbox-row" style="padding:0">
                <input id="resume-queue-${d.slot}" type="checkbox" ${d.resume_queue!==false?'checked':''}>
                <span class="toggle-label">Resume queue position</span>
              </label>
              <div class="toggle-help">If off, playback restarts from the first item in the active queue.</div>
            </div>
            <div class="toggle-card">
              <label class="checkbox-row" style="padding:0">
                <input id="resume-track-${d.slot}" type="checkbox" ${d.resume_track!==false?'checked':''}>
                <span class="toggle-label">Resume track position</span>
              </label>
              <div class="toggle-help">If off, the current track restarts from the beginning on reconnect.</div>
            </div>
          </div>
        </div>
        <div class="device-grid">
          <button class="pair-btn" style="width:100%;margin:0" onclick="saveDevice(${d.slot})">Save Settings</button>
          <button class="del-btn" style="width:100%" onclick="delDevice(${d.slot})">Remove Device</button>
        </div>
      </div>
    </div>`).join('');
  data.forEach(d=>hydrateSchedules(d.slot,d));
}

async function saveDevice(slot){
  let queue=document.getElementById('queue-'+slot).value.trim();
  let shuffle=document.getElementById('shuffle-'+slot).checked;
  let resume_queue=document.getElementById('resume-queue-'+slot).checked;
  let resume_track=document.getElementById('resume-track-'+slot).checked;
  let msg=document.getElementById('dev-msg');
  let schedules=collectSchedules(slot);
  if(schedules==null) return;
  let body={
    queue,shuffle,schedules,resume_queue,resume_track,
    alternate_queue:'',alternate_shuffle:false,alternate_start:'',alternate_end:''
  };
  let r=await fetch('/api/devices/'+slot,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  let j=await r.json();
  if(j.ok){msg.className='msg ok';msg.textContent='Settings saved. Restarting...';await fetch('/api/service/restart',{method:'POST'});setTimeout(()=>{msg.className='msg'},2000)}
  else{msg.className='msg err';msg.textContent=j.error||'Failed'}
}

async function addDevice(mac,name){
  let msg=document.getElementById('bt-msg');
  let r=await fetch('/api/devices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mac,queue:'',shuffle:false,schedules:[],resume_queue:true,resume_track:true})});
  let j=await r.json();
  if(j.ok){
    msg.className='msg ok';msg.textContent='Added '+name+' as slot '+j.slot+'. Configure it on the Devices tab.';
    await fetch('/api/service/restart',{method:'POST'});
    refreshPaired();
    switchTab('devices');
  } else {msg.className='msg err';msg.textContent=j.error||'Failed'}
}

async function delDevice(slot){
  if(!confirm('Remove this device?')) return;
  await fetch('/api/devices/'+slot,{method:'DELETE'});
  await fetch('/api/service/restart',{method:'POST'});
  refreshDevices();
}

async function btScan(){
  document.getElementById('bt-spinner').classList.add('show');
  document.getElementById('bt-discovered').style.display='none';
  document.getElementById('bt-msg').className='msg';
  try{
    let r=await fetch('/api/bt/scan');let data=await r.json();
    document.getElementById('bt-spinner').classList.remove('show');
    // Separate paired vs unpaired
    let paired=data.filter(d=>d.paired);
    let unpaired=data.filter(d=>!d.paired);
    refreshPairedList(paired);
    let el=document.getElementById('bt-discovered');
    if(!unpaired.length){el.style.display='block';el.innerHTML='<p style="color:var(--muted)">No new devices found. Make sure your headset is in pairing mode.</p>';return}
    el.style.display='block';
    el.innerHTML=unpaired.map(d=>`
      <div class="dev-row">
        <div class="dev-info">
          <div class="dev-name">${esc(d.name)}</div>
          <div class="dev-mac">${esc(d.mac)}</div>
        </div>
        <button class="pair-btn" onclick="btPair('${esc(d.mac)}','${esc(d.name)}')">Pair</button>
      </div>`).join('');
  }catch(e){
    document.getElementById('bt-spinner').classList.remove('show');
    document.getElementById('bt-msg').className='msg err';
    document.getElementById('bt-msg').textContent='Scan failed: '+e;
  }
}

function refreshPairedList(paired){
  let el=document.getElementById('bt-paired');
  if(!paired||!paired.length){el.innerHTML='<p style="color:var(--muted)">No paired devices.</p>';return}
  el.innerHTML=paired.map(d=>`
    <div class="dev-row">
      <div class="dev-info">
        <div class="dev-name">${esc(d.name)}</div>
        <div class="dev-mac">${esc(d.mac)}</div>
      </div>
      ${d.configured?'<span style="color:var(--muted);font-size:13px">Slot '+d.configured_slot+'</span>':'<button class="add-link" onclick="addDevice(\''+esc(d.mac)+'\',\''+esc(d.name)+'\')">Add</button>'}
      <button class="unpair-btn" onclick="btUnpair('${esc(d.mac)}')">Unpair</button>
    </div>`).join('');
}

async function refreshPaired(){
  try{
    let r=await fetch('/api/bt/paired');let data=await r.json();
    refreshPairedList(data);
  }catch(e){}
}

async function btPair(mac,name){
  let msg=document.getElementById('bt-msg');
  msg.className='msg ok';msg.textContent='Pairing '+mac+'...';
  let r=await fetch('/api/bt/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mac})});
  let j=await r.json();
  if(j.ok){
    msg.className='msg ok';msg.textContent='Paired! Now add it as a device.';
    btScan();
  } else {msg.className='msg err';msg.textContent='Pair failed: '+(j.error||'')}
}

async function btUnpair(mac){
  if(!confirm('Unpair '+mac+'?')) return;
  let msg=document.getElementById('bt-msg');
  let r=await fetch('/api/bt/unpair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mac})});
  let j=await r.json();
  if(j.ok){msg.className='msg ok';msg.textContent='Unpaired.';await fetch('/api/service/restart',{method:'POST'})}
  else{msg.className='msg err';msg.textContent='Failed: '+(j.error||'')}
  btScan();
}

function esc(s){if(!s)return'';return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function scheduleHtml(slot,index,schedule={}){
  let title=schedule.start&&schedule.end?`${schedule.start} - ${schedule.end}`:`Schedule ${index+1}`;
  let activeClass=schedule.isActive?'active':'subtle';
  let activeText=schedule.isActive?'Active now':'Scheduled';
  return `
    <div class="schedule-row" data-index="${index}">
      <div class="schedule-head">
        <div class="schedule-name">${esc(title)}</div>
        <span class="pill ${activeClass}">${activeText}</span>
      </div>
      <div class="schedule-grid">
        <div class="form-group" style="margin-bottom:0">
          <label>From</label>
          <input data-field="start" placeholder="07:00" value="${esc(schedule.start||'')}">
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label>To</label>
          <input data-field="end" placeholder="19:00" value="${esc(schedule.end||'')}">
        </div>
      </div>
      <div class="form-group" style="margin-bottom:8px">
        <label>Queue URL</label>
        <input data-field="queue" value="${esc(schedule.queue||'')}">
      </div>
      <div class="schedule-actions">
        <label class="checkbox-row" style="padding:0">
          <input data-field="shuffle" type="checkbox" ${schedule.shuffle===true?'checked':''}>
          <span>Shuffle this schedule</span>
        </label>
        <button class="schedule-remove" type="button" onclick="removeScheduleRow(this)">Remove</button>
      </div>
      <div class="schedule-meta">Use both times. Overnight windows like 19:00 to 07:00 work.</div>
    </div>`;
}

function legacySchedules(device){
  if(device.alternate_queue){
    return [{
      start:device.alternate_start||'',
      end:device.alternate_end||'',
      queue:device.alternate_queue||'',
      shuffle:device.alternate_shuffle===true
    }];
  }
  return [];
}

function hydrateSchedules(slot,device){
  let container=document.getElementById('schedules-'+slot);
  if(!container) return;
  let schedules=(Array.isArray(device.schedules)&&device.schedules.length)?device.schedules:legacySchedules(device);
  container.innerHTML='';
  schedules.forEach((schedule,index)=>{
    let enriched={...schedule,isActive:(schedule.queue||'')===(device.active_queue||'')};
    container.insertAdjacentHTML('beforeend',scheduleHtml(slot,index,enriched));
  });
}

function addScheduleRow(slot){
  let container=document.getElementById('schedules-'+slot);
  if(!container) return;
  let index=container.querySelectorAll('.schedule-row').length;
  container.insertAdjacentHTML('beforeend',scheduleHtml(slot,index,{}));
}

function removeScheduleRow(button){
  let row=button.closest('.schedule-row');
  if(row) row.remove();
}

function collectSchedules(slot){
  let rows=[...document.querySelectorAll('#schedules-'+slot+' .schedule-row')];
  let msg=document.getElementById('dev-msg');
  let schedules=[];
  for(let i=0;i<rows.length;i++){
    let row=rows[i];
    let start=row.querySelector('[data-field="start"]').value.trim();
    let end=row.querySelector('[data-field="end"]').value.trim();
    let queue=row.querySelector('[data-field="queue"]').value.trim();
    let shuffle=row.querySelector('[data-field="shuffle"]').checked;
    if(!start && !end && !queue){
      continue;
    }
    if(!queue){
      msg.className='msg err';
      msg.textContent='Each schedule needs a queue URL.';
      return null;
    }
    if((!start && end) || (start && !end)){
      msg.className='msg err';
      msg.textContent='Each schedule needs both start and end times.';
      return null;
    }
    schedules.push({start,end,queue,shuffle});
  }
  return schedules;
}

// Auto-refresh dashboard
setInterval(()=>{
  if(document.getElementById('tab-dashboard').classList.contains('active')) refreshDashboard();
},2000);
refreshDashboard();
</script>
</body>
</html>"""

# ---------------------------------------------------------------------------
# Telemetry
# ---------------------------------------------------------------------------

def spool_event(evt, level="info", data=None, slot=None, color=None, label=None):
    """Append one `playback-hub.<evt>` client-log event to the telemetry spool
    (same shape the daemon's logev writes). One os.write of one line, so it
    never interleaves with the daemon's appends. Never raises."""
    try:
        flat = {}
        for k, v in (data or {}).items():
            if v is None:
                continue
            v = v if isinstance(v, str) else json.dumps(v) if isinstance(v, (dict, list, bool)) else str(v)
            if len(v) > TELEMETRY_VALUE_MAX:
                v = v[:TELEMETRY_VALUE_MAX] + "..."
            flat[str(k)] = v
        context = {"app": "playback-hub", "component": "web"}
        if slot is not None:
            flat["slot"] = context["slot"] = str(slot)
        if color:
            context["color"] = str(color)
        if label:
            context["label"] = str(label)
        line = json.dumps({
            "event": f"playback-hub.{evt}",
            "level": level,
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "data": flat,
            "context": context,
        }, separators=(",", ":"), ensure_ascii=False)
        # %z is +hhmm; ISO-8601 with a colon matches the daemon's lines.
        line = re.sub(r'("ts":"[^"]*[+-]\d\d)(\d\d)"', r'\1:\2"', line, count=1)
        TELEMETRY_DIR.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(TELEMETRY_DIR / "spool.jsonl"), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
        try:
            os.write(fd, (line + "\n").encode("utf-8"))
        finally:
            os.close(fd)
    except Exception:
        pass


# What this hub's API can do, for a caller that deploys separately (the
# backend reads it before sending a field an older hub would ignore). Served by
# GET /api/features; /api/status stays the bare per-slot list it always was.
HUB_FEATURES = ("shuffle", "start", "skip_reasons", "fast_play")


def play_status(payload):
    """HTTP status for a `cmd` answer: 200 when anything applied, 404 when
    every target was unknown, 409 otherwise (the body says why)."""
    applied = payload.get("applied")
    skipped = payload.get("skipped")
    if not isinstance(applied, list) or not isinstance(skipped, list):
        return None
    if applied:
        return 200
    if skipped and all(isinstance(s, dict) and s.get("reason") == "unknown_target" for s in skipped):
        return 404
    return 409


def _level_for_status(status):
    if status >= 500:
        return "error"
    if status >= 400:
        return "warn"
    return "info"


# ---------------------------------------------------------------------------
# Request handler
# ---------------------------------------------------------------------------

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # quiet logs

    def _json(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _html(self, html):
        body = html.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length", 0))
        if length:
            return json.loads(self.rfile.read(length))
        return {}

    # ---- routing ----

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/":
            return self._html(HTML_PAGE)
        if path == "/api/status":
            return self._get_status()
        if path == "/api/features":
            return self._json({"features": list(HUB_FEATURES)})
        if path == "/api/devices":
            return self._get_devices()
        if path == "/api/bt/scan":
            return self._bt_scan()
        if path == "/api/bt/paired":
            return self._bt_paired()
        if path.startswith("/api/queue/"):
            return self._get_queue(path[len("/api/queue/"):].strip("/"))
        if path.startswith("/api/verify/"):
            color = path[len("/api/verify/"):]
            return self._verify_audio(color)
        self.send_error(404)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/devices":
            return self._add_device()
        if path.startswith("/api/playback/"):
            parts = path.split("/")  # ['','api','playback','<slot>','<action>']
            if len(parts) == 5:
                return self._playback(int(parts[3]), parts[4])
        if path == "/api/bt/pair":
            return self._bt_pair()
        if path == "/api/bt/unpair":
            return self._bt_unpair()
        if path == "/api/service/restart":
            return self._service_restart()
        if path == "/api/play":
            return self._post_play()
        if path.startswith("/api/fix/"):
            return self._fix(path[len("/api/fix/"):].strip("/"))
        self.send_error(404)

    def do_PUT(self):
        path = urlparse(self.path).path
        if path.startswith("/api/devices/"):
            slot = int(path.split("/")[-1])
            return self._update_device(slot)
        self.send_error(404)

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path.startswith("/api/devices/"):
            slot = int(path.split("/")[-1])
            return self._del_device(slot)
        self.send_error(404)

    # ---- handlers ----

    def _get_status(self):
        devices = read_devices()
        bz = slot_link.open_bluez()
        try:
            records, ok = slot_link.read_records(bz)
        finally:
            bz.close()
        self._json([slot_status(d, records, ok) for d in devices])

    def _fix(self, target):
        """POST /api/fix/<color|slot> — reconnect, restart the slot's player
        if needed, confirm it plays. One plain line back in `result`."""
        return self._observed("web.fix", lambda: self._fix_inner(target), {"target": target})

    def _fix_inner(self, target):
        devices = read_devices()
        device = next((d for d in devices if d.get("color") == target or str(d["slot"]) == target), None)
        if device is None:
            return self._json({"ok": False, "result": f"No slot called {target}."}, 404)
        runtime = next((d for d in slot_link.load_devices(BASE) if d["slot"] == device["slot"]), device)
        bz = slot_link.open_bluez()
        try:
            out = slot_link.fix_slot(BASE, runtime, bz, slot_link.Player(BASE),
                                     configured_macs={d["mac"].upper() for d in devices})
        except Exception as e:
            out = {"ok": False, "code": "error", "result": f"Fix hit an error: {str(e)[:100]}"}
        finally:
            bz.close()
        out.update(slot=device["slot"], color=device.get("color"))
        try:
            records_bz = slot_link.open_bluez()
            records, ok = slot_link.read_records(records_bz)
            records_bz.close()
            st = slot_status(device, records, ok)
            out.update(status=st["status"], status_code=st["status_code"], status_detail=st["status_detail"])
        except Exception:
            pass
        self._json(out)

    def _get_devices(self):
        devices = []
        for device in read_devices():
            item = dict(device)
            item["active_queue"] = selected_queue(device)
            item["active_shuffle"] = selected_shuffle(device)
            devices.append(item)
        self._json(devices)

    def _add_device(self):
        body = self._read_body()
        name = body.get("name", "")
        mac = body.get("mac", "")
        if not name or not mac:
            return self._json({"ok": False, "error": "name and mac required"}, 400)
        devices = read_devices()
        slot = next_slot(devices)
        device = normalize_device({
            "slot": slot,
            "mac": mac,
            "name": name,
            "queue": body.get("queue", ""),
            "shuffle": body.get("shuffle", False),
            "schedules": body.get("schedules", []),
            "alternate_queue": body.get("alternate_queue", ""),
            "alternate_shuffle": body.get("alternate_shuffle", False),
            "alternate_start": body.get("alternate_start", ""),
            "alternate_end": body.get("alternate_end", ""),
            "resume_queue": body.get("resume_queue", True),
            "resume_track": body.get("resume_track", True),
        })
        error = validate_device_settings(device)
        if error:
            return self._json({"ok": False, "error": error}, 400)
        devices.append(device)
        write_devices(devices)
        slot_dir = SLOTS_DIR / str(slot)
        slot_dir.mkdir(parents=True, exist_ok=True)
        (slot_dir / "cache").mkdir(exist_ok=True)
        self._json({"ok": True, "slot": slot})

    def _del_device(self, slot):
        devices = read_devices()
        devices = [d for d in devices if d["slot"] != slot]
        write_devices(devices)
        self._json({"ok": True})

    def _update_device(self, slot):
        body = self._read_body()
        devices = read_devices()
        for d in devices:
            if d["slot"] == slot:
                if "queue" in body:
                    d["queue"] = body["queue"]
                if "shuffle" in body:
                    d["shuffle"] = normalize_bool(body["shuffle"], False)
                if "schedules" in body:
                    d["schedules"] = [
                        normalize_schedule_entry(entry)
                        for entry in body["schedules"]
                        if isinstance(entry, dict)
                    ]
                    d["alternate_queue"] = ""
                    d["alternate_shuffle"] = False
                    d["alternate_start"] = ""
                    d["alternate_end"] = ""
                if "name" in body:
                    d["name"] = body["name"]
                if "alternate_queue" in body:
                    d["alternate_queue"] = body["alternate_queue"]
                if "alternate_shuffle" in body:
                    d["alternate_shuffle"] = normalize_bool(body["alternate_shuffle"], False)
                if "alternate_start" in body:
                    d["alternate_start"] = body["alternate_start"]
                if "alternate_end" in body:
                    d["alternate_end"] = body["alternate_end"]
                if "resume_queue" in body:
                    d["resume_queue"] = normalize_bool(body["resume_queue"], True)
                if "resume_track" in body:
                    d["resume_track"] = normalize_bool(body["resume_track"], True)
                normalized = normalize_device(d)
                d.clear()
                d.update(normalized)
                error = validate_device_settings(d)
                if error:
                    return self._json({"ok": False, "error": error}, 400)
                break
        else:
            return self._json({"ok": False, "error": "slot not found"}, 404)
        write_devices(devices)
        self._json({"ok": True})

    # ---- telemetry ----

    def _observed(self, evt, fn, data=None, slot=None):
        """Run a route, then spool one `playback-hub.<evt>` event with its
        status code, ok, ms, error and the answer's applied/skipped counts.
        The answer is captured by wrapping self._json for this request only
        (one handler instance per request). Telemetry never breaks a route."""
        seen = {}
        orig = self._json

        def spy(payload, status=200):
            seen["payload"], seen["status"] = payload, status
            return orig(payload, status)

        self._json = spy
        t0 = time.monotonic()
        try:
            return fn()
        except Exception as e:
            seen.setdefault("status", 500)
            seen["exception"] = f"{type(e).__name__}: {e}"
            raise
        finally:
            self._json = orig
            try:
                payload = seen.get("payload") if isinstance(seen.get("payload"), dict) else {}
                status = int(seen.get("status", 0) or 0)
                out = dict(data or {})
                out.update(status=status, ms=int((time.monotonic() - t0) * 1000))
                for k in ("ok", "applied", "skipped", "seconds", "index", "volume", "code", "result"):
                    if k in payload and payload[k] is not None:
                        out[k] = payload[k]
                err = seen.get("exception") or payload.get("error")
                if err:
                    out["error"] = err
                color = label = None
                if slot is not None:
                    try:
                        dev = next((d for d in read_devices() if d.get("slot") == slot), None) or {}
                        color, label = dev.get("color"), dev.get("label") or dev.get("name")
                    except Exception:
                        pass
                spool_event(evt, _level_for_status(status), out, slot=slot, color=color, label=label)
            except Exception:
                pass

    def _playback(self, slot, action):
        if action in REMOTE_ACTIONS:
            return self._observed(f"web.{action}", lambda: self._remote_action(slot, action),
                                  {"action": action}, slot=slot)
        sock_path = SLOTS_DIR / str(slot) / "mpv-socket"
        cmd_map = {
            "toggle": ["cycle", "pause"],
            "play":   ["set_property", "pause", False],
            "pause":  ["set_property", "pause", True],
            "next":   ["playlist-next"],
            "prev":   ["playlist-prev"],
        }
        cmd = cmd_map.get(action)
        if not cmd:
            return self._json({"ok": False, "error": "unknown action"}, 400)

        devices = read_devices()
        device = next((d for d in devices if d["slot"] == slot), None)
        if device and device.get("wind_down"):
            # Profile playlists are phase snapshots. Refreshing here would
            # replace fallback with the primary before forwarding Next.
            if action == "next":
                cmd = ["script-message", "hub-next"]
            elif action in ("play", "toggle"):
                session = profile_session(device)
                if session.get("phase") == "ended":
                    return self._json({"ok": False, "error": "session ended; reconnect for a new session"}, 409)
            r = mpv_command(sock_path, cmd)
            return self._json({"ok": r is not None, "response": r})

        # On next/prev, refresh the queue first in case items were added
        if action in ("next", "prev"):
            devices = read_devices()
            device = next((d for d in devices if d["slot"] == slot), None)
            queue_url = selected_queue(device) if device else ""
            shuffle = selected_shuffle(device) if device else False
            if queue_url:
                if refresh_queue(slot, queue_url, shuffle=shuffle):
                    # Reload playlist in mpv, keeping current position
                    playlist_file = str(SLOTS_DIR / str(slot) / "playlist.m3u")
                    mpv_command(sock_path, ["loadlist", playlist_file])

        r = mpv_command(sock_path, cmd)
        self._json({"ok": r is not None, "response": r})

    # ---- remote control (phone remote) ----

    def _mpv_alive(self, sock_path):
        """True when the slot's mpv socket exists and mpv answers."""
        if not Path(sock_path).exists():
            return False
        return mpv_command(sock_path, ["get_property", "pause"]) is not None

    def _remote_action(self, slot, action):
        """POST /api/playback/<slot>/seek|jump|volume|stop."""
        sock_path = SLOTS_DIR / str(slot) / "mpv-socket"

        if action == "stop":
            device = next((d for d in read_devices() if d.get("slot") == slot), None)
            if not device or not device.get("color"):
                return self._json({"ok": False, "error": "slot not found"}, 404)
            # The daemon owns session state, so ending one goes through it.
            cmd = [str(BASE / "playback-hub.sh"), "cmd", "stop", str(device["color"])]
            return self._run_hub_cmd(cmd, timeout=30)

        try:
            body = self._read_body()
        except Exception:
            return self._json({"ok": False, "error": "invalid JSON body"}, 400)
        if not isinstance(body, dict):
            return self._json({"ok": False, "error": "body must be an object"}, 400)

        if action == "seek":
            seconds = body.get("seconds")
            if not _is_number(seconds) or seconds < 0:
                return self._json({"ok": False, "error": "seconds must be a number >= 0"}, 400)
            if not self._mpv_alive(sock_path):
                return self._json({"ok": False, "error": "not playing"}, 409)
            r = mpv_command(sock_path, ["seek", seconds, "absolute"])
            return self._json({"ok": r is not None, "seconds": seconds, "response": r})

        if action == "jump":
            index = body.get("index")
            if isinstance(index, bool) or not isinstance(index, int):
                return self._json({"ok": False, "error": "index must be an integer"}, 400)
            if not self._mpv_alive(sock_path):
                return self._json({"ok": False, "error": "not playing"}, 409)
            rc = mpv_command(sock_path, ["get_property", "playlist-count"])
            count = rc.get("data") if isinstance(rc, dict) else None
            if isinstance(count, bool) or not isinstance(count, int):
                return self._json({"ok": False, "error": "not playing"}, 409)
            if index < 0 or index >= count:
                return self._json({"ok": False, "error": f"index out of range (0..{count - 1})"}, 400)
            r = mpv_command(sock_path, ["playlist-play-index", index])
            return self._json({"ok": r is not None, "index": index, "response": r})

        # volume
        volume = body.get("volume")
        if not _is_number(volume):
            return self._json({"ok": False, "error": "volume must be a number"}, 400)
        device = next((d for d in read_devices() if d.get("slot") == slot), None)
        if not device:
            return self._json({"ok": False, "error": "slot not found"}, 404)
        limits = device.get("volume") if isinstance(device.get("volume"), dict) else {}
        vmin = limits.get("min", 0)
        vmax = limits.get("max", 100)
        vmin = vmin if _is_number(vmin) else 0
        vmax = vmax if _is_number(vmax) else 100
        v = int(round(min(max(volume, vmin), vmax)))
        if not self._mpv_alive(sock_path):
            return self._json({"ok": False, "error": "not playing"}, 409)
        r = mpv_command(sock_path, ["set_property", "volume", v])
        return self._json({"ok": r is not None, "volume": v})

    def _get_queue(self, slot_text):
        """GET /api/queue/<slot> — what mpv has queued, and which is playing."""
        try:
            slot = int(slot_text)
        except (TypeError, ValueError):
            return self._json({"ok": False, "error": "slot must be an integer"}, 400)
        if not any(d.get("slot") == slot for d in read_devices()):
            return self._json({"ok": False, "error": "slot not found"}, 404)
        sock_path = SLOTS_DIR / str(slot) / "mpv-socket"
        if not Path(sock_path).exists():
            return self._json({"ok": False, "error": "not playing"}, 409)
        r = mpv_command(sock_path, ["get_property", "playlist"])
        if not isinstance(r, dict) or r.get("error") not in (None, "success"):
            return self._json({"ok": False, "error": "not playing"}, 409)
        items, current = queue_from_mpv_playlist(r.get("data") or [])
        return self._json({"ok": True, "slot": slot, "current": current, "items": items})

    def _bt_scan(self):
        # Run a scan, then list discovered devices (default controller) plus
        # every device any controller knows; flags come from bt_inventory.
        try:
            subprocess.run(
                ["bluetoothctl", "--timeout", "10", "scan", "on"],
                capture_output=True, timeout=15
            )
        except Exception:
            pass
        try:
            discovered = parse_bt_devices(_run_text(["bluetoothctl", "devices"], 5))
        except Exception:
            discovered = []
        inv = bt_inventory()
        configured = {d["mac"].upper(): d for d in read_devices()}
        results = []
        seen = set()
        for mac, name in discovered + [(m, e["name"]) for m, e in inv.items()]:
            if mac in seen:
                continue
            seen.add(mac)
            known = inv.get(mac)
            entry = {"mac": mac, "name": name, "paired": False}
            if known:
                entry.update({k: known[k] for k in BT_FLAGS + ("adapter", "probe")})
                entry["paired"] = bt_known(known)
            results.append(with_slot_config(entry, configured))
        self._json(results)

    def _bt_paired(self):
        # Every device known as paired/bonded/trusted/connected on ANY
        # controller, with its flags. Never drops a device on a slow probe.
        self._json(bt_paired_list())

    def _bt_pair(self):
        body = self._read_body()
        mac = body.get("mac", "")
        if not mac:
            return self._json({"ok": False, "error": "mac required"}, 400)
        try:
            subprocess.run(
                f"bluetoothctl pair {mac} && bluetoothctl trust {mac}",
                shell=True, capture_output=True, timeout=30
            )
            self._json({"ok": True})
        except Exception as e:
            self._json({"ok": False, "error": str(e)})

    def _bt_unpair(self):
        body = self._read_body()
        mac = body.get("mac", "")
        if not mac:
            return self._json({"ok": False, "error": "mac required"}, 400)
        try:
            subprocess.run(
                f"bluetoothctl untrust {mac} && bluetoothctl remove {mac}",
                shell=True, capture_output=True, timeout=15
            )
            self._json({"ok": True})
        except Exception as e:
            self._json({"ok": False, "error": str(e)})

    def _service_restart(self):
        try:
            subprocess.run(
                ["systemctl", "--user", "restart", "playback-hub.service"],
                capture_output=True, timeout=15
            )
            self._json({"ok": True})
        except Exception as e:
            self._json({"ok": False, "error": str(e)})

    def _post_play(self):
        """POST /api/play — remote command endpoint.

        Body: {
          "action": "play" | "stop" | "pause" | "next" | "prev" | "volume"
                    | "disconnect",   # disconnect = stop + release the BT link
                                      # so a phone can take the speaker back;
                                      # stop alone keeps the link held.
          "target": "red" | "white,blue" | "all" | "all-private" | "all-public",
          "content_id": "670208",        # required for play
          "volume": 50,                  # optional for play; required for volume action
          "duration_min": 30,            # optional for play
          "resume_previous": true,       # optional for play (v1: not yet implemented)
          "shuffle": true,               # optional for play: the backend shuffled
                                         # (true adds shuffle=true to the queue URL);
                                         # present either way, the hub never reshuffles
          "start": "plex:582033"         # optional for play: put this item first
        }

        Answers {ok, action, applied: [colors], skipped: [{color, reason,
        message}], applied_count, skipped_count}: 200 when anything applied,
        404 when every target is unknown, 409 otherwise, 504 on timeout, 500
        only when the command crashed or answered with no JSON.

        Shells out to `playback-hub.sh cmd <action> <target> ...` which
        contains all the orchestration (arm slot, HA wake, mpv IPC, etc).
        That keeps a single source of truth for playback state and
        avoids duplicating the daemon's logic in this web process.
        """
        info = {}
        return self._observed("web.play", lambda: self._post_play_inner(info), info)

    def _post_play_inner(self, info):
        try:
            body = self._read_body()
        except Exception:
            return self._json({"ok": False, "error": "invalid JSON body"}, 400)
        if not isinstance(body, dict):
            return self._json({"ok": False, "error": "body must be an object"}, 400)
        action = body.get("action", "")
        target = body.get("target", "")
        info.update({k: body.get(k) for k in ("action", "target", "content_id", "volume", "duration_min",
                                              "shuffle", "start")
                     if body.get(k) is not None})
        if not action or not target:
            return self._json({"ok": False, "error": "action and target required"}, 400)

        cmd = [str(BASE / "playback-hub.sh"), "cmd", action, target]

        # content_id is positional after target for the play action; also
        # for volume action where the value is treated as a content_id-
        # style positional by the bash dispatcher (it checks both slots).
        content_id = body.get("content_id")
        if content_id is not None:
            cmd.append(str(content_id))

        volume = body.get("volume")
        if volume is not None:
            cmd += ["--volume", str(int(volume))]

        duration = body.get("duration_min")
        if duration is not None:
            cmd += ["--duration", str(int(duration))]

        resume = body.get("resume_previous")
        if resume is not None:
            cmd += ["--resume", "yes" if resume else "no"]

        shuffle = body.get("shuffle")
        if shuffle is not None:
            if not isinstance(shuffle, bool):
                return self._json({"ok": False, "error": "shuffle must be true or false"}, 400)
            cmd += ["--shuffle", "yes" if shuffle else "no"]

        start = body.get("start")
        if start is not None:
            if not isinstance(start, str) or not start.strip():
                return self._json({"ok": False, "error": "start must be a content id"}, 400)
            cmd += ["--start", start.strip()]

        return self._run_hub_cmd(cmd, timeout=70, info=info)

    def _run_hub_cmd(self, cmd, timeout=70, info=None):
        """Run `playback-hub.sh cmd ...` and answer with its JSON result.

        A current hub answers with lists (play_status maps them to 200 / 404 /
        409). A run that printed no JSON, or exited non-zero without the list
        shape, is a crash: 500."""
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return self._json({"ok": False, "error": "command timed out"}, 504)
        except Exception as e:
            return self._json({"ok": False, "error": str(e)}, 500)

        # handle_cmd echoes a JSON line on its last stdout line.
        stdout = (result.stdout or "").strip()
        last_line = stdout.splitlines()[-1] if stdout else ""
        try:
            payload = json.loads(last_line) if last_line.startswith("{") else \
                      {"ok": result.returncode == 0, "stdout": stdout}
        except Exception:
            payload = {"ok": result.returncode == 0, "stdout": stdout}

        status = play_status(payload) if isinstance(payload, dict) else None
        if info is not None and status is not None:
            info["applied_colors"] = ",".join(str(c) for c in payload["applied"])
            info["skip_reasons"] = ",".join(
                f"{s.get('color')}:{s.get('reason')}" for s in payload["skipped"] if isinstance(s, dict))
        if status is not None:
            return self._json(payload, status)
        if result.returncode != 0:
            payload.setdefault("ok", False)
            payload.setdefault("error", result.stderr.strip() or "command failed")
            return self._json(payload, 500)
        return self._json(payload)

    def _verify_audio(self, color):
        """GET /api/verify/<color> — peak-meter guardrail.

        Looks up the device by color, builds the BT sink name
        (`bluez_output.<MAC underscored>.1`), and samples its monitor port
        for 500 ms via peak_meter.sample_peak_dbfs. Returns peak_dbfs +
        audio_flowing so the Admin UI can distinguish "mpv claims playing"
        from "speaker actually receiving samples."

        Short-circuits with audio_flowing=false when BT is not connected
        — there is no sink to sample.
        """
        from peak_meter import (
            sample_peak_dbfs,
            DEFAULT_SAMPLE_SEC,
            AUDIO_FLOWING_THRESHOLD_DBFS,
        )

        device = next((d for d in read_devices() if d.get("color") == color), None)
        if device is None:
            return self._json({"ok": False, "error": f"unknown color: {color}"}, 404)

        mac = device.get("mac", "")
        mac_underscored = mac.replace(":", "_")
        sink = f"bluez_output.{mac_underscored}.1"
        connected = is_connected(mac)

        if not connected:
            return self._json({
                "color": color,
                "sink": sink,
                "peak_dbfs": None,
                "audio_flowing": False,
                "sampled_ms": 0,
                "bt_connected": False,
            })

        peak_dbfs = sample_peak_dbfs(sink, duration_sec=DEFAULT_SAMPLE_SEC)
        audio_flowing = (
            peak_dbfs is not None
            and peak_dbfs > AUDIO_FLOWING_THRESHOLD_DBFS
        )
        return self._json({
            "color": color,
            "sink": sink,
            "peak_dbfs": peak_dbfs,
            "audio_flowing": audio_flowing,
            "sampled_ms": int(DEFAULT_SAMPLE_SEC * 1000),
            "bt_connected": True,
        })


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    # Threaded: a Fix can take ~55 s (or start a 2-min pairing scan); status
    # and every other endpoint must keep answering meanwhile.
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"MusiCozy web UI running on http://0.0.0.0:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    server.server_close()

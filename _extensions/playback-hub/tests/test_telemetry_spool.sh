#!/usr/bin/env bash
# logev / dispatch_alert / telemetry_window_once append client-log events to
# telemetry/spool.jsonl: valid JSON per line, escaping, levels, slot context,
# truncation, strict mode, and never failing the caller.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e
mkdir -p "$(dirname "$CONFIG_FILE")"
echo '{"devices":[{"slot":1,"color":"red","label":"Kitchen \"left\"","mac":"AA:BB"},{"slot":2,"color":"blue","name":"musiCozy"}]}' > "$CONFIG_FILE"

spool="$TELEMETRY_SPOOL"
# field <jq-ish python expr on e> -> value of the LAST spool line
last() { python3 -c 'import json,sys; e=json.loads(open(sys.argv[1]).read().splitlines()[-1]); print(eval(sys.argv[2]))' "$spool" "$1"; }
all_valid() { python3 -c '
import json,sys
for i,l in enumerate(open(sys.argv[1]).read().splitlines()):
    json.loads(l)
print("ok")' "$spool" 2>&1; }

# slot tag (color)
logev red cast.light action=on entity=light.x >/dev/null 2>&1
assert_eq "ok" "$(all_valid)" "slot event is valid JSON"
assert_eq "playback-hub.cast.light" "$(last 'e["event"]')" "event name prefixed"
assert_eq "info" "$(last 'e["level"]')" "default level info"
assert_eq "on" "$(last 'e["data"]["action"]')" "data k=v"
assert_eq "1" "$(last 'e["data"]["slot"]')" "data.slot"
assert_eq "slot-1" "$(last 'e["context"]["component"]')" "component slot-N"
assert_eq "playback-hub" "$(last 'e["context"]["app"]')" "context.app"
assert_eq "red" "$(last 'e["context"]["color"]')" "context.color"
assert_eq 'Kitchen "left"' "$(last 'e["context"]["label"]')" "context.label escaped"
assert_true "[[ \"\$(last 'e[\"ts\"]')\" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}[+-][0-9]{2}:[0-9]{2}$ ]]" "ts ISO-8601 with offset"

# device-tag form, label falls back to name
logev "slot=2 mac=CC:DD name=musiCozy" bt.connect mac=CC:DD >/dev/null 2>&1
assert_eq "blue" "$(last 'e["context"]["color"]')" "device-tag slot color"
assert_eq "musiCozy" "$(last 'e["context"]["label"]')" "label falls back to name"

# slot-less tag
logev sweep cache.sweep deleted=3 >/dev/null 2>&1
assert_eq "sweep" "$(last 'e["context"]["component"]')" "slot-less component = tag"
assert_eq "False" "$(last '"slot" in e["context"] or "color" in e["context"]')" "slot-less has no slot context"

# levels from the event name
logev red cast.reconnect_failed step=page >/dev/null 2>&1
assert_eq "warn" "$(last 'e["level"]')" "fail -> warn"
logev red mpv.error code=1 >/dev/null 2>&1
assert_eq "warn" "$(last 'e["level"]')" "error -> warn"
logev red cast.unpaired >/dev/null 2>&1
assert_eq "warn" "$(last 'e["level"]')" "unpaired -> warn"
logev red cast.reconnect step=page result=fail took_sec=20 >/dev/null 2>&1
assert_eq "warn" "$(last 'e["level"]')" "a failed ladder step -> warn"
logev red cast.reconnect step=page result=ok took_sec=6 >/dev/null 2>&1
assert_eq "info" "$(last 'e["level"]')" "an ok ladder step -> info"

# hostile values survive
logev red track.start 'title=He said "hi" \ back' "album=a	tab" "$(printf 'note=line1\nline2\rx')" >/dev/null 2>&1
assert_eq "ok" "$(all_valid)" "escaped values stay valid JSON"
assert_eq 'He said "hi" \ back' "$(last 'e["data"]["title"]')" "quotes + backslash survive"
assert_eq 'a tab' "$(last 'e["data"]["album"]')" "tab flattened"
assert_eq 'line1 line2 x' "$(last 'e["data"]["note"]')" "CR/LF flattened"
assert_eq "playback-hub.track.start" "$(tail -1 "$spool" | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["event"])')" "multi-line value stays one physical line"

# truncation
long=$(printf 'x%.0s' $(seq 1 600))
logev red big v="$long" >/dev/null 2>&1
assert_eq "503" "$(last 'len(e["data"]["v"])')" "600-char value cut to 500 + ..."
assert_eq "True" "$(last 'e["data"]["v"].endswith("...")')" "truncation marked"

# dispatch_alert levels
dispatch_alert critical cast_connect_fail "Kitchen: did not connect" >/dev/null 2>&1
assert_eq "playback-hub.alert.cast_connect_fail" "$(last 'e["event"]')" "alert event name"
assert_eq "error" "$(last 'e["level"]')" "critical -> error"
assert_eq "Kitchen: did not connect" "$(last 'e["data"]["message"]')" "alert message"
assert_eq "critical" "$(last 'e["data"]["severity"]')" "alert severity"
dispatch_alert warning slot_silent "x" >/dev/null 2>&1
assert_eq "warn" "$(last 'e["level"]')" "warning -> warn"
dispatch_alert info note "x" >/dev/null 2>&1
assert_eq "info" "$(last 'e["level"]')" "info -> info"

# strict mode inside a subshell and a background job
( set -euo pipefail; logev red strict.ok a=1 >/dev/null 2>&1; tel_spool info strict.direct x ""; echo done ) > "$HOME/strict.out" 2>&1
assert_eq "done" "$(tail -1 "$HOME/strict.out")" "set -euo pipefail subshell survives"
( set -euo pipefail; logev red bg.ok >/dev/null 2>&1 ) & wait $!
assert_eq "playback-hub.bg.ok" "$(last 'e["event"]')" "background job appends"
assert_eq "ok" "$(all_valid)" "all lines still valid"

# window summary (no BlueZ, no mpv here: bt/playing false)
HUB_STARTED_AT=$(( $(date +%s) - 42 ))
mkdir -p "$(slot_dir 2)"; echo '{}' > "$(slot_dir 2)/.armed.json"
telemetry_window_once
assert_eq "playback-hub.window" "$(last 'e["event"]')" "window event"
assert_eq "2" "$(last 'e["data"]["slots"]')" "window slot count"
assert_eq "red" "$(last 'e["data"]["s1_color"]')" "window per-slot color"
assert_eq "true" "$(last 'e["data"]["s2_armed"]')" "window armed"
assert_eq "false" "$(last 'e["data"]["s1_playing"]')" "window playing"
assert_true "(( \$(last 'int(e[\"data\"][\"uptime_sec\"])') >= 42 ))" "window uptime"

# mpv_pause_volume: both properties in one IPC round trip, by request_id
sock="$HOME/mpv.sock"
python3 - "$sock" <<'PY' &
import json, os, socket, sys
path = sys.argv[1]
srv = socket.socket(socket.AF_UNIX); srv.bind(path); srv.listen(1); srv.settimeout(10)
conn, _ = srv.accept(); buf = b""
conn.settimeout(2)
try:
    while buf.count(b"\n") < 2:
        chunk = conn.recv(4096)
        if not chunk: break
        buf += chunk
except Exception:
    pass
for line in buf.decode().splitlines():
    req = json.loads(line)
    data = {"pause": True, "volume": 55.0}[req["command"][1]]
    conn.sendall((json.dumps({"data": data, "request_id": req["request_id"], "error": "success"}) + "\n").encode())
conn.close(); srv.close(); os.unlink(path)
PY
srv_pid=$!
for _ in $(seq 1 50); do [[ -S "$sock" ]] && break; sleep 0.1; done
pv=$(mpv_pause_volume "$sock")
wait "$srv_pid" 2>/dev/null
assert_eq "true	55" "$pv" "pause + volume in one round trip"
assert_eq "	" "$(mpv_pause_volume "$HOME/absent.sock")" "no socket -> empty fields"

# unwritable telemetry dir: logev still succeeds. The spool path sits under a
# regular file, so it cannot be created even by root (the hub's test runs log in
# as root, where chmod-based read-only dirs are still writable).
n_before=$(wc -l < "$spool" | tr -d ' ')
: > "$HOME/not-a-dir"
( set -euo pipefail; TELEMETRY_DIR="$HOME/not-a-dir/telemetry"; TELEMETRY_SPOOL="$TELEMETRY_DIR/spool.jsonl"
  logev red nowrite.ok >/dev/null 2>&1; echo survived ) > "$HOME/ro.out" 2>&1
assert_eq "survived" "$(tail -1 "$HOME/ro.out")" "unwritable spool never fails logev"
assert_eq "$n_before" "$(wc -l < "$spool" | tr -d ' ')" "nothing written when unwritable"
assert_false '[[ -e "$HOME/not-a-dir/telemetry" ]]' "no spool path created under a file"
TELEMETRY_DIR="$HOME/nope/nested" TELEMETRY_SPOOL="/dev/null/x/spool.jsonl"
( set -euo pipefail; tel_spool info x y ""; echo survived2 ) > "$HOME/ro2.out" 2>&1
assert_eq "survived2" "$(tail -1 "$HOME/ro2.out")" "impossible path never fails"

teardown_tmp; finish

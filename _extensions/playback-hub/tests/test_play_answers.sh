#!/usr/bin/env bash
# `cmd play` answers at once and every command says why it skipped a speaker.
# Drives the real handle_cmd, play_job, arm_slot, armed_queue_url and
# effective_shuffle. Nothing reaches HA, BlueZ, mpv or the network.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e
shim_flock_if_absent

BASE_DIR="$HOME/hub"; mkdir -p "$BASE_DIR"
CONFIG_FILE="$HOME/config.json"
TELEMETRY_DIR="$HOME/tel"; TELEMETRY_SPOOL="$TELEMETRY_DIR/spool.jsonl"
CALLS="$HOME/calls"

cat > "$CONFIG_FILE" <<'EOF'
{"queue_base":"http://ds.test/api/v1/queue/plex/",
 "devices":[
  {"slot":5,"color":"grey","mac":"AA:BB:CC:00:00:05","name":"speaker","label":"Bedroom Bulb Speaker",
   "class":"public","ha_entity_id":"switch.test"},
  {"slot":1,"color":"red","mac":"AA:BB:CC:00:00:01","name":"Red band","class":"private"},
  {"slot":2,"color":"green","mac":"AA:BB:CC:00:00:02","name":"Green band","class":"private",
   "wind_down":{"fallback_queue":"1"}}
 ]}
EOF

eval "real_fetch_and_cache() $(declare -f fetch_and_cache | tail -n +2)"

# --- stubs ------------------------------------------------------------------
HA_DELAY=0; FETCH_DELAY=0; LIGHT=off; IPC_OK=1; PROFILE='{"allowed":true,"phase":"primary"}'
GET_HOOK=""
ha_get_state() { sleep "$HA_DELAY"; local l="$LIGHT"; [[ -n "$LIGHT_FILE" ]] && l=$(cat "$LIGHT_FILE"); [[ -n "$GET_HOOK" ]] && eval "$GET_HOOK"; echo "$l"; }
TURN_ON_HOOK=""; TURN_ON_OK=1; TURN_OFF_HOOK=""; TURN_OFF_OK=1; LIGHT_FILE=""
set_light() { LIGHT="$1"; [[ -n "$LIGHT_FILE" ]] && echo "$1" > "$LIGHT_FILE"; }
ha_call_service() {
    echo "ha $2 $3" >> "$CALLS"
    if [[ "$2" == turn_on ]]; then
        [[ -n "$TURN_ON_HOOK" ]] && eval "$TURN_ON_HOOK"
        [[ "$TURN_ON_OK" == 1 ]] || return 1
        set_light on
    elif [[ "$2" == turn_off ]]; then
        [[ -n "$TURN_OFF_HOOK" ]] && eval "$TURN_OFF_HOOK"
        [[ "$TURN_OFF_OK" == 1 ]] || return 1
        set_light off
    fi
    return 0
}
device_path_for_mac() { echo "/org/bluez/hci0/dev_X"; }
busctl() { case "$*" in *Disconnect*) return 1 ;; *) echo "b false" ;; esac; }
timeout() { shift; "$@"; }
fetch_and_cache() { sleep "$FETCH_DELAY"; echo "fetch $3 shuffle=$4" >> "$CALLS"; printf 'a\tu\tt\n' > "$(slot_dir "$1")/.bg_remaining"; }
get_cached_path() { echo "/c/$1.mp3"; }
socat() { local l; l=$(cat); echo "socat $l" >> "$CALLS"; }
mpv_ipc() { echo "ipc $2" >> "$CALLS"; [[ "$IPC_OK" == 1 ]]; }
loadlist_replace_preserving_pos() { echo "reconcile $1" >> "$CALLS"; }
START_DELAY=0
start_playback() { sleep "$START_DELAY"; echo "start_playback $1" >> "$CALLS"; }
stop_playback() { :; }
has_profile() { [[ "$1" == 2 ]]; }
profile_policy() { echo "$PROFILE"; }
curl() { return 1; }

now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }
# A live mpv: its socket plus an mpv.pid naming a live process (default: this shell).
mksock() { mkdir -p "$(dirname "$1")"; python3 -c 'import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])' "$1"
           echo "${2:-$$}" > "$(dirname "$1")/mpv.pid"; }
job_wait() { # slot: until its detached job (and its children) finish, at most 30 s
    local pid i; pid=$(cat "$(slot_dir "$1")/.play_job.pid" 2>/dev/null)
    for i in $(seq 1 300); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    for i in $(seq 1 50); do grep -q "^reconcile $1" "$CALLS" 2>/dev/null && break
        [[ -S "$(slot_dir "$1")/mpv-socket" ]] || break; sleep 0.1; done
}
count() { local n=0; [[ -f "$CALLS" ]] && n=$(grep -c "^$1" "$CALLS"); echo "$n"; }
reset() { rm -f "$CALLS"; disarm_slot 5; disarm_slot 1
          rm -f "$(slot_dir 5)/mpv-socket" "$(slot_dir 1)/mpv-socket" "$(slot_dir 5)/mpv.pid" "$(slot_dir 1)/mpv.pid"
          HA_DELAY=0; FETCH_DELAY=0; LIGHT=off; IPC_OK=1; GET_HOOK=""; TURN_ON_HOOK=""; TURN_ON_OK=1; START_DELAY=0
          TURN_OFF_HOOK=""; TURN_OFF_OK=1; LIGHT_FILE=""; rm -f "$(slot_dir 5)/.light_off_pending"; }
field() { jq -c ".$2" "$(slot_dir "$1")/.armed.json" 2>/dev/null; }
reasons() { jq -r '[.skipped[] | "\(.color):\(.reason)"] | join(",")' <<< "$1"; }

# 1. a play answers through a pipe at once, though HA and the fetch are slow
# The slow steps take 10 s each; the answer must come well before either
# (5 s leaves room for a loaded test box without blurring "at once").
reset; HA_DELAY=10; FETCH_DELAY=10
mksock "$(slot_dir 5)/mpv-socket"
t0=$(now_ms)
out=$(handle_cmd play grey 582033 2>/dev/null | tail -1)
t1=$(now_ms)
assert_true "(( t1 - t0 < 5000 ))" "1: pipe reached EOF in $((t1 - t0)) ms (< 5000, slow steps 10 s)"
assert_eq '["grey"]' "$(jq -c .applied <<< "$out")" "1: applied lists the color"
assert_eq "1 0" "$(jq -r '"\(.applied_count) \(.skipped_count)"' <<< "$out")" "1: counts"
assert_eq "false" "$(field 5 lit_by_play)" "1: armed with lit_by_play false"
assert_eq "0" "$(count ha)" "1: no HA call before the answer"

# 2. the detached job decides the light, then reloads the live mpv
job_wait 5
assert_eq "1" "$(count 'ha turn_on')" "2: the job turned the light on"
assert_eq "true" "$(field 5 lit_by_play)" "2: the job recorded lit_by_play"
assert_eq "1" "$(count 'fetch http://ds.test/api/v1/queue/plex/582033 ')" "2: the job fetched the armed queue"
assert_eq "1" "$(grep -c 'loadlist' "$CALLS")" "2: one loadlist into the live mpv"
assert_true "grep -q 'reconcile 5' '$CALLS'" "2: the reconcile ran after the background download"
assert_true "grep -q 'cast.play_job' '$(slot_dir 5)/cast.log'" "2: the job wrote to cast.log"

# 3. one job per slot: a newer play kills the older job before spawning its own
reset; FETCH_DELAY=2
mksock "$(slot_dir 1)/mpv-socket"
handle_cmd play red 111 >/dev/null 2>&1
first=$(cat "$(slot_dir 1)/.play_job.pid")
sleep 0.5
handle_cmd play red 222 >/dev/null 2>&1
assert_false "kill -0 $first 2>/dev/null" "3: the older job is gone"
sleep 2.5; job_wait 1
assert_eq "1" "$(count 'fetch http://ds.test/api/v1/queue/plex/222')" "3: the newer job fetched"
assert_eq "0" "$(count 'fetch http://ds.test/api/v1/queue/plex/111')" "3: the killed job never wrote its playlist"
assert_eq "1" "$(grep -c 'loadlist' "$CALLS")" "3: only the newer play loadlists"
assert_true "grep -q '\"result\":\"replaced\"' '$(slot_dir 1)/events.jsonl'" "3: the replacement is logged"
assert_eq '"222"' "$(field 1 queue)" "3: the newer cast is armed"

# 3a. an older job that reaches the playlist lock after a newer arm stops there
reset; mksock "$(slot_dir 1)/mpv-socket"
arm_slot 1 111 "" "" api; old=$(cast_id_of 1)
GET_HOOK=""
fetch_and_cache() { echo "fetch $3" >> "$CALLS"; arm_slot 1 222 "" "" api; }
play_job 1 "$old" "$(cast_device_json 1)" "$$" >/dev/null 2>&1
fetch_and_cache() { sleep "$FETCH_DELAY"; echo "fetch $3 shuffle=$4" >> "$CALLS"; printf 'a\tu\tt\n' > "$(slot_dir "$1")/.bg_remaining"; }
assert_eq "0" "$(grep -c 'loadlist' "$CALLS")" "3a: superseded after its fetch, the old job does not loadlist"
assert_true "grep -q '\"evt\":\"cast.play_job\".*\"step\":\"loadlist\"' '$(slot_dir 1)/events.jsonl'" "3a: logged superseded"

# 3b. a job for a cast that is no longer armed does nothing
reset; mksock "$(slot_dir 1)/mpv-socket"
arm_slot 1 111 "" "" api; old=$(cast_id_of 1); arm_slot 1 222 "" "" api
play_job 1 "$old" "$(cast_device_json 1)" "$$" >/dev/null 2>&1
assert_eq "0" "$(count fetch)" "3b: superseded job fetches nothing"

# 3c. reload only the mpv live at the tap: none then, the watchdog starts one
# during a slow light step -> the job neither fetches nor loadlists
reset; HA_DELAY=2
handle_cmd play grey 582033 >/dev/null 2>&1
sleep 0.5; mksock "$(slot_dir 5)/mpv-socket"
job_wait 5
assert_eq "1" "$(count 'ha turn_on')" "3c: the light step still ran"
assert_eq "0" "$(count fetch)" "3c: no fetch for a player the job did not see"
assert_eq "0" "$(grep -c loadlist "$CALLS")" "3c: no loadlist"

# 3d. the mpv seen at the tap was replaced -> no reload
reset; sleep 600 & tap=$!
mksock "$(slot_dir 1)/mpv-socket" "$tap"
arm_slot 1 111 "" "" api; cid=$(cast_id_of 1)
echo 999999 > "$(slot_dir 1)/mpv.pid"
play_job 1 "$cid" "$(cast_device_json 1)" "$tap" >/dev/null 2>&1
kill "$tap" 2>/dev/null
assert_eq "0" "$(count fetch)" "3d: a different mpv now -> no reload"

# --- light: claim first ---------------------------------------------------
light_job() { local cid; cid=$(cast_id_of 5); play_job 5 "$cid" "$(cast_device_json 5)" "" >/dev/null 2>&1; }

# L1. stop between the read and the claim -> no turn_on, nothing left claimed
reset; arm_slot 5 1 "" "" api
GET_HOOK='end_session 5 tag >/dev/null 2>&1'
light_job
assert_eq "0" "$(count 'ha turn_on')" "L1: a stopped cast never turns the light on"
assert_eq "off" "$LIGHT" "L1: light stays off"

# L2. superseded between the read and the claim -> no turn_on
reset; arm_slot 5 1 "" "" api; cid=$(cast_id_of 5)
GET_HOOK='arm_slot 5 2 "" "" api'
play_job 5 "$cid" "$(cast_device_json 5)" "" >/dev/null 2>&1
assert_eq "0" "$(count 'ha turn_on')" "L2: a superseded job does not turn the light on"

# L3. the claim is written before the turn_on is called
reset; arm_slot 5 1 "" "" api
TURN_ON_HOOK='echo "during lit=$(armed_field 5 lit_by_play) pending=$(armed_field 5 light_pending)" >> "$CALLS"'
light_job
assert_eq "1" "$(count 'during lit=true pending=true')" "L3: claimed (and pending) before turn_on"
assert_eq "true" "$(field 5 lit_by_play)" "L3: claim kept after turn_on"
assert_eq "null" "$(field 5 light_pending)" "L3: pending cleared when done"

# L4. turn_on failure clears the claim
reset; arm_slot 5 1 "" "" api; TURN_ON_OK=0
light_job
assert_eq "false" "$(field 5 lit_by_play)" "L4: failed turn_on -> no claim"
assert_eq "null" "$(field 5 light_pending_at)" "L4: pending cleared"
assert_true "grep -q 'cast.light_failed' '$(slot_dir 5)/events.jsonl'" "L4: cast.light_failed logged"

# L4b. a claim carried from an earlier play survives a failed turn_on
reset; arm_slot 5 1 "" "" api true; TURN_ON_OK=0
light_job
assert_eq "true" "$(field 5 lit_by_play)" "L4b: the earlier play's claim stands"

# L5. a stop during the turn_on -> the light ends off
reset; arm_slot 5 1 "" "" api
TURN_ON_HOOK='end_session 5 tag >/dev/null 2>&1'
light_job
assert_eq "off" "$LIGHT" "L5: stopped during turn_on, the light is put back off"
assert_eq "turn_off" "$(grep '^ha ' "$CALLS" | tail -1 | awk '{print $2}')" "L5: the last HA call is a turn_off"

# L6. lit, then superseded during the turn_on -> the newer cast holds the claim
reset; arm_slot 5 1 "" "" api
TURN_ON_HOOK='arm_slot 5 2 "" "" api "$(armed_field 5 lit_by_play)"'
light_job
assert_eq "true" "$(field 5 lit_by_play)" "L6: newer cast inherits the claim"
assert_eq '"2"' "$(field 5 queue)" "L6: newer cast armed"
assert_eq "on" "$LIGHT" "L6: light left on for the newer cast"
end_session 5 tag >/dev/null 2>&1
assert_eq "off" "$LIGHT" "L6: the newer cast's end turns it off"

# L7. stop, then a play during the stop's turn_off: the light ends on, claimed
# by the new cast, and the new cast is not ended as "owner switched it off"
reset; LIGHT_FILE="$HOME/light"; set_light on
arm_slot 5 1 "" "" api true
TURN_OFF_HOOK='TURN_OFF_HOOK=""; handle_cmd play grey 2 >/dev/null 2>&1; sleep 1'
end_session 5 tag >/dev/null 2>&1
TURN_OFF_HOOK=""; wait
assert_eq "on" "$(cat "$LIGHT_FILE")" "L7: the light ends on"
assert_eq "turn_on" "$(grep '^ha ' "$CALLS" | tail -1 | awk '{print $2}')" "L7: turned back on after the off landed"
assert_eq '"2"' "$(field 5 queue)" "L7: the new cast is armed"
assert_eq "true" "$(field 5 lit_by_play)" "L7: and holds the claim"
assert_false "[[ -f '$(slot_dir 5)/.light_off_pending' ]]" "L7: the off marker is cleared"
cast_light_check 5 switch.test; rc=$?
assert_eq "0" "$rc" "L7: the light check reads it as the cast's light, not owner-off"

# L8. a claim landing just before the arm (an older job) survives the new arm
reset; arm_slot 5 1 "" "" api; cid=$(cast_id_of 5)
armed_locked 5 _light_claim_unlocked "$(slot_dir 5)/.armed.json" "$cid" "$(date +%s)"
LIGHT=on
handle_cmd play grey 2 >/dev/null 2>&1; wait
assert_eq "true" "$(field 5 lit_by_play)" "L8: the new arm keeps the older job's claim"

# L9. a retried turn_off re-reads the light first
reset; arm_slot 5 1 "" "" api; TURN_OFF_OK=0
sleep() { :; }
LIGHT=on; ha_turn_off_guarded 5 switch.test tag >/dev/null 2>&1
assert_eq "1" "$(count 'ha turn_off')" "L9: on while armed again -> no retry"
rm -f "$CALLS"; disarm_slot 5; LIGHT=off
ha_turn_off_guarded 5 switch.test tag >/dev/null 2>&1
assert_eq "1" "$(count 'ha turn_off')" "L9: reads off -> the earlier off landed, no retry"
rm -f "$CALLS"; LIGHT=on
ha_turn_off_guarded 5 switch.test tag >/dev/null 2>&1
assert_eq "3" "$(count 'ha turn_off')" "L9: still on and not armed -> retried"
unset -f sleep

# --- light pending vs the ladder -------------------------------------------
NOW=1000; cast_now() { echo "$NOW"; }
configured_slots() { echo 5; }
bt_connected() { return 1; }
cast_running() { return 1; }
SPAWNS="$HOME/spawns"; cast_spawn() { echo "$1 $2" >> "$SPAWNS"; }
reset; rm -f "$SPAWNS"; arm_slot 5 1 "" "" api; cid=$(cast_id_of 5)
armed_locked 5 _light_claim_unlocked "$(slot_dir 5)/.armed.json" "$cid" "$NOW"
NOW=$((NOW + CAST_PLAY_WAKE_SEC + 5))
cast_check_once >/dev/null 2>&1
assert_false "[[ -s '$SPAWNS' ]]" "P1: no ladder past wake_until while the light is pending"
LIGHT=off; cast_light_check 5 switch.test; rc=$?
assert_eq "1" "$rc" "P1: a pending light reading off is not 'owner switched it off'"
NOW=$((1000 + CAST_LIGHT_PENDING_MAX_SEC + 1))
cast_check_once >/dev/null 2>&1
assert_eq "cast_connect_ladder 5" "$(cat "$SPAWNS" 2>/dev/null)" "P2: an expired pending lets the ladder start"
assert_true "grep -q 'cast.light_pending_expired' '$(slot_dir 5)/events.jsonl'" "P2: expiry logged"
assert_eq "null" "$(field 5 light_pending_at)" "P2: expired marker cleared"
cast_light_check 5 switch.test; rc=$?
assert_eq "3" "$rc" "P2: after expiry, off reads as off"
cast_now() { date +%s; }

# 4. reason codes, messages, exit 0
reset
out=$(handle_cmd pause grey,nosuch 2>/dev/null); rc=$?
assert_eq "0" "$rc" "4: exit 0 though nothing applied"
assert_eq "nosuch:unknown_target,grey:not_playing" "$(reasons "$out")" "4: unknown_target + not_playing"
assert_eq "Bedroom Bulb Speaker isn't playing anything to pause." \
    "$(jq -r '.skipped[] | select(.reason=="not_playing") | .message' <<< "$out")" "4: message names the label"
assert_eq "No speaker is called nosuch." \
    "$(jq -r '.skipped[] | select(.reason=="unknown_target") | .message' <<< "$out")" "4: unknown message"
assert_eq "[]" "$(jq -c .applied <<< "$out")" "4: applied is an empty list"

mksock "$(slot_dir 1)/mpv-socket"; IPC_OK=0
out=$(handle_cmd next red 2>/dev/null)
assert_eq "red:failed" "$(reasons "$out")" "4: failed when mpv will not take it"
assert_eq "Red band didn't take the next command." "$(jq -r '.skipped[0].message' <<< "$out")" "4: name when no label"
IPC_OK=1
out=$(handle_cmd volume red 2>/dev/null)
assert_eq "red:bad_request" "$(reasons "$out")" "4: volume with no value"
out=$(handle_cmd volume red 40 2>/dev/null)
assert_eq '["red"]' "$(jq -c .applied <<< "$out")" "4: volume applied"
out=$(handle_cmd play red 2>/dev/null)
assert_eq "red:bad_request" "$(reasons "$out")" "4: play with no content"
out=$(handle_cmd dance red 2>/dev/null)
assert_eq "red:unknown_action" "$(reasons "$out")" "4: unknown action"
out=$(handle_cmd disconnect grey 2>/dev/null)
assert_eq "grey:failed" "$(reasons "$out")" "4: disconnect that BlueZ refused"
PROFILE='{"allowed":false,"phase":"ended"}'
out=$(handle_cmd play green 1 2>/dev/null)
assert_eq "green:session_ended" "$(reasons "$out")" "4: wind-down ended"
PROFILE='{"allowed":false,"phase":"idle"}'
out=$(handle_cmd play green 1 2>/dev/null)
assert_eq "green:not_allowed" "$(reasons "$out")" "4: profile refuses"
PROFILE='{"allowed":true,"phase":"primary"}'
START_DELAY=10; t0=$(now_ms)
out=$(handle_cmd play green 1 2>/dev/null | tail -1); t1=$(now_ms)
assert_true "(( t1 - t0 < 5000 ))" "4: profile start_playback detach does not hold the pipe ($((t1 - t0)) ms, start 10 s)"
job_wait 2; START_DELAY=0
assert_eq '["green"]' "$(jq -c .applied <<< "$out")" "4: profile play applied"
assert_eq "1" "$(count 'start_playback 2')" "4: profile start runs detached"
out=$(handle_cmd pause all-public 2>/dev/null)
assert_eq "grey:not_playing" "$(reasons "$out")" "4: group target"
assert_eq "1" "$(jq -s length <<< "$out")" "4: one JSON line on stdout"

# 5. shuffle and start reach .armed.json and the queue URL
reset
handle_cmd play red 582033 --shuffle yes --start plex:582033 >/dev/null 2>&1
assert_eq "true" "$(field 1 shuffle)" "5: shuffle stored"
assert_eq '"plex:582033"' "$(field 1 start)" "5: start stored"
assert_eq "http://ds.test/api/v1/queue/plex/582033?shuffle=true&start=plex%3A582033" \
    "$(armed_queue_url 1)" "5: URL carries shuffle and the encoded start"
assert_eq "false" "$(effective_shuffle 1 true)" "5: the hub does not shuffle again"

handle_cmd play red 'http://q.test/x?a=1' --shuffle no >/dev/null 2>&1
assert_eq "false" "$(field 1 shuffle)" "5: shuffle false stored"
assert_eq "null" "$(field 1 start)" "5: no start, no field"
assert_eq "http://q.test/x?a=1" "$(armed_queue_url 1)" "5: shuffle false adds nothing"
assert_eq "false" "$(effective_shuffle 1 true)" "5: present false also turns local shuffle off"

handle_cmd play red 'http://q.test/x?a=1' --start 'plex:9 9' >/dev/null 2>&1
assert_eq "http://q.test/x?a=1&start=plex%3A9%209" "$(armed_queue_url 1)" "5: & join onto an existing query"
assert_eq "null" "$(field 1 shuffle)" "5: no --shuffle, no field"
assert_eq "false" "$(effective_shuffle 1 true)" "5: a named start turns local shuffle off"

handle_cmd play red 'http://q.test/x?shuffle=false&a=1&start=x' --shuffle yes --start plex:5 >/dev/null 2>&1
assert_eq "http://q.test/x?a=1&shuffle=true&start=plex%3A5" "$(armed_queue_url 1)" "5: existing keys are replaced, never duplicated"
assert_eq "http://h/q?shuffle=true" "$(url_add_param 'http://h/q?shuffle=false' shuffle true)" "5: url_add_param replaces"
assert_eq "http://h/q?a=1&b=2" "$(url_add_param 'http://h/q?a=1' b 2)" "5: url_add_param appends"
assert_eq "http://h/q?b=2" "$(url_add_param 'http://h/q' b 2)" "5: url_add_param starts a query"

handle_cmd play red 582033 >/dev/null 2>&1
assert_eq "true" "$(effective_shuffle 1 true)" "5: neither field keeps the device shuffle"
assert_eq "true" "$(effective_shuffle 4 true)" "5: unarmed slot keeps the device shuffle"

# 5b. the live-mpv reload builds with the cast URL and no local shuffle
reset; mksock "$(slot_dir 1)/mpv-socket"
handle_cmd play red 582033 --shuffle yes >/dev/null 2>&1; job_wait 1
assert_eq "1" "$(count 'fetch http://ds.test/api/v1/queue/plex/582033?shuffle=true shuffle=false')" "5b: fetch with the cast URL, local shuffle off"

# 5c. in order with start=: the playlist begins at the backend's startIndex
reset
curl_api() { echo '{"items":[{"contentId":"plex:1","mediaUrl":"/m/1"},{"contentId":"plex:2","mediaUrl":"/m/2"},{"contentId":"plex:3","mediaUrl":"/m/3"}],"startIndex":2}'; }
rebuild_playlist_from_queue() { echo "rebuild $(jq -c '[.items[].contentId]' <<< "$3")" >> "$CALLS"; }
real_fetch_and_cache 1 tag 'http://ds.test/q/1?start=plex%3A3' false >/dev/null 2>&1
assert_eq 'rebuild ["plex:3","plex:1","plex:2"]' "$(grep '^rebuild' "$CALLS" | tail -1)" "5c: the start item is primed and played first"
assert_eq "1 2 3" "$(tr '\n' ' ' < "$(slot_dir 1)/.playlist_order" | sed 's/ $//')" "5c: the natural order is recorded"
real_fetch_and_cache 1 tag 'http://ds.test/q/1' false >/dev/null 2>&1
assert_eq 'rebuild ["plex:1","plex:2","plex:3"]' "$(grep '^rebuild' "$CALLS" | tail -1)" "5c: no start= in the URL, order untouched"
assert_false "[[ -f '$(slot_dir 1)/.playlist_order' ]]" "5c: no order file without start="

# 5d. once downloaded, the playlist goes back to its natural order (a bumper stays first)
d1=$(slot_dir 1)
printf '1\n2\n3\n' > "$d1/.playlist_order"
printf '#EXTM3U\n#EXTINF:-1,Bumper\n/c/9.mp3\n#EXTINF:-1,Three\n/c/3.mp3\n#EXTINF:-1,One\n/c/1.mp3\n#EXTINF:-1,Two\n/c/2.mp3\n' > "$d1/playlist.m3u"
playlist_restore_order 1 >/dev/null 2>&1
assert_eq "9 1 2 3" "$(grep '^/' "$d1/playlist.m3u" | sed 's|.*/||; s|\.mp3||' | tr '\n' ' ' | sed 's/ $//')" "5d: natural order restored"
assert_eq "#EXTINF:-1,One" "$(sed -n 4p "$d1/playlist.m3u")" "5d: titles travel with their tracks"
assert_eq "#EXTM3U" "$(head -1 "$d1/playlist.m3u")" "5d: header kept"
assert_eq "2" "$(playlist_index_of "$d1/playlist.m3u" 2)" "5d: resume by track id finds the natural index"
assert_false "[[ -f '$d1/.playlist_order' ]]" "5d: order file consumed"

# 6. a play spool event exists for the arm
assert_true "grep -q '\"event\":\"playback-hub.cast.armed\"' '$TELEMETRY_SPOOL'" "6: cast.armed spooled"

# 7. under errexit (as playback-hub.sh runs), a play to an unpowered public
# speaker (no mpv, no earlier play job) still answers with its JSON list.
# A missing .play_job.pid used to end the command after cast.armed: HTTP 500.
reset; rm -f "$(slot_dir 5)/.play_job.pid"
out=$( (set -euo pipefail; handle_cmd play grey 461309 --shuffle yes) 2>/dev/null | tail -1); rc=$?
assert_eq '["grey"]' "$(jq -c .applied <<< "$out" 2>/dev/null)" "7: errexit play with no pid file answers applied"
assert_true "[[ -f '$(slot_dir 5)/.play_job.pid' ]]" "7: the job was spawned"
job_wait 5

wait
teardown_tmp
finish

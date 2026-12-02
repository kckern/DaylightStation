#!/usr/bin/env bash
# A cast to a public speaker ends when its override expires (mpv stopped, light
# put back), while a private slot's expiry only disarms. A public play with no
# --volume / --duration takes the speaker's cast_volume / cast_max_min.
# Drives the real self_check_overrides_once and `handle_cmd play`.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e

BASE_DIR="$HOME/hub"; mkdir -p "$BASE_DIR"
CONFIG_FILE="$HOME/config.json"
CALLS="$HOME/ha_calls"
STOPS="$HOME/stops"

cat > "$CONFIG_FILE" <<EOF
{"daylight_station":{"base_url":"http://ds.test"},
 "devices":[
  {"slot":5,"color":"grey","mac":"AA:BB:CC:00:00:05","name":"speaker","class":"public",
   "ha_entity_id":"switch.test","cast_volume":30,"cast_max_min":90},
  {"slot":1,"color":"red","mac":"AA:BB:CC:00:00:01","name":"band","class":"private",
   "cast_volume":30,"cast_max_min":90}
 ]}
EOF

# --- stubs: nothing reaches HA, BlueZ, mpv or the network -------------------
LIGHT=off
ha_get_state() { echo "$LIGHT"; [[ -n "$LIGHT" ]]; }
ha_call_service() { echo "$2 $3" >> "$CALLS"; return 0; }
stop_playback() { echo "$1" >> "$STOPS"; }
device_path_for_mac() { echo "/org/bluez/hci0/dev_X"; }
busctl() { echo "b false"; }
bt_connected() { return 1; }
dispatch_alert() { :; }
resolve_queue_url() { echo ""; }
fetch_and_cache() { :; }
socat() { :; }
curl() { return 1; }
cast_spawn() { :; }   # the reconnect ladder has its own test (test_cast_reconnect.sh)

count() { local n=0; [[ -f "$CALLS" ]] && n=$(grep -c "^$1 " "$CALLS"); echo "$n"; }
stops() { local n=0; [[ -f "$STOPS" ]] && n=$(grep -c "^$1\$" "$STOPS"); echo "$n"; }
armed() { [[ -f "$(slot_dir "$1")/.armed.json" ]] && echo yes || echo no; }
field() { jq -r ".$2" "$(slot_dir "$1")/.armed.json" 2>/dev/null; }
reset() { rm -f "$CALLS" "$STOPS"; disarm_slot 5; disarm_slot 1; }
# Arm a slot directly with a chosen expiry offset (seconds from now).
arm_at() { # slot expires_offset lit_by_play played
    local dir; dir=$(slot_dir "$1"); mkdir -p "$dir"
    local now; now=$(date +%s)
    jq -n --argjson a "$((now - 7200))" --argjson e "$((now + $2))" --argjson l "$3" --argjson p "$4" \
        '{queue:"461309", volume:null, duration_min:null, source:"api",
          armed_at:$a, expires_at:$e, played:$p, lit_by_play:$l}' > "$dir/.armed.json"
}
events() { cat "$(slot_dir "$1")/events.jsonl" 2>/dev/null; }

# 1. public, expired, lit by the play -> end_session: stop, disarm, light off
reset; arm_at 5 -60 true true
self_check_overrides_once "$(date +%s)" >/dev/null 2>&1
assert_eq "1" "$(stops 5)" "1: expired public cast stops mpv"
assert_eq "no" "$(armed 5)" "1: expired public cast is disarmed"
assert_eq "1" "$(count turn_off)" "1: the light the cast turned on is turned off once"
assert_true 'events 5 | grep -q "\"evt\":\"cast.expired\""' "1: cast.expired is logged"
assert_true 'events 5 | grep -q "\"evt\":\"override.expired\""' "1: override.expired is still logged"

# 2. private, expired -> disarm only
reset; arm_at 1 -60 false true
self_check_overrides_once "$(date +%s)" >/dev/null 2>&1
assert_eq "no" "$(armed 1)" "2: expired private override is disarmed"
assert_eq "0" "$(stops 1)" "2: expired private override does not stop mpv"
assert_eq "0" "$(count turn_off)" "2: no HA call for a private slot"
assert_false 'events 1 | grep -q "\"evt\":\"cast.expired\""' "2: no cast.expired for a private slot"

# 3. public, not expired -> untouched
reset; arm_at 5 3600 true true
self_check_overrides_once "$(date +%s)" >/dev/null 2>&1
assert_eq "yes" "$(armed 5)" "3: a live public cast stays armed"
assert_eq "0" "$(stops 5)" "3: a live public cast is not stopped"
assert_eq "0" "$(count turn_off)" "3: a live public cast keeps its light"

# 4. public play with no volume/duration takes cast_volume / cast_max_min
reset; LIGHT=on
handle_cmd play grey 461309 >/dev/null 2>&1
assert_eq "30" "$(field 5 volume)" "4: cast_volume is the play's volume"
assert_eq "5400" "$(( $(field 5 expires_at) - $(field 5 armed_at) ))" "4: cast_max_min sets the TTL"
assert_eq "90" "$(field 5 duration_min)" "4: duration_min records cast_max_min"

# 5. explicit --volume / --duration win
reset
handle_cmd play grey 461309 --volume 45 --duration 10 >/dev/null 2>&1
assert_eq "45" "$(field 5 volume)" "5: explicit volume wins"
assert_eq "600" "$(( $(field 5 expires_at) - $(field 5 armed_at) ))" "5: explicit duration wins"

# 6. cast defaults are public-only
reset
handle_cmd play red 461309 >/dev/null 2>&1
assert_eq "null" "$(field 1 volume)" "6: a private device ignores cast_volume"
assert_eq "$(( OVERRIDE_TTL_MIN * 60 ))" "$(( $(field 1 expires_at) - $(field 1 armed_at) ))" \
    "6: a private device ignores cast_max_min"

# 7. a multi-target play does not carry one speaker's defaults to the next
reset
handle_cmd play grey,red 461309 >/dev/null 2>&1
assert_eq "30" "$(field 5 volume)" "7: grey gets its cast_volume"
assert_eq "null" "$(field 1 volume)" "7: red does not inherit grey's cast_volume"

teardown_tmp; finish

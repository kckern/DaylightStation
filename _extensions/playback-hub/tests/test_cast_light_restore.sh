#!/usr/bin/env bash
# A cast to a public speaker turns its light on when it is off, and the end of
# the session turns it off again only when the cast was what turned it on.
# Drives the real `handle_cmd play` branch and `end_session`.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e

BASE_DIR="$HOME/hub"; mkdir -p "$BASE_DIR"
CONFIG_FILE="$HOME/config.json"
CALLS="$HOME/ha_calls"

write_config() { # ha_turn_off_on_stop for the public device
    cat > "$CONFIG_FILE" <<EOF
{"daylight_station":{"base_url":"http://ds.test"},
 "devices":[
  {"slot":5,"color":"grey","mac":"AA:BB:CC:00:00:05","name":"speaker","class":"public",
   "ha_entity_id":"switch.test","ha_turn_off_on_stop":$1},
  {"slot":1,"color":"red","mac":"AA:BB:CC:00:00:01","name":"band","class":"private"}
 ]}
EOF
}

# --- stubs: nothing reaches HA, BlueZ, mpv or the network -------------------
LIGHT=""          # what ha_get_state reads
CONNECTED=false   # what BlueZ reports for the speaker
ha_get_state() { echo "$LIGHT"; [[ -n "$LIGHT" ]]; }
ha_call_service() { echo "$2 $3" >> "$CALLS"; return 0; }
stop_playback() { :; }
device_path_for_mac() { echo "/org/bluez/hci0/dev_X"; }
busctl() { echo "b $CONNECTED"; }
resolve_queue_url() { echo ""; }
fetch_and_cache() { :; }
socat() { :; }
curl() { return 1; }
cast_spawn() { :; }   # the reconnect ladder has its own test (test_cast_reconnect.sh)

calls() { [[ -f "$CALLS" ]] && cat "$CALLS" | tr '\n' ';'; }
count() { local n=0; [[ -f "$CALLS" ]] && n=$(grep -c "^$1 " "$CALLS"); echo "$n"; }
lit_field() { jq -r '.lit_by_play' "$(slot_dir "$1")/.armed.json" 2>/dev/null; }
reset() { rm -f "$CALLS"; disarm_slot 5; disarm_slot 1; write_config "${1:-false}"; }

# A play answers at once; its light decision runs in a detached job. Wait for it.
play() { handle_cmd play "$1" 461309 >/dev/null 2>&1; wait; }

# 1. light off -> turned on and claimed; end of session turns it off
reset; LIGHT=off; CONNECTED=false
play grey
assert_eq "1" "$(count turn_on)" "1: off light is turned on once"
assert_eq "true" "$(lit_field 5)" "1: lit_by_play is true"
rm -f "$CALLS"; end_session 5 tag >/dev/null 2>&1
assert_eq "1" "$(count turn_off)" "1: end_session turns the light off"
assert_eq "" "$(armed_field 5 queue)" "1: end_session disarms"

# 2. light on -> untouched, not claimed; end leaves it on
reset; LIGHT=on; CONNECTED=true
play grey
assert_eq "0" "$(count turn_on)" "2: a light already on is not touched"
assert_eq "false" "$(lit_field 5)" "2: lit_by_play is false"
end_session 5 tag >/dev/null 2>&1
assert_eq "0" "$(count turn_off)" "2: end_session leaves the light on"

# 3. unreadable + disconnected -> turned on, never claimed
reset; LIGHT=""; CONNECTED=false
play grey
assert_eq "1" "$(count turn_on)" "3: unreadable light + disconnected speaker is turned on"
assert_eq "false" "$(lit_field 5)" "3: an unreadable light is not claimed"
end_session 5 tag >/dev/null 2>&1
assert_eq "0" "$(count turn_off)" "3: end_session leaves the unclaimed light"

# 3b. unreadable + connected -> nothing
reset; LIGHT=""; CONNECTED=true
play grey
assert_eq "" "$(calls)" "3b: unreadable light + connected speaker: no HA call"
assert_eq "false" "$(lit_field 5)" "3b: lit_by_play is false"

# 4. a second play while the first play's claim is armed keeps the claim
reset; LIGHT=off; CONNECTED=false
play grey
LIGHT=on; CONNECTED=true
play grey
assert_eq "1" "$(count turn_on)" "4: the second play does not turn the light on again"
assert_eq "true" "$(lit_field 5)" "4: the claim survives the second play"
rm -f "$CALLS"; end_session 5 tag >/dev/null 2>&1
assert_eq "1" "$(count turn_off)" "4: end_session turns the light off once"

# 5. private slot -> no HA calls at all
reset; LIGHT=off; CONNECTED=false
play red
assert_eq "" "$(calls)" "5: a private play makes no HA calls"
assert_eq "false" "$(lit_field 1)" "5: private lit_by_play is false"
end_session 1 tag >/dev/null 2>&1
assert_eq "" "$(calls)" "5: a private end_session makes no HA calls"

# 6. ha_turn_off_on_stop + lit -> exactly one turn_off
reset true; LIGHT=off; CONNECTED=false
play grey
rm -f "$CALLS"; end_session 5 tag >/dev/null 2>&1
assert_eq "1" "$(count turn_off)" "6: ha_turn_off_on_stop + lit turns off once, not twice"

# 7. the event log records the decision
assert_true 'grep -q "\"evt\":\"cast.light\".*\"before\":\"off\".*\"lit_by_play\":\"true\"" "$(slot_dir 5)/events.jsonl"' \
    "7: cast.light is logged with before and lit_by_play"

# 9. a hand-back (disconnect) leaves a lit cast's light on, and disarms
timeout() { shift; "$@"; }
reset; LIGHT=off; CONNECTED=false
play grey
rm -f "$CALLS"; handle_cmd disconnect grey >/dev/null 2>&1
assert_eq "0" "$(count turn_off)" "9: disconnect does not turn the light off"
assert_eq "" "$(armed_field 5 queue)" "9: disconnect disarms the slot"
assert_true 'grep -q "\"evt\":\"cast.light_kept\".*\"reason\":\"handback\"" "$(slot_dir 5)/events.jsonl"' \
    "9: cast.light_kept is logged"

# 10. stop still restores the light
reset; LIGHT=off; CONNECTED=false
play grey
t0=$(date +%s); rm -f "$CALLS"; out=$(handle_cmd stop grey 2>/dev/null | tail -1)
wait_off() { local i; for i in $(seq 1 80); do [[ "$(count turn_off)" -ge 1 ]] && return; sleep 0.1; done; }
wait_off
assert_eq '["grey"]' "$(jq -c .applied <<< "$out")" "10: stop applied"
assert_eq "1" "$(count turn_off)" "10: stop turns a lit cast's light off once (detached)"

# 10b. stop answers before Home Assistant does
reset; LIGHT=off; CONNECTED=false
play grey
ha_call_service() { sleep 4; echo "$2 $3" >> "$CALLS"; return 0; }
t0=$(date +%s); out=$(handle_cmd stop grey 2>/dev/null | tail -1); t1=$(date +%s)
assert_true "(( t1 - t0 < 3 ))" "10b: stop answers at once ($((t1 - t0)) s)"
wait_off
assert_eq "1" "$(count turn_off)" "10b: the light-off still happens"

# 10c. a play that arms again before the detached light-off inherits the claim
reset; LIGHT=off; CONNECTED=false
play grey
ha_call_service() { echo "$2 $3" >> "$CALLS"; return 0; }
lit=$(armed_locked 5 _armed_take_unlocked "$(slot_dir 5)/.armed.json")
arm_slot 5 999 "" "" api
rm -f "$CALLS"
end_session_light 5 tag "$lit" restore stop detached >/dev/null 2>&1
assert_eq "0" "$(count turn_off)" "10c: the light is left on for the newer cast"
assert_eq "true" "$(lit_field 5)" "10c: the newer cast holds the claim"

# 8. arm_slot defaults lit_by_play to false (scheduled fires, older callers)
disarm_slot 5
arm_slot 5 461309 "" "" "scheduled:x"
assert_eq "false" "$(lit_field 5)" "8: arm_slot without the 6th arg writes false"

# 8b. a claim held by the live cast being replaced carries over inside the
# locked write (a claim landing just before the arm is never lost)
armed_update 5 '.lit_by_play = true | .light_pending = true | .light_pending_at = 123'
arm_slot 5 2 "" "" api false
assert_eq "true" "$(lit_field 5)" "8b: the new arm keeps the claim"
assert_eq "123" "$(armed_field 5 light_pending_at)" "8b: and its pending marker"
# 8c. ...but not from a cast that has expired
armed_update 5 '.expires_at = 1'
arm_slot 5 3 "" "" api false
assert_eq "false" "$(lit_field 5)" "8c: an expired cast's claim is not carried"

teardown_tmp; finish

#!/usr/bin/env bash
# The cast reconnect ladder: a public speaker that will not connect after a play
# is paged, power-cycled through its light, then re-paired, each at most once
# per cast; a public cast that drops is held open for its speaker. The light
# rule holds throughout: a light someone else had on is never switched off.
# Drives the real cast_connect_ladder, cast_hold_after_drop,
# bt_disconnect_session, cast_run_guarded and end_session with stubbed BlueZ,
# Home Assistant and clock.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e

BASE_DIR="$HOME/hub"; mkdir -p "$BASE_DIR"
CONFIG_FILE="$HOME/config.json"
CALLS="$HOME/ha_calls"; STOPS="$HOME/stops"; REPAIRS="$HOME/repairs"
ALERTS="$HOME/alerts"; LINKN="$HOME/link_calls"; SPAWNS="$HOME/spawns"

cat > "$CONFIG_FILE" <<EOF
{"daylight_station":{"base_url":"http://ds.test"},
 "devices":[
  {"slot":5,"color":"grey","mac":"AA:BB:CC:00:00:05","name":"speaker","label":"Bedroom Bulb",
   "class":"public","ha_entity_id":"switch.test","cast_reconnect_sec":60},
  {"slot":1,"color":"red","mac":"AA:BB:CC:00:00:01","name":"band","class":"private"}
 ]}
EOF

# --- stubs: nothing reaches HA, BlueZ, mpv or the network; time is fake -----
NOW=1000000
cast_now() { echo "$NOW"; }
cast_sleep() { NOW=$((NOW + $1)); }
LIGHT=off
ha_get_state() { echo "$LIGHT"; [[ -n "$LIGHT" ]]; }
ha_call_service() { echo "$2 $3" >> "$CALLS"; [[ "$2" == turn_on ]] && LIGHT=on; [[ "$2" == turn_off ]] && LIGHT=off; return 0; }
stop_playback() { echo "$1 ${3:-graceful}" >> "$STOPS"; }
dispatch_alert() { echo "$2 $3" >> "$ALERTS"; }
bt_remove_bond_on_controller() { echo "remove $1 $2" >> "$REPAIRS"; }
bt_repair_on_controller() { echo "pair $1 $2" >> "$REPAIRS"; return 0; }
kick_reconnect() { :; }
hci_for_mac() { echo hci1; }
device_path_for_mac() { echo "/org/bluez/hci1/dev_X"; }
busctl() { echo "b false"; }
resolve_queue_url() { echo ""; }
fetch_and_cache() { :; }
socat() { :; }
curl() { return 1; }

# bt_connected, scripted: LINK_MODE = never | always | after_cycle | after_repair
# | disarm_at:<n> (disarm slot 5 on call n, never connect)
LINK_MODE=never
bt_connected() {
    local n=0; [[ -f "$LINKN" ]] && n=$(cat "$LINKN"); n=$((n+1)); echo "$n" > "$LINKN"
    case "$LINK_MODE" in
        always) return 0 ;;
        after_cycle) [[ -f "$CALLS" ]] && grep -q "^turn_on " "$CALLS" ;;
        after_repair) [[ -f "$REPAIRS" ]] && grep -q "^pair " "$REPAIRS" ;;
        disarm_at:*) (( n >= ${LINK_MODE#disarm_at:} )) && disarm_slot 5; return 1 ;;
        *) return 1 ;;
    esac
}

n_lines() { local n=0; [[ -f "$2" ]] && n=$(grep -c "$1" "$2"); echo "$n"; }
calls() { [[ -f "$CALLS" ]] && tr '\n' ';' < "$CALLS"; }
armed() { [[ -f "$(slot_dir "$1")/.armed.json" ]] && echo yes || echo no; }
events() { cat "$(slot_dir "$1")/events.jsonl" 2>/dev/null; }
step_count() { events "$1" | grep -c "\"evt\":\"cast.reconnect\".*\"step\":\"$2\".*\"result\":\"$3\""; }
reset() {
    rm -f "$CALLS" "$STOPS" "$REPAIRS" "$ALERTS" "$LINKN" "$SPAWNS"
    rm -f "$(slot_dir 5)/events.jsonl" "$(slot_dir 1)/events.jsonl"
    disarm_slot 5; disarm_slot 1; cast_guard_release 5; cast_guard_release 1
}
arm() { # slot lit_by_play played
    local dir; dir=$(slot_dir "$1"); mkdir -p "$dir"
    jq -n --argjson a "$NOW" --argjson l "$2" --argjson p "$3" \
        '{queue:"461309", volume:null, duration_min:null, source:"api",
          armed_at:$a, expires_at:($a+7200), played:$p, lit_by_play:$l}' > "$dir/.armed.json"
}
ladder() { cast_run_guarded cast_connect_ladder 5 >/dev/null 2>&1; }
hold() { cast_run_guarded cast_hold_after_drop 5 >/dev/null 2>&1; }

# 1. connects on the page step -> no HA calls, no repair
reset; arm 5 true false; LINK_MODE=always
ladder
assert_eq "" "$(calls)" "1: no HA calls"
assert_eq "0" "$(n_lines . "$REPAIRS")" "1: no repair"
assert_eq "1" "$(step_count 5 page ok)" "1: page ok logged"
assert_eq "yes" "$(armed 5)" "1: still armed"

# 2. lit_by_play, connects only after the power-cycle -> off + on, no repair
reset; arm 5 true false; LIGHT=on; LINK_MODE=after_cycle
ladder
assert_eq "turn_off switch.test;turn_on switch.test;" "$(calls)" "2: one off then one on"
assert_eq "0" "$(n_lines . "$REPAIRS")" "2: no repair"
assert_eq "1" "$(step_count 5 power_cycle ok)" "2: power_cycle ok logged"
assert_eq "1" "$(jq -r .cast_power_cycles "$(slot_dir 5)/.armed.json")" "2: counter recorded"
assert_eq "0" "$(n_lines . "$ALERTS")" "2: no alert"

# 3. light was on before the cast, never connects -> no power-cycle, no re-pair
reset; arm 5 false false; LIGHT=on; LINK_MODE=never
ladder
assert_eq "" "$(calls)" "3: the light is never touched"
assert_eq "0" "$(n_lines . "$REPAIRS")" "3: no repair without a power-cycle"
assert_eq "1" "$(step_count 5 power_cycle skipped)" "3: power_cycle skipped"
assert_eq "1" "$(step_count 5 repair skipped)" "3: repair skipped"
assert_eq "1" "$(n_lines "^cast_connect_fail Bedroom Bulb: did not connect" "$ALERTS")" "3: alert names the label"
assert_eq "1" "$(n_lines "^5 graceful" "$STOPS")" "3: end_session stops the slot"
assert_eq "no" "$(armed 5)" "3: disarmed"
assert_eq "on" "$LIGHT" "3: light still on"

# 4. nothing works -> exactly one power-cycle, one re-pair, alert, light restored
reset; arm 5 true false; LIGHT=on; LINK_MODE=never
ladder
assert_eq "1" "$(step_count 5 power_cycle fail)" "4: one power_cycle step"
assert_eq "1" "$(step_count 5 repair fail)" "4: one repair step"
assert_eq "remove hci1 AA:BB:CC:00:00:05;pair hci1 AA:BB:CC:00:00:05;" "$(tr '\n' ';' < "$REPAIRS")" \
    "4: bond removed, then paired, on the bond's controller"
# power_cycle (off,on) + the re-pair's power-cycle (off,on) + restore (off)
assert_eq "turn_off switch.test;turn_on switch.test;turn_off switch.test;turn_on switch.test;turn_off switch.test;" \
    "$(calls)" "4: two light cycles, then the light put back off"
assert_eq "1" "$(n_lines . "$ALERTS")" "4: one alert"
assert_eq "no" "$(armed 5)" "4: disarmed"
assert_true 'events 5 | grep -q "\"evt\":\"cast.light_restored\""' "4: light restored logged"
assert_eq "0" "$(jq -r .hold_until "$(slot_dir 5)/.link.json")" "4: link keeper hold released"

# 4b. counters stop a second ladder in the same cast from cycling or re-pairing again
reset; arm 5 true false; LINK_MODE=never
armed_update 5 '.cast_power_cycles = 1 | .cast_repairs = 1'
ladder
assert_eq "turn_off switch.test;" "$(calls)" "4b: no further cycle; only the restore"
assert_eq "0" "$(n_lines . "$REPAIRS")" "4b: no second re-pair"

# 5. slot disarmed mid-ladder -> stops, no further calls
reset; arm 5 true false; LINK_MODE=disarm_at:3
ladder
assert_eq "" "$(calls)" "5: no HA calls after a stop"
assert_eq "0" "$(n_lines . "$REPAIRS")" "5: no repair"
assert_eq "0" "$(n_lines . "$ALERTS")" "5: no alert"
assert_eq "0" "$(n_lines . "$STOPS")" "5: ladder does not end_session a stopped slot"
assert_true 'events 5 | grep -q "\"evt\":\"cast.reconnect_stopped\""' "5: stop logged"

# 5b. stop pressed while the light is off in a power-cycle -> not switched back on
reset; arm 5 true false; LINK_MODE=never
_cs=$(declare -f cast_sleep)
cast_sleep() { NOW=$((NOW + $1)); [[ "$1" == "$CAST_POWER_OFF_SEC" ]] && disarm_slot 5; }
ladder
eval "$_cs"
assert_eq "turn_off switch.test;" "$(calls)" "5b: off, and never back on"

# 6. drop while casting, light reads off -> end with keep, no HA calls
reset; arm 5 true true; LIGHT=off; LINK_MODE=never
hold
assert_eq "" "$(calls)" "6: no HA calls"
assert_eq "1" "$(n_lines "^5 graceful" "$STOPS")" "6: session ended"
assert_eq "no" "$(armed 5)" "6: disarmed"
assert_true 'events 5 | grep -q "\"evt\":\"cast.ended\".*\"reason\":\"light_off\""' "6: cast.ended light_off"

# 7. drop while casting, link returns on page -> no end_session, no HA calls
reset; arm 5 true true; LIGHT=on; LINK_MODE=always
hold
assert_eq "" "$(calls)" "7: no HA calls"
assert_eq "0" "$(n_lines . "$STOPS")" "7: no end_session"
assert_eq "yes" "$(armed 5)" "7: still armed for the connect handler to resume"

# 8. drop, no return, lit_by_play -> one power-cycle, then end_session restore
reset; arm 5 true true; LIGHT=on; LINK_MODE=never
t_start=$NOW
hold
assert_eq "turn_off switch.test;turn_on switch.test;turn_off switch.test;" "$(calls)" \
    "8: one power-cycle then the light put back off"
assert_eq "0" "$(n_lines . "$REPAIRS")" "8: no re-pair on a drop"
assert_eq "no" "$(armed 5)" "8: disarmed"
assert_true 'events 5 | grep -q "\"evt\":\"cast.ended\".*\"reason\":\"no_reconnect\""' "8: cast.ended no_reconnect"
assert_true '(( NOW - t_start >= 60 + CAST_POWER_OFF_SEC + CAST_BOOT_SEC + CAST_PAGE_WAIT_SEC ))' \
    "8: held for cast_reconnect_sec before the power-cycle"

# 8b. drop, no return, light was someone else's -> no power-cycle, light left on
reset; arm 5 false true; LIGHT=on; LINK_MODE=never
hold
assert_eq "" "$(calls)" "8b: the light is never touched"
assert_eq "no" "$(armed 5)" "8b: session ended"

# 9. drop on a private slot -> end_session as before (fast)
reset; arm 1 false true
cast_spawn() { echo "$1 $2" >> "$SPAWNS"; }
bt_disconnect_session 1 tag '{"slot":1,"class":"private"}' >/dev/null 2>&1
assert_eq "1" "$(n_lines "^1 fast" "$STOPS")" "9: private drop stops fast"
assert_eq "no" "$(armed 1)" "9: private drop disarms"
assert_eq "0" "$(n_lines . "$SPAWNS")" "9: no hold for a private slot"

# 9b. public, armed, played -> mpv fast-killed, still armed, hold spawned
reset; arm 5 true true
bt_disconnect_session 5 tag "$(cast_device_json 5)" >/dev/null 2>&1
assert_eq "1" "$(n_lines "^5 fast" "$STOPS")" "9b: mpv killed at once"
assert_eq "yes" "$(armed 5)" "9b: cast kept armed"
assert_eq "cast_hold_after_drop 5" "$(cat "$SPAWNS" 2>/dev/null)" "9b: hold spawned"

# 9c. public, armed, never played -> ends as before
reset; arm 5 false false
bt_disconnect_session 5 tag "$(cast_device_json 5)" >/dev/null 2>&1
assert_eq "no" "$(armed 5)" "9c: unplayed public cast ends"
assert_eq "0" "$(n_lines . "$SPAWNS")" "9c: no hold"

# 10. a play while a ladder runs does not start a second ladder
reset; LIGHT=on; LINK_MODE=never
cast_spawn() { echo "$1 $2" >> "$SPAWNS"; cast_run_guarded "$1" "$2" >/dev/null 2>&1; }
cast_guard_acquire 5   # a ladder is running (this shell's pid owns the lock)
handle_cmd play grey 461309 >/dev/null 2>&1
assert_eq "cast_connect_ladder 5" "$(cat "$SPAWNS" 2>/dev/null)" "10: play asks for a ladder"
assert_eq "0" "$(events 5 | grep -c '"evt":"cast.reconnect"')" "10: no second ladder ran"
assert_eq "yes" "$(armed 5)" "10: play still armed the slot"
cast_guard_release 5
# ...and with no ladder running, the same play does start one
reset; LIGHT=on; LINK_MODE=always
handle_cmd play grey 461309 >/dev/null 2>&1
assert_eq "1" "$(step_count 5 page ok)" "10: with the slot free, the ladder runs"
assert_false '[[ -d "$(slot_dir 5)/.cast_reconnect.lock" ]]' "10: lock released after the ladder"

# 10b. a stale lock (owner gone) does not block a ladder
reset; LINK_MODE=always; arm 5 true false
mkdir -p "$(slot_dir 5)/.cast_reconnect.lock"; echo 999999 > "$(slot_dir 5)/.cast_reconnect.lock/pid"
ladder
assert_eq "1" "$(step_count 5 page ok)" "10b: stale lock taken over"

# 11. a connected public speaker gets no ladder
reset; LIGHT=on
busctl() { echo "b true"; }
handle_cmd play grey 461309 >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "11: no ladder when already connected"

teardown_tmp; finish

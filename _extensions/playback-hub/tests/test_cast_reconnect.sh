#!/usr/bin/env bash
# The cast reconnect ladder: a public speaker that will not connect after a play
# is paged, power-cycled through its light, then re-paired, each at most once
# per cast; a public cast that drops is held open for its speaker. The light
# rule holds throughout: only a light the cast switched on and that still reads
# on is ever cycled; a light that reads off ends the cast and stays off.
# Drives the real cast_connect_ladder, cast_hold_after_drop, cast_check_once,
# bt_disconnect_session, cast_run_guarded, end_session and armed_update with
# stubbed BlueZ, Home Assistant, flock and clock.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e

BASE_DIR="$HOME/hub"; mkdir -p "$BASE_DIR"
CONFIG_FILE="$HOME/config.json"
CALLS="$HOME/ha_calls"; STOPS="$HOME/stops"; REPAIRS="$HOME/repairs"
ALERTS="$HOME/alerts"; LINKN="$HOME/link_calls"; SPAWNS="$HOME/spawns"
LIGHTF="$HOME/light"; BUSY="$HOME/busy"; HOOK="$HOME/hook"

cat > "$CONFIG_FILE" <<EOF
{"daylight_station":{"base_url":"http://ds.test"},
 "devices":[
  {"slot":5,"color":"grey","mac":"AA:BB:CC:00:00:05","name":"speaker","label":"Bedroom Bulb",
   "class":"public","ha_entity_id":"switch.test","cast_reconnect_sec":60},
  {"slot":6,"color":"white","mac":"AA:BB:CC:00:00:06","name":"alarm","class":"public",
   "ha_entity_id":"switch.alarm","ha_turn_off_on_stop":true},
  {"slot":1,"color":"red","mac":"AA:BB:CC:00:00:01","name":"band","class":"private"}
 ]}
EOF

# --- stubs: nothing reaches HA, BlueZ, mpv or the network; time is fake -----
# State the ladder changes lives in files: cast_run_guarded runs it in a subshell.
NOW=1000000
cast_now() { echo "$NOW"; }
cast_sleep() { NOW=$((NOW + $1)); hook sleep "$1"; }
# Locks: the real flock(1) where it exists (the Linux hub), so contention is
# real there; on macOS (no flock) a stub whose -n fails while $BUSY exists.
if command -v flock >/dev/null 2>&1; then
    REAL_FLOCK=1
else
    REAL_FLOCK=0
    flock() { [[ "$1" == -n && -f "$BUSY" ]] && return 1; return 0; }
fi
# Hold slot 5's ladder lock the way a running ladder does.
hold_cast_lock() {
    if (( REAL_FLOCK )); then
        ( exec 6>"$(slot_dir 5)/.cast_reconnect.lock"; flock 6; : > "$HOME/held"; sleep 60 ) &
        HOLD_PID=$!
        local i; for i in $(seq 1 50); do [[ -f "$HOME/held" ]] && break; sleep 0.1; done
    else
        touch "$BUSY"
    fi
}
release_cast_lock() {
    if (( REAL_FLOCK )); then kill "$HOLD_PID" 2>/dev/null; wait "$HOLD_PID" 2>/dev/null; rm -f "$HOME/held"
    else rm -f "$BUSY"; fi
}
# A ladder/hold is running for slot 5 (pid file of a live process).
mark_running() { echo $$ > "$(slot_dir 5)/.cast_reconnect.pid"; }
light() { cat "$LIGHTF" 2>/dev/null; }
ha_get_state() { light; [[ -n "$(light)" ]]; }
ha_call_service() {
    hook "$2"
    echo "$2 $3" >> "$CALLS"
    [[ "$2" == turn_on ]] && echo on > "$LIGHTF"
    [[ "$2" == turn_off ]] && echo off > "$LIGHTF"
    return 0
}
stop_playback() { echo "$1 ${3:-graceful}" >> "$STOPS"; }
dispatch_alert() { echo "$2 $3" >> "$ALERTS"; }
bt_remove_bond_on_controller() { echo "remove $1 $2" >> "$REPAIRS"; hook remove; }
PAIR_OK=yes
bt_repair_on_controller() { echo "pair $1 $2" >> "$REPAIRS"; [[ "$PAIR_OK" == yes ]]; }
kick_reconnect() { :; }
hci_for_mac() { echo hci1; }
device_path_for_mac() { echo "/org/bluez/hci1/dev_X"; }
busctl() { echo "b false"; }
resolve_queue_url() { echo ""; }
fetch_and_cache() { :; }
socat() { :; }
curl() { return 1; }

# One-shot hook: HOOK file holds "<event> <command...>"; when <event> happens
# (sleep <n>, turn_on, turn_off, remove, link:<call#>) the command runs once.
hook() {
    [[ -f "$HOOK" ]] || return 0
    local ev cmd; read -r ev cmd < "$HOOK"
    if [[ "$ev" == "$1" || "$ev" == "$1:${2-}" ]]; then rm -f "$HOOK"; eval "$cmd"; fi
}
stop_cast() { end_session 5 tag >/dev/null 2>&1; }   # someone presses stop

# bt_connected, scripted: LINK_MODE = never | always | after_cycle; a
# connected_<mac> file also counts. Every call is numbered for link:<n> hooks.
LINK_MODE=never
bt_connected() {
    [[ -f "$HOME/connected_$1" ]] && return 0
    local n=0; [[ -f "$LINKN" ]] && n=$(cat "$LINKN"); n=$((n+1)); echo "$n" > "$LINKN"
    hook link "$n"
    case "$LINK_MODE" in
        always) return 0 ;;
        after_cycle) [[ -f "$CALLS" ]] && grep -q "^turn_on " "$CALLS" ;;
        *) return 1 ;;
    esac
}
# The settle check holds on a live link; it costs its settle time on the clock.
LINK_FLAPS=no
bt_link_stable() { NOW=$((NOW + ${2:-$BT_SETTLE_SEC})); [[ "$LINK_FLAPS" != yes ]]; }

n_lines() { local n=0; [[ -f "$2" ]] && n=$(grep -c "$1" "$2"); echo "$n"; }
calls() { [[ -f "$CALLS" ]] && tr '\n' ';' < "$CALLS"; }
armed() { [[ -f "$(slot_dir "$1")/.armed.json" ]] && echo yes || echo no; }
events() { cat "$(slot_dir "$1")/events.jsonl" 2>/dev/null; }
step_count() { events "$1" | grep -c "\"evt\":\"cast.reconnect\".*\"step\":\"$2\".*\"result\":\"$3\""; }
reset() {
    rm -f "$CALLS" "$STOPS" "$REPAIRS" "$ALERTS" "$LINKN" "$SPAWNS" "$BUSY" "$HOOK" "$HOME"/connected_*
    rm -f "$(slot_dir 5)/.cast_reconnect.pid" "$(slot_dir 5)/state.json" "$(slot_dir 5)/playlist.m3u"
    local s; for s in 1 5 6; do
        rm -f "$(slot_dir $s)/events.jsonl" "$(slot_dir $s)/.cast_unbonded" "$(slot_dir $s)/.cast_unbonded_alerted" \
              "$(slot_dir $s)/.link.json"
        disarm_slot $s
    done
    echo "${1-on}" > "$LIGHTF"; PAIR_OK=yes; LINK_MODE=never; LINK_FLAPS=no
}
arm() { # slot lit_by_play played [cast_id]
    local dir; dir=$(slot_dir "$1"); mkdir -p "$dir"
    jq -n --argjson a "$NOW" --argjson l "$2" --argjson p "$3" --arg c "${4:-c1}" \
        '{queue:"461309", volume:null, duration_min:null, source:"api", armed_at:$a,
          expires_at:($a+7200), played:$p, lit_by_play:$l, cast_id:$c}' > "$dir/.armed.json"
}
ladder() { cast_run_guarded cast_connect_ladder 5 >/dev/null 2>&1; }
hold() { cast_run_guarded cast_hold_after_drop 5 >/dev/null 2>&1; }

# 1. connects on the page step -> no HA calls, no repair
reset on; arm 5 true false; LINK_MODE=always
ladder
assert_eq "" "$(calls)" "1: no HA calls"
assert_eq "0" "$(n_lines . "$REPAIRS")" "1: no repair"
assert_eq "1" "$(step_count 5 page ok)" "1: page ok logged"
assert_eq "yes" "$(armed 5)" "1: still armed"

# 2. lit_by_play, light on, connects only after the power-cycle -> off + on, no repair
reset on; arm 5 true false; LINK_MODE=after_cycle
ladder
assert_eq "turn_off switch.test;turn_on switch.test;" "$(calls)" "2: one off then one on"
assert_eq "0" "$(n_lines . "$REPAIRS")" "2: no repair"
assert_eq "1" "$(step_count 5 power_cycle ok)" "2: power_cycle ok logged"
assert_eq "1" "$(jq -r .cast_power_cycles "$(slot_dir 5)/.armed.json")" "2: counter recorded"
assert_eq "0" "$(n_lines . "$ALERTS")" "2: no alert"

# 3. light was on before the cast, never connects -> no power-cycle, no re-pair
reset on; arm 5 false false
ladder
assert_eq "" "$(calls)" "3: the light is never touched"
assert_eq "0" "$(n_lines . "$REPAIRS")" "3: no repair without a power-cycle"
assert_eq "1" "$(step_count 5 power_cycle skipped)" "3: power_cycle skipped"
assert_eq "1" "$(step_count 5 repair skipped)" "3: repair skipped"
assert_eq "1" "$(n_lines "^cast_connect_fail Bedroom Bulb: did not connect" "$ALERTS")" "3: alert names the label"
assert_eq "1" "$(n_lines "^5 graceful" "$STOPS")" "3: end_session stops the slot"
assert_eq "no" "$(armed 5)" "3: disarmed"
assert_eq "on" "$(light)" "3: light still on"

# 3s. a scheduled wake (alarm) that never connects keeps its critical alert
reset on; arm 5 false false
armed_update 5 '.source = "scheduled:morning-bedroom-wake"'
ladder
assert_eq "1" "$(n_lines "^scheduled_fail Bedroom Bulb: scheduled morning-bedroom-wake did not connect" "$ALERTS")" \
    "3s: critical scheduled_fail names the wake"
assert_eq "0" "$(n_lines "^cast_connect_fail" "$ALERTS")" "3s: not downgraded to a cast warning"
assert_eq "no" "$(armed 5)" "3s: disarmed"

# 3b. unreadable light -> never cycled
reset ""; arm 5 true false
ladder
assert_eq "turn_off switch.test;" "$(calls)" "3b: no cycle on an unreadable light (only the restore)"
assert_eq "0" "$(n_lines . "$REPAIRS")" "3b: no repair"

# 4. nothing works -> one power-cycle, one re-pair, alert, light restored
reset on; arm 5 true false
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
assert_false '[[ -f "$(slot_dir 5)/.cast_unbonded" ]]' "4: a successful pair clears the unbonded marker"
assert_true 'events 5 | grep -q "\"evt\":\"cast.light_restored\""' "4: light restored logged"
assert_eq "0" "$(jq -r .hold_until "$(slot_dir 5)/.link.json")" "4: link keeper hold released"

# 4b. a restarted ladder (counters already spent) neither cycles nor re-pairs again
reset on; arm 5 true false
armed_update 5 '.cast_power_cycles = 1 | .cast_repairs = 1'
ladder
assert_eq "turn_off switch.test;" "$(calls)" "4b: no further cycle; only the restore"
assert_eq "0" "$(n_lines . "$REPAIRS")" "4b: no second re-pair"

# 4c. a failed pair -> unpaired alert, marker kept
reset on; arm 5 true false; PAIR_OK=no
ladder
assert_eq "1" "$(n_lines "^cast_unpaired Bedroom Bulb: unpaired after a failed re-pair; press Fix on the hub to pair it again" "$ALERTS")" \
    "4c: unpaired alert"
assert_true '[[ -f "$(slot_dir 5)/.cast_unbonded" ]]' "4c: unbonded marker stays"
cast_unbonded_check >/dev/null 2>&1
assert_eq "1" "$(n_lines "^cast_unpaired" "$ALERTS")" "4c: the self-check does not alert twice"
touch "$HOME/connected_AA:BB:CC:00:00:05"
cast_check_once >/dev/null 2>&1
assert_false '[[ -f "$(slot_dir 5)/.cast_unbonded" ]]' "4c: the speaker connecting clears the marker"

# 4d. a marker left by a re-pair cut short (restart) alerts once on the next check
reset on; : > "$(slot_dir 5)/.cast_unbonded"
cast_unbonded_check >/dev/null 2>&1; cast_unbonded_check >/dev/null 2>&1
assert_eq "1" "$(n_lines "^cast_unpaired Bedroom Bulb" "$ALERTS")" "4d: one alert for a leftover marker"
reset on; : > "$(slot_dir 5)/.cast_unbonded"; mark_running
cast_unbonded_check >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$ALERTS")" "4d: no alert while a ladder still owns the slot"

# 5. slot disarmed mid-ladder -> stops, no further calls
reset on; arm 5 true false
echo "link:3 disarm_slot 5" > "$HOOK"
ladder
assert_eq "" "$(calls)" "5: no HA calls after a stop"
assert_eq "0" "$(n_lines . "$REPAIRS")" "5: no repair"
assert_eq "0" "$(n_lines . "$ALERTS")" "5: no alert"
assert_eq "0" "$(n_lines . "$STOPS")" "5: ladder does not end_session a stopped slot"
assert_true 'events 5 | grep -q "\"evt\":\"cast.reconnect_stopped\""' "5: stop logged"

# 5b. stop while the light is off in a power-cycle -> never switched back on
reset on; arm 5 true false
echo "sleep:$CAST_POWER_OFF_SEC stop_cast" > "$HOOK"
ladder
assert_eq "turn_off switch.test;turn_off switch.test;" "$(calls)" "5b: off (cycle), off (stop), never on"
assert_eq "off" "$(light)" "5b: light ends off"

# 5c. stop lands with the ladder's turn_on -> the light is put back off
reset on; arm 5 true false
echo "turn_on stop_cast" > "$HOOK"
ladder
assert_eq "off" "$(light)" "5c: light not left on"
assert_eq "turn_on switch.test;turn_off switch.test" "$(calls | sed 's/^turn_off switch.test;turn_off switch.test;//; s/;$//')" \
    "5c: turn_on followed by a turn_off"

# 5d. stop after the bond is removed -> the pair attempt still runs, marker cleared
reset on; arm 5 true false
armed_update 5 '.cast_power_cycles = 1'
echo "remove stop_cast" > "$HOOK"
ladder
assert_eq "1" "$(n_lines "^pair hci1" "$REPAIRS")" "5d: pair attempted after the stop"
assert_false '[[ -f "$(slot_dir 5)/.cast_unbonded" ]]' "5d: marker cleared by the pair"
assert_eq "off" "$(light)" "5d: light put back off after the pair"
assert_eq "0" "$(n_lines "^cast_connect_fail" "$ALERTS")" "5d: no connect-fail alert for a stopped cast"

# 5d2. stop during the re-pair's boot wait (the stop switches the light off) ->
#      the speaker is powered for the pair, pairs, and the light goes back off
reset on; arm 5 true false
armed_update 5 '.cast_power_cycles = 1'
echo "sleep:$CAST_BOOT_SEC stop_cast" > "$HOOK"
ladder
assert_eq "1" "$(n_lines "^pair hci1" "$REPAIRS")" "5d2: pair attempted"
assert_false '[[ -f "$(slot_dir 5)/.cast_unbonded" ]]' "5d2: pair succeeded on a powered speaker"
assert_eq "0" "$(n_lines "^cast_unpaired" "$ALERTS")" "5d2: no unpaired alert"
assert_true 'events 5 | grep -q "\"evt\":\"cast.light_on_for_repair\".*\"reason\":\"stopped_during_boot\""' \
    "5d2: forced light-on logged with its reason"
assert_eq "off" "$(light)" "5d2: light ends off, as the stop left it"

# 5e. owner switched the light off before the power-cycle -> end, keep, no HA calls
reset on; arm 5 true false
echo "link:1 echo off > $LIGHTF" > "$HOOK"
ladder
assert_eq "" "$(calls)" "5e: no relight, no HA calls"
assert_eq "no" "$(armed 5)" "5e: cast ended"
assert_true 'events 5 | grep -q "\"evt\":\"cast.ended\".*\"reason\":\"light_off\""' "5e: cast.ended light_off"
assert_true 'events 5 | grep -q "\"evt\":\"cast.light_kept\".*\"reason\":\"light_off\""' "5e: light_kept reason light_off"

# 6. drop while casting, light reads off -> end with keep, no HA calls
reset off; arm 5 true true
hold
assert_eq "" "$(calls)" "6: no HA calls"
assert_eq "1" "$(n_lines "^5 graceful" "$STOPS")" "6: session ended"
assert_eq "no" "$(armed 5)" "6: disarmed"
assert_true 'events 5 | grep -q "\"evt\":\"cast.ended\".*\"reason\":\"light_off\""' "6: cast.ended light_off"

# 6b. owner switches the light off mid-hold -> no relight, end with keep
reset on; arm 5 true true
echo "link:5 echo off > $LIGHTF" > "$HOOK"
hold
assert_eq "" "$(calls)" "6b: no HA calls"
assert_eq "no" "$(armed 5)" "6b: cast ended"
assert_eq "off" "$(light)" "6b: light stays off"

# 7. drop while casting, link returns on page -> no end_session, no HA calls
reset on; arm 5 true true; LINK_MODE=always
hold
assert_eq "" "$(calls)" "7: no HA calls"
assert_eq "0" "$(n_lines . "$STOPS")" "7: no end_session"
assert_eq "yes" "$(armed 5)" "7: still armed for the connect handler to resume"

# 8. drop, no return, lit_by_play -> one power-cycle, then end_session restore
reset on; arm 5 true true
hold
assert_eq "turn_off switch.test;turn_on switch.test;turn_off switch.test;" "$(calls)" \
    "8: one power-cycle then the light put back off"
assert_eq "0" "$(n_lines . "$REPAIRS")" "8: no re-pair on a drop"
assert_eq "no" "$(armed 5)" "8: disarmed"
assert_true 'events 5 | grep -q "\"evt\":\"cast.ended\".*\"reason\":\"no_reconnect\""' "8: cast.ended no_reconnect"
assert_true 'events 5 | grep -q "\"evt\":\"cast.reconnect\".*\"step\":\"page\".*\"took_sec\":\"60\""' \
    "8: held for cast_reconnect_sec before the power-cycle"

# 8b. drop, no return, light was someone else's -> no power-cycle, light left on
reset on; arm 5 false true
hold
assert_eq "" "$(calls)" "8b: the light is never touched"
assert_eq "no" "$(armed 5)" "8b: session ended"

# 8c. a new play during a hold supersedes it
reset on; arm 5 true true c1
echo "link:3 arm 5 true false c2" > "$HOOK"
hold
assert_eq "" "$(calls)" "8c: no HA calls"
assert_eq "0" "$(n_lines . "$STOPS")" "8c: the new cast is not ended"
assert_eq "c2" "$(jq -r .cast_id "$(slot_dir 5)/.armed.json")" "8c: the new cast stays armed"

# 9. drop on a private slot -> end_session as before (fast)
cast_spawn() { echo "$1 $2" >> "$SPAWNS"; }
reset; arm 1 false true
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

# 10. the daemon's cast check starts the work; a play only arms
reset on
handle_cmd play grey 461309 >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "10: play under the web service starts nothing"
cast_check_once >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "10: nothing inside the play's wake window"
NOW=$((NOW + CAST_PLAY_WAKE_SEC))
cast_check_once >/dev/null 2>&1
assert_eq "cast_connect_ladder 5" "$(cat "$SPAWNS" 2>/dev/null)" "10: cast check starts a ladder after the window"
rm -f "$SPAWNS"; mark_running
cast_check_once >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "10: no second ladder while one runs"
rm -f "$(slot_dir 5)/.cast_reconnect.pid"; echo 999999 > "$(slot_dir 5)/.cast_reconnect.pid"
cast_check_once >/dev/null 2>&1
assert_eq "cast_connect_ladder 5" "$(cat "$SPAWNS" 2>/dev/null)" "10: a dead ladder's pid file does not block"
rm -f "$SPAWNS" "$(slot_dir 5)/.cast_reconnect.pid"; armed_update 5 '.played = true'
cast_check_once >/dev/null 2>&1
assert_eq "cast_hold_after_drop 5" "$(cat "$SPAWNS" 2>/dev/null)" "10: a played cast gets a drop hold"
rm -f "$SPAWNS"; touch "$HOME/connected_AA:BB:CC:00:00:05"
cast_check_once >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "10: nothing for a connected speaker"
reset; arm 1 false false
cast_check_once >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "10: nothing for a private slot"

# 10b. a busy slot is not entered by a second guarded run
reset on; arm 5 true false; LINK_MODE=always; hold_cast_lock
ladder
assert_eq "0" "$(step_count 5 page ok)" "10b: guarded run refused while the lock is held (real flock: $REAL_FLOCK)"
release_cast_lock
ladder
assert_eq "1" "$(step_count 5 page ok)" "10b: runs once the lock is free"
assert_false '[[ -f "$(slot_dir 5)/.cast_reconnect.pid" ]]' "10b: pid file removed after the run"

# 11. a disarm landing during an update is not undone
reset; arm 5 true false
_jq_real=$(command -v jq)
jq() { "$_jq_real" "$@"; local rc=$?; rm -f "$(slot_dir 5)/.armed.json"; return $rc; }
armed_update 5 '.cast_power_cycles = 1'
unset -f jq
assert_eq "no" "$(armed 5)" "11: stays disarmed"

# 12. mid-cast reconnect resumes whatever the resume flags say; a fresh cast does not
reset; arm 5 true true
assert_eq "true true" "$(effective_resume_flags 5 false false)" "12: played cast resumes track and position"
arm 5 true false
assert_eq "false false" "$(effective_resume_flags 5 false false)" "12: fresh cast follows the flags"
disarm_slot 5
assert_eq "false true" "$(effective_resume_flags 5 false true)" "12: unarmed slot follows the flags"

# 13. end_session keep touches no light, ha_turn_off_on_stop included, with its reason
reset on; arm 6 true true
end_session 6 "slot=6" graceful keep light_off >/dev/null 2>&1
assert_eq "" "$(calls)" "13: keep makes no HA call, even with ha_turn_off_on_stop"
assert_true 'events 6 | grep -q "\"evt\":\"cast.light_kept\".*\"reason\":\"light_off\""' "13: reason logged"

# 14. a scheduled wake on a bulb that connects at 45 s plays and is not ended
SCHEDULED_STATE_FILE="$BASE_DIR/.scheduled-state.json"
cast_spawn() { echo "$1 $2" >> "$SPAWNS"; }
sched_entry='{"id":"wake","target":"grey","queue":"461309","volume":30}'
reset off
fire_scheduled "$sched_entry" >/dev/null 2>&1
assert_eq "turn_on switch.test;" "$(calls)" "14: the wake switches the off light on"
assert_eq "true" "$(armed_field 5 lit_by_play)" "14: and claims it"
assert_eq "$((NOW + BT_WAKE_TIMEOUT))" "$(armed_field 5 wake_until)" "14: wake window is BT_WAKE_TIMEOUT"
t0=$NOW
for t in 5 10 15 20 25 30 35 40; do NOW=$((t0 + t)); cast_check_once >/dev/null 2>&1; done
NOW=$((t0 + 45)); touch "$HOME/connected_AA:BB:CC:00:00:05"
for t in 45 50 55 60 65 70; do NOW=$((t0 + t)); cast_check_once >/dev/null 2>&1; done
assert_eq "0" "$(n_lines . "$SPAWNS")" "14: no ladder for a bulb that connects within the window"
assert_eq "yes" "$(armed 5)" "14: the wake stays armed for the connect handler to play"
assert_eq "0" "$(n_lines . "$ALERTS")" "14: no alert"
assert_eq "0" "$(n_lines . "$STOPS")" "14: not ended"

# 14b. a light already on is not claimed by the wake
reset on
fire_scheduled "$sched_entry" >/dev/null 2>&1
assert_eq "" "$(calls)" "14b: a light already on is not touched"
assert_eq "false" "$(jq -r .lit_by_play "$(slot_dir 5)/.armed.json")" "14b: and not claimed"

# 15. a scheduled wake that never connects ends with one alert after the window
reset on
fire_scheduled "$sched_entry" >/dev/null 2>&1
t0=$NOW
NOW=$((t0 + BT_WAKE_TIMEOUT - 1)); cast_check_once >/dev/null 2>&1
assert_eq "0" "$(n_lines . "$SPAWNS")" "15: nothing inside the window"
NOW=$((t0 + BT_WAKE_TIMEOUT)); cast_check_once >/dev/null 2>&1
assert_eq "cast_connect_ladder 5" "$(cat "$SPAWNS" 2>/dev/null)" "15: the ladder starts after the window"
ladder
assert_eq "1" "$(n_lines . "$ALERTS")" "15: one alert"
assert_eq "no" "$(armed 5)" "15: the wake is ended"
assert_eq "on" "$(light)" "15: a light that was on stays on"

# 16. a new play during a re-pair: the light stays on and the new cast is armed
for when in remove "sleep:$CAST_POWER_OFF_SEC"; do
    reset on; arm 5 true false c1
    armed_update 5 '.cast_power_cycles = 1'
    echo "$when handle_cmd play grey 461309" > "$HOOK"
    ladder
    assert_eq "on" "$(light)" "16 ($when): light stays on"
    assert_false '[[ "$(armed_field 5 cast_id)" == c1 || -z "$(armed_field 5 cast_id)" ]]' "16 ($when): the new cast is armed"
    assert_eq "0" "$(n_lines . "$STOPS")" "16 ($when): nothing ended"
    assert_eq "1" "$(n_lines "^pair" "$REPAIRS")" "16 ($when): the pair still finishes"
    assert_eq "0" "$(n_lines . "$ALERTS")" "16 ($when): no alert"
done

# 17. stop during the re-pair's off phase: light on for the pair (logged), then off
reset on; arm 5 true false
armed_update 5 '.cast_power_cycles = 1'
echo "sleep:$CAST_POWER_OFF_SEC stop_cast" > "$HOOK"
ladder
assert_true 'events 5 | grep -q "\"evt\":\"cast.light_on_for_repair\""' "17: cast.light_on_for_repair logged"
assert_eq "1" "$(n_lines "^pair" "$REPAIRS")" "17: pair attempted"
assert_eq "off" "$(light)" "17: light back off after the pair"

# 17b. ...but a light someone switched on after the stop is left on
reset on; arm 5 true false
armed_update 5 '.cast_power_cycles = 1'
echo "sleep:$CAST_POWER_OFF_SEC stop_cast; echo on > $LIGHTF" > "$HOOK"
ladder
assert_false 'events 5 | grep -q "\"evt\":\"cast.light_on_for_repair\""' "17b: not forced on"
assert_eq "on" "$(light)" "17b: light left on"
assert_eq "turn_off switch.test;turn_off switch.test;" "$(calls)" "17b: only the cycle's off and the stop's off"

# 18. a flapping link cannot stretch a wait past its deadline
reset on; arm 5 true false; LINK_MODE=always; LINK_FLAPS=yes
t0=$NOW
cast_wait_link 5 AA:BB:CC:00:00:05 20 c1 >/dev/null 2>&1; rc=$?
assert_eq "1" "$rc" "18: times out"
assert_true '(( NOW - t0 <= 21 ))' "18: within a second of the deadline ($((NOW - t0)) s)"

# 19. resume by the song's id after a cold rebuild
reset; d=$(slot_dir 5)
printf '#EXTM3U\n/c/111.mp3\n/c/222.mp3\n/c/333.mp3\n' > "$d/playlist.m3u"
echo '{"track":0,"position":42,"track_id":"333"}' > "$d/state.json"
assert_eq "2 42" "$(resume_index_by_id "$d" 0 42)" "19: found at its new index"
echo '{"track":1,"position":42,"track_id":"999"}' > "$d/state.json"
assert_eq "0 0" "$(resume_index_by_id "$d" 1 42)" "19: gone -> first track at 0"
echo '{"track":1,"position":42}' > "$d/state.json"
assert_eq "1 42" "$(resume_index_by_id "$d" 1 42)" "19: no id saved -> index as before"

# 20. private slots keep their resume flags even mid-cast
reset; arm 1 false true
assert_eq "false false" "$(effective_resume_flags 1 false false)" "20: private follows the flags"

teardown_tmp; finish

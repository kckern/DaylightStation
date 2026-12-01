#!/usr/bin/env bash
# ha_get_state: reads one HA entity's state through DaylightStation, and returns
# empty (never "off") when the state cannot be read.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e

CONFIG_FILE="$HOME/config.json"
CURL_ARGS="$HOME/curl_args"
CURL_BODY=""
CURL_RC=0

# A function shadows the curl binary: nothing leaves this machine.
curl() {
    printf '%s\n' "$*" > "$CURL_ARGS"
    [[ "$CURL_RC" -ne 0 ]] && return "$CURL_RC"
    printf '%s' "$CURL_BODY"
}

echo '{"daylight_station":{"base_url":"http://ds.test"},"devices":[]}' > "$CONFIG_FILE"

CURL_BODY='{"ok":true,"entityId":"switch.1_bedroom_main_lights","state":"off"}'; CURL_RC=0
out=$(ha_get_state switch.1_bedroom_main_lights); rc=$?
assert_eq "off" "$out" "state off is read"
assert_eq "0" "$rc" "a read state returns 0"
args=$(cat "$CURL_ARGS")
assert_true '[[ "$args" == *"http://ds.test/api/v1/home-automation/ha/state/switch.1_bedroom_main_lights" ]]' \
    "the URL is base_url + default state path + entity id"

CURL_BODY='{"ok":true,"entityId":"switch.x","state":"on"}'; CURL_RC=0
assert_eq "on" "$(ha_get_state switch.x)" "state on is read"

CURL_BODY=''; CURL_RC=22
out=$(ha_get_state switch.x); rc=$?
assert_eq "" "$out" "a failed request reads as empty"
assert_eq "1" "$rc" "a failed request returns 1"

CURL_BODY='{"ok":true,"entityId":"switch.x","state":null}'; CURL_RC=0
assert_eq "" "$(ha_get_state switch.x)" "a null state reads as empty"

echo '{"daylight_station":{"base_url":"http://ds.test","ha_state_path":"/custom/state"},"devices":[]}' > "$CONFIG_FILE"
CURL_BODY='{"state":"off"}'; CURL_RC=0
ha_get_state switch.x >/dev/null
args=$(cat "$CURL_ARGS")
assert_true '[[ "$args" == *"http://ds.test/custom/state/switch.x" ]]' "ha_state_path overrides the default"

echo '{"devices":[]}' > "$CONFIG_FILE"
rm -f "$CURL_ARGS"
out=$(ha_get_state switch.x); rc=$?
assert_eq "" "$out" "no base_url reads as empty"
assert_eq "1" "$rc" "no base_url returns 1"
assert_false '[[ -f "$CURL_ARGS" ]]' "no base_url makes no request"

teardown_tmp; finish

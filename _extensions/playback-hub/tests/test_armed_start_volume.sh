#!/usr/bin/env bash
# armed_start_volume: the volume sent with a play is the start volume when the
# play wakes the speaker (mpv not yet running), clamped to the slot's bounds.
set +e
source "$(dirname "$0")/helpers.sh"
HOME=$(setup_tmp); export HOME
source "$(dirname "$0")/../playback-hub.sh"
set +e

SLOT=5

arm_slot "$SLOT" "461309" "30" "" "api"
assert_eq "30" "$(armed_start_volume "$SLOT" 0 70)" "armed volume inside bounds is used"

arm_slot "$SLOT" "461309" "95" "" "api"
assert_eq "70" "$(armed_start_volume "$SLOT" 0 70)" "armed volume above max is clamped to max"

arm_slot "$SLOT" "461309" "5" "" "api"
assert_eq "20" "$(armed_start_volume "$SLOT" 20 70)" "armed volume below min is raised to min"

arm_slot "$SLOT" "461309" "" "" "api"
assert_eq "" "$(armed_start_volume "$SLOT" 0 70)" "a play with no volume leaves the default"

disarm_slot "$SLOT"
assert_eq "" "$(armed_start_volume "$SLOT" 0 70)" "an unarmed slot leaves the default"

teardown_tmp; finish

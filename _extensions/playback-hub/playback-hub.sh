#!/usr/bin/env bash
set -euo pipefail

BASE_DIR="${PLAYBACK_HUB_DIR:-$HOME/playback-hub}"
CONFIG_YML="$BASE_DIR/devices.yml"
CONFIG_JSON_LEGACY="$BASE_DIR/devices.json"
CONFIG_FILE="$BASE_DIR/.devices.runtime.json"
API_BASE="https://daylightlocal.kckern.net"
# LAN fallback when the public name fails: the app's LAN address, from the
# environment (systemd drop-in PLAYBACK_HUB_API_FALLBACK=http://<host>:<port>). Empty = no fallback.
API_FALLBACK_BASE="${PLAYBACK_HUB_API_FALLBACK:-}"
# Default prefix for bare queue ratingKeys when the config omits queue_base.
# MUST stay in parity with web.py's DEFAULT_QUEUE_BASE — both resolve a bare
# id like "674397" to <base>674397. Without this, queue_base() returned ""
# and curl got a bare id (curl exit 28, "API unavailable" on every fetch).
DEFAULT_QUEUE_BASE="https://daylightlocal.kckern.net/api/v1/queue/plex/"
REFRESH_INTERVAL=300       # seconds between queue refreshes (full playlist re-fetch)
WARM_REUSE_WINDOW=120      # seconds after a teardown during which a reconnect for the SAME queue reuses the cached playlist.m3u (skip API refetch + rebuild + bg re-download) — makes a BT-flap reconnect cheap instead of a full cold start
WATCHDOG_INTERVAL=5        # seconds between mpv liveness checks (tight respawn)
SCHEDULE_TICK_INTERVAL=30  # seconds between scheduled-fire checks
SELFCHECK_INTERVAL=300     # seconds between self-check (missed fires, orphans)
CONNECT_ESCALATE_MISSES=3  # consecutive failed reconnects before escalating to a full adapter power-cycle (then repeats every multiple) — clears a wedged controller that won't hold a link even WITH PSCAN present
CONNECT_ESCALATE_MAX=12    # stop power-cycling the adapter past this many misses — a wedged controller clears within the first few resets; beyond that it's the headset (off / out of range), so keep retrying Connect + alert but stop churning the adapter
BT_WAKE_TIMEOUT=60         # max seconds to wait for BT after HA turn_on
BT_SETTLE_SEC=4            # seconds a freshly-connected link must stay up before we commit to the (expensive) start_playback — absorbs A2DP flapping at connect so we don't spawn/teardown mpv per blip
OVERRIDE_TTL_MIN=120       # default lifetime of a manual override (.armed.json) when the caller gives no --duration. An override is temporary but TIME-bounded: it ends when it EXPIRES, never because the headset happened to be disconnected at the moment a loop looked.
DUPE_FIRE_WINDOW=60        # window in which a scheduled time matches "now"
LAZY_PRIME_COUNT=5         # tracks to download synchronously before starting mpv
MIN_AUDIO_BYTES=2048
SCHEDULED_STATE_FILE="$BASE_DIR/.scheduled-state.json"
CACHE_DIR="$BASE_DIR/cache"
CACHE_MAX_BYTES=$((2*1024*1024*1024))  # 2 GB orphan-sweep backstop
ORPHAN_TTL_DAYS=7
MEMBERSHIP_INTERVAL=60
MEMBERSHIP_HEARTBEAT_FILE="$BASE_DIR/.membership-heartbeat"
MEMBERSHIP_STALE_SEC=180
MEMBERSHIP_RESTART_COOLDOWN=300
HEAD_FULL_PASS=900
SWEEP_INTERVAL=3600
STALL_REVALIDATE_COOLDOWN=120  # min seconds between stall revalidations of the SAME plex_id (anti-thrash)
ORPHAN_SINK_TICKS=1            # consecutive watchdog ticks a slot's sink must be ABSENT before reaping its mpv (audio cross-routing guard; ~ORPHAN_SINK_TICKS*WATCHDOG_INTERVAL s of hysteresis). Lowered 2->1 on 2026-07-17: at 2 the cross-bleed (a dropped headset's mpv migrating onto a SURVIVING headset) stayed audible for ~10s per flap; at 1 it's halved to one WATCHDOG_INTERVAL. mpv_output_sink reads PipeWire's live device list (via mpv IPC), so present=0 already means PipeWire dropped the sink — a single absent sample is a real drop, not a stale cache, and the worst spurious case (a <5s A2DP renegotiation) costs only a brief self-respawn on that ONE headset, never cross-bleed onto another. Prevention (never migrate at all) is the Phase-2 stream-pin.
ORPHAN_REAP_COOLDOWN=20        # after an orphan-sink reap, suppress the watchdog's (blocking) respawn for this many seconds while the sink is still gone — avoids a 12s resolve_audio_device stall + log spam every tick during a sustained A2DP outage
CROSS_BLEED_INTERVAL=1         # seconds between fast cross-bleed guard ticks (2026-07-17). A dedicated tight loop (SEPARATE from the 5s watchdog) that parses the live pw-link graph and, ONLY when a real doubling is measured (a bluez sink fed by >1 mpv stream), fast-reaps the migrated orphan — the slot whose OWN sink is absent from the graph while its mpv is alive. Shrinks the audible cross-bleed window from ~WATCHDOG_INTERVAL (5s) to ~1s. Safe by construction: a legit stream's own sink IS present, so it is never reaped; and the reaper fires only when doubling is actually observed, so a benign sub-second A2DP renegotiation blip (sink briefly absent, no doubling yet) does NOT trigger a spurious reap.
HEARTBEAT_INTERVAL=180         # seconds between playback.heartbeat liveness samples per live slot. track.start only fires on track CHANGE (and is suppressed on resume-to-same-track), so it can't answer "is audio actually flowing right now". The heartbeat is the positive liveness signal: {plex_id,pos,paused,sink_live} sampled while mpv is alive + BT-connected.
SILENT_SLOT_ALERT_SEC=300      # GUARDRAIL: seconds a slot may be BT-connected + should-be-playing (armed or in an active schedule window) but have NO live mpv before we dispatch a `slot_silent` alert. Catches the 2026-07-06 failure mode where start_playback bailed EVERY tick (WirePlumber bluez monitor seat-gated off → no A2DP sink → resolve_audio_device fails before spawning mpv), leaving slots "connected but silent" with no mpv.start and no heartbeat — invisible for 8 days. Cleared the instant mpv is alive; alert fires once per outage streak.
AUDIO_DEVICE_PROBE_TIMEOUT=4     # seconds for a one-shot PipeWire/mpv sink probe; never let recovery detection wedge the watchdog
AUDIO_RECOVERY_FAILURES=3        # consecutive sink-related launch failures before restarting the audio stack
AUDIO_RECOVERY_WINDOW=120        # seconds in which launch failures count as one failure streak
AUDIO_RECOVERY_COOLDOWN=300      # seconds between PipeWire/WirePlumber restart attempts (global across slots)
AUDIO_RECOVERY_VERIFY=8          # seconds to wait for the triggering headset's sink after an audio-stack restart
HUB_RECOVERY_AFTER_AUDIO=2       # failed audio-stack recoveries before restarting playback-hub itself
HUB_RECOVERY_COOLDOWN=1800       # seconds between daemon self-restarts; prevents a restart loop
CAST_PAGE_WAIT_SEC=20            # cast reconnect ladder: seconds to wait for a link after a page or a power-cycle
CAST_POWER_OFF_SEC=4             # seconds a public speaker's light stays off in a power-cycle
CAST_BOOT_SEC=15                 # seconds a public speaker needs to boot after its light comes back on
CAST_REPAIR_WAIT_SEC=30          # seconds to wait for a link after a re-pair
CAST_RECONNECT_SEC_DEFAULT=60    # default `cast_reconnect_sec`: how long a public cast that dropped is held open for its speaker
CAST_PLAY_WAKE_SEC=20            # a play's wake window: seconds a speaker gets to connect by itself before the cast check starts its ladder (scheduled wakes get BT_WAKE_TIMEOUT)
CAST_LIGHT_PENDING_MAX_SEC=90    # a play job's light claim waiting on Home Assistant (light_pending) stands this long at most; older counts as cleared (cast.light_pending_expired)
CAST_LIGHT_OFF_PENDING_MAX_SEC=60 # a session end's light-off in flight (.light_off_pending) counts this long at most (turn_off with retries is ~36 s)
CAST_LIGHT_OFF_WAIT_SEC=40       # how long a play job waits for that light-off to land before turning the light back on
CAST_CHECK_INTERVAL=5            # seconds between the daemon's cast checks (starts a ladder / drop hold for an armed public slot with no link)

# Central cache manager — sourced for both direct-exec and source (tests).
# Defined here, before refresh_config_cache, and NOT inside the dispatch guard.
_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$_SCRIPT_DIR/cache_manager.sh"

# Regenerate the runtime JSON cache from devices.yml so the rest of
# playback-hub.sh can keep using jq. Called at startup and from the
# refresh loop so edits to devices.yml are picked up within
# REFRESH_INTERVAL seconds. Falls back to legacy devices.json if
# YAML is absent.
refresh_config_cache() {
    if [[ -f "$CONFIG_YML" ]]; then
        # Validate + convert via dedicated python script. On any validation
        # failure, the previous good runtime cache is preserved and the
        # error is logged. Caller (alarm loop, etc.) continues with stale
        # but known-valid config.
        local validator="$BASE_DIR/validate_config.py"
        if [[ ! -f "$validator" ]]; then
            echo "[$(date '+%H:%M:%S')] [config] validator missing at $validator; falling back to permissive parse" >&2
            if python3 -c "import yaml, json, sys; json.dump(yaml.safe_load(open('$CONFIG_YML')), sys.stdout)" \
                > "${CONFIG_FILE}.tmp" 2>/dev/null; then
                mv "${CONFIG_FILE}.tmp" "$CONFIG_FILE"
                return 0
            fi
            rm -f "${CONFIG_FILE}.tmp"
            return 1
        fi

        if python3 "$validator" "$CONFIG_YML" \
            > "${CONFIG_FILE}.tmp" 2>"${CONFIG_FILE}.err"; then
            mv "${CONFIG_FILE}.tmp" "$CONFIG_FILE"
            rm -f "${CONFIG_FILE}.err"
            return 0
        fi
        local err
        err=$(cat "${CONFIG_FILE}.err" 2>/dev/null | tr '\n' ' ' | head -c 500)
        rm -f "${CONFIG_FILE}.tmp" "${CONFIG_FILE}.err"
        echo "[$(date '+%H:%M:%S')] [config] $err — keeping previous cache" >&2
        return 1
    fi
    if [[ -f "$CONFIG_JSON_LEGACY" ]]; then
        cp "$CONFIG_JSON_LEGACY" "$CONFIG_FILE"
        return 0
    fi
    return 1
}

log() { echo "[$(date '+%H:%M:%S')] [$1] $2"; }

slot_dir() { echo "$BASE_DIR/slots/$1"; }

# Structured event: logev <tag/color/slot> <evt> [k=v ...]
# Human line to STDERR + JSON to slots/<N>/events.jsonl when tag maps to a slot.
# Human line goes to stderr (not stdout) so logev can be called from inside
# functions whose stdout is captured for a value (e.g. get_cached_path returns
# a path on stdout). In production the daemon runs `> hub.log 2>&1`, so the
# human line still lands in hub.log either way.
# NOTE: values are single tokens only (k=v). Multi-word quoted values are not
# supported because $* word-splitting would break them; the emitter is
# intentionally not over-engineered for that case.
logev() {
    local tag="$1" evt="$2"; shift 2
    echo "[$(date '+%H:%M:%S')] [$tag] evt=$evt $*" >&2
    local slot; slot=$(slot_for_tag "$tag" 2>/dev/null || echo "")
    # Every event, slot or not, also goes to the telemetry spool for the log
    # store (telemetry_ship.py sends it home). Never fails the caller.
    local _lvl=info _comp="$tag"
    case "$evt" in *fail*|*error*|*unpaired*) _lvl=warn ;; esac
    case " $* " in *" result=fail"*|*" result=error"*) _lvl=warn ;; esac
    if [[ -n "$slot" ]]; then _comp="slot-$slot"; fi
    tel_spool "$_lvl" "$evt" "$_comp" "$slot" "$@" || true
    [[ -z "$slot" ]] && return 0
    local dir; dir="$(slot_dir "$slot")"; mkdir -p "$dir"
    local jl="$dir/events.jsonl"
    [[ -f "$jl" && $(file_size_bytes "$jl") -gt $((5*1024*1024)) ]] && mv "$jl" "$jl.1"
    local json; json=$(kv_to_json "$@")
    echo "{\"ts\":\"$(date -Is 2>/dev/null || date)\",\"evt\":\"$evt\",\"slot\":$slot${json:+,$json}}" >> "$jl"
}

# Each ARG is one complete key=val pair (not a space-joined string), so values
# may contain spaces — track titles/albums do. Backslash + double-quote are
# JSON-escaped. Callers MUST quote a spaced value as a single arg:
#   logev tag evt "title=La maja y el ruiseñor"   (NOT title=La maja ...)
# Newlines and tabs are flattened to spaces: a value captured from a command
# substitution can be multi-line (mpv_count did exactly this), and a raw newline
# splits one record across physical lines, breaking the JSONL contract every
# reader depends on. Fragments left behind can even parse as valid JSON scalars.
kv_to_json() { # key=val [key=val ...] -> "\"k\":\"v\",..." (values quoted as strings)
    local out="" tok k v
    for tok in "$@"; do
        [[ "$tok" != *=* ]] && continue
        k="${tok%%=*}"; v="${tok#*=}"
        v="${v//\\/\\\\}"   # escape backslashes first
        v="${v//\"/\\\"}"   # then double-quotes
        v="${v//$'\r'/ }"   # then flatten anything that would end the line
        v="${v//$'\n'/ }"
        v="${v//$'\t'/ }"
        out+="\"$k\":\"$v\","
    done
    echo "${out%,}"
}

slot_for_tag() { # color | numeric slot | device-tag ("slot=N mac=...") -> slot number (empty if no match)
    local t="$1"
    [[ "$t" =~ ^[0-9]+$ ]] && { echo "$t"; return 0; }
    # The daemon passes its device-tag string ("slot=N mac=... name=...") as the
    # logev tag (same value log() uses). Extract the slot so every instrumented
    # logev call lands in slots/<N>/events.jsonl, not just color/numeric tags.
    [[ "$t" =~ slot=([0-9]+) ]] && { echo "${BASH_REMATCH[1]}"; return 0; }
    [[ -f "$CONFIG_FILE" ]] || return 0
    jq -r --arg c "$t" '.devices[] | select(.color==$c) | .slot' "$CONFIG_FILE" 2>/dev/null | head -1
}

# =====================================================================
# Telemetry spool — every hub event reaches the household log store
# =====================================================================
# logev and dispatch_alert append ONE line per event to
# $TELEMETRY_DIR/spool.jsonl, already in the client-log event shape
# ({event, level, ts, data, context}). telemetry_ship.py (run every
# TELEMETRY_SHIP_INTERVAL by telemetry_ship_loop) renames the spool away and
# POSTs it to the backend's /api/v1/client-log as source "playback-hub".
# The append is a single printf of one short line (O_APPEND, under PIPE_BUF),
# so concurrent writers (daemon loops, subshells, web.py) never interleave.
# No forks on the hot path except one jq per slot per process (color/label).
TELEMETRY_DIR="$BASE_DIR/telemetry"
TELEMETRY_SPOOL="$TELEMETRY_DIR/spool.jsonl"
TELEMETRY_VALUE_MAX=500          # chars; a longer value is cut and ends in "..."
TELEMETRY_SHIP_INTERVAL=5        # seconds between telemetry_ship.py --once runs
TELEMETRY_WINDOW_INTERVAL=60     # seconds between playback-hub.window summaries
_TEL_CTX_CACHE=""                # "\x1e<slot>\x1f<context fragment>" per slot (bash 3.2-safe, no assoc arrays)
_TEL_CTX=""
_TEL_TS=""
_TEL_ESC=""

# JSON-escape $1 into _TEL_ESC (no subshell): truncate, escape \ and ",
# flatten every control character to a space.
_tel_esc() {
    local v="$1"
    if (( ${#v} > TELEMETRY_VALUE_MAX )); then v="${v:0:$TELEMETRY_VALUE_MAX}..."; fi
    v="${v//\\/\\\\}"
    v="${v//\"/\\\"}"
    v="${v//[[:cntrl:]]/ }"
    _TEL_ESC="$v"
}

# ISO-8601 local time with its offset (2026-12-01T09:30:00-07:00) into
# _TEL_TS. bash >= 4.2 formats it without a fork; older bash falls back to date.
_tel_ts() {
    local t=""
    printf -v t '%(%Y-%m-%dT%H:%M:%S%z)T' -1 2>/dev/null || t=""
    [[ "$t" == *'%'* || -z "$t" ]] && t=$(date '+%Y-%m-%dT%H:%M:%S%z' 2>/dev/null || echo "")
    if [[ "$t" =~ ^(.*[+-][0-9][0-9])([0-9][0-9])$ ]]; then t="${BASH_REMATCH[1]}:${BASH_REMATCH[2]}"; fi
    _TEL_TS="$t"
}

# Context fragment for a slot (",\"color\":\"red\",\"label\":\"Kitchen\"")
# into _TEL_CTX. Looked up once per slot per process and cached; nothing
# is cached while the runtime config is missing.
_tel_slot_ctx() {
    local slot="$1" rest color="" label="" frag=""
    _TEL_CTX=""
    [[ -z "$slot" ]] && return 0
    case "$_TEL_CTX_CACHE" in
        *$'\x1e'"$slot"$'\x1f'*)
            rest="${_TEL_CTX_CACHE#*$'\x1e'"$slot"$'\x1f'}"
            _TEL_CTX="${rest%%$'\x1e'*}"
            return 0 ;;
    esac
    [[ -f "$CONFIG_FILE" && "$slot" =~ ^[0-9]+$ ]] || return 0
    IFS=$'\t' read -r color label < <(jq -r --argjson s "$slot" \
        '[.devices[]? | select(.slot == $s)][0] // empty | [(.color // ""), (.label // .name // "")] | @tsv' \
        "$CONFIG_FILE" 2>/dev/null) || true
    if [[ -n "$color" ]]; then _tel_esc "$color"; frag+=",\"color\":\"$_TEL_ESC\""; fi
    if [[ -n "$label" ]]; then _tel_esc "$label"; frag+=",\"label\":\"$_TEL_ESC\""; fi
    _TEL_CTX_CACHE+=$'\x1e'"$slot"$'\x1f'"$frag"
    _TEL_CTX="$frag"
}

# tel_spool <level> <evt> <component> <slot|""> [k=v ...]
# Appends one client-log event line to the spool. Never fails, never blocks:
# an unwritable telemetry dir just loses the line.
tel_spool() {
    {
        local level="${1:-info}" evt="${2:-unknown}" comp="${3:-}" slot="${4:-}"
        shift 4 2>/dev/null || shift $#
        local data="" ctx tok k
        for tok; do
            [[ "$tok" != *=* ]] && continue
            k="${tok%%=*}"
            _tel_esc "$k"; k="$_TEL_ESC"
            _tel_esc "${tok#*=}"
            data+="\"$k\":\"$_TEL_ESC\","
        done
        _tel_esc "$evt"; evt="$_TEL_ESC"
        _tel_esc "$comp"; comp="$_TEL_ESC"
        ctx="\"app\":\"playback-hub\""
        [[ -n "$comp" ]] && ctx+=",\"component\":\"$comp\""
        if [[ -n "$slot" ]]; then
            data+="\"slot\":\"$slot\","
            _tel_slot_ctx "$slot"
            ctx+=",\"slot\":\"$slot\"$_TEL_CTX"
        fi
        _tel_ts
        [[ -d "$TELEMETRY_DIR" ]] || mkdir -p "$TELEMETRY_DIR"
        printf '%s\n' "{\"event\":\"playback-hub.$evt\",\"level\":\"$level\",\"ts\":\"$_TEL_TS\",\"data\":{${data%,}},\"context\":{$ctx}}" \
            >> "$TELEMETRY_SPOOL"
    } 2>/dev/null || true
    return 0
}

# =====================================================================
# Alerts — log + optional HA notify dispatch
# =====================================================================

# dispatch_alert <severity> <event> <message>
# Always logs via `logger -t playback-hub-alert`. If alerts.on_<event> in
# the config is "notify", also calls the configured HA notify service
# (via DaylightStation's /ha/call) so the user gets a phone push.
dispatch_alert() {
    local severity="$1" event="$2" message="$3"
    logger -t playback-hub-alert "[$severity] $event: $message" 2>/dev/null || true
    log "alert" "[$severity] $event: $message"
    local _alvl=info
    case "$severity" in critical|error) _alvl=error ;; warning|warn) _alvl=warn ;; esac
    tel_spool "$_alvl" "alert.$event" alert "" severity="$severity" "message=$message" || true

    local route
    route=$(jq -r --arg e "$event" '.alerts["on_" + $e] // "log"' "$CONFIG_FILE" 2>/dev/null)
    [[ "$route" != "notify" ]] && return 0

    local service
    service=$(jq -r '.alerts.channels.ha_notify.service // empty' "$CONFIG_FILE" 2>/dev/null)
    if [[ -z "$service" ]]; then
        log "alert" "notify route requested but alerts.channels.ha_notify.service unset"
        return 0
    fi

    # Strip "notify." prefix if present — haGateway.callService expects
    # the bare service name as the second arg, not "notify.kc_phone".
    local svc_name="${service#notify.}"
    local base_url ha_path
    base_url=$(jq -r '.daylight_station.base_url // empty' "$CONFIG_FILE" 2>/dev/null)
    ha_path=$(jq -r '.daylight_station.ha_call_path // "/api/v1/home-automation/ha/call"' "$CONFIG_FILE" 2>/dev/null)
    [[ -z "$base_url" ]] && return 0

    local payload
    payload=$(jq -n --arg msg "[$severity] $event: $message" \
        '{domain:"notify", service:"'"$svc_name"'", data:{message:$msg}}')
    curl -sf --connect-timeout 5 --max-time 10 \
        -X POST -H "Content-Type: application/json" \
        -d "$payload" "${base_url}${ha_path}" >/dev/null 2>&1 || \
        log "alert" "HA notify failed (would have sent: $message)"
}

# =====================================================================
# HA gateway + scheduled-fire support
# =====================================================================

# Call DaylightStation's /ha/call endpoint to invoke a Home Assistant
# service. Retries with 2/4/8s exponential backoff on failure. Returns 0
# on success, non-zero on total failure.
#
# Usage: ha_call_service <domain> <service> <entity_id>
ha_call_service() {
    local domain="$1" service="$2" entity_id="$3" attempts="${4:-3}"
    local base_url ha_path timeout
    base_url=$(jq -r '.daylight_station.base_url // empty' "$CONFIG_FILE" 2>/dev/null)
    ha_path=$(jq -r '.daylight_station.ha_call_path // "/api/v1/home-automation/ha/call"' "$CONFIG_FILE" 2>/dev/null)
    timeout=$(jq -r '.daylight_station.request_timeout_sec // 10' "$CONFIG_FILE" 2>/dev/null)
    [[ -z "$base_url" ]] && { log "ha_call" "no daylight_station.base_url configured"; return 1; }

    local payload="{\"domain\":\"$domain\",\"service\":\"$service\",\"data\":{\"entity_id\":\"$entity_id\"}}"
    local attempt sleeps=(2 4 8)
    [[ "$attempts" =~ ^[1-3]$ ]] || attempts=3
    for ((attempt=0; attempt<attempts; attempt++)); do
        if curl -sf --connect-timeout 5 --max-time "$timeout" \
            -X POST -H "Content-Type: application/json" \
            -d "$payload" "${base_url}${ha_path}" >/dev/null 2>&1; then
            return 0
        fi
        if (( attempt < attempts - 1 )); then
            log "ha_call" "$domain.$service $entity_id failed (attempt $((attempt+1))), retrying in ${sleeps[$attempt]}s"
            sleep "${sleeps[$attempt]}"
        fi
    done
    log "ha_call" "$domain.$service $entity_id FAILED after $attempts attempt(s)"
    return 1
}

# State of one HA entity through DaylightStation ("on", "off", …), or empty when it
# cannot be read. Empty is never taken to mean "off": the caller then does not claim
# the light, so the end of the cast leaves it alone.
#
# Usage: ha_get_state <entity_id>
ha_get_state() {
    local entity_id="$1" base_url state_path timeout body
    base_url=$(jq -r '.daylight_station.base_url // empty' "$CONFIG_FILE" 2>/dev/null)
    state_path=$(jq -r '.daylight_station.ha_state_path // "/api/v1/home-automation/ha/state"' "$CONFIG_FILE" 2>/dev/null)
    timeout=$(jq -r '.daylight_station.request_timeout_sec // 10' "$CONFIG_FILE" 2>/dev/null)
    [[ -z "$base_url" ]] && { echo ""; return 1; }
    body=$(curl -sf --connect-timeout 5 --max-time "$timeout" "${base_url}${state_path}/${entity_id}") || { echo ""; return 1; }
    jq -r '.state // empty' <<< "$body" 2>/dev/null || { echo ""; return 1; }
}

# Today's day name (mon|tue|wed|thu|fri|sat|sun, lowercase).
today_day_name() {
    date +%a | tr '[:upper:]' '[:lower:]' | cut -c1-3
}

# Check if today matches a scheduled entry's `days` value. Accepts:
#   - "all" / "weekdays" / "weekends"
#   - JSON array like ["mon","wed","fri"]
day_matches() {
    local days_json="$1"
    local today
    today=$(today_day_name)
    # String form
    local s
    s=$(jq -r 'if type == "string" then . else empty end' <<< "$days_json" 2>/dev/null)
    case "$s" in
        all) return 0 ;;
        weekdays)
            [[ "$today" == "mon" || "$today" == "tue" || "$today" == "wed" \
            || "$today" == "thu" || "$today" == "fri" ]] && return 0 || return 1
            ;;
        weekends)
            [[ "$today" == "sat" || "$today" == "sun" ]] && return 0 || return 1
            ;;
    esac
    # Array form
    jq -e --arg t "$today" 'if type == "array" then any(. == $t) else false end' \
        <<< "$days_json" >/dev/null 2>&1
}

# Current time in seconds since midnight (hh:mm:ss → seconds).
seconds_since_midnight() {
    local h m s
    IFS=: read -r h m s <<< "$(date +%H:%M:%S)"
    echo $((10#$h * 3600 + 10#$m * 60 + 10#$s))
}

# Parse an "HH:MM" string into seconds since midnight. Echoes -1 on bad input.
hhmm_to_seconds() {
    local hhmm="$1"
    if [[ ! "$hhmm" =~ ^([0-9]{1,2}):([0-9]{2})$ ]]; then
        echo -1
        return
    fi
    echo $((10#${BASH_REMATCH[1]} * 3600 + 10#${BASH_REMATCH[2]} * 60))
}

# Check if "now" is within [target_hhmm, target_hhmm + DUPE_FIRE_WINDOW].
time_in_fire_window() {
    local target_hhmm="$1"
    local target_sec now_sec
    target_sec=$(hhmm_to_seconds "$target_hhmm")
    (( target_sec < 0 )) && return 1
    now_sec=$(seconds_since_midnight)
    (( now_sec >= target_sec && now_sec < target_sec + DUPE_FIRE_WINDOW ))
}

# Atomic write helper for state files. Writes content to .tmp then renames.
atomic_write_json() {
    local path="$1" content="$2"
    local tmp="${path}.tmp.$$"
    echo "$content" > "$tmp" && mv "$tmp" "$path"
}

# Read the persisted scheduled-state JSON. Echoes "{}" on missing/corrupt.
read_scheduled_state() {
    if [[ -f "$SCHEDULED_STATE_FILE" ]]; then
        cat "$SCHEDULED_STATE_FILE" 2>/dev/null || echo "{}"
    else
        echo "{}"
    fi
}

# Set state[id].last_fired_date = today (and optionally state[id].auto_stop_at).
mark_scheduled_fired() {
    local id="$1" auto_stop_epoch="$2"
    local state today
    state=$(read_scheduled_state)
    today=$(date +%Y-%m-%d)
    if [[ -n "$auto_stop_epoch" ]]; then
        state=$(jq --arg id "$id" --arg today "$today" --argjson stop "$auto_stop_epoch" \
            '.[$id] = { last_fired_date: $today, auto_stop_at: $stop }' <<< "$state")
    else
        state=$(jq --arg id "$id" --arg today "$today" \
            '.[$id] = { last_fired_date: $today }' <<< "$state")
    fi
    atomic_write_json "$SCHEDULED_STATE_FILE" "$state"
}

# Has this entry id already fired today?
scheduled_fired_today() {
    local id="$1"
    local today expected
    today=$(date +%Y-%m-%d)
    expected=$(jq -r --arg id "$id" '.[$id].last_fired_date // ""' \
        <<< "$(read_scheduled_state)" 2>/dev/null)
    [[ "$expected" == "$today" ]]
}

# Every slot number the config declares, ascending. The selfcheck loops used a
# literal `1 2 3 4 5`, so a sixth device would have played normally while being
# invisible to the override reaper — its expired overrides never cleared and a
# failed wake never alerted. Slot count is config-driven everywhere else; this
# makes the housekeeping match.
configured_slots() {
    jq -r '.devices[].slot | select(. != null)' "$CONFIG_FILE" 2>/dev/null | sort -n
}

# Write the armed.json sentinel for a slot. start_playback reads this
# instead of the device's static `queue` when armed.
#
# An override is TEMPORARY BUT TIME-BOUNDED. It carries an explicit
# expires_at, and that clock is the only thing that ends it. A flapping
# headset is not evidence the override failed — a link that drops for 30s
# takes mpv down with it, and reading that as "the override is stuck" is
# what used to revert a slot to its scheduled queue mid-song.
# `played` records whether the override ever actually reached mpv, which is
# what separates a live override riding out a flap from a wake that never
# landed at all.
#
# `lit_by_play` (6th arg, true|false, default false) records that this play
# switched the speaker's light on, so the end of the session turns it off again.
# `wake_sec` (7th arg, default CAST_PLAY_WAKE_SEC) is how long the speaker gets
# to connect by itself (`wake_until`) before the daemon's cast check starts a
# reconnect ladder: a scheduled wake passes BT_WAKE_TIMEOUT.
# `shuffle` (8th, true|false|empty) and `start` (9th, a content id or empty)
# are a cast's own: when set they ride on the queue URL (armed_queue_url) and a
# present `shuffle` turns the hub's own shuffle off (effective_shuffle). Empty
# leaves the field out of .armed.json.
arm_slot() {
    local slot="$1" queue="$2" volume="$3" duration_min="$4" source="$5"
    local lit_by_play="${6:-false}" wake_sec="${7:-$CAST_PLAY_WAKE_SEC}"
    local shuffle="${8:-}" start="${9:-}" volume_explicit="${10:-false}"
    [[ "$wake_sec" =~ ^[0-9]+$ ]] || wake_sec=$CAST_PLAY_WAKE_SEC
    [[ "$volume_explicit" == "true" ]] || volume_explicit=false
    [[ "$lit_by_play" == "true" ]] || lit_by_play=false
    case "$shuffle" in true|false) ;; *) shuffle="" ;; esac
    local dir armed_path payload ttl_sec
    dir=$(slot_dir "$slot")
    mkdir -p "$dir"
    armed_path="$dir/.armed.json"
    # An explicit --duration wins; otherwise the override lives OVERRIDE_TTL_MIN.
    if [[ "$duration_min" =~ ^[0-9]+$ ]] && (( duration_min > 0 )); then
        ttl_sec=$(( duration_min * 60 ))
    else
        ttl_sec=$(( OVERRIDE_TTL_MIN * 60 ))
    fi
    # Any override (api play, scheduled fire) wants the speaker back: a
    # hand-back no longer stands, or the link keeper would never page it.
    rm -f "$dir/.released"
    payload=$(jq -n \
        --arg queue "$queue" \
        --arg vol "$volume" \
        --arg dur "$duration_min" \
        --arg src "$source" \
        --arg t "$(date +%s)" \
        --arg ttl "$ttl_sec" \
        --argjson lit "$lit_by_play" \
        --arg cid "$(date +%s)-$$-$RANDOM" \
        --argjson wake "$(( $(cast_now) + wake_sec ))" \
        --arg shuffle "$shuffle" \
        --arg start "$start" \
        --argjson vx "$volume_explicit" \
        '{queue:$queue, volume:($vol|tonumber? // null), volume_explicit: $vx,
          duration_min:($dur|tonumber? // null), source:$src,
          armed_at: ($t|tonumber),
          expires_at: (($t|tonumber) + ($ttl|tonumber)),
          played: false, lit_by_play: $lit, cast_id: $cid, wake_until: $wake}
         + (if $shuffle == "" then {} else {shuffle: ($shuffle == "true")} end)
         + (if $start == "" then {} else {start: $start} end)')
    # cast_id names this arm: a ladder or drop hold for an earlier cast sees it
    # change and stops (a new play supersedes it).
    armed_locked "$slot" _arm_write_unlocked "$armed_path" "$payload" "$(date +%s)"
}

# Under the armed lock: write a new arm. A light claim held by the cast it
# replaces (one still live: not past expires_at) carries over, with its
# pending marker: the light is on, or coming on, because of that cast. Read
# from the file being replaced, inside the same lock, so a claim written a
# moment before the arm is never lost.
_arm_write_unlocked() { # path payload now
    local path="$1" payload="$2" now="$3" carried
    if [[ -f "$path" ]]; then
        carried=$(jq -c --argjson n "$now" '
            if ((.expires_at == null) or (.expires_at >= $n)) and (.lit_by_play == true)
            then {lit_by_play: true}
                 + (if .light_pending_at then {light_pending: true, light_pending_at: .light_pending_at} else {} end)
            else {} end' "$path" 2>/dev/null) || carried=""
        if [[ -n "$carried" && "$carried" != "{}" ]]; then
            payload=$(jq -c --argjson c "$carried" '. + $c' <<< "$payload") || return 1
        fi
    fi
    atomic_write_json "$path" "$payload"
}

# Every read-modify-write of .armed.json, and every disarm, runs under one
# per-slot lock (slots/<N>/.armed.lock), so a stop can never be undone by an
# update that read the file before the stop removed it. flock(1) is util-linux
# (present on the hub); where it is missing (macOS tests) the call runs unlocked.
# Never nest: the lock is not re-entrant.
#   args: slot cmd [args...]
armed_locked() {
    local slot="$1"; shift
    local dir; dir=$(slot_dir "$slot"); mkdir -p "$dir"
    ( { command -v flock >/dev/null 2>&1 && flock 7; } || true
      "$@" ) 7>"$dir/.armed.lock"
}

# Under the armed lock: apply a jq filter to .armed.json, only if it still
# exists. Returns 1 when the slot is not armed.
_armed_update_unlocked() {
    local path="$1" filter="$2"; shift 2
    local payload
    [[ -f "$path" ]] || return 1
    payload=$(jq "$@" "$filter" "$path" 2>/dev/null) || return 1
    [[ -n "$payload" && -f "$path" ]] || return 1
    atomic_write_json "$path" "$payload"
}

# Mark an override as having actually reached mpv at least once. After this,
# only expiry (or an explicit stop/new command) may clear it — never the mere
# absence of a live mpv, which is the normal state during a BT flap.
mark_armed_played() {
    local slot="$1" path
    path=$(slot_dir "$slot")/.armed.json
    [[ -f "$path" ]] || return 0
    [[ "$(jq -r '.played // false' "$path" 2>/dev/null)" == "true" ]] && return 0
    armed_locked "$slot" _armed_update_unlocked "$path" '.played = true' || true
    return 0
}

# True when an override exists and its expires_at has passed.
armed_expired() {
    local slot="$1" exp now
    exp=$(armed_field "$slot" "expires_at")
    [[ -z "$exp" ]] && return 1          # legacy file with no TTL — never expire on age alone
    now=$(date +%s)
    (( now > exp ))
}

disarm_slot() {
    armed_locked "$1" rm -f "$(slot_dir "$1")/.armed.json"
}

# Under the armed lock: print lit_by_play and remove .armed.json, in one step.
_armed_take_unlocked() {
    local path="$1"
    [[ -f "$path" ]] || { echo ""; return 0; }
    jq -r '.lit_by_play // empty' "$path" 2>/dev/null || true
    rm -f "$path"
}

# Read a single field from the armed.json (or empty if not armed).
armed_field() {
    local slot="$1" field="$2"
    local path
    path=$(slot_dir "$slot")/.armed.json
    [[ -f "$path" ]] || { echo ""; return; }
    jq -r --arg f "$field" '.[$f] // empty' "$path" 2>/dev/null
}

# The volume an armed play asked for, clamped to [min, max]; empty when the
# slot is not armed or the play named no volume (the caller keeps its default).
armed_start_volume() {
    local slot="$1" vmin="$2" vmax="$3" v
    v=$(armed_field "$slot" "volume")
    [[ "$v" =~ ^[0-9]+$ ]] || { echo ""; return; }
    (( v < vmin )) && v=$vmin
    (( v > vmax )) && v=$vmax
    echo "$v"
}

# Poll BlueZ until the device is Connected, or timeout. Returns 0 on
# connect, non-zero on timeout.
wait_for_bt_connect() {
    local mac="$1" timeout_sec="${2:-$BT_WAKE_TIMEOUT}"
    local deadline=$(( $(date +%s) + timeout_sec ))
    local path conn
    while (( $(date +%s) < deadline )); do
        if path=$(device_path_for_mac "$mac" 2>/dev/null); then
            conn=$(busctl --system get-property org.bluez "$path" \
                org.bluez.Device1 Connected 2>/dev/null)
            [[ "$conn" == "b true" ]] && return 0
        fi
        sleep 0.5
    done
    return 1
}

# fire_scheduled — orchestrate a one-shot wake fire for a `scheduled:` entry.
# Steps:
#   1) Resolve target device → look up class + ha_entity_id + mac
#   2) For public devices: the play's light rule (switch on a light that is
#      not on; claim it only if it read off), then arm with a wake window of
#      BT_WAKE_TIMEOUT. The gdbus connect handler plays when the link comes up;
#      past the window the daemon's cast check runs the reconnect ladder.
#   3) For private devices: arm; the watchdog/connect path plays
#   4) Record mark_scheduled_fired with auto-stop epoch (if duration_min set)
fire_scheduled() {
    local entry_json="$1"
    local id target queue volume duration_min
    id=$(jq -r '.id // "anon"' <<< "$entry_json")
    target=$(jq -r '.target // empty' <<< "$entry_json")
    queue=$(jq -r '.queue // empty' <<< "$entry_json")
    volume=$(jq -r '.volume // empty' <<< "$entry_json")
    duration_min=$(jq -r '.duration_min // empty' <<< "$entry_json")

    if [[ -z "$target" || -z "$queue" ]]; then
        log "scheduled" "entry $id missing target or queue, skipping"
        return 1
    fi

    # Look up the target device
    local device_json mac slot cls ha_entity_id name
    device_json=$(jq -c --arg c "$target" \
        '.devices[] | select(.color == $c)' "$CONFIG_FILE" 2>/dev/null)
    if [[ -z "$device_json" ]]; then
        log "scheduled" "entry $id: unknown target color $target"
        return 1
    fi
    slot=$(jq -r '.slot' <<< "$device_json")
    mac=$(jq -r '.mac' <<< "$device_json")
    name=$(jq -r '.name // "device"' <<< "$device_json")
    cls=$(jq -r '.class // "private"' <<< "$device_json")
    ha_entity_id=$(jq -r '.ha_entity_id // empty' <<< "$device_json")

    local tag
    tag=$(device_tag "$slot" "$mac" "$name")
    log "scheduled" "firing entry=$id target=$target slot=$slot class=$cls"

    local auto_stop_epoch=""
    if [[ -n "$duration_min" && "$duration_min" != "null" ]]; then
        auto_stop_epoch=$(( $(date +%s) + duration_min * 60 ))
    fi

    if [[ "$cls" == "public" ]]; then
        if [[ -z "$ha_entity_id" ]]; then
            log "scheduled" "entry $id: public target missing ha_entity_id"
            return 1
        fi
        # Same light rule as a play: switch the light (the speaker's power) on
        # when it is not on, and claim it (lit_by_play) only when it read off,
        # so the end of the wake switches off only a light the wake switched on.
        # An earlier cast's claim that is still armed is kept.
        local light_before lit=false
        light_before=$(ha_get_state "$ha_entity_id" 2>/dev/null) || light_before=""
        if [[ "$light_before" != "on" ]]; then
            if ! ha_call_service switch turn_on "$ha_entity_id"; then
                log "scheduled" "entry $id: HA turn_on $ha_entity_id failed"
                mark_scheduled_fired "$id" "$auto_stop_epoch"
                dispatch_alert critical ha_call_fail \
                    "scheduled $id: HA turn_on $ha_entity_id failed"
                return 1
            fi
            [[ "$light_before" == "off" ]] && lit=true
        fi
        [[ "$(armed_field "$slot" lit_by_play)" == "true" ]] && lit=true
        logev "$tag" cast.light before="${light_before:-unknown}" lit_by_play="$lit" source=scheduled
        # The speaker gets BT_WAKE_TIMEOUT to connect by itself (wake_until);
        # after that the daemon's cast check runs the reconnect ladder, which
        # alerts and ends the wake if it still does not connect. The gdbus
        # connect handler starts playback whenever the link comes up.
        arm_slot "$slot" "$queue" "$volume" "$duration_min" "scheduled:$id" "$lit" "$BT_WAKE_TIMEOUT"
        log "scheduled" "entry $id: armed, light on; waiting up to ${BT_WAKE_TIMEOUT}s for the speaker before the reconnect ladder"
    else
        # Private — if not connected, just stay armed; whenever the
        # headset comes online it'll play.
        arm_slot "$slot" "$queue" "$volume" "$duration_min" "scheduled:$id"
        log "scheduled" "entry $id: private target, armed for next BT connect"
    fi

    mark_scheduled_fired "$id" "$auto_stop_epoch"
    return 0
}

# selfcheck_loop — runs every SELFCHECK_INTERVAL. Looks for:
#   - Scheduled entries that should have fired today but didn't (missed
#     fire due to a script crash or scheduling gap)
#   - .override.json files older than 1 hour (override stuck — kid's
#     music presumably never resumed)
#   - .armed.json files older than 5 min where mpv is not running and
#     BT is not connected (stuck armed state from a failed wake)
selfcheck_loop() {
    while true; do
        sleep "$SELFCHECK_INTERVAL"

        # 1) Missed scheduled fires
        local sched_count idx
        sched_count=$(jq '.scheduled | length // 0' "$CONFIG_FILE" 2>/dev/null) || sched_count=0
        local now_sec
        now_sec=$(seconds_since_midnight)
        for ((idx=0; idx<sched_count; idx++)); do
            local entry id time_str days_json target_sec
            entry=$(jq -c ".scheduled[$idx]" "$CONFIG_FILE") || continue
            id=$(jq -r '.id // empty' <<< "$entry")
            time_str=$(jq -r '.time // empty' <<< "$entry")
            days_json=$(jq -c '.days // "all"' <<< "$entry")
            [[ -z "$id" || -z "$time_str" ]] && continue
            day_matches "$days_json" || continue
            target_sec=$(hhmm_to_seconds "$time_str")
            # Was the fire window 5+ min ago AND we haven't fired today?
            if (( target_sec > 0 && now_sec > target_sec + DUPE_FIRE_WINDOW + 300 )) \
                && ! scheduled_fired_today "$id"; then
                dispatch_alert critical scheduled_fail \
                    "missed scheduled $id ($time_str) — never fired today"
                # Mark as fired to suppress repeat alerts
                mark_scheduled_fired "$id" ""
            fi
        done

        # 2) Override orphans (>1 hour old)
        local now_epoch slot age path
        now_epoch=$(date +%s)
        for slot in $(configured_slots); do
            path=$(slot_dir "$slot")/.override.json
            [[ -f "$path" ]] || continue
            age=$((now_epoch - $(stat -c %Y "$path" 2>/dev/null || echo "$now_epoch")))
            if (( age > 3600 )); then
                dispatch_alert warning override_orphan \
                    "slot $slot .override.json is $((age/60)) min old — restore may have failed"
            fi
        done

        # 3) Expired overrides, and arms that never landed.
        self_check_overrides_once "$now_epoch"

        # 4) A speaker a cast re-pair left without a bond: alert once.
        cast_unbonded_check || true
    done
}

# One pass of selfcheck_loop step 3: expired overrides, and arms that never
# landed. Split out of the loop so a test can drive it.
#   args: now_epoch
#
# An override ends when its clock runs out — NOT because mpv happens to
# be down when this loop looks. A flapping headset takes mpv with it
# every few seconds; the old rule ("armed >5 min && no mpv → disarm")
# read that as a stuck flag and reverted the slot to its scheduled
# queue, so a 30-second flap silently cancelled an explicit request.
# Once an override has actually played, only expiry clears it.
#
# A public slot's expiry also ends the cast: mpv loops its playlist forever,
# so without this a shared speaker (and the light that powers it) played on
# until Bluetooth dropped. end_session stops mpv, disarms, and turns the light
# off when the cast switched it on. Private slots only disarm, as before.
self_check_overrides_once() {
    local now_epoch="${1:-$(date +%s)}"
    local slot path age
    for slot in $(configured_slots); do
        path=$(slot_dir "$slot")/.armed.json
        [[ -f "$path" ]] || continue
        age=$((now_epoch - $(stat -c %Y "$path" 2>/dev/null || echo "$now_epoch")))

        if armed_expired "$slot"; then
            logev "$slot" override.expired age_min="$((age/60))"
            local dev_json
            dev_json=$(jq -c --arg s "$slot" \
                '[.devices[] | select((.slot|tostring) == $s)][0] // empty' "$CONFIG_FILE" 2>/dev/null)
            if [[ -n "$dev_json" && "$(device_class "$dev_json")" == "public" ]]; then
                local etag
                etag=$(device_tag "$slot" "$(jq -r '.mac // empty' <<< "$dev_json")" \
                    "$(jq -r '.name // "device"' <<< "$dev_json")")
                logev "$etag" cast.expired age_min="$((age/60))"
                end_session "$slot" "$etag"
            else
                disarm_slot "$slot"
            fi
            continue
        fi

        # Not expired. The only other reason to clear is an arm that never
        # reached mpv at all — a failed wake, not a live override.
        [[ "$(armed_field "$slot" "played")" == "true" ]] && continue
        (( age <= 300 )) && continue  # younger than 5 min, give it time

        # Never played. If the headset is connected, playback is still
        # plausibly coming — leave it alone and let the watchdog work.
        local mac
        mac=$(jq -r --argjson s "$slot" '.devices[] | select(.slot == $s) | .mac // empty' \
                "$CONFIG_FILE" 2>/dev/null)
        if [[ -n "$mac" ]] && bt_connected "$mac"; then
            continue
        fi
        # A cast reconnect ladder owns this arm: it alerts and ends it itself.
        cast_running "$slot" && continue

        dispatch_alert warning scheduled_fail \
            "slot $slot armed for $((age/60)) min, never played, headset not connected — clearing failed wake"
        disarm_slot "$slot"
    done
}

# Clear the per-slot reconnect-outage state and, if an outage was actually in
# progress (misses > 0), emit a single bt.reconnect_recovered carrying how long
# the headset was unreachable. Pairs with the throttled bt.reconnect_fail so the
# ledger tells a clean outage→recovery story instead of thousands of per-tick
# fails. Idempotent: a no-op clear (no prior misses) emits nothing. The
# outage-start epoch is stamped on the 1→ transition in the miss path below.
#   args: tag dir
note_reconnect_recovered() {
    local tag="$1" dir="$2"
    local mf="$dir/.connect-misses" sf="$dir/.connect-outage-start"
    local m=0; [[ -f "$mf" ]] && m=$(cat "$mf" 2>/dev/null || echo 0)
    [[ "$m" =~ ^[0-9]+$ ]] || m=0
    if (( m > 0 )); then
        local st now; st=$(cat "$sf" 2>/dev/null || echo 0); now=$(date +%s)
        [[ "$st" =~ ^[0-9]+$ ]] || st=$now
        logev "$tag" bt.reconnect_recovered misses="$m" outage_sec=$(( now - st ))
    fi
    rm -f "$mf" "$sf" "$dir/.connect-alerted" 2>/dev/null || true
}

# Proactive reconnect lives in slot_link.py (`keep`, started by monitor()):
# per-slot backoff, bonded-adapter Connect, PSCAN heal, bounded adapter
# resets, one alert per outage, a structured event for every attempt.

# scheduled_loop — background tick (every SCHEDULE_TICK_INTERVAL) that
# fires matching `scheduled:` entries and handles auto-stop. Restart-safe:
# re-reads .scheduled-state.json each tick so we never double-fire today.
scheduled_loop() {
    while true; do
        sleep "$SCHEDULE_TICK_INTERVAL"
        local count idx
        count=$(jq '.scheduled | length // 0' "$CONFIG_FILE" 2>/dev/null) || count=0
        for ((idx=0; idx<count; idx++)); do
            local entry id time_str days_json
            entry=$(jq -c ".scheduled[$idx]" "$CONFIG_FILE" 2>/dev/null) || continue
            id=$(jq -r '.id // empty' <<< "$entry")
            time_str=$(jq -r '.time // empty' <<< "$entry")
            days_json=$(jq -c '.days // "all"' <<< "$entry")
            [[ -z "$id" || -z "$time_str" ]] && continue

            if scheduled_fired_today "$id"; then
                continue
            fi
            if ! day_matches "$days_json"; then
                continue
            fi
            if time_in_fire_window "$time_str"; then
                fire_scheduled "$entry" || true
            fi
        done

        # Auto-stop handling: any entry whose auto_stop_at has passed and
        # whose target is still playing → stop_playback + disarm.
        local now_epoch
        now_epoch=$(date +%s)
        local state
        state=$(read_scheduled_state)
        local stop_ids
        stop_ids=$(jq -r --argjson now "$now_epoch" \
            'to_entries[] | select(.value.auto_stop_at and .value.auto_stop_at <= $now) | .key' \
            <<< "$state" 2>/dev/null)
        local sid
        while IFS= read -r sid; do
            [[ -z "$sid" ]] && continue
            local entry_json target_color slot mac name
            entry_json=$(jq -c --arg id "$sid" '.scheduled[]? | select(.id == $id)' "$CONFIG_FILE")
            [[ -z "$entry_json" ]] && continue
            target_color=$(jq -r '.target' <<< "$entry_json")
            local device_json
            device_json=$(jq -c --arg c "$target_color" '.devices[] | select(.color == $c)' "$CONFIG_FILE")
            slot=$(jq -r '.slot' <<< "$device_json")
            mac=$(jq -r '.mac' <<< "$device_json")
            name=$(jq -r '.name // "device"' <<< "$device_json")
            log "scheduled" "auto-stop firing for entry $sid (target=$target_color)"
            end_session "$slot" "$(device_tag "$slot" "$mac" "$name")" || true
            # Clear auto_stop_at so we don't repeat
            state=$(read_scheduled_state)
            state=$(jq --arg id "$sid" 'del(.[$id].auto_stop_at)' <<< "$state")
            atomic_write_json "$SCHEDULED_STATE_FILE" "$state"
        done <<< "$stop_ids"
    done
}

mac_to_dbus_path() { echo "$1" | tr ':' '_'; }

# Read the queue_base prefix from the top-level config object. Empty string
# if absent. Queues already containing a scheme (http/https) are passed
# through unchanged by resolve_queue_url().
queue_base() {
    local base
    base=$(jq -r '.queue_base // ""' "$CONFIG_FILE" 2>/dev/null)
    # Parity with web.py:87 — fall back to DEFAULT_QUEUE_BASE when the config
    # has no queue_base key, so bare ratingKeys resolve to real API URLs.
    [[ -n "$base" ]] && echo "$base" || echo "$DEFAULT_QUEUE_BASE"
}

# Read the device class from a device JSON blob. Defaults to "private" so
# existing devices without an explicit class behave exactly as before.
device_class() {
    local device_json="$1"
    jq -r '.class // "private"' <<< "$device_json" 2>/dev/null
}

# Check if a slot has been armed by an external trigger (scheduled fire
# or POST /play). The armed file is created by P5/P6 code and consumed
# by start_playback. The mere presence of slots/N/.armed.json allows
# public devices to bypass the no-auto-play gate.
is_armed_for_play() {
    local slot="$1"
    [[ -f "$(slot_dir "$slot")/.armed.json" ]]
}

# Read volume settings for a slot from CONFIG_FILE. Echoes three values
# space-separated: "default min max". Missing fields fall back to safe
# defaults (default=60, min=0, max=100). Used by start_playback to set
# mpv --volume / --volume-max, and to tell avrcp_dispatch the clamps.
slot_volume() {
    local slot="$1"
    jq -r --argjson slot "$slot" \
        '.devices[] | select(.slot == $slot) | .volume // {} | "\(.default // 60) \(.min // 0) \(.max // 100)"' \
        "$CONFIG_FILE" 2>/dev/null
}

# The volume ceiling for a slot's current play. A play that asked for its
# volume (a phone dial, a cast sent with --volume) is explicit intent to listen,
# so it may go up to volume.explicit_max; everything else (scheduled and
# ambient plays, casts that named no volume, speaker buttons) stops at
# volume.max. Without explicit_max, both are volume.max. Echoes the ceiling;
# `$2` is the slot's volume.max as already read.
slot_ceiling() {
    local slot="$1" vmax="$2" explicit
    if [[ "$(armed_field "$slot" volume_explicit)" == "true" ]]; then
        explicit=$(jq -r --argjson slot "$slot" \
            '.devices[] | select(.slot == $slot) | .volume.explicit_max // empty' \
            "$CONFIG_FILE" 2>/dev/null)
        if [[ "$explicit" =~ ^[0-9]+$ ]]; then echo "$explicit"; return; fi
    fi
    echo "$vmax"
}

# Expand a queue value into a fully-qualified URL. Values starting with
# http/https are returned as-is (legacy / overrides). Bare IDs (or any
# value that's relative) are concatenated onto queue_base.
resolve_queue_url() {
    local value="$1"
    [[ -z "$value" ]] && return 0
    if [[ "$value" =~ ^https?:// ]]; then
        echo "$value"
    else
        local base
        base=$(queue_base)
        echo "${base}${value}"
    fi
}

# Set one query parameter on a URL, joining with ? or & as it needs. An
# existing value for the key is replaced, never duplicated.
url_add_param() { # url key value(already encoded)
    local u="$1" k="$2" v="$3" base q out="" p
    if [[ "$u" == *\?* ]]; then base="${u%%\?*}"; q="${u#*\?}"; else base="$u"; q=""; fi
    local IFS='&'
    for p in $q; do
        [[ -z "$p" || "$p" == "$k" || "$p" == "$k="* ]] && continue
        out+="${out:+&}$p"
    done
    echo "$base?${out:+$out&}$k=$v"
}

# The queue URL for an armed slot: its armed queue resolved, plus the cast's
# own `shuffle=true` and `start=<id>` when the play carried them. The backend
# does the shuffle (one shuffle in the system) and puts `start` first. Empty
# when the slot is not armed or has no queue.
armed_queue_url() { # slot
    local path q sh st url
    path="$(slot_dir "$1")/.armed.json"
    [[ -f "$path" ]] || return 0
    IFS=$'\x1f' read -r q sh st < <(jq -r '[(.queue // "" | tostring),
            (if has("shuffle") then (.shuffle | tostring) else "" end),
            (.start // "" | tostring)] | join("\u001f")' "$path" 2>/dev/null)
    [[ -n "$q" ]] || return 0
    url=$(resolve_queue_url "$q")
    [[ "$sh" == "true" ]] && url=$(url_add_param "$url" shuffle true)
    [[ -n "$st" ]] && url=$(url_add_param "$url" start "$(jq -rn --arg v "$st" '$v | @uri')")
    echo "$url"
}

# The shuffle to build a slot's playlist with. A play that carried `shuffle`
# (true or false) had the backend order the queue, so the hub never reshuffles
# it; one that named a `start` wants that item first, so neither. Otherwise the
# caller's value (the device config's) stands.
effective_shuffle() { # slot default
    local path; path="$(slot_dir "$1")/.armed.json"
    if [[ -f "$path" ]] && jq -e 'has("shuffle") or has("start")' "$path" >/dev/null 2>&1; then
        echo false
    else
        echo "$2"
    fi
}

device_tag() {
    local slot="$1" mac="$2" name="${3:-musiCozy}"
    echo "slot=$slot mac=$mac name=$name"
}

with_api_fallback() {
    local url="$1"
    [[ -z "$API_FALLBACK_BASE" ]] && { echo "$url"; return; }
    echo "${url/https:\/\/daylightlocal.kckern.net/$API_FALLBACK_BASE}"
}

curl_api() {
    local url="$1"
    # --max-time: Plex busy after a restart left this curl hanging with no
    # bound (2026-11-12), wedging the monitor's startup before it ever watched
    # BlueZ. Bounded, a dead API falls through to the cached playlist.
    curl -sfL --connect-timeout 5 --max-time 20 "$url" && return 0

    local fallback_url
    fallback_url=$(with_api_fallback "$url")
    if [[ "$fallback_url" != "$url" ]]; then
        curl -sfL --connect-timeout 5 --max-time 20 "$fallback_url"
    else
        return 1
    fi
}

# Like curl_api but streams body to $2 and dumps response headers to $3.
curl_api_dump() { # url body_dest header_dest
    local url="$1" body="$2" hdrs="$3"
    if curl -fsSL --max-time 60 -D "$hdrs" -o "$body" "$url"; then return 0; fi
    local fb
    fb=$(with_api_fallback "$url")
    [[ "$fb" != "$url" ]] && curl -fsSL --max-time 60 -D "$hdrs" -o "$body" "$fb"
}

is_valid_queue_json() {
    local payload="$1"
    jq -e '.items and (.items | type == "array")' >/dev/null 2>&1 <<< "$payload"
}

file_size_bytes() {
    stat -c%s "$1" 2>/dev/null || echo 0
}

is_valid_audio_file() {
    local path="$1"
    local size
    size=$(file_size_bytes "$path")
    if (( size < MIN_AUDIO_BYTES )); then
        return 1
    fi

    if command -v file >/dev/null 2>&1; then
        local mime
        mime=$(file --brief --mime-type "$path" 2>/dev/null || true)
        case "$mime" in
            audio/*|application/octet-stream) return 0 ;;
            *) return 1 ;;
        esac
    fi

    return 0
}

download_media_file() {
    local url="$1" dest="$2" name="$3" plex_id="$4"
    local tmp="${dest}.tmp"

    if ! curl_api "$url" > "$tmp"; then
        rm -f "$tmp"
        log "$name" "Failed to download $plex_id"
        return 1
    fi

    if ! is_valid_audio_file "$tmp"; then
        local size
        size=$(file_size_bytes "$tmp")
        log "$name" "Rejected non-audio payload for $plex_id (${size} bytes)"
        rm -f "$tmp"
        return 1
    fi

    mv "$tmp" "$dest"
}

bool_enabled() {
    case "${1:-true}" in
        false|False|FALSE|0|no|No|NO|off|Off|OFF) return 1 ;;
        *) return 0 ;;
    esac
}

resolve_audio_device() {
    local mac="$1"
    local normalized="${mac//:/_}"
    local -a candidates=(
        "pipewire/bluez_output.${normalized}.1"
        "pulse/bluez_output.${normalized}.1"
    )
    local devices

    for _ in {1..12}; do
        devices=$(mpv --audio-device=help 2>/dev/null || true)
        for candidate in "${candidates[@]}"; do
            if grep -Fq "'$candidate'" <<< "$devices"; then
                echo "$candidate"
                return 0
            fi
        done
        sleep 1
    done

    return 1
}

# One-shot view of mpv's PipeWire/Pulse audio devices. The watchdog uses this
# only to classify a failed launch; resolve_audio_device remains the authoritative
# wait-for-sink path before a normal mpv start. Keep this probe bounded because a
# wedged PipeWire client must never stall the watchdog's other slots.
audio_device_list() {
    if command -v timeout >/dev/null 2>&1; then
        timeout --signal=TERM "$AUDIO_DEVICE_PROBE_TIMEOUT" \
            mpv --audio-device=help 2>/dev/null || true
    else
        mpv --audio-device=help 2>/dev/null || true
    fi
}

audio_sink_available() {
    local mac="$1" normalized="${mac//:/_}" devices
    devices="$(audio_device_list)"
    grep -Fq "'pipewire/bluez_output.${normalized}.1'" <<< "$devices" || \
        grep -Fq "'pulse/bluez_output.${normalized}.1'" <<< "$devices"
}

# Record a failed start only when the expected sink is absent. This keeps a
# corrupt track/cache failure in the existing stall/revalidate lane instead of
# bouncing the global audio service. File format: "count first_failure_epoch".
note_audio_start_failure() {
    local slot="$1" dir; dir="$(slot_dir "$slot")"
    local now count first state
    now="$(date +%s)"
    state="$(cat "$dir/.audio_start_failures" 2>/dev/null || echo "")"
    read -r count first <<< "$state"
    [[ "$count" =~ ^[0-9]+$ ]] || count=0
    [[ "$first" =~ ^[0-9]+$ ]] || first=0
    if (( first == 0 || now - first > AUDIO_RECOVERY_WINDOW )); then
        count=0
        first="$now"
    fi
    count=$((count + 1))
    printf '%s %s' "$count" "$first" > "$dir/.audio_start_failures"
    echo "$count"
}

clear_audio_start_failures() {
    rm -f "$(slot_dir "$1")/.audio_start_failures" 2>/dev/null || true
}

# Restart the user audio graph at most once per cooldown, with one recovery
# operation globally serialized across slots. The monitor runs as kckern's
# systemd --user service, so these restarts intentionally use that same user
# bus; no sudo or system-wide PipeWire restart is appropriate here.
#
# Return values: 0 = sink recovered, 1 = restart attempted but not recovered,
# 2 = another slot/recent attempt owns the recovery window, 3 = below threshold.
recover_audio_stack() {
    local slot="$1" tag="$2" mac="$3" failures="$4"
    (( failures >= AUDIO_RECOVERY_FAILURES )) || return 3

    local lock="$BASE_DIR/.audio-stack-recovery.lock" state_file="$BASE_DIR/.audio-stack-recovery"
    local now last attempts
    mkdir -p "$BASE_DIR"
    exec 8>"$lock"
    if ! flock -n 8; then
        exec 8>&-
        return 2
    fi

    now="$(date +%s)"
    last="$(awk '{print $1}' "$state_file" 2>/dev/null || echo 0)"
    [[ "$last" =~ ^[0-9]+$ ]] || last=0
    if (( last > 0 && now - last < AUDIO_RECOVERY_COOLDOWN )); then
        exec 8>&-
        return 2
    fi

    attempts="$(awk '{print $2}' "$state_file" 2>/dev/null || echo 0)"
    [[ "$attempts" =~ ^[0-9]+$ ]] || attempts=0
    attempts=$((attempts + 1))
    printf '%s %s' "$now" "$attempts" > "$state_file"
    logev "$tag" audio.stack_recovery action=restart reason=missing_sink failures="$failures" attempt="$attempts"

    local restart_rc=0
    if command -v timeout >/dev/null 2>&1; then
        timeout --signal=TERM 20 \
            systemctl --user restart wireplumber.service pipewire-pulse.service pipewire.service \
            >/dev/null 2>&1 || restart_rc=$?
    else
        systemctl --user restart wireplumber.service pipewire-pulse.service pipewire.service \
            >/dev/null 2>&1 || restart_rc=$?
    fi
    if (( restart_rc != 0 )); then
        logev "$tag" audio.stack_recovery_failed action=restart rc="$restart_rc" attempt="$attempts"
    fi

    local recovered=0 i
    if (( restart_rc == 0 )); then
        for i in $(seq 1 "$AUDIO_RECOVERY_VERIFY"); do
            if audio_sink_available "$mac"; then
                recovered=1
                break
            fi
            sleep 1
        done
    fi
    if (( recovered == 1 )); then
        logev "$tag" audio.stack_recovered action=restart attempts="$attempts"
        # Keep the cooldown timestamp, but reset the consecutive failed
        # recovery count. A later independent outage must earn its own hub
        # restart escalation rather than inheriting this incident's count.
        printf '%s 0' "$now" > "$state_file"
        clear_audio_start_failures "$slot"
        exec 8>&-
        return 0
    fi

    logev "$tag" audio.stack_recovery_failed action=verify attempts="$attempts"
    dispatch_alert warning audio_stack_recovery \
        "$tag has no PipeWire A2DP sink after audio-stack recovery attempt $attempts"

    # A second failed stack restart means the daemon's own PipeWire client or
    # monitor may be wedged. Let systemd recreate the complete monitor process,
    # but rate-limit this much more aggressively than the audio restart.
    if (( attempts >= HUB_RECOVERY_AFTER_AUDIO )); then
        local hub_stamp="$BASE_DIR/.hub-recovery" hub_last
        hub_last="$(cat "$hub_stamp" 2>/dev/null || echo 0)"
        [[ "$hub_last" =~ ^[0-9]+$ ]] || hub_last=0
        if (( now - hub_last >= HUB_RECOVERY_COOLDOWN )); then
            printf '%s' "$now" > "$hub_stamp"
            logev "$tag" hub.self_recovery action=restart reason=audio_stack_unrecovered attempts="$attempts"
            if command -v timeout >/dev/null 2>&1; then
                timeout --signal=TERM 20 systemctl --user restart playback-hub.service \
                    >/dev/null 2>&1 || true
            else
                systemctl --user restart playback-hub.service >/dev/null 2>&1 || true
            fi
        fi
    fi
    exec 8>&-
    return 1
}

device_path_for_mac() {
    local mac="$1"
    local dbus_id
    dbus_id=$(mac_to_dbus_path "$mac")

    # Prefer the adapter that holds the BOND: a stale unpaired object for the
    # same MAC on a lower-numbered adapter (left by a scan) must not win, or
    # every Connect/Disconnect goes to an adapter the speaker never paired with.
    local hci first=""
    for hci in /sys/class/bluetooth/hci*; do
        [[ -e "$hci" ]] || continue
        local adapter="${hci##*/}"
        # Skip subordinate entries like hci1:2
        [[ "$adapter" == *:* ]] && continue
        local candidate="/org/bluez/${adapter}/dev_${dbus_id}"
        # Probe for an actual Device1 interface (not just an empty placeholder path)
        local paired
        paired=$(busctl --system get-property org.bluez "$candidate" org.bluez.Device1 Paired 2>/dev/null) || continue
        if [[ "$paired" == "b true" ]]; then
            echo "$candidate"
            return 0
        fi
        [[ -z "$first" ]] && first="$candidate"
    done

    [[ -n "$first" ]] && { echo "$first"; return 0; }
    return 1
}

media_control_connected() {
    local mac="$1"
    local path
    path=$(device_path_for_mac "$mac") || return 1

    local output
    output=$(busctl --system get-property org.bluez "$path" org.bluez.MediaControl1 Connected 2>/dev/null || true)
    [[ "$output" == "b true" ]]
}

# True (0) iff BlueZ reports the device's Device1.Connected as true. Unlike
# media_control_connected (AVRCP), this is the link-level connection state used
# by the gdbus monitor — the right signal for "is the headset actually linked".
bt_connected() {
    local mac="$1" path
    path=$(device_path_for_mac "$mac") || return 1
    [[ "$(busctl --system get-property org.bluez "$path" org.bluez.Device1 Connected 2>/dev/null)" == "b true" ]]
}

# True (0) iff the link stays Connected for the whole settle window. A flapping
# A2DP link reports Connected, then drops within 1-4s; if we react to the first
# Connected edge with start_playback we spawn mpv + prime 5 tracks + fork a
# 97-track download, only for the disconnect handler to SIGKILL it all — then
# the next connect redoes the whole cold cycle (observed green/slot3 2026-06-08:
# 3 teardown/restart cycles in 95s before the link held). Gating both the gdbus
# connect handler and the watchdog respawn on this check makes us commit to
# playback only once the link has proven it will hold. Returns 1 the instant the
# link drops during the window.
bt_link_stable() {
    local mac="$1" settle_sec="${2:-$BT_SETTLE_SEC}"
    local end=$(( $(date +%s) + settle_sec ))
    while (( $(date +%s) < end )); do
        bt_connected "$mac" || return 1
        sleep 0.5
    done
    bt_connected "$mac"
}

# True (0) iff a reconnect can cheaply reuse the existing playlist instead of a
# cold rebuild. A BT flap tears mpv down and the next connect re-runs the full
# start cycle — queue API fetch + playlist rebuild + a fresh 97-track bg
# download — even though nothing changed in the ~seconds the link was gone.
# Reuse is safe only when ALL hold: a teardown happened within WARM_REUSE_WINDOW;
# the prior session's bg download finished (.bg_done — so playlist.m3u is the
# WHOLE list, not a primed subset that needs the downloader re-forked); the
# requested queue matches the one that built the playlist (.playlist_queue — so
# a /play with a different queue still cold-loads); and playlist.m3u has at least
# one real media entry. The periodic refresh/membership loops reconcile any
# drift once playback resumes, so a ≤2-min-stale reuse is fine.
warm_reconnect_ok() {
    local slot="$1" queue="$2" dir; dir="$(slot_dir "$slot")"
    [[ -f "$dir/playlist.m3u" && -f "$dir/.bg_done" && -f "$dir/.playlist_queue" ]] || return 1
    [[ "$(cat "$dir/.playlist_queue" 2>/dev/null)" == "$queue" ]] || return 1
    grep -qvE '^[[:space:]]*(#|$)' "$dir/playlist.m3u" 2>/dev/null || return 1
    local td
    td="$(cat "$dir/.last_teardown" 2>/dev/null || echo 0)"
    [[ "$td" =~ ^[0-9]+$ ]] || return 1
    (( $(date +%s) - td <= WARM_REUSE_WINDOW ))
}

# Fire a single best-effort outbound Connect for a headset that just dropped, so
# a transient RF blip recovers in ~seconds instead of waiting up to
# the link keeper's next tick. Backgrounded so it
# never blocks the gdbus monitor read loop, and per-slot flock-guarded so a
# flapping link can't pile up overlapping Connect attempts. The gated connect
# handler resumes playback once the link proves stable.
kick_reconnect() {
    local mac="$1" dir="$2" path
    path=$(device_path_for_mac "$mac") || return 1
    (
        exec 6>&- 7>&-   # never carry a caller's cast/armed lock into the 25 s Connect
        exec 8>"$dir/.reconnect.lock"
        flock -n 8 || exit 0   # a kick is already in flight for this slot
        timeout 25 busctl --system call org.bluez "$path" \
            org.bluez.Device1 Connect >/dev/null 2>&1 || true
    ) &
}

# Resolve the hciN adapter name hosting a paired headset MAC (from its BlueZ
# device path /org/bluez/hciN/dev_..). Prints the name; exits 1 if unresolvable.
hci_for_mac() {
    local mac="$1" path hci
    path=$(device_path_for_mac "$mac") || return 1
    hci="${path#/org/bluez/}"; hci="${hci%%/*}"   # /org/bluez/hci3/dev_.. -> hci3
    [[ "$hci" == hci* ]] || return 1
    printf '%s' "$hci"
}

# Power-cycle a controller over D-Bus. bluetoothd runs privileged, so the
# Adapter1.Powered toggle works even though the service user can't `hciconfig`.
# Re-inits the adapter: restores a dropped PSCAN flag AND clears a wedged
# controller that won't hold/accept a link. Safe because each adapter hosts
# exactly one headset and callers only invoke this while that headset is
# disconnected, so there's no live link to disrupt.
cycle_adapter() {
    local hci="$1" apath="/org/bluez/$1"
    busctl --system set-property org.bluez "$apath" org.bluez.Adapter1 Powered b false 2>/dev/null || true
    sleep 2
    busctl --system set-property org.bluez "$apath" org.bluez.Adapter1 Powered b true 2>/dev/null || true
    sleep 2
}

# Heal a controller stuck without PSCAN (page scan). Failure mode: a bonded
# headset can no longer reconnect because its Intel adapter silently stopped
# accepting incoming pages (PSCAN flag gone). Power-cycling re-inits it and
# restores PSCAN. Returns 0 if a heal was performed, 1 if the adapter already
# has PSCAN (healthy — nothing to do; see should_escalate_reset for the
# present-but-wedged path).
heal_adapter_pscan() {
    local mac="$1" tag="$2" hci
    hci=$(hci_for_mac "$mac") || return 1
    # PSCAN present → adapter healthy, nothing to do.
    hciconfig "$hci" 2>/dev/null | grep -qw PSCAN && return 1
    log "$tag" "adapter $hci missing PSCAN — power-cycling over D-Bus to restore page scan"
    logev "$tag" bt.adapter_heal hci="$hci"
    cycle_adapter "$hci" "$tag"
    return 0
}

# Decide whether a sustained reconnect outage warrants a full adapter
# power-cycle. heal_adapter_pscan only fires when PSCAN is MISSING, but a
# controller can refuse to hold/accept a link even WITH PSCAN present (no
# escalation path existed — the slot just retried the same gentle Connect every
# tick forever; observed green/slot3 dropping at 17:57 and never recovering).
# Escalate at CONNECT_ESCALATE_MISSES and then every multiple thereafter (giving
# a built-in backoff of ~CONNECT_ESCALATE_MISSES ticks between
# resets) UP TO CONNECT_ESCALATE_MAX, after which we stop: a wedged controller
# clears within the first few cycles, so continued failure means the headset is
# simply off/out of range and power-cycling its adapter forever is futile churn.
# Returns 0 when the caller should escalate.
should_escalate_reset() {
    local misses="$1"
    [[ "$misses" =~ ^[0-9]+$ ]] || return 1
    (( misses >= CONNECT_ESCALATE_MISSES && misses <= CONNECT_ESCALATE_MAX && misses % CONNECT_ESCALATE_MISSES == 0 ))
}

# Resolve the adapter BD address for a paired headset MAC. The evdev
# device for the headset's AVRCP buttons exposes the adapter's BD in
# `/sys/class/input/eventN/device/phys`, so this gives us the match key.
adapter_bd_for_mac() {
    local mac="$1"
    local device_path
    device_path=$(device_path_for_mac "$mac") || return 1
    local adapter_path="${device_path%/dev_*}"
    busctl --system get-property org.bluez "$adapter_path" org.bluez.Adapter1 Address 2>/dev/null \
        | awk -F\" '{print tolower($2)}'
}

# Find the /dev/input/eventN node BlueZ created for this headset's AVRCP
# buttons. Each connected headset gets its own evdev node named
# "musiCozy (AVRCP)" with phys = the adapter's BD address.
# Returns the path on stdout, exits 1 if not found.
avrcp_event_for_mac() {
    local mac="$1"
    local adapter_bd
    adapter_bd=$(adapter_bd_for_mac "$mac") || return 1
    [[ -n "$adapter_bd" ]] || return 1

    local entry name phys ev_name
    for entry in /sys/class/input/event*/device; do
        [[ -e "$entry" ]] || continue
        name=$(cat "$entry/name" 2>/dev/null || true)
        phys=$(cat "$entry/phys" 2>/dev/null || true)
        if [[ "$name" == *"AVRCP"* ]] && [[ "${phys,,}" == "$adapter_bd" ]]; then
            ev_name=$(basename "${entry%/device}")
            echo "/dev/input/$ev_name"
            return 0
        fi
    done
    return 1
}

# Start the AVRCP key dispatcher for a slot. Reads buttons from the
# headset's evdev node and translates to mpv IPC commands. PID is
# tracked in slots/<N>/avrcp.pid so stop_playback can tear it down.
start_avrcp_dispatcher() {
    local slot="$1" name="$2" mac="$3"
    local dir
    dir=$(slot_dir "$slot")
    local socket="$dir/mpv-socket"

    # Retry briefly: the AVRCP evdev node can appear ~100-500ms after
    # the audio sink, depending on the headset's AVRCP profile timing.
    local event_path=""
    local attempt
    for attempt in {1..10}; do
        if event_path=$(avrcp_event_for_mac "$mac"); then
            break
        fi
        sleep 0.5
    done

    if [[ -z "$event_path" ]]; then
        log "$name" "No AVRCP evdev node found for $mac; headset buttons will not control playback"
        return 1
    fi

    if [[ ! -x "$BASE_DIR/avrcp_dispatch.py" ]]; then
        log "$name" "avrcp_dispatch.py missing or not executable; skipping button dispatcher"
        return 1
    fi

    # Pass per-slot volume clamps so the dispatcher knows how far VOL+/-
    # can move mpv's volume property.
    local vol_default vol_min vol_max
    read -r vol_default vol_min vol_max <<< "$(slot_volume "$slot")"
    : "${vol_default:=60}" "${vol_min:=0}" "${vol_max:=100}"
    vol_max=$(slot_ceiling "$slot" "$vol_max")

    # Spawn in a subshell that closes FD 9 — same as mpv/spawn_bg_downloader.
    # This dispatcher is started by start_playback WHILE that slot's playback.lock
    # (FD 9) is held, and it outlives the call (it runs the whole connected
    # session). Without `exec 9>&-` it inherits the locked FD and keeps the flock
    # held until the headset disconnects — starving every mid-session membership
    # reconcile (reconcile.skip reason=lock_busy), so a queue change that happens
    # WITHOUT a reconnect (e.g. red's 21:00 day→lullaby schedule switch while
    # still connected) never applies. `exec python3` makes $! the python pid so
    # avrcp.pid / stop_avrcp_dispatcher stay correct.
    local profile_flags=()
    if has_profile "$slot"; then profile_flags=(--wind-down); fi
    ( exec 9>&-; exec python3 "$BASE_DIR/avrcp_dispatch.py" "$event_path" "$socket" "$name" \
        --min-volume "$vol_min" --max-volume "$vol_max" ${profile_flags[@]+"${profile_flags[@]}"} \
        >>"$dir/avrcp.log" 2>&1 ) &
    local pid=$!
    echo "$pid" > "$dir/avrcp.pid"
    log "$name" "AVRCP dispatcher started (pid $pid, evdev $event_path)"
}

stop_avrcp_dispatcher() {
    local slot="$1" name="$2"
    local dir
    dir=$(slot_dir "$slot")
    if [[ -f "$dir/avrcp.pid" ]]; then
        local pid
        pid=$(cat "$dir/avrcp.pid")
        kill "$pid" 2>/dev/null && log "$name" "Stopped AVRCP dispatcher (pid $pid)" || true
        rm -f "$dir/avrcp.pid"
    fi
}

time_to_minutes() {
    local value="$1"
    if [[ ! "$value" =~ ^([01]?[0-9]|2[0-3]):[0-5][0-9]$ ]]; then
        return 1
    fi

    local hour="${value%:*}"
    local minute="${value#*:}"
    echo $((10#$hour * 60 + 10#$minute))
}

time_in_window() {
    local start="$1" end="$2" now_minutes start_minutes end_minutes

    start_minutes=$(time_to_minutes "$start") || return 1
    end_minutes=$(time_to_minutes "$end") || return 1
    now_minutes=$(time_to_minutes "$(date '+%H:%M')") || return 1

    if (( start_minutes == end_minutes )); then
        return 0
    fi

    if (( start_minutes < end_minutes )); then
        (( now_minutes >= start_minutes && now_minutes < end_minutes ))
        return
    fi

    (( now_minutes >= start_minutes || now_minutes < end_minutes ))
}

active_schedule_json() {
    local device_json="$1"
    local count schedule_json start end idx

    count=$(jq '(.schedules // []) | length' <<< "$device_json")
    if (( count > 0 )); then
        for ((idx=0; idx<count; idx++)); do
            schedule_json=$(jq -c ".schedules[$idx]" <<< "$device_json")
            start=$(jq -r '.start // ""' <<< "$schedule_json")
            end=$(jq -r '.end // ""' <<< "$schedule_json")

            if [[ -z "$start" && -z "$end" ]]; then
                echo "$schedule_json"
                return 0
            fi

            if [[ -n "$start" && -n "$end" ]] && time_in_window "$start" "$end"; then
                echo "$schedule_json"
                return 0
            fi
        done

        return 1
    fi

    return 1
}

# A wind-down profile is opt-in; unconfigured devices avoid policy IO entirely.
has_profile() {
    jq -e --argjson s "$1" '.devices[] | select(.slot == $s) | .wind_down != null' "$CONFIG_FILE" >/dev/null 2>&1
}
profile_policy() {
    local slot="$1" action="$2"; shift 2
    python3 "$_SCRIPT_DIR/session_policy.py" --base "$BASE_DIR" --slot "$slot" --action "$action" "$@"
}
profile_phase() {
    jq -r '.phase // "primary"' "$(slot_dir "$1")/session.json" 2>/dev/null || echo primary
}
profile_resume_allowed() {
    local slot="$1" state="$2"
    jq -e --arg sid "$(jq -r '.session_id' <<< "$state")" \
        --arg phase "$(jq -r '.phase' <<< "$state")" \
        '.session_id == $sid and .phase == $phase' "$(slot_dir "$slot")/state.json" >/dev/null 2>&1
}
profile_record_player() {
    local slot="$1" state="$2" tmp
    tmp=$(mktemp "$(slot_dir "$slot")/player.XXXXXX")
    jq '{session_id, phase}' <<< "$state" > "$tmp"
    mv "$tmp" "$(slot_dir "$slot")/.player_identity.json"
}
profile_release() {
    local slot="$1" tag="$2" mac="$3" path
    end_session "$slot" "$tag"
    if path=$(device_path_for_mac "$mac" 2>/dev/null); then
        timeout 5 busctl --system call org.bluez "$path" org.bluez.Device1 Disconnect >/dev/null 2>&1 || true
    fi
}
# Independent of downloads and the main watchdog: a missing player must not
# leave a connected headset awake past the fixed session deadline.
profile_loop() {
    while true; do
        local dev slot state mac tag path
        while IFS= read -r dev; do
            slot=$(jq -r '.slot' <<< "$dev")
            state=$(profile_policy "$slot" tick) || continue
            [[ "$(jq -r '.phase // "idle"' <<< "$state")" == ended ]] || continue
            mac=$(jq -r '.mac' <<< "$dev")
            if path=$(device_path_for_mac "$mac" 2>/dev/null) &&
                [[ "$(busctl --system get-property org.bluez "$path" org.bluez.Device1 Connected 2>/dev/null)" == "b true" ]]; then
                tag=$(jq -r '.color' <<< "$dev")
                profile_release "$slot" "$tag" "$mac"
            else
                profile_policy "$slot" drop >/dev/null || true
            fi
        done < <(jq -c '.devices[] | select(.wind_down != null)' "$CONFIG_FILE" 2>/dev/null)
        sleep 1
    done
}
profile_fallback() (
    # Keep the existing player alive (paused) and its deadline timer running
    # throughout caching. One slot lock protects the entire in-place handoff.
    local slot="$1" session_id="$2" state dev tag queue dir sock
    dir=$(slot_dir "$slot"); sock="$dir/mpv-socket"
    exec 9>"$dir/playback.lock"
    flock 9
    state=$(profile_policy "$slot" tick --session-id "$session_id") || return 1
    [[ "$(jq -r '.accepted and .allowed and (.phase == "fallback")' <<< "$state")" == true ]] || return 1
    dev=$(jq -c --argjson s "$slot" '.devices[] | select(.slot == $s)' "$CONFIG_FILE")
    tag=$(jq -r '.color' <<< "$dev"); queue=$(selected_queue "$dev")
    fetch_and_cache "$slot" "$tag" "$queue" true || return 1
    state=$(profile_policy "$slot" tick --session-id "$session_id") || return 1
    [[ "$(jq -r '.accepted and .allowed and (.phase == "fallback")' <<< "$state")" == true ]] || return 1
    [[ -S "$sock" ]] || return 1
    mpv_ipc "$sock" '{"command":["set_property","loop-playlist","inf"]}' >/dev/null || return 1
    mpv_ipc "$sock" "{\"command\":[\"loadlist\",\"$dir/playlist.m3u\",\"replace\"]}" >/dev/null || return 1
    profile_record_player "$slot" "$state"
    save_position "$slot" "$tag" quiet
    mpv_ipc "$sock" '{"command":["script-message","hub-fallback-loaded"]}' >/dev/null || return 1
    mpv_ipc "$sock" '{"command":["set_property","pause",false]}' >/dev/null || return 1
    touch "$dir/.bg_done"
)

selected_queue() {
    local device_json="$1"
    if [[ "$(jq -r 'has("wind_down")' <<< "$device_json")" == true ]]; then
        local slot phase raw
        slot=$(jq -r '.slot' <<< "$device_json"); phase=$(profile_phase "$slot")
        if [[ "$phase" == fallback ]]; then raw=$(jq -r '.wind_down.fallback_queue' <<< "$device_json")
        else raw=$(jq -r '.queue' <<< "$device_json"); fi
        resolve_queue_url "$raw"
        return 0
    fi
    local schedule_json raw

    if schedule_json=$(active_schedule_json "$device_json"); then
        raw=$(jq -r '.queue // ""' <<< "$schedule_json")
        resolve_queue_url "$raw"
        return 0
    fi

    local primary_queue alternate_queue alternate_start alternate_end
    primary_queue=$(jq -r '.queue // ""' <<< "$device_json")
    alternate_queue=$(jq -r '.alternate_queue // ""' <<< "$device_json")
    alternate_start=$(jq -r '.alternate_start // ""' <<< "$device_json")
    alternate_end=$(jq -r '.alternate_end // ""' <<< "$device_json")

    if [[ -n "$alternate_queue" && -n "$alternate_start" && -n "$alternate_end" ]] \
        && time_in_window "$alternate_start" "$alternate_end"; then
        resolve_queue_url "$alternate_queue"
    else
        resolve_queue_url "$primary_queue"
    fi
}

# The lead-in bumper for the ACTIVE window: one track that always plays first,
# ahead of whatever shuffle would otherwise put there.
#
# Same precedence as selected_queue — an active schedule's `bumper` wins, and a
# device-level `bumper` is the fallback for slots with no schedules. Returns
# empty when none is configured, which is the overwhelmingly common case.
#
# The value is a queue reference like any other (`plex:622760`), so it goes
# through resolve_queue_url and a bare ratingKey works.
selected_bumper() {
    local device_json="$1"
    local schedule_json raw=""

    if schedule_json=$(active_schedule_json "$device_json"); then
        raw=$(jq -r '.bumper // ""' <<< "$schedule_json")
    fi
    [[ -z "$raw" ]] && raw=$(jq -r '.bumper // ""' <<< "$device_json")
    [[ -z "$raw" ]] && return 0
    resolve_queue_url "$raw"
}

selected_shuffle() {
    local device_json="$1"
    if [[ "$(jq -r 'has("wind_down")' <<< "$device_json")" == true ]]; then
        [[ "$(profile_phase "$(jq -r '.slot' <<< "$device_json")")" == fallback ]] && echo true || echo false
        return 0
    fi
    local schedule_json

    if schedule_json=$(active_schedule_json "$device_json"); then
        jq -r '.shuffle // false' <<< "$schedule_json"
        return 0
    fi

    local primary_shuffle alternate_shuffle alternate_queue alternate_start alternate_end
    primary_shuffle=$(jq -r '.shuffle // false' <<< "$device_json")
    alternate_shuffle=$(jq -r '.alternate_shuffle // false' <<< "$device_json")
    alternate_queue=$(jq -r '.alternate_queue // ""' <<< "$device_json")
    alternate_start=$(jq -r '.alternate_start // ""' <<< "$device_json")
    alternate_end=$(jq -r '.alternate_end // ""' <<< "$device_json")

    if [[ -n "$alternate_queue" && -n "$alternate_start" && -n "$alternate_end" ]] \
        && time_in_window "$alternate_start" "$alternate_end"; then
        echo "$alternate_shuffle"
    else
        echo "$primary_shuffle"
    fi
}

save_position() {
    local slot="$1" name="$2" quiet="${3:-}"
    local dir=$(slot_dir "$slot")
    local socket="$dir/mpv-socket"

    if [[ -S "$socket" ]]; then
        local pos track identity=""
        if has_profile "$slot"; then identity=$(cat "$dir/.player_identity.json" 2>/dev/null) || return 0; fi
        pos=$(echo '{"command":["get_property","playback-time"]}' | socat - "$socket" 2>/dev/null | jq -r '.data // 0') || pos=0
        track=$(echo '{"command":["get_property","playlist-pos"]}' | socat - "$socket" 2>/dev/null | jq -r '.data // 0') || track=0
        # mpv returns null/empty for these right after launch (before the
        # first file loads). Never persist that — it would clobber a good
        # resume point with 0 and yank playback back to the top of the queue.
        [[ -z "$pos" || "$pos" == "null" ]] && pos=0
        [[ -z "$track" || "$track" == "null" ]] && track=0
        # The saved track's plex id, so a cold restart (new shuffle order) can
        # find the same song again (resume_index_by_id).
        local track_id=""
        [[ -f "$dir/.armed.json" ]] && track_id=$(basename "$(playlist_file_at "$dir/playlist.m3u" "$track")" .mp3 2>/dev/null) || track_id=""
        if [[ -n "$identity" ]]; then
            local tmp
            tmp=$(mktemp "$dir/state.XXXXXX")
            jq --argjson track "$track" --argjson pos "$pos" --arg tid "$track_id" \
                '. + {track:$track, position:$pos} + (if $tid == "" then {} else {track_id:$tid} end)' <<< "$identity" > "$tmp"
            mv "$tmp" "$dir/state.json"
        elif [[ -n "$track_id" ]]; then
            echo "{\"track\": $track, \"position\": $pos, \"track_id\": \"$track_id\"}" > "$dir/state.json"
        else
            echo "{\"track\": $track, \"position\": $pos}" > "$dir/state.json"
        fi
        # quiet = periodic watchdog persistence; don't spam the log every tick.
        [[ "$quiet" == "quiet" ]] || log "$name" "Saved position: track=$track pos=$pos"
    fi
}

stop_playback() {
    local slot="$1" name="$2" mode="${3:-graceful}"
    local dir=$(slot_dir "$slot")

    # NOTE: this function intentionally does NOT disarm the slot or
    # call ha_turn_off. Those are explicit session-end actions handled
    # by `end_session` below. stop_playback is also invoked from
    # stop_all (service shutdown), where we want armed state to persist
    # so a mid-fire restart can resume on the next BT connect.

    # FAST (BT-disconnect) PATH — kill mpv FIRST, before anything else.
    # On disconnect BlueZ has already torn down this slot's bluez_output
    # sink. A still-alive mpv stream gets migrated by PipeWire onto
    # whatever sink remains (e.g. another connected headset) — this is the
    # "green/blue audio piles onto yellow" bug. SIGKILL slams that window
    # shut instantly. We deliberately do NOT do a live IPC save_position
    # here: querying mpv over the socket while its sink is gone is exactly
    # the multi-step delay that keeps the orphaned stream alive long enough
    # to migrate. Resume position instead comes from state.json, which the
    # watchdog persists every WATCHDOG_INTERVAL (5s) seconds.
    if [[ "$mode" == "fast" && -f "$dir/mpv.pid" ]]; then
        local kpid
        kpid=$(cat "$dir/mpv.pid" 2>/dev/null)
        if [[ -n "$kpid" ]]; then
            kill -9 "$kpid" 2>/dev/null && log "$name" "Killed mpv (pid $kpid, fast/disconnect)" || true
        fi
        rm -f "$dir/mpv.pid"
    fi

    # Kill any background downloader first — it would otherwise keep
    # writing tracks to playlist.m3u after mpv is gone, and on the next
    # start_playback those stale appends would diverge from the fresh
    # shuffle we're about to write.
    if [[ -f "$dir/downloader.pid" ]]; then
        local bg_pid
        bg_pid=$(cat "$dir/downloader.pid" 2>/dev/null)
        if [[ -n "$bg_pid" ]] && kill -0 "$bg_pid" 2>/dev/null; then
            kill "$bg_pid" 2>/dev/null || true
            log "$name" "stopped bg downloader pid=$bg_pid"
        fi
        rm -f "$dir/downloader.pid" "$dir/.bg_remaining"
    fi

    stop_avrcp_dispatcher "$slot" "$name"
    # Graceful path (scheduled stop, /play stop, shutdown): the sink is
    # still alive, so a live IPC save is safe and most accurate. Fast path
    # skips it — mpv is already dead and state.json is fresh from the
    # watchdog (see the fast block above).
    if [[ "$mode" != "fast" ]]; then
        save_position "$slot" "$name"
    fi
    # In fast mode mpv.pid was already removed above, so this SIGTERM
    # fallback is a no-op there; it only runs for the graceful path.
    if [[ -f "$dir/mpv.pid" ]]; then
        local pid
        pid=$(cat "$dir/mpv.pid")
        kill "$pid" 2>/dev/null && log "$name" "Stopped mpv (pid $pid)" || true
        rm -f "$dir/mpv.pid"
    fi
    rm -f "$dir/mpv-socket"
    # Stamp teardown time so a quick reconnect (same queue, within
    # WARM_REUSE_WINDOW) can reuse the cached playlist instead of cold-rebuilding.
    date +%s > "$dir/.last_teardown" 2>/dev/null || true
}

# Explicit session end. Called on BT disconnect, scheduled auto-stop, and
# the POST /play `stop` action. Unlike stop_playback (which only kills
# mpv + cleans up files), this ALSO disarms the slot and fires the
# optional HA turn_off, ending the logical "play session" entirely.
#
# `light` (4th arg, restore|keep, default restore): `keep` touches no light at
# all — neither the cast's own restore nor ha_turn_off_on_stop. A hand-back
# (`cmd disconnect`) passes keep: the bulb's light is the speaker's power, and a
# phone cannot take back a speaker that has none. A cast whose light the owner
# switched off passes keep too: it is already off. `reason` (5th arg, default
# handback) names why, for the cast.light_kept event.
end_session() {
    local slot="$1" name="$2" mode="${3:-graceful}" light="${4:-restore}" reason="${5:-handback}"
    # Read whether this session's play switched the light on and disarm in one
    # step under the armed lock, so a ladder cannot claim the light in between.
    local lit
    lit=$(armed_locked "$slot" _armed_take_unlocked "$(slot_dir "$slot")/.armed.json")
    stop_playback "$slot" "$name" "$mode"

    # restore-detached (a `cmd stop`): the Home Assistant calls run in the
    # background so the answer does not wait on them (up to ~36 s with retries).
    if [[ "$light" == "restore-detached" ]]; then
        local _d; _d=$(slot_dir "$slot"); mkdir -p "$_d"
        ( close_inherited_fds; set +e
          end_session_light "$slot" "$name" "$lit" restore "$reason" detached ) \
            >> "$_d/cast.log" 2>&1 < /dev/null &
        return 0
    fi
    end_session_light "$slot" "$name" "$lit" "$light" "$reason"
}

# The light half of end_session. `lit` is the claim taken from .armed.json.
# Detached (after a `cmd stop` answered), a play that armed the slot again in
# the meantime inherits a light this session switched on, rather than losing
# its speaker's power: the claim moves to it and the light is left on.
#   args: slot name lit light(restore|keep) reason [detached]
end_session_light() {
    local slot="$1" name="$2" lit="$3" light="$4" reason="$5" detached="${6:-}"
    local device_json ha_off ha_eid
    device_json=$(jq -c --arg s "$slot" \
        '.devices[] | select((.slot|tostring) == $s)' "$CONFIG_FILE" 2>/dev/null)
    [[ -n "$device_json" ]] || return 0
    ha_off=$(jq -r '.ha_turn_off_on_stop // false' <<< "$device_json")
    ha_eid=$(jq -r '.ha_entity_id // empty' <<< "$device_json")
    if [[ "$light" == "keep" ]]; then
        if [[ -n "$ha_eid" && ( "$lit" == "true" || "$ha_off" == "true" ) ]]; then
            log "$name" "session ended ($reason); leaving $ha_eid as it is"
            logev "$name" cast.light_kept entity="$ha_eid" reason="$reason"
        fi
        return 0
    fi
    # Optional ha_turn_off_on_stop (public devices power off the bedroom light
    # when the alarm finishes), or a cast that switched the light on putting it
    # back off. A light that was already on when the cast came in is left alone.
    [[ -n "$ha_eid" && ( "$ha_off" == "true" || "$lit" == "true" ) ]] || return 0
    # Under the armed lock: a play that armed the slot again since the disarm
    # inherits the light (skip the off, hand it the claim); otherwise mark the
    # off as in flight (.light_off_pending), so a play arriving during it
    # reads the light as off and turns it back on once the off has landed.
    local dir; dir=$(slot_dir "$slot")
    if ! armed_locked "$slot" _light_off_begin_unlocked "$dir/.armed.json" "$dir/.light_off_pending" "$(cast_now)"; then
        logev "$name" cast.light_handed_over entity="$ha_eid" reason="$reason"
        return 0
    fi
    if [[ "$ha_off" == "true" ]]; then
        log "$name" "ha_turn_off_on_stop set, firing switch.turn_off $ha_eid"
    else
        log "$name" "cast lit $ha_eid; firing switch.turn_off"
    fi
    ha_turn_off_guarded "$slot" "$ha_eid" "$name" || true
    rm -f "$dir/.light_off_pending"
    [[ "$ha_off" == "true" ]] || logev "$name" cast.light_restored entity="$ha_eid"
    return 0
}

# Under the armed lock: begin a session end's light-off. 1 (and the claim
# handed over) when a newer play has armed the slot; else the in-flight marker.
_light_off_begin_unlocked() { # armed_path marker now
    local path="$1" marker="$2" now="$3"
    if [[ -f "$path" ]]; then
        _armed_update_unlocked "$path" '.lit_by_play = true' || true
        return 1
    fi
    echo "$now" > "$marker"
}

# 0 while a session end's light-off is in flight for the slot; a stale marker
# (a killed job) is removed.
light_off_pending_fresh() { # slot
    local m at; m="$(slot_dir "$1")/.light_off_pending"
    at=$(cat "$m" 2>/dev/null) || at=""
    [[ "$at" =~ ^[0-9]+$ ]] || return 1
    (( $(cast_now) - at <= CAST_LIGHT_OFF_PENDING_MAX_SEC )) && return 0
    rm -f "$m"
    return 1
}

# turn_off with its own retries. Before each retry the light is read again:
# off -> the earlier call landed, done; on while a newer play has armed the
# slot -> the light is that play's now (or the owner's), never switched off.
ha_turn_off_guarded() { # slot entity tag
    local slot="$1" entity="$2" tag="$3" attempt st sleeps=(2 4)
    for attempt in 0 1 2; do
        if (( attempt > 0 )); then
            st=$(ha_get_state "$entity" 2>/dev/null) || st=""
            if [[ "$st" == "off" ]]; then
                logev "$tag" cast.light_off_landed entity="$entity" attempt="$attempt"; return 0
            fi
            if [[ "$st" == "on" ]] && is_armed_for_play "$slot"; then
                logev "$tag" cast.light_off_abandoned entity="$entity" why=armed_again; return 0
            fi
        fi
        ha_call_service switch turn_off "$entity" 1 && return 0
        (( attempt < 2 )) && sleep "${sleeps[$attempt]}"
    done
    logev "$tag" cast.light_off_failed entity="$entity"
    return 1
}

# Light-pending: a play job has claimed the light (lit_by_play) and is waiting
# on Home Assistant's turn_on. Fresh for CAST_LIGHT_PENDING_MAX_SEC at most.
# 0 while fresh; an expired claim marker is cleared and logged.
light_pending_fresh() { # slot
    local at; at=$(armed_field "$1" light_pending_at)
    [[ "$at" =~ ^[0-9]+$ ]] || return 1
    if (( $(cast_now) - at <= CAST_LIGHT_PENDING_MAX_SEC )); then return 0; fi
    armed_update "$1" 'del(.light_pending, .light_pending_at, .light_claim_prior)' || true
    logev "$1" cast.light_pending_expired age_sec="$(( $(cast_now) - at ))"
    return 1
}

# Under the armed lock: claim the light for cast_id before turning it on.
# Fails (1) when the slot is no longer armed by that cast.
_light_claim_unlocked() { # path cast_id now
    local path="$1" cid="$2" now="$3" payload
    [[ -f "$path" ]] || return 1
    [[ "$(jq -r '.cast_id // empty' "$path" 2>/dev/null)" == "$cid" ]] || return 1
    payload=$(jq --argjson n "$now" '.light_claim_prior = (.lit_by_play // false)
        | .lit_by_play = true | .light_pending = true | .light_pending_at = $n' "$path") || return 1
    atomic_write_json "$path" "$payload"
}

# Under the armed lock: the turn_on is done. ok -> keep the claim; failed ->
# back to the claim the cast had before. Only for the same cast.
_light_settle_unlocked() { # path cast_id ok(true|false)
    local path="$1" cid="$2" ok="$3" filter payload
    [[ -f "$path" ]] || return 0
    [[ "$(jq -r '.cast_id // empty' "$path" 2>/dev/null)" == "$cid" ]] || return 0
    filter='del(.light_pending, .light_pending_at, .light_claim_prior)'
    [[ "$ok" == true ]] || filter='.lit_by_play = (.light_claim_prior // false) | '"$filter"
    payload=$(jq "$filter" "$path") || return 0
    atomic_write_json "$path" "$payload"
}

# The play job's light step, claim first: a light that reads off is claimed
# (lit_by_play + light_pending) under the armed lock BEFORE the turn_on, so a
# stop, a newer play or a killed job never leaves a light this cast switched
# on without a claim; a killed job errs toward "off at the end", right for a
# light that read off. No claim (the cast was stopped or superseded) -> no
# turn_on at all. Unreadable light + disconnected speaker -> turn it on, never
# claimed (as before). Returns 2 when the cast has ended.
#   args: slot entity connected(true|false) tag cast_id
cast_light_claim_first() {
    local slot="$1" entity="$2" connected="$3" tag="$4" cid="$5"
    local path light_before ok
    path="$(slot_dir "$slot")/.armed.json"
    local off_in_flight=false
    if light_off_pending_fresh "$slot"; then
        # A session end is switching it off right now: it is off, whatever it reads.
        off_in_flight=true; light_before=off
    else
        light_before=$(ha_get_state "$entity" 2>/dev/null) || light_before=""
    fi
    if [[ "$light_before" == "off" ]]; then
        if ! armed_locked "$slot" _light_claim_unlocked "$path" "$cid" "$(cast_now)"; then
            logev "$tag" cast.light before=off result=not_claimed fate="$(cast_fate "$slot" "$cid")"
            return 2
        fi
        if [[ "$off_in_flight" == true ]]; then
            local _w
            for ((_w=0; _w < CAST_LIGHT_OFF_WAIT_SEC * 2; _w++)); do
                light_off_pending_fresh "$slot" || break
                sleep 0.5
            done
            logev "$tag" cast.light_waited_for_off waited_half_sec="$_w"
        fi
        log "cmd" "$tag: light $entity is off; claimed, calling HA turn_on"
        if ha_call_service switch turn_on "$entity"; then ok=true; else ok=false; fi
        armed_locked "$slot" _light_settle_unlocked "$path" "$cid" "$ok"
        if [[ "$ok" != true ]]; then
            logev "$tag" cast.light_failed before=off step=turn_on
        fi
        logev "$tag" cast.light before=off lit_by_play="$(armed_field "$slot" lit_by_play)"
        if [[ "$ok" == true && "$(cast_fate "$slot" "$cid")" == gone ]]; then
            # Stopped while the light came on: end_session turned it off (or
            # will find no claim), so put it back off if it reads on now.
            cast_light_after_end "$slot" "$entity" "$tag" "$cid"
            return 2
        fi
        return 0
    fi
    if [[ -z "$light_before" && "$connected" != "true" ]]; then
        log "cmd" "$tag: light $entity unreadable and speaker disconnected; calling HA turn_on"
        ha_call_service switch turn_on "$entity" || log "cmd" "HA turn_on failed for $tag"
    fi
    logev "$tag" cast.light before="${light_before:-unknown}" lit_by_play="$(armed_field "$slot" lit_by_play)"
    return 0
}

# =====================================================================
# Cast reconnect ladder (public slots)
# =====================================================================
# A cast to a public speaker that will not connect, or that drops mid-cast, is
# paged, then power-cycled through its light, then (on play only) re-paired,
# each at most once per cast (counters in .armed.json survive a restart). The
# daemon owns this work: cast_check_loop starts a ladder or a drop hold for any
# armed public slot without a link and without a live one (cast_run_guarded),
# so a restart picks it back up and nothing runs under the web service.
# Each run stops as soon as its cast ends (stop, expiry, or a new play: the
# cast_id changes) or a stable link shows.
# Light rule: a power-cycle needs a light the cast switched on that still reads
# on. A light that reads off was switched off by its owner: the cast ends and
# the light is left off. A light someone else had on, or one that cannot be
# read, is never cycled. README: "Cast reconnect ladder".

# Injectable clock and sleep: tests redefine both so nothing really waits.
cast_now() { date +%s; }
cast_sleep() { sleep "$1"; }

cast_device_json() { # slot -> device JSON (empty if none)
    jq -c --arg s "$1" '[.devices[] | select((.slot|tostring) == $s)][0] // empty' \
        "$CONFIG_FILE" 2>/dev/null
}

# Merge into a slot's .armed.json with one jq filter, under the armed lock and
# only if the slot is still armed, so a stop is never undone.
#   args: slot filter [jq args...]
armed_update() {
    local slot="$1"; shift
    armed_locked "$slot" _armed_update_unlocked "$(slot_dir "$slot")/.armed.json" "$@"
}

armed_count() { # slot field -> integer (0 when absent)
    local v; v=$(armed_field "$1" "$2")
    [[ "$v" =~ ^[0-9]+$ ]] && echo "$v" || echo 0
}

armed_count_bump() { # slot field
    armed_update "$1" '.[$f] = ((.[$f] // 0) + 1)' --arg f "$2"
}

# Which cast is armed now: its cast_id (older files: armed_at). Empty when none.
cast_id_of() {
    local v; v=$(armed_field "$1" cast_id)
    [[ -n "$v" ]] || v=$(armed_field "$1" armed_at)
    echo "$v"
}
cast_mine() { # slot cast_id -> 0 while that cast is still the armed one
    [[ -n "$2" && "$(cast_id_of "$1")" == "$2" ]]
}
# What became of a cast: mine (still armed) | superseded (a newer cast is armed;
# it owns the light now) | gone (disarmed: no cast at all).
cast_fate() { # slot cast_id
    local cur; cur=$(cast_id_of "$1")
    if [[ -z "$cur" ]]; then echo gone
    elif [[ "$cur" == "$2" ]]; then echo mine
    else echo superseded; fi
}

# One ladder/hold per slot, held with flock(1) on slots/<N>/.cast_reconnect.lock:
# the kernel drops the lock when the holder dies, so a killed ladder never
# blocks the next one. The holder writes its pid to .cast_reconnect.pid so
# cast_running can look without touching the lock (a probe that took the lock,
# even briefly, could refuse a spawn landing at the same moment).
cast_run_guarded() {
    local fn="$1" slot="$2" dir
    dir=$(slot_dir "$slot"); mkdir -p "$dir"
    ( if ! flock -n 6; then
          log "$slot" "cast reconnect already running for slot $slot; not starting $fn"
          exit 1
      fi
      local me="${BASHPID:-$$}"
      echo "$me" > "$dir/.cast_reconnect.pid"
      "$fn" "$slot"; rc=$?
      [[ "$(cat "$dir/.cast_reconnect.pid" 2>/dev/null)" == "$me" ]] && rm -f "$dir/.cast_reconnect.pid"
      exit $rc ) 6>"$dir/.cast_reconnect.lock"
}
cast_running() { # slot -> 0 while a ladder/hold runs for it (pid file + liveness)
    local pid; pid=$(cat "$(slot_dir "$1")/.cast_reconnect.pid" 2>/dev/null)
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

# Background a guarded ladder/hold from the daemon, output to the slot's cast.log.
cast_spawn() {
    local fn="$1" slot="$2" dir
    dir=$(slot_dir "$slot"); mkdir -p "$dir"
    [[ -f "$dir/cast.log" && $(file_size_bytes "$dir/cast.log") -gt $((1024*1024)) ]] && \
        mv "$dir/cast.log" "$dir/cast.log.1"
    # set +e: the steps branch on failures (a page that timed out is not an error).
    ( exec 9>&- 8>&-; set +e
      cast_run_guarded "$fn" "$slot" ) >> "$dir/cast.log" 2>&1 < /dev/null &
}

# Wait for a link that holds (bt_link_stable, the connect handler's own gate).
# 0 = link, 1 = timed out, 2 = this cast ended or was superseded.
# Deadline-based on cast_now: a poll is one cheap Connected read; the settle
# check runs only on a live link and is cut to the time left (at least 1 s), so
# a flapping link cannot stretch the wait past its deadline by more than that.
#   args: slot mac seconds cast_id
cast_wait_link() {
    local slot="$1" mac="$2" secs="$3" id="$4" deadline left
    deadline=$(( $(cast_now) + secs ))
    while :; do
        cast_mine "$slot" "$id" || return 2
        if bt_connected "$mac"; then
            left=$(( deadline - $(cast_now) ))
            (( left > BT_SETTLE_SEC )) && left=$BT_SETTLE_SEC
            (( left < 1 )) && left=1
            bt_link_stable "$mac" "$left" && return 0
        fi
        (( $(cast_now) >= deadline )) && return 1
        cast_sleep 1
    done
}

# Read the light right before a power-cycle.
#   0 = may cycle: the cast switched it on (lit_by_play) and it still reads on
#   1 = skip: someone else's light, no light, or unreadable
#   3 = it reads off: the owner switched it off (every check here is past the
#       cast's own first light decision, the only one allowed to switch on a
#       light that reads off)
#   args: slot entity
cast_light_check() {
    local slot="$1" entity="$2" state
    [[ -n "$entity" ]] || return 1
    # A play job is turning the light on right now: "off" means not yet, not
    # the owner switching it off. Not ours to cycle either until it settles.
    light_pending_fresh "$slot" && return 1
    state=$(ha_get_state "$entity" 2>/dev/null) || state=""
    [[ "$state" == "off" ]] && return 3
    [[ "$state" == "on" && "$(armed_field "$slot" lit_by_play)" == "true" ]] && return 0
    return 1
}

# The owner switched the light off: end the cast, leave the light alone.
cast_end_light_off() { # slot tag step
    logev "$2" cast.ended reason=light_off step="$3"
    end_session "$1" "$2" graceful keep light_off
}

# After a turn_on, the cast turned out to have ended. Superseded by a newer cast:
# never touch the light (the new cast owns it). Disarmed: put it back off, but
# only if it reads on; the cast claimed it (cast_light_check required that).
cast_light_after_end() { # slot entity tag cast_id
    [[ "$(cast_fate "$1" "$4")" == gone ]] || return 0
    [[ "$(ha_get_state "$2" 2>/dev/null)" == "on" ]] || return 0
    ha_call_service switch turn_off "$2" || true
    logev "$3" cast.light_restored entity="$2" reason=stopped
}

# Light off, wait, on, wait for boot. The light is the cast's (cast_light_check
# said so: lit_by_play), so when the cast ends while the light is off it stays
# off, and when it ends around the turn_on cast_light_after_end decides.
#   args: slot entity tag cast_id -> 0 done, 2 the cast ended
cast_light_cycle() {
    local slot="$1" entity="$2" tag="$3" id="$4"
    ha_call_service switch turn_off "$entity" || true
    cast_sleep "$CAST_POWER_OFF_SEC"
    case "$(cast_fate "$slot" "$id")" in
        gone) return 2 ;;     # stopped while off: it stays off
        superseded)           # a newer cast wants its light on; this cycle switched it off
            ha_call_service switch turn_on "$entity" || true
            return 2 ;;
    esac
    ha_call_service switch turn_on "$entity" || true
    if ! cast_mine "$slot" "$id"; then
        cast_light_after_end "$slot" "$entity" "$tag" "$id"
        return 2
    fi
    cast_sleep "$CAST_BOOT_SEC"
    cast_mine "$slot" "$id" || return 2
    return 0
}

# Hold the link keeper off a slot (it would page a speaker mid-pairing), or
# release it with secs=0 and an immediate next attempt. Written atomically;
# slot_link.py keeps a live hold on its own writes.
#   args: slot secs
cast_keeper_hold() {
    local slot="$1" secs="$2" f cur payload now
    f="$(slot_dir "$slot")/.link.json"
    now=$(date +%s)
    cur=$(cat "$f" 2>/dev/null) || cur=""
    jq -e 'type == "object"' <<< "$cur" >/dev/null 2>&1 || cur='{}'
    if (( secs > 0 )); then
        payload=$(jq --argjson t "$((now + secs))" '.hold_until = $t' <<< "$cur") || return 0
    else
        payload=$(jq '.hold_until = 0 | .next_at = 0' <<< "$cur") || return 0
    fi
    [[ -n "$payload" ]] && atomic_write_json "$f" "$payload"
    return 0
}

# Controller (bluetoothctl `select` takes its address) for an adapter name.
bt_controller_address() {
    busctl --system get-property org.bluez "/org/bluez/$1" org.bluez.Adapter1 Address 2>/dev/null \
        | awk -F\" '{print $2}'
}

# Remove a speaker's bond on its controller. Without this the 10-SYNC just
# reconnects to the stale bond instead of entering pairing mode. `select` only
# holds inside one bluetoothctl session, so the commands are piped into one.
#   args: hciN mac
bt_remove_bond_on_controller() {
    local ctrl="$1" mac="$2" addr
    addr=$(bt_controller_address "$ctrl")
    [[ -n "$addr" ]] || return 1
    { echo "select $addr"; sleep 1; echo "remove $mac"; sleep 3; echo "quit"; } \
        | timeout 20 bluetoothctl >/dev/null 2>&1 || true
}

# Scan, pair, trust and connect a speaker on one controller, in one bluetoothctl
# session with a NoInputNoOutput agent. stdin is held open with sleeps: a piped
# bluetoothctl that sees EOF abandons the pairing (README §5). 0 when BlueZ
# then reports the device Paired on that controller.
#   args: hciN mac
bt_repair_on_controller() {
    local ctrl="$1" mac="$2" addr
    addr=$(bt_controller_address "$ctrl")
    [[ -n "$addr" ]] || return 1
    { echo "select $addr"; sleep 1
      echo "default-agent"; sleep 1
      echo "scan on"; sleep 15
      echo "pair $mac"; sleep 15
      echo "trust $mac"; sleep 2
      echo "scan off"; sleep 1
      echo "connect $mac"; sleep 10
      echo "quit"; } \
        | timeout 70 bluetoothctl --agent NoInputNoOutput >/dev/null 2>&1 || true
    [[ "$(busctl --system get-property org.bluez \
        "/org/bluez/$ctrl/dev_$(mac_to_dbus_path "$mac")" org.bluez.Device1 Paired 2>/dev/null)" == "b true" ]]
}

# A speaker left without a bond after a failed re-pair. slots/<N>/.cast_unbonded
# is written before the bond is removed and cleared by a successful pair (or the
# speaker connecting again); .cast_unbonded_alerted keeps the alert to one.
cast_unpaired_alert() { # slot label tag
    local dir; dir=$(slot_dir "$1")
    dispatch_alert warning cast_unpaired \
        "$2: unpaired after a failed re-pair; press Fix on the hub to pair it again"
    : > "$dir/.cast_unbonded_alerted"
    logev "$3" cast.unpaired
}

# Daemon start and self-check: a speaker the hub unbonded and never re-paired
# (a re-pair cut short by a restart) gets its alert once. Not while a ladder
# still owns the slot: that re-pair may yet finish.
cast_unbonded_check() {
    local slot dir dev label tag
    for slot in $(configured_slots); do
        dir=$(slot_dir "$slot")
        [[ -f "$dir/.cast_unbonded" && ! -f "$dir/.cast_unbonded_alerted" ]] || continue
        cast_running "$slot" && continue
        dev=$(cast_device_json "$slot")
        label=$(jq -r '.label // .name // "speaker"' <<< "$dev" 2>/dev/null)
        tag=$(device_tag "$slot" "$(jq -r '.mac // empty' <<< "$dev" 2>/dev/null)" \
            "$(jq -r '.name // "device"' <<< "$dev" 2>/dev/null)")
        cast_unpaired_alert "$slot" "${label:-speaker}" "$tag"
    done
    return 0
}

# logev for one ladder step, with the time it took.
#   args: tag step result started_epoch [k=v...]
cast_step_log() {
    local tag="$1" step="$2" result="$3" t0="$4"; shift 4
    logev "$tag" cast.reconnect step="$step" result="$result" took_sec="$(( $(cast_now) - t0 ))" "$@"
}

# The re-pair: remove the bond, power-cycle so the speaker boots into pairing
# mode, pair on the same controller. Once the bond is gone the pair attempt
# always runs, even if the cast ends meanwhile (the speaker would otherwise be
# left unbonded for every later cast). Light, by what became of the cast:
#   mine        -> the cast's own cycle: off, on
#   superseded  -> a newer cast owns the light: left alone (an off this cycle
#                  had already sent is undone, since the new cast wants it on)
#   gone (stop) -> if the light reads off, it is switched on for the pair alone
#                  (cast.light_on_for_repair) and back off afterwards if it
#                  still reads on; a light someone switched on after the stop
#                  (reads on) is left alone, before and after
#   args: slot mac entity tag cast_id ctrl label -> 0 link, 1 none, 2 cast ended
cast_repair() {
    local slot="$1" mac="$2" entity="$3" tag="$4" id="$5" ctrl="$6" label="$7" dir forced=no
    dir=$(slot_dir "$slot")
    armed_count_bump "$slot" cast_repairs || return 2
    cast_keeper_hold "$slot" 240
    log "$tag" "cast reconnect: re-pairing $mac on $ctrl"
    : > "$dir/.cast_unbonded"
    rm -f "$dir/.cast_unbonded_alerted"
    logev "$tag" cast.unbonded adapter="$ctrl"
    bt_remove_bond_on_controller "$ctrl" "$mac" || true

    local did_off=no
    if cast_mine "$slot" "$id"; then
        ha_call_service switch turn_off "$entity" || true
        did_off=yes
        cast_sleep "$CAST_POWER_OFF_SEC"
    fi
    case "$(cast_fate "$slot" "$id")" in
        mine) ha_call_service switch turn_on "$entity" || true ;;
        superseded)   # the newer cast owns the light; only undo this cycle's own off
            [[ "$did_off" == yes ]] && { ha_call_service switch turn_on "$entity" || true; } ;;
        gone)
            if [[ "$(ha_get_state "$entity" 2>/dev/null)" == "off" ]]; then
                logev "$tag" cast.light_on_for_repair entity="$entity"
                ha_call_service switch turn_on "$entity" || true
                forced=yes
            fi ;;
    esac
    cast_sleep "$CAST_BOOT_SEC"
    # A stop during the boot wait ends the session, which can switch the light
    # (the speaker's power) back off. The bond is already gone, so pairing an
    # unpowered speaker would fail and leave it unpaired for nothing: power it
    # for the pair and put the light back off afterwards (the `gone` rule below).
    if [[ "$(cast_fate "$slot" "$id")" == gone && "$forced" != yes \
          && "$(ha_get_state "$entity" 2>/dev/null)" == "off" ]]; then
        logev "$tag" cast.light_on_for_repair entity="$entity" reason=stopped_during_boot
        ha_call_service switch turn_on "$entity" || true
        forced=yes
        cast_sleep "$CAST_BOOT_SEC"
    fi

    if bt_repair_on_controller "$ctrl" "$mac"; then
        rm -f "$dir/.cast_unbonded" "$dir/.cast_unbonded_alerted"
        logev "$tag" cast.repaired result=ok adapter="$ctrl"
    else
        logev "$tag" cast.repaired result=fail adapter="$ctrl"
        cast_unpaired_alert "$slot" "$label" "$tag"
    fi
    cast_keeper_hold "$slot" 0

    case "$(cast_fate "$slot" "$id")" in
        mine) cast_wait_link "$slot" "$mac" "$CAST_REPAIR_WAIT_SEC" "$id"; return $? ;;
        superseded) return 2 ;;
    esac
    # gone: the light goes back off only when the pair forced it on and it
    # still reads on (an unreadable or off light is left as it is).
    if [[ "$forced" == yes && "$(ha_get_state "$entity" 2>/dev/null)" == "on" ]]; then
        ha_call_service switch turn_off "$entity" || true
        logev "$tag" cast.light_restored entity="$entity" reason=repair_done
    fi
    return 2
}

# One power-cycle step shared by the ladder and the drop hold.
#   args: slot mac entity tag cast_id -> 0 link, 1 none/skipped, 2 cast ended
cast_power_cycle_step() {
    local slot="$1" mac="$2" entity="$3" tag="$4" id="$5" t0 lc rc
    t0=$(cast_now)
    if (( $(armed_count "$slot" cast_power_cycles) >= 1 )); then
        cast_step_log "$tag" power_cycle skipped "$t0" why=done_once; return 1
    fi
    cast_light_check "$slot" "$entity"; lc=$?
    if (( lc == 3 )); then
        cast_step_log "$tag" power_cycle skipped "$t0" why=light_off
        cast_end_light_off "$slot" "$tag" power_cycle; return 2
    fi
    if (( lc != 0 )); then
        cast_step_log "$tag" power_cycle skipped "$t0" why=not_our_light; return 1
    fi
    armed_count_bump "$slot" cast_power_cycles || return 2
    cast_light_cycle "$slot" "$entity" "$tag" "$id"; rc=$?
    (( rc == 2 )) && { logev "$tag" cast.reconnect_stopped step=power_cycle; return 2; }
    kick_reconnect "$mac" "$(slot_dir "$slot")" || true
    cast_wait_link "$slot" "$mac" "$CAST_PAGE_WAIT_SEC" "$id"; rc=$?
    (( rc == 2 )) && { logev "$tag" cast.reconnect_stopped step=power_cycle; return 2; }
    if (( rc == 0 )); then cast_step_log "$tag" power_cycle ok "$t0"; return 0; fi
    cast_step_log "$tag" power_cycle fail "$t0"
    return 1
}

# An armed public cast that has not played and has no link: page, power-cycle,
# re-pair, then give up (alert + end_session, light restored).
#   args: slot
cast_connect_ladder() {
    local slot="$1" dev mac entity tag label id t0 rc lc ctrl
    dev=$(cast_device_json "$slot"); [[ -n "$dev" ]] || return 0
    mac=$(jq -r '.mac // empty' <<< "$dev")
    entity=$(jq -r '.ha_entity_id // empty' <<< "$dev")
    label=$(jq -r '.label // .name // "speaker"' <<< "$dev")
    tag=$(device_tag "$slot" "$mac" "$(jq -r '.name // "device"' <<< "$dev")")
    id=$(cast_id_of "$slot"); [[ -n "$id" ]] || return 0

    # 1. page: the link keeper pages an armed public slot; one Connect now too.
    t0=$(cast_now)
    kick_reconnect "$mac" "$(slot_dir "$slot")" || true
    cast_wait_link "$slot" "$mac" "$CAST_PAGE_WAIT_SEC" "$id"; rc=$?
    (( rc == 2 )) && { logev "$tag" cast.reconnect_stopped step=page; return 0; }
    if (( rc == 0 )); then cast_step_log "$tag" page ok "$t0"; return 0; fi
    cast_step_log "$tag" page fail "$t0"

    # 2. power-cycle, once per cast.
    cast_power_cycle_step "$slot" "$mac" "$entity" "$tag" "$id"; rc=$?
    (( rc == 0 || rc == 2 )) && return 0

    # 3. re-pair, once per cast, only on a light the cast may cycle.
    t0=$(cast_now)
    if (( $(armed_count "$slot" cast_repairs) >= 1 )); then
        cast_step_log "$tag" repair skipped "$t0" why=done_once
    else
        cast_light_check "$slot" "$entity"; lc=$?
        if (( lc == 3 )); then
            cast_step_log "$tag" repair skipped "$t0" why=light_off
            cast_end_light_off "$slot" "$tag" repair; return 0
        elif (( lc != 0 )); then
            cast_step_log "$tag" repair skipped "$t0" why=not_our_light
        elif ! ctrl=$(hci_for_mac "$mac") || [[ -z "$ctrl" ]]; then
            cast_step_log "$tag" repair skipped "$t0" why=no_bond
        else
            cast_repair "$slot" "$mac" "$entity" "$tag" "$id" "$ctrl" "$label"; rc=$?
            (( rc == 2 )) && { logev "$tag" cast.reconnect_stopped step=repair; return 0; }
            if (( rc == 0 )); then cast_step_log "$tag" repair ok "$t0"; return 0; fi
            cast_step_log "$tag" repair fail "$t0"
        fi
    fi

    cast_mine "$slot" "$id" || return 0
    # A scheduled wake (an alarm) that never sounds is worth more than a warning:
    # keep the critical `scheduled_fail` it raised before the ladder took over.
    local src
    src=$(armed_field "$slot" source)
    if [[ "$src" == scheduled:* ]]; then
        dispatch_alert critical scheduled_fail \
            "$label: scheduled ${src#scheduled:} did not connect after page, power-cycle and re-pair"
    else
        dispatch_alert warning cast_connect_fail \
            "$label: did not connect after page, power-cycle and re-pair"
    fi
    logev "$tag" cast.ended reason=no_connect
    end_session "$slot" "$tag"
}

# An armed public cast that has played lost its link: hold it open.
#   light reads off       -> the owner switched it off: end, leave it off
#   else page for cast_reconnect_sec, then one power-cycle (light rule) and 20 s;
#   still nothing         -> end_session (light restored). No re-pair on a drop.
# When the link returns, the daemon's connect handler starts the armed queue
# again, and start_playback resumes the saved track and position because the
# cast has played (effective_resume_flags), whatever the resume flags say.
#   args: slot
cast_hold_after_drop() {
    local slot="$1" dev mac entity tag hold id t0 rc state=""
    dev=$(cast_device_json "$slot"); [[ -n "$dev" ]] || return 0
    mac=$(jq -r '.mac // empty' <<< "$dev")
    entity=$(jq -r '.ha_entity_id // empty' <<< "$dev")
    tag=$(device_tag "$slot" "$mac" "$(jq -r '.name // "device"' <<< "$dev")")
    hold=$(jq -r '.cast_reconnect_sec // empty' <<< "$dev")
    [[ "$hold" =~ ^[0-9]+$ ]] || hold=$CAST_RECONNECT_SEC_DEFAULT
    id=$(cast_id_of "$slot"); [[ -n "$id" ]] || return 0

    [[ -n "$entity" ]] && { state=$(ha_get_state "$entity" 2>/dev/null) || state=""; }
    if [[ "$state" == "off" ]]; then
        cast_end_light_off "$slot" "$tag" hold
        return 0
    fi

    logev "$tag" cast.hold hold_sec="$hold" light="${state:-unknown}"
    t0=$(cast_now)
    kick_reconnect "$mac" "$(slot_dir "$slot")" || true
    cast_wait_link "$slot" "$mac" "$hold" "$id"; rc=$?
    (( rc == 2 )) && { logev "$tag" cast.reconnect_stopped step=page; return 0; }
    if (( rc == 0 )); then cast_step_log "$tag" page ok "$t0"; return 0; fi
    cast_step_log "$tag" page fail "$t0"

    cast_power_cycle_step "$slot" "$mac" "$entity" "$tag" "$id"; rc=$?
    (( rc == 0 || rc == 2 )) && return 0

    cast_mine "$slot" "$id" || return 0
    logev "$tag" cast.ended reason=no_reconnect
    end_session "$slot" "$tag"
}

# One pass of the daemon's cast check (cast_check_loop, every
# CAST_CHECK_INTERVAL): an armed public slot with no link and no live ladder
# gets a drop hold when its cast has played, else a connect ladder. A speaker
# that connects clears a leftover unbonded marker.
cast_check_once() {
    local slot dev mac dir
    for slot in $(configured_slots); do
        dev=$(cast_device_json "$slot")
        [[ "$(device_class "$dev")" == "public" ]] || continue
        mac=$(jq -r '.mac // empty' <<< "$dev")
        [[ -n "$mac" ]] || continue
        dir=$(slot_dir "$slot")
        if bt_connected "$mac"; then
            [[ -f "$dir/.cast_unbonded" ]] && rm -f "$dir/.cast_unbonded" "$dir/.cast_unbonded_alerted"
            continue
        fi
        is_armed_for_play "$slot" || continue
        cast_running "$slot" && continue
        # The play's job is still waiting on Home Assistant for the light (its
        # power): the speaker cannot connect yet, so the wait runs past wake_until.
        light_pending_fresh "$slot" && continue
        # Inside the arm's wake window the speaker connects by itself (a
        # scheduled wake gives a cold bulb BT_WAKE_TIMEOUT to boot).
        local wake; wake=$(armed_field "$slot" wake_until)
        [[ "$wake" =~ ^[0-9]+$ ]] && (( $(cast_now) < wake )) && continue
        if [[ "$(armed_field "$slot" played)" == "true" ]]; then
            cast_spawn cast_hold_after_drop "$slot"
        else
            cast_spawn cast_connect_ladder "$slot"
        fi
    done
    return 0
}

cast_check_loop() {
    while true; do
        sleep "$CAST_CHECK_INTERVAL"
        cast_check_once || true
    done
}

# =====================================================================
# Telemetry: ship the spool home, and a once-a-minute window summary
# =====================================================================

# Sends the spool to the log store every TELEMETRY_SHIP_INTERVAL. Its output
# goes to the journal. A crash, a hang (bounded by `timeout`) or a dead
# network never stops the loop: events wait in the spool (capped at 2 MB).
telemetry_ship_loop() {
    local shipper="$_SCRIPT_DIR/telemetry_ship.py"
    while true; do
        sleep "$TELEMETRY_SHIP_INTERVAL"
        if command -v timeout >/dev/null 2>&1; then
            timeout 120 python3 "$shipper" --once --base-dir "$BASE_DIR" || true
        else
            python3 "$shipper" --once --base-dir "$BASE_DIR" || true
        fi
    done
}

# pause and volume of a live mpv in ONE IPC round trip: "<pause>\t<volume>"
# (empty fields when mpv does not answer).
mpv_pause_volume() { # socket
    local socket="$1" resp line p="" v=""
    if [[ -S "$socket" ]]; then
        resp=$(printf '%s\n%s\n' \
            '{"command":["get_property","pause"],"request_id":1}' \
            '{"command":["get_property","volume"],"request_id":2}' \
            | socat -t 1 - "$socket" 2>/dev/null) || resp=""
        local d
        while IFS= read -r line; do
            [[ "$line" =~ \"data\":[[:space:]]*([^,}[:space:]]*) ]] || continue
            d="${BASH_REMATCH[1]}"
            if [[ "$line" =~ \"request_id\":[[:space:]]*1[,}[:space:]] ]]; then p="$d"
            elif [[ "$line" =~ \"request_id\":[[:space:]]*2[,}[:space:]] ]]; then v="$d"; fi
        done <<< "$resp"
    fi
    printf '%s\t%s\n' "$p" "${v%%.*}"
}

# One playback-hub.window event: per configured slot s<N>_{color,label,bt,
# playing,paused,armed,volume}, plus uptime_sec. Cheap: one jq for the
# device list, one busctl per slot, one mpv IPC per live slot.
telemetry_window_once() {
    local now rows slot mac color label dir bt playing armed pv paused vol pid n=0
    local -a args=()
    [[ -f "$CONFIG_FILE" ]] || return 0
    now=$(date +%s)
    rows=$(jq -r '.devices[]? | [(.slot|tostring), (.mac // ""), (.color // ""), (.label // .name // "")] | @tsv' \
        "$CONFIG_FILE" 2>/dev/null) || rows=""
    while IFS=$'\t' read -r slot mac color label; do
        [[ "$slot" =~ ^[0-9]+$ ]] || continue
        n=$((n+1))
        dir="$(slot_dir "$slot")"
        bt=false; playing=false; paused=""; vol=""
        if [[ -n "$mac" ]] && bt_connected "$mac" 2>/dev/null; then bt=true; fi
        armed=false; if is_armed_for_play "$slot"; then armed=true; fi
        pid=$(cat "$dir/mpv.pid" 2>/dev/null || echo "")
        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            playing=true
            pv=$(mpv_pause_volume "$dir/mpv-socket" 2>/dev/null) || pv=""
            paused="${pv%%$'\t'*}"; vol="${pv#*$'\t'}"
        fi
        args+=("s${slot}_color=$color" "s${slot}_label=$label" "s${slot}_bt=$bt" \
               "s${slot}_playing=$playing" "s${slot}_paused=${paused:-}" \
               "s${slot}_armed=$armed" "s${slot}_volume=${vol:-}")
    done <<< "$rows"
    tel_spool info window window "" "uptime_sec=$(( now - ${HUB_STARTED_AT:-$now} ))" "slots=$n" ${args[@]+"${args[@]}"}
}

telemetry_window_loop() {
    while true; do
        sleep "$TELEMETRY_WINDOW_INTERVAL"
        telemetry_window_once || true
    done
}

# The BlueZ link of a slot dropped (the gdbus monitor's Connected:false edge).
# mpv is killed at once either way (no cross-bleed). A public cast that has
# played stays armed and gets its drop hold now (cast_check_loop is the
# backstop); everything else ends its session as before.
#   args: slot tag device_json
bt_disconnect_session() {
    local slot="$1" tag="$2" device_json="$3"
    if [[ "$(device_class "$device_json")" == "public" ]] && is_armed_for_play "$slot" \
        && [[ "$(armed_field "$slot" played)" == "true" ]]; then
        stop_playback "$slot" "$tag" fast
        cast_spawn cast_hold_after_drop "$slot"
        return 0
    fi
    end_session "$slot" "$tag" fast
}

# Build playlist.m3u (central-cache paths) from a queue JSON, priming the first
# LAZY_PRIME_COUNT tracks synchronously and recording the remainder to
# .bg_remaining for spawn_bg_downloader. PURE w.r.t. mpv — no IPC, no fork.
# Reused by Unit E (membership reconcile). Returns 1 if nothing primed.
#   args: slot name queue_json shuffle
rebuild_playlist_from_queue() {
    # `bumper_url` is optional and defaults empty: a membership reconcile
    # rebuilding this playlist mid-session must NOT re-prepend the lead-in,
    # which is why it is a parameter here rather than read from config.
    local slot="$1" name="$2" queue_json="$3" shuffle="${4:-false}" bumper_url="${5:-}"
    local dir; dir="$(slot_dir "$slot")"
    local playlist_tmp="$dir/playlist.m3u.tmp"
    mkdir -p "$dir"

    local count
    count=$(echo "$queue_json" | jq '.items | length')

    # Build the canonical track order (shuffled if requested). We shuffle
    # INDEX positions so the prime loop and the background downloader walk
    # tracks in the same order — the playlist appears in shuffled order
    # from track 1.
    # NOTE: read loop (not mapfile) for bash 3.2 portability — the macOS dev box
    # used to source this in tests ships bash 3.2 which lacks mapfile.
    local -a ordered_indices=()
    local _oi
    if bool_enabled "$shuffle"; then
        while IFS= read -r _oi; do ordered_indices+=("$_oi"); done < <(seq 0 $((count - 1)) | shuf)
        log "$name" "Shuffled playlist order (shuf/urandom)"
    else
        while IFS= read -r _oi; do ordered_indices+=("$_oi"); done < <(seq 0 $((count - 1)))
    fi

    # Extract per-track metadata in ONE jq pass, then order it. This used to
    # fork `echo | jq` three times per track plus tr and sed: a 350-track
    # playlist spent ~4 minutes here before the first note (2026-12-01, the
    # 10-SYNC bulb with Gentle Christmas). One jq call takes well under a second.
    # Fields are joined by the ASCII unit separator, not a tab: IFS whitespace
    # would collapse an empty field and shift the ones after it.
    local -a all_ids=() all_urls=() all_titles=()
    local _id _url _title
    while IFS=$'\x1f' read -r _id _url _title; do
        [[ -z "$_title" || "$_title" == "null" ]] && _title="$_id"
        all_ids+=("$_id")
        all_urls+=("${API_BASE}${_url}")
        all_titles+=("$_title")
    done < <(jq -r '.items[] | [
            (.contentId | tostring | sub("plex:"; "")),
            (.mediaUrl | tostring),
            (.title | tostring | gsub("[\t\n\r\u001f]"; " ") | gsub("  +"; " "))
        ] | join("\u001f")' <<< "$queue_json")

    local -a track_ids=() track_urls=() track_titles=()
    local orig_idx
    for orig_idx in "${ordered_indices[@]}"; do
        track_ids+=("${all_ids[$orig_idx]}")
        track_urls+=("${all_urls[$orig_idx]}")
        track_titles+=("${all_titles[$orig_idx]}")
    done

    # THE LEAD-IN BUMPER goes to the head of the list, after the shuffle has
    # already decided the order — that is the whole point of it: a fixed way in,
    # whatever random order follows. A copy already inside the queue is removed
    # so the track is not heard twice in the first few minutes.
    #
    # A bumper that cannot be fetched is not fatal. Silence beats refusing to
    # play someone's bedtime music because one lead-in track 404'd.
    if [[ -n "$bumper_url" ]]; then
        local bumper_json b_id b_path b_title
        if bumper_json=$(curl_api "$bumper_url") && is_valid_queue_json "$bumper_json"; then
            b_id=$(jq -r '.items[0].contentId // ""' <<< "$bumper_json" | sed 's/plex://')
            b_path=$(jq -r '.items[0].mediaUrl // ""' <<< "$bumper_json")
            b_title=$(jq -r '.items[0].title // ""' <<< "$bumper_json" | tr '\t\n\r' '   ')
            if [[ -n "$b_id" && -n "$b_path" && "$b_id" != "null" ]]; then
                local -a keep_ids=() keep_urls=() keep_titles=()
                local k
                for ((k=0; k<${#track_ids[@]}; k++)); do
                    [[ "${track_ids[$k]}" == "$b_id" ]] && continue
                    keep_ids+=("${track_ids[$k]}")
                    keep_urls+=("${track_urls[$k]}")
                    keep_titles+=("${track_titles[$k]}")
                done
                track_ids=("$b_id" ${keep_ids[@]+"${keep_ids[@]}"})
                track_urls=("${API_BASE}${b_path}" ${keep_urls[@]+"${keep_urls[@]}"})
                track_titles=("${b_title:-$b_id}" ${keep_titles[@]+"${keep_titles[@]}"})
                # Marks the bumper for removal once it has been heard, so the
                # looping playlist does not serve it again every lap.
                echo "$b_id" > "$dir/.bumper_pending"
                logev "$name" bumper.leading slot="$slot" plex_id="$b_id"
            fi
        else
            log "$name" "bumper fetch failed ($bumper_url); playing the queue without it"
            logev "$name" bumper.fetch_failed slot="$slot"
        fi
    else
        rm -f "$dir/.bumper_pending"
    fi

    local total=${#track_ids[@]}

    # Phase 1: synchronously prime the first LAZY_PRIME_COUNT tracks into the
    # CENTRAL cache via get_cached_path, writing their central paths to the
    # playlist. Skip (don't abort) any track that can't be cached.
    local primed=0 target_prime=$((LAZY_PRIME_COUNT < total ? LAZY_PRIME_COUNT : total))
    local strict_primary=false
    if has_profile "$slot" && [[ "$(profile_phase "$slot")" != fallback ]]; then
        strict_primary=true
        target_prime=$total
    elif has_profile "$slot"; then
        target_prime=$total
    fi
    echo "#EXTM3U" > "$playlist_tmp"
    local i cpath
    for ((i=0; i<total && primed<target_prime; i++)); do
        if cpath=$(get_cached_path "${track_ids[$i]}" "${track_urls[$i]}" "$name"); then
            printf '#EXTINF:-1,%s\n%s\n' "${track_titles[$i]}" "$cpath" >> "$playlist_tmp"
            primed=$((primed+1))
        else
            logev "$name" prime.skip plex_id="${track_ids[$i]}" reason=cache_fail
            if [[ "$strict_primary" == true ]]; then
                rm -f "$playlist_tmp"
                return 1
            fi
        fi
    done
    local first_pending_idx=$i

    if (( primed == 0 )); then
        log "$name" "No primed tracks; queue produced no playable files"
        rm -f "$playlist_tmp"
        return 1
    fi

    mv "$playlist_tmp" "$dir/playlist.m3u"

    # Record the membership baseline at the same atomic point as the playlist
    # swap. This is what the membership self-heal tier (Unit E) diffs against:
    # priming establishes the baseline so the first membership tick is a no-op
    # when the server-side queue hasn't drifted.
    queue_membership_hash "$queue_json" > "$dir/.membership"

    # Record the remaining tracks (tab-separated: plex_id, url, title) for the
    # background downloader. Written fresh every rebuild so a re-shuffle or
    # content change supersedes the prior remainder.
    : > "$dir/.bg_remaining"
    local j
    for ((j=first_pending_idx; j<total; j++)); do
        printf '%s\t%s\t%s\n' \
            "${track_ids[$j]}" "${track_urls[$j]}" "${track_titles[$j]}" \
            >> "$dir/.bg_remaining"
    done
    [[ -s "$dir/.bg_remaining" ]] || rm -f "$dir/.bg_remaining"

    logev "$name" playlist.primed primed=$primed total=$total
    log "$name" "Playlist primed: $primed of $total tracks (rest will stream in background)"
}

fetch_and_cache() {
    # Prime-only: fetch the queue, validate, then build playlist.m3u with the
    # first LAZY_PRIME_COUNT tracks cached synchronously (rest recorded to
    # .bg_remaining). Does NOT fork the background downloader — that now happens
    # in start_playback AFTER mpv is up, so the bg's playlist appends can be
    # reconciled into a live mpv instead of racing a not-yet-existent socket.
    local slot="$1" name="$2" queue_url="$3" shuffle="${4:-false}" bumper_url="${5:-}"
    local dir; dir="$(slot_dir "$slot")"

    mkdir -p "$dir"

    # Kill any prior background downloader for this slot before rewriting the
    # playlist — otherwise it'd race with the new shuffle/content.
    if [[ -f "$dir/downloader.pid" ]]; then
        local old_pid
        old_pid=$(cat "$dir/downloader.pid" 2>/dev/null)
        if [[ -n "$old_pid" ]] && kill -0 "$old_pid" 2>/dev/null; then
            kill "$old_pid" 2>/dev/null || true
            log "$name" "killed prior bg downloader pid=$old_pid"
        fi
        rm -f "$dir/downloader.pid"
    fi

    local queue_json
    if ! queue_json=$(curl_api "$queue_url"); then
        if [[ -f "$dir/playlist.m3u" ]] && { ! has_profile "$slot" ||
            [[ "$(cat "$dir/.playlist_queue" 2>/dev/null)" == "$queue_url" ]]; }; then
            log "$name" "API unavailable, using cached playlist"
            return 0
        fi
        log "$name" "No API and no cached playlist, nothing to play"
        return 1
    fi

    if ! is_valid_queue_json "$queue_json"; then
        log "$name" "Queue response was not valid JSON items payload"
        return 1
    fi
    log "$name" "Fetched queue from API"

    # A cast's `start=` in order: the backend keeps the order and names the
    # start item by `startIndex` (shuffled, it already put it first). The
    # prime and the download begin there (so it plays first, at once), and the
    # natural order is recorded in .playlist_order: once the download is done
    # the playlist is put back in that order around the playing track
    # (playlist_restore_order), so it runs on to the real end. Only for a URL
    # that asked: a configured book queue's own startIndex is left to the
    # resume state.
    rm -f "$dir/.playlist_order"
    if [[ "$queue_url" =~ [?\&]start= ]]; then
        local _si
        _si=$(jq -r '.startIndex // 0' <<< "$queue_json" 2>/dev/null)
        if [[ "$_si" =~ ^[0-9]+$ ]] && (( _si > 0 )); then
            jq -r '.items[].contentId | tostring | sub("plex:"; "")' <<< "$queue_json" > "$dir/.playlist_order"
            queue_json=$(jq -c --argjson i "$_si" \
                'if $i < (.items | length) then .items = (.items[$i:] + .items[:$i]) | .startIndex = 0 else . end' \
                <<< "$queue_json")
            logev "$name" playlist.start_rotated index="$_si"
        fi
    fi

    rebuild_playlist_from_queue "$slot" "$name" "$queue_json" "$shuffle" "$bumper_url" || return 1
    # Record the queue that built this playlist so a warm reconnect (same queue,
    # within WARM_REUSE_WINDOW) can reuse playlist.m3u instead of re-fetching +
    # rebuilding. See warm_reconnect_ok / start_playback.
    printf '%s' "$queue_url" > "$dir/.playlist_queue" 2>/dev/null || true
}

# Fork the background downloader for the remaining tracks recorded in
# .bg_remaining. Each track is cached via get_cached_path (central cache) and
# its central path is APPENDED to playlist.m3u (file), then — best-effort,
# guarded by socket presence — appended into mpv's live in-memory list via
# `loadfile append` so a cold queue gains variety during the download instead
# of looping only the primed subset. The authoritative full-list sync is still
# a single position-preserving loadlist replace once .bg_done is touched (see
# start_playback), which closes the warm-cache subset-loop race. On finish:
# rm .bg_remaining/downloader.pid, touch .bg_done, emit bg.complete.
# Put playlist.m3u back in the queue's natural order (.playlist_order, one id
# per line, written for a cast that named a `start`). Entries not in the order
# (a bumper) stay first. The reconcile that follows (.bg_done) keeps the
# playing track and its position.
playlist_restore_order() { # slot
    local dir; dir="$(slot_dir "$1")"
    [[ -s "$dir/.playlist_order" && -f "$dir/playlist.m3u" ]] || return 0
    awk -v OFS='\t' '
        NR == FNR { rank[$0] = FNR; next }
        /^#EXTM3U/ { next }
        /^#EXTINF/ { inf = $0; next }
        /^[[:space:]]*$/ { next }
        /^#/ { next }
        { id = $0; sub(/.*\//, "", id); sub(/\.[^.]*$/, "", id)
          r = (id in rank) ? rank[id] : 0; n++
          print r, n, inf, $0; inf = "" }' "$dir/.playlist_order" "$dir/playlist.m3u" \
      | sort -t $'\t' -k1,1n -k2,2n \
      | awk -F '\t' 'BEGIN { print "#EXTM3U" } { if ($3 != "") print $3; print $4 }' \
      > "$dir/playlist.m3u.ordered" && mv "$dir/playlist.m3u.ordered" "$dir/playlist.m3u"
    rm -f "$dir/.playlist_order"
    logev "$1" playlist.order_restored
}

spawn_bg_downloader() {
    local slot="$1" name="$2" dir; dir="$(slot_dir "$slot")"
    [[ -s "$dir/.bg_remaining" ]] || { playlist_restore_order "$slot"; touch "$dir/.bg_done"; return 0; }
    ( exec 9>&-; set +e
      local plex_id url title cpath
      while IFS=$'\t' read -r plex_id url title; do
          if cpath=$(get_cached_path "$plex_id" "$url" "$name"); then
              printf '#EXTINF:-1,%s\n%s\n' "$title" "$cpath" >> "$dir/playlist.m3u"
              # Incremental: extend mpv's in-memory list live so a cold queue
              # gains variety during download instead of looping the primed
              # subset. Safe here because bg is forked AFTER the socket is up.
              # Best-effort: the authoritative full-list sync is the final
              # loadlist-replace reconcile in start_playback.
              if [[ -S "$dir/mpv-socket" ]]; then
                  mpv_ipc "$dir/mpv-socket" "{\"command\":[\"loadfile\",\"$cpath\",\"append\"]}" >/dev/null 2>&1 || true
              fi
          else
              logev "$name" bg.skip plex_id="$plex_id" reason=cache_fail
          fi
      done < "$dir/.bg_remaining"
      rm -f "$dir/.bg_remaining"
      # Restore the order while downloader.pid still names this process, so a
      # newer cast's fetch_and_cache can still kill it first; otherwise its mv
      # could overwrite the playlist the newer cast has just written.
      playlist_restore_order "$slot"
      rm -f "$dir/downloader.pid"
      touch "$dir/.bg_done"
      logev "$name" bg.complete file_count="$(grep -c '^/' "$dir/playlist.m3u" 2>/dev/null || echo 0)"
    ) &
    echo $! > "$dir/downloader.pid"
    logev "$name" bg.spawned pid=$!
}

reload_mpv_playlist() {
    local slot="$1" name="$2"
    local dir=$(slot_dir "$slot")
    local socket="$dir/mpv-socket"

    if [[ ! -S "$socket" ]]; then
        log "$name" "reload_mpv_playlist: no socket at $socket, mpv not running"
        return 1
    fi

    # Explicit "replace" flag — mpv's loadlist default has varied across
    # versions (older mpv defaults to append-play). With "replace" we
    # guarantee mpv discards its current in-memory list and loads the
    # file fresh, so file and mpv stay in sync.
    local response
    response=$(echo "{\"command\":[\"loadlist\",\"$dir/playlist.m3u\",\"replace\"]}" \
        | socat - "$socket" 2>&1) || {
        log "$name" "reload_mpv_playlist: socat failed: $response"
        return 1
    }

    if echo "$response" | grep -q '"error":"success"'; then
        log "$name" "Reloaded playlist in mpv (replace)"
    else
        log "$name" "reload_mpv_playlist: mpv response not success: $response"
        return 1
    fi
}

# === mpv-IPC + playlist-reconcile helpers (Unit D1) =========================
# These are the verified-IPC building blocks the race fix (Unit D2) wires into
# start_playback. Each uses the same socat/jq style as reload_mpv_playlist
# above. They are deliberately small and side-effect-free except where noted,
# so they can be tested in isolation against a fake mpv socket.

# Poll until the mpv IPC socket is live (0) or the timeout lapses (1).
# 0.2s steps * (timeout*5) iterations == timeout seconds total.
wait_for_mpv_socket() { # dir timeout_sec -> 0 when socket is live
    local socket="$1/mpv-socket" timeout="${2:-5}" waited=0
    while (( waited < timeout*5 )); do
        [[ -S "$socket" ]] && return 0
        sleep 0.2; waited=$((waited+1))
    done
    [[ -S "$socket" ]]
}

# Send a JSON command, print the raw response, return 0 iff mpv reports success.
mpv_ipc() { # socket json -> prints raw response; returns 0 iff "error":"success"
    local socket="$1" json="$2" resp
    [[ -S "$socket" ]] || return 1
    resp=$(echo "$json" | socat - "$socket" 2>/dev/null) || return 1
    echo "$resp"
    echo "$resp" | grep -q '"error":"success"'
}

# Current number of entries mpv has loaded (0 if unavailable).
mpv_playlist_count() { # socket -> integer (0 if unavailable)
    local socket="$1" r
    r=$(echo '{"command":["get_property","playlist-count"]}' | socat - "$socket" 2>/dev/null | jq -r '.data // 0') || r=0
    echo "${r:-0}"
}

# plex_id (basename minus .mp3) of the entry mpv is currently on, or empty.
mpv_current_plexid() { # socket -> plex_id of current entry, or empty
    local socket="$1" path
    path=$(echo '{"command":["get_property","path"]}' | socat - "$socket" 2>/dev/null | jq -r '.data // empty')
    [[ -n "$path" ]] && basename "$path" .mp3 || true
}

# Read a single mpv property's .data (empty on failure). Thin wrapper used by
# the watchdog stall detector to sample time-pos / pause.
mpv_get_prop() { # socket prop -> prints .data or empty
    local socket="$1" prop="$2"
    echo "{\"command\":[\"get_property\",\"$prop\"]}" | socat - "$socket" 2>/dev/null | jq -r '.data // empty'
}

# Best-effort current-track tags from the LIVE mpv via IPC. NO network, NO cache
# dependency: media-title is mpv's resolved display title; artist/album come
# from the file's embedded tags (empty when absent). Tab-separated so values may
# contain spaces. Used to enrich the track.start timeline so events carry the
# human-readable track, not just the plex_id.
mpv_track_tags() { # socket -> "<title>\t<artist>\t<album>"
    local socket="$1" title artist album
    title=$(mpv_get_prop "$socket" media-title)
    artist=$(mpv_get_prop "$socket" metadata/by-key/artist)
    album=$(mpv_get_prop "$socket" metadata/by-key/album)
    printf '%s\t%s\t%s' "$title" "$artist" "$album"
}

# The audio sink this mpv is ACTUALLY configured to output to, plus whether that
# sink is currently present in mpv's live device list. CRITICAL for detecting
# cross-routing: when a BT headset disconnects WITHOUT the daemon tearing down
# its mpv (a missed gdbus disconnect), mpv keeps its --audio-device string but
# that bluez_output sink is gone from PipeWire, so the stream is rerouted to
# whatever sink survives — i.e. one slot's audio plays on ANOTHER slot's
# headset. present=0 means "this slot's intended output is gone; audio (if any)
# is landing elsewhere" — the signal the per-slot track timeline alone cannot
# give. NO network; one extra IPC round-trip, only at track boundaries.
mpv_output_sink() { # socket -> "<audio-device>\t<present 1|0>"
    local socket="$1" dev list present=0
    dev=$(mpv_get_prop "$socket" audio-device)
    if [[ -n "$dev" ]]; then
        list=$(echo '{"command":["get_property","audio-device-list"]}' \
            | socat - "$socket" 2>/dev/null | jq -r '.data[]?.name // empty' 2>/dev/null)
        grep -qxF "$dev" <<< "$list" && present=1
    fi
    printf '%s\t%d' "$dev" "$present"
}

# PURE predicate (Unit F Part 2): has playback stalled between two watchdog
# ticks? Stalled iff NOT paused AND both samples are present AND time-pos did
# not advance (prev == cur). Conservative: a paused player or any missing sample
# is NEVER a stall, so we never fight a user pause or a transient IPC miss.
pos_stalled() { # prev cur paused -> 0 stalled / 1 not
    local prev="$1" cur="$2" paused="$3"
    [[ "$paused" == "true" ]] && return 1
    [[ -z "$prev" || -z "$cur" ]] && return 1
    [[ "$prev" == "$cur" ]] && return 0
    return 1
}

# PURE: 0-based index of the m3u entry whose basename (minus .mp3) == plex_id,
# or -1. No socket. Skips #-comments and blank lines. Extracted for testability.
playlist_index_of() { # playlist_file plex_id -> prints index or -1
    local file="$1" want="$2" i=0 line
    [[ -f "$file" ]] || { echo -1; return; }
    while IFS= read -r line; do
        [[ "$line" == \#* || -z "$line" ]] && continue
        [[ "$(basename "$line" .mp3)" == "$want" ]] && { echo "$i"; return; }
        i=$((i+1))
    done < "$file"
    echo -1
}

# PURE: prints the file path of the Nth (0-based) media entry in an m3u, or
# empty when the index is out of range. Skips #-comments and blank lines.
playlist_file_at() { # playlist_file index -> path or empty
    local file="$1" want="$2" i=0 line
    [[ -f "$file" ]] || return 0
    while IFS= read -r line; do
        [[ "$line" == \#* || -z "$line" ]] && continue
        if (( i == want )); then printf '%s' "$line"; return 0; fi
        i=$((i+1))
    done < "$file"
}

# Duration (seconds, float) of an audio file via ffprobe, or empty when it can't
# be determined. Wrapped in its own function so tests can stub it without real
# media. Failures are non-fatal (the caller treats "unknown" conservatively).
track_duration() { # file -> seconds or empty
    local f="$1"
    [[ -n "$f" && -f "$f" ]] || return 0
    ffprobe -v error -show_entries format=duration -of csv=p=0 "$f" 2>/dev/null || true
}

# Clamp a saved (track,pos) resume pair against the LIVE playlist so mpv is
# never launched with --start=+POS past a track's end. mpv applies --start to
# every file, so a position past EOF makes it burn through the whole list,
# "Errors when loading file", exit immediately — and the watchdog then
# crash-loops the slot, which plays nothing while the headset is "connected"
# (observed on red/slot 1: state.json pos=4847 on a 75s track 0 after a
# playlist rebuild). Rules: an out-of-range / non-numeric track index restarts
# at "0 0"; a position at/after the resolved track's duration resets pos to 0;
# an undeterminable duration keeps the saved pos (don't silently lose resume).
# Prints "track pos". See tests/test_sanitize_resume.sh.
sanitize_resume() { # playlist_file track pos -> "track pos"
    local file="$1" track="${2:-0}" pos="${3:-0}"
    local count=0
    [[ -f "$file" ]] && count="$(grep -c '^/' "$file" 2>/dev/null || echo 0)"
    if ! [[ "$track" =~ ^[0-9]+$ ]] || (( track < 0 || track >= count )); then
        echo "0 0"; return
    fi
    # jq/ffmpeg can persist a mathematically-zero position as -0.000000.
    # Passing that through produces mpv's invalid --start=+-0.000000 and an
    # immediate exit, which the watchdog otherwise mistakes for a media crash.
    if [[ "$pos" =~ ^-([0-9]+([.][0-9]+)?)$ ]]; then
        echo "$track 0"; return
    fi
    if [[ "$pos" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
        local f dur; f="$(playlist_file_at "$file" "$track")"
        dur="$(track_duration "$f")"
        if [[ "$dur" =~ ^[0-9]+([.][0-9]+)?$ ]] && awk "BEGIN{exit !($pos >= $dur)}"; then
            echo "$track 0"; return
        fi
    fi
    echo "$track $pos"
}

# Reload playlist.m3u into mpv (replace) while keeping the current track if it
# survives the new list. loadlist resets pos to 0, so we re-seek to the
# surviving entry's new index. Logs a reconcile.loadlist event.
# A bumper leads the window in ONCE. The playlist loops forever, so left in
# place the lead-in would come back every lap — roughly every two hours, through
# the night, which is worse than not having one at all.
#
# So it is dropped the moment mpv moves past it: rewrite the playlist without it
# and reload in place, preserving the track and position that are already
# playing. Runs from the watchdog, which is already talking to this socket.
# No-op for every slot with no bumper, which is nearly all of them.
drop_bumper_if_passed() { # slot name
    local slot="$1" name="$2" dir; dir="$(slot_dir "$slot")"
    [[ -f "$dir/.bumper_pending" ]] || return 0
    local socket="$dir/mpv-socket"
    [[ -S "$socket" ]] || return 0

    local pos; pos="$(mpv_get_prop "$socket" playlist-pos)"
    [[ "$pos" =~ ^[0-9]+$ ]] || return 0
    (( pos < 1 )) && return 0

    local b_id; b_id="$(cat "$dir/.bumper_pending" 2>/dev/null)"
    rm -f "$dir/.bumper_pending"
    [[ -n "$b_id" ]] || return 0
    [[ -f "$dir/playlist.m3u" ]] || return 0

    # Strip the bumper's #EXTINF/path pair. A path is identified the same way
    # playlist_index_of does it — basename minus .mp3 IS the plex id — so this
    # cannot accidentally match a title that happens to contain the digits.
    local tmp="$dir/playlist.m3u.bumperdrop"
    awk -v id="$b_id" '
        /^#EXTM3U/ { print; next }
        /^#EXTINF/ { ext = $0; next }
        /^[[:space:]]*$/ { next }
        {
            path = $0
            n = split(path, parts, "/")
            base = parts[n]
            sub(/\.mp3$/, "", base)
            if (base != id) { if (ext != "") print ext; print path }
            ext = ""
        }
    ' "$dir/playlist.m3u" > "$tmp" 2>/dev/null || { rm -f "$tmp"; return 0; }

    # Never leave a slot with an empty playlist: if the bumper was somehow the
    # only entry, keep what was there and let the queue refresh sort it out.
    if ! grep -qE '^/' "$tmp" 2>/dev/null; then
        rm -f "$tmp"
        logev "$name" bumper.drop_skipped slot="$slot" reason=would_empty_playlist
        return 0
    fi
    mv "$tmp" "$dir/playlist.m3u"
    loadlist_replace_preserving_pos "$slot" "$name" || true
    logev "$name" bumper.dropped slot="$slot" plex_id="$b_id"
}

loadlist_replace_preserving_pos() { # slot name -> 0 on reconcile, 1 on skip/fail
    local slot="$1" name="$2" dir; dir="$(slot_dir "$slot")"
    local socket="$dir/mpv-socket"
    [[ -S "$socket" ]] || { logev "$name" reconcile.skip slot="$slot" reason=no_socket; return 1; }
    local cur_id before cur_pos; cur_id="$(mpv_current_plexid "$socket")"; before="$(mpv_playlist_count "$socket")"
    # Capture the in-track time BEFORE the reload — loadlist replace resets both
    # playlist-pos AND time-pos to 0, so without this the surviving track would
    # audibly restart at 0:00 on every reconcile.
    cur_pos="$(mpv_get_prop "$socket" time-pos)"
    mpv_ipc "$socket" "{\"command\":[\"loadlist\",\"$dir/playlist.m3u\",\"replace\"]}" >/dev/null || {
        logev "$name" reconcile.fail slot="$slot" reason=loadlist; return 1; }
    local idx; idx="$(playlist_index_of "$dir/playlist.m3u" "$cur_id")"
    if (( idx >= 0 )); then
        mpv_ipc "$socket" "{\"command\":[\"set_property\",\"playlist-pos\",$idx]}" >/dev/null || true
        # Restore the in-track position so the surviving track keeps playing from
        # where it was instead of restarting. Best-effort: only on a positive
        # numeric sample; mpv clamps an at-EOF seek to the track end.
        if [[ "$cur_pos" =~ ^[0-9]+([.][0-9]+)?$ ]] && awk "BEGIN{exit !($cur_pos > 0.5)}"; then
            mpv_ipc "$socket" "{\"command\":[\"seek\",$cur_pos,\"absolute\"]}" >/dev/null || true
        fi
    fi
    local after; after="$(mpv_playlist_count "$socket")"
    logev "$name" reconcile.loadlist slot="$slot" mpv_count="${before}-${after}" cur_track_survived="$([[ $idx -ge 0 ]] && echo true || echo false)" preserved_pos="${cur_pos:-}"
}

# Resume flags for a start. On a public slot, a reconnect inside a cast that has
# already played (armed + played) picks up at the saved track and position whatever the
# device's resume flags say: the flags are for a fresh start, and a speaker that
# dropped for a minute should not restart the cast at track 1. A fresh cast
# (played: false) follows the flags; private slots always do.
#   args: slot resume_queue resume_track -> "<rq> <rt>"
effective_resume_flags() {
    local slot="$1" rq="$2" rt="$3"
    if [[ "$(device_class "$(cast_device_json "$slot")")" == "public" ]] \
        && is_armed_for_play "$slot" && [[ "$(armed_field "$slot" played)" == "true" ]]; then
        rq=true; rt=true
    fi
    echo "$rq $rt"
}

# Where a mid-cast reconnect resumes in the playlist as it is now. A cold
# reconnect rebuilds (and may reshuffle) the playlist, so the saved index can
# point at another song: find the saved track's plex id (state.json track_id)
# instead. Gone from the new list -> its first track at 0. No id saved (older
# state.json) -> the index as before.
#   args: slot_dir track pos -> "track pos"
resume_index_by_id() {
    local dir="$1" track="$2" pos="$3" tid idx
    tid=$(jq -r '.track_id // empty' "$dir/state.json" 2>/dev/null)
    [[ -n "$tid" ]] || { echo "$track $pos"; return; }
    idx=$(playlist_index_of "$dir/playlist.m3u" "$tid")
    if [[ "$idx" =~ ^[0-9]+$ ]]; then echo "$idx $pos"; else echo "0 0"; fi
}

start_playback() {
    local slot="$1" name="$2" mac="$3" queue="$4" shuffle="$5" resume_queue="${6:-true}" resume_track="${7:-true}" bumper="${8:-}"
    local dir=$(slot_dir "$slot")
    local start_track=0 start_pos=0 _mid_cast=no
    local audio_device
    local load_scripts="no"
    local profile_state="" profile_session_id="" profile_start_phase="" profile_args=() loop_playlist=inf

    # Guardrail 1: per-slot lock prevents concurrent start_playback calls
    # (gdbus connect handler + watchdog can both fire at once). Without
    # this, two callers each pass the "is mpv alive?" check and each
    # spawn an mpv, resulting in overlapping audio streams to the same
    # BT sink.
    mkdir -p "$dir"
    exec 9>"$dir/playback.lock"
    if ! flock -n 9; then
        log "$name" "start_playback skipped: another call already in progress"
        exec 9>&-
        return 0
    fi

    if has_profile "$slot"; then
        profile_state=$(profile_policy "$slot" ensure) || { exec 9>&-; return 1; }
        if [[ "$(jq -r '.allowed' <<< "$profile_state")" != true ]]; then
            exec 9>&-
            return 0
        fi
        local dev
        dev=$(jq -c --argjson s "$slot" '.devices[] | select(.slot == $s)' "$CONFIG_FILE")
        queue=$(selected_queue "$dev"); shuffle=$(selected_shuffle "$dev"); bumper=""
        resume_queue=false
        if profile_resume_allowed "$slot" "$profile_state"; then resume_queue=true; fi
        resume_track="$resume_queue"
        if [[ "$(jq -r '.phase' <<< "$profile_state")" == primary ]]; then loop_playlist=no; fi
        profile_session_id=$(jq -r '.session_id' <<< "$profile_state")
        profile_start_phase=$(jq -r '.phase' <<< "$profile_state")
        profile_args=("--script=$_SCRIPT_DIR/wind_down.lua"
            "--script-opts=wind_down-base=$BASE_DIR,wind_down-slot=$slot,wind_down-session_id=$(jq -r '.session_id' <<< "$profile_state")")
    else
        local _rf
        _rf=$(effective_resume_flags "$slot" "$resume_queue" "$resume_track")
        if [[ "$_rf" != "$resume_queue $resume_track" ]]; then
            logev "$name" resume.mid_cast flags="$resume_queue,$resume_track"
        fi
        read -r resume_queue resume_track <<< "$_rf"
        # An armed play that carried its own shuffle was ordered by the backend.
        is_armed_for_play "$slot" && shuffle=$(effective_shuffle "$slot" "$shuffle")
        # Mid-cast reconnect on a public slot: resume by the song, not the index.
        [[ "$(device_class "$(cast_device_json "$slot")")" == "public" ]] \
            && is_armed_for_play "$slot" && [[ "$(armed_field "$slot" played)" == "true" ]] \
            && _mid_cast=yes
    fi

    # Guardrail 2: kill any orphan mpv processes targeting this slot's
    # socket. Catches survivors of crashes or earlier race wins whose
    # pid was overwritten in mpv.pid. The socket path is unique per slot
    # so pkill -f is precise.
    local orphans
    orphans=$(pgrep -f "input-ipc-server=$dir/mpv-socket" 2>/dev/null || true)
    if [[ -n "$orphans" ]]; then
        log "$name" "killing orphan mpv pid(s): $(echo $orphans | tr '\n' ' ')"
        echo "$orphans" | xargs -r kill 2>/dev/null || true
        sleep 0.3
        # Force-kill anything that survived SIGTERM
        echo "$orphans" | xargs -r kill -9 2>/dev/null || true
    fi
    rm -f "$dir/mpv-socket"

    # Warm reconnect: if this is a quick reconnect for the same queue (BT flap),
    # reuse the cached playlist instead of the cold API fetch + rebuild + bg
    # re-download. Still inside the lock, so no drift risk. Falls through to the
    # cold path for anything that isn't a fresh, same-queue, fully-downloaded
    # reuse. The membership/refresh loops reconcile any drift once mpv is up.
    local warm=0
    if warm_reconnect_ok "$slot" "$queue"; then
        warm=1
        log "$name" "warm reconnect — reusing cached playlist (skipping queue refetch/rebuild)"
        logev "$name" playlist.warm_reuse slot="$slot"
    # Guardrail 3: fetch_and_cache must run INSIDE the lock. Previously
    # callers ran `fetch_and_cache && start_playback`, but that lets a
    # losing-the-flock caller still rewrite playlist.m3u with their own
    # shuffle while the winning caller's mpv has already loaded the
    # earlier content — producing playlist drift (mpv plays one order,
    # file shows another).
    elif ! fetch_and_cache "$slot" "$name" "$queue" "$shuffle" "$bumper"; then
        log "$name" "fetch_and_cache failed; not starting mpv"
        exec 9>&-
        return 1
    fi

    if ! audio_device=$(resolve_audio_device "$mac"); then
        log "$name" "No audio sink became ready for $mac; refusing to start with auto routing"
        exec 9>&-
        return 1
    fi

    if ! has_profile "$slot" && media_control_connected "$mac"; then
        load_scripts="yes"
        log "$name" "MediaControl active for $mac; enabling MPRIS export"
    else
        log "$name" "MediaControl inactive for $mac; disabling MPRIS export for this slot"
    fi

    if [[ -f "$dir/state.json" ]]; then
        if bool_enabled "$resume_queue"; then
            start_track=$(jq -r '.track // 0' "$dir/state.json")
        fi
        if bool_enabled "$resume_track"; then
            start_pos=$(jq -r '.position // 0' "$dir/state.json")
        fi
        if [[ "${_mid_cast:-no}" == yes ]]; then
            read -r start_track start_pos <<< "$(resume_index_by_id "$dir" "$start_track" "$start_pos")"
        fi
        # Clamp the saved resume against the live playlist. After a playlist
        # rebuild the saved track index can be gone, or the saved position can
        # exceed the new track's duration — either makes mpv seek past EOF and
        # exit immediately, and the watchdog then crash-loops the slot so it
        # plays nothing while "connected". See sanitize_resume + tests.
        local _safe _st _sp
        _safe="$(sanitize_resume "$dir/playlist.m3u" "$start_track" "$start_pos")"
        read -r _st _sp <<< "$_safe"
        if [[ "$_st" != "$start_track" || "$_sp" != "$start_pos" ]]; then
            logev "$name" resume.clamped from_track="$start_track" from_pos="$start_pos" to_track="$_st" to_pos="$_sp"
            start_track="$_st"; start_pos="$_sp"
        fi
        log "$name" "Resuming: track=$start_track pos=$start_pos"
        logev "$name" resume track="$start_track" pos="$start_pos"
    fi

    log "$name" "Using audio device: $audio_device"

    # Volume cap per device. See P4 design — sink stays pinned at 100%
    # (BlueZ absolute-volume forwarding is disabled at the system level),
    # mpv's internal volume is the only thing affecting output level.
    # --volume-max enforces a HARD ceiling even if avrcp_dispatch or the
    # /play API tries to push past it.
    local vol_default vol_min vol_max
    read -r vol_default vol_min vol_max <<< "$(slot_volume "$slot")"
    : "${vol_default:=60}" "${vol_min:=0}" "${vol_max:=100}"
    # A volume sent with the play (`/api/play` or a scheduled fire) is the
    # start volume, inside the slot's bounds. Before 2026-12-01 it was applied
    # only when mpv was already running, so a play that woke the speaker
    # started at the slot default instead of the volume asked for.
    vol_max=$(slot_ceiling "$slot" "$vol_max")
    local armed_vol
    armed_vol=$(armed_start_volume "$slot" "$vol_min" "$vol_max")
    [[ -n "$armed_vol" ]] && vol_default="$armed_vol"

    # Spawn mpv in a subshell that closes FD 9 — without this, mpv
    # inherits the lock fd and keeps the flock held until it dies,
    # blocking all future start_playback calls.
    # Note: mpv's --volume-max is for AMPLIFICATION above 100% (min 100,
    # default 130), NOT a clamp below — passing < 100 makes mpv exit
    # immediately. Volume capping is enforced by avrcp_dispatch.py and
    # the /play API instead, with mpv launched at the configured default.
    # mpv.log: rotate the previous launch's log to mpv.log.1 (so a crash's
    # log survives the next restart's truncation) and raise the message
    # level so demuxer/stream/ao/ffmpeg warnings — the signal for partial or
    # corrupt cache files — are captured. AUDIO-SAFETY: ONLY these two
    # additions (rotate + --msg-level) were made here; no other flag was
    # added, removed, or reordered. Do NOT add --audio-fallback-to-null,
    # PIPEWIRE_PROPS/node.dont-reconnect, or any ao-mute (see README "Audio
    # flow troubleshooting" — that combination silently silences mpv).
    if has_profile "$slot"; then
        profile_state=$(profile_policy "$slot" tick --session-id "$profile_session_id") || { exec 9>&-; return 1; }
        if [[ "$(jq -r '.accepted and .allowed' <<< "$profile_state")" != true ||
              "$(jq -r '.phase' <<< "$profile_state")" != "$profile_start_phase" ]]; then exec 9>&-; return 0; fi
    fi
    [[ -f "$dir/mpv.log" ]] && mv "$dir/mpv.log" "$dir/mpv.log.1"
    ( exec 9>&-; exec mpv --no-video --no-terminal \
        --msg-level=all=info,demuxer=warn,stream=warn,ao=warn,ffmpeg=warn \
        --input-ipc-server="$dir/mpv-socket" \
        --playlist="$dir/playlist.m3u" \
        --playlist-start="$start_track" \
        --start="+${start_pos}" \
        --loop-playlist="$loop_playlist" \
        ${profile_args[@]+"${profile_args[@]}"} \
        --pause=no \
        --volume="$vol_default" \
        --load-scripts="$load_scripts" \
        --audio-device="$audio_device" 2>"$dir/mpv.log" ) &

    echo $! > "$dir/mpv.pid"
    if [[ -n "$profile_state" ]]; then profile_record_player "$slot" "$profile_state"; fi
    log "$name" "mpv started (pid $!)"
    logev "$name" mpv.start pid=$! resume_track="$start_track" resume_pos="$start_pos"
    # An override that has reached mpv is live: from here only its own clock
    # may end it, so a later BT flap can't be mistaken for a stuck arm.
    mark_armed_played "$slot"

    sleep 2
    if ! kill -0 "$!" 2>/dev/null; then
        log "$name" "mpv exited immediately after launch"
        logev "$name" mpv.exit_immediate slot="$slot"
        rm -f "$dir/mpv.pid" "$dir/mpv-socket"
        exec 9>&-
        return 1
    fi

    # Force-unpause: some headsets (or mpv-mpris reacting to BlueZ
    # MediaPlayer1 state) send a pause shortly after connect. Override
    # that here so the slot ALWAYS starts in playing state on connect.
    if [[ -S "$dir/mpv-socket" ]]; then
        echo '{"command":["set_property","pause",false]}' \
            | socat - "$dir/mpv-socket" >/dev/null 2>&1 || true
    fi

    # Headset AVRCP buttons → mpv IPC bridge (per-slot)
    start_avrcp_dispatcher "$slot" "$name" "$mac" || true

    # mpv is up; wait for its IPC socket before doing anything that needs it.
    if wait_for_mpv_socket "$dir" 8; then
        logev "$name" mpv.loaded slot="$slot" count="$(mpv_playlist_count "$dir/mpv-socket")"
    else
        logev "$name" mpv.socket_timeout slot="$slot"
    fi
    # Cold path only: playlist.m3u holds just the primed subset, so kick the bg
    # downloader for the rest and reconcile mpv once it finishes. The warm path
    # already loaded the COMPLETE playlist and must NOT run this — removing
    # .bg_done here would break warm-reuse for the next flap, and there's nothing
    # left to download or reconcile.
    if (( warm == 0 )) && ! has_profile "$slot"; then
        rm -f "$dir/.bg_done"
        spawn_bg_downloader "$slot" "$name"
        # One-shot reconcile: when the bg finishes appending the full list to the
        # file, reload it into mpv (position-preserving) so mpv's in-memory list
        # matches the full playlist — closing the warm-cache subset-loop race.
        # exec 9>&- so the long-lived reconcile subshell does NOT hold the FD-9
        # playback lock (it is still open in this parent until the line below).
        ( exec 9>&-; set +e
          for _ in $(seq 1 120); do [[ -f "$dir/.bg_done" ]] && break; sleep 1; done
          rm -f "$dir/.bg_done"
          loadlist_replace_preserving_pos "$slot" "$name"
          logev "$name" playback.reconciled slot="$slot" \
                mpv_count="$(mpv_playlist_count "$dir/mpv-socket")" \
                file_count="$(grep -c '^/' "$dir/playlist.m3u" 2>/dev/null || echo 0)" ) &
    fi

    if has_profile "$slot"; then
        # Profiles use complete snapshots so manual Next always knows the true end.
        touch "$dir/.bg_done"
    fi
    # Release the per-slot playback lock (FD 9). Closing the FD lets a
    # future start_playback acquire flock; the lock file itself stays.
    exec 9>&-
}

stop_all() {
    # Kill background loops if running
    [[ -n "${PROFILE_PID:-}" ]] && kill "$PROFILE_PID" 2>/dev/null || true
    [[ -n "${REFRESH_PID:-}" ]]   && kill "$REFRESH_PID"   2>/dev/null || true
    [[ -n "${WATCHDOG_PID:-}" ]]  && kill "$WATCHDOG_PID"  2>/dev/null || true
    [[ -n "${SCHEDULED_PID:-}" ]] && kill "$SCHEDULED_PID" 2>/dev/null || true
    [[ -n "${SELFCHECK_PID:-}" ]] && kill "$SELFCHECK_PID" 2>/dev/null || true
    [[ -n "${CAST_CHECK_PID:-}" ]] && kill "$CAST_CHECK_PID" 2>/dev/null || true
    [[ -n "${TELEMETRY_SHIP_PID:-}" ]] && kill "$TELEMETRY_SHIP_PID" 2>/dev/null || true
    [[ -n "${TELEMETRY_WINDOW_PID:-}" ]] && kill "$TELEMETRY_WINDOW_PID" 2>/dev/null || true
    [[ -n "${CONNECTIVITY_PID:-}" ]] && kill "$CONNECTIVITY_PID" 2>/dev/null || true
    [[ -n "${CROSS_BLEED_PID:-}" ]] && kill "$CROSS_BLEED_PID" 2>/dev/null || true

    local count idx
    count=$(jq '.devices | length' "$CONFIG_FILE")
    for ((idx=0; idx<count; idx++)); do
        local slot name mac tag
        slot=$(jq -r ".devices[$idx].slot" "$CONFIG_FILE")
        name=$(jq -r ".devices[$idx].name" "$CONFIG_FILE")
        mac=$(jq -r ".devices[$idx].mac" "$CONFIG_FILE")
        tag=$(device_tag "$slot" "$mac" "$name")
        stop_playback "$slot" "$tag"
    done
}

# Background loop: refresh queues for connected devices every REFRESH_INTERVAL.
# Also re-converts devices.yml → JSON cache so config edits are picked up.
refresh_loop() {
    while true; do
        sleep "$REFRESH_INTERVAL"
        refresh_config_cache || true
        local count idx
        count=$(jq '.devices | length' "$CONFIG_FILE" 2>/dev/null) || continue
        for ((idx=0; idx<count; idx++)); do
            local device_json slot name mac tag queue shuffle
            device_json=$(jq -c ".devices[$idx]" "$CONFIG_FILE")
            # A profile playlist is a session snapshot; never reshuffle/reload mid-phase.
            [[ "$(jq -r 'has("wind_down")' <<< "$device_json")" == true ]] && continue
            slot=$(jq -r '.slot' <<< "$device_json")
            name=$(jq -r '.name' <<< "$device_json")
            mac=$(jq -r '.mac' <<< "$device_json")
            tag=$(device_tag "$slot" "$mac" "$name")
            queue=$(selected_queue "$device_json")
            # Armed slots (scheduled fires / POST /api/play) override the
            # device's schedule-correct static queue — identical to the
            # override membership_tick applies. Without this, refresh_loop
            # re-fetched the SCHEDULED queue and clobbered an active override
            # every REFRESH_INTERVAL, while membership_loop yanked it back
            # every MEMBERSHIP_INTERVAL — the two loops fought and an
            # explicit override "reverted" to the scheduled queue on a ~5 min
            # cycle. The .armed.json sentinel keeps the override durable
            # without ever mutating config.
            if is_armed_for_play "$slot"; then
                local armed_queue
                armed_queue=$(armed_field "$slot" "queue")
                [[ -n "$armed_queue" ]] && queue=$(armed_queue_url "$slot")
            fi
            shuffle=$(effective_shuffle "$slot" "$(selected_shuffle "$device_json")")
            bumper=$(selected_bumper "$device_json")
            local dir=$(slot_dir "$slot")

            # Only refresh if mpv is running for this slot. Acquire the
            # per-slot lock around fetch+reload so a concurrent connect
            # or watchdog event can't rewrite playlist.m3u out from
            # under us (which would otherwise cause mpv ↔ file drift:
            # mpv loads X, file gets overwritten to Y, no one reloads).
            if [[ -n "$queue" && -f "$dir/mpv.pid" ]] && kill -0 "$(cat "$dir/mpv.pid")" 2>/dev/null; then
                (
                    mkdir -p "$dir"
                    exec 9>"$dir/playback.lock"
                    if ! flock -n 9; then
                        log "$tag" "refresh: another playback op in progress, skipping this tick"
                        exit 0
                    fi
                    log "$tag" "Periodic queue refresh"
                    # Membership gate: skip the disruptive re-fetch/reshuffle/
                    # reload when the queue's contentId membership is unchanged.
                    # fetch_and_cache re-applies the shuffle and reload_mpv_playlist
                    # does a naked loadlist-replace that resets mpv to track 0 /
                    # pos 0, so an UNCONDITIONAL refresh restarts the current track
                    # every REFRESH_INTERVAL — on a shuffle:true slot the user
                    # hears the song jump to a new random track every 5 minutes.
                    # A genuine schedule/content change alters the membership hash
                    # (different contentIds) and still flows through. Mirrors the
                    # cheap hash exit in reconcile_slot_membership.
                    local _rqj _rnh _roh
                    if _rqj=$(curl_api "$queue") && is_valid_queue_json "$_rqj"; then
                        _rnh=$(queue_membership_hash "$_rqj")
                        _roh=$(cat "$dir/.membership" 2>/dev/null || echo "")
                        if [[ -n "$_roh" && "$_rnh" == "$_roh" ]]; then
                            logev "$tag" refresh.skip slot="$slot" reason=membership_unchanged
                            exit 0
                        fi
                    fi
                    if fetch_and_cache "$slot" "$tag" "$queue" "$shuffle"; then
                        # Reload the freshly-primed list into the running mpv,
                        # then stream the remainder in the background and do a
                        # one-shot position-preserving reconcile once it lands.
                        reload_mpv_playlist "$slot" "$tag" || true
                        rm -f "$dir/.bg_done"
                        spawn_bg_downloader "$slot" "$tag"
                        ( exec 9>&-
                          for _ in $(seq 1 120); do [[ -f "$dir/.bg_done" ]] && break; sleep 1; done
                          rm -f "$dir/.bg_done"
                          loadlist_replace_preserving_pos "$slot" "$tag" ) &
                    fi
                )
            fi
        done
    done
}

# Membership self-heal tier (Unit E). One pass: for each device whose mpv is
# live (a live mpv implies BT-connected — disconnect hard-kills it, mirroring
# refresh_loop's gate), resolve the SCHEDULE-CORRECT active queue exactly as
# refresh_loop does (selected_queue/selected_shuffle, with armed-queue override
# like the watchdog), then reconcile the running mpv to the server-side queue.
# Cheap when nothing drifted (hash compare in reconcile_slot_membership).
# Extracted as a single pass so it is unit-testable; membership_loop just calls
# it on an interval.
membership_tick() {
    local count idx
    count=$(jq '.devices | length' "$CONFIG_FILE" 2>/dev/null || echo 0)
    for ((idx=0; idx<count; idx++)); do
        local device_json slot name mac tag queue shuffle dir
        device_json=$(jq -c ".devices[$idx]" "$CONFIG_FILE" 2>/dev/null) || continue
            # A profile playlist is a session snapshot; never reshuffle/reload mid-phase.
            [[ "$(jq -r 'has("wind_down")' <<< "$device_json")" == true ]] && continue
        slot=$(jq -r '.slot' <<< "$device_json")
        name=$(jq -r '.name' <<< "$device_json")
        mac=$(jq -r '.mac' <<< "$device_json")
        tag=$(device_tag "$slot" "$mac" "$name")
        shuffle=$(selected_shuffle "$device_json")
            bumper=$(selected_bumper "$device_json")
        dir=$(slot_dir "$slot")

        # Only touch slots with a live mpv (idle slots have nothing to reconcile
        # and we don't want to fetch their queues). Mirrors refresh_loop's gate.
        [[ -f "$dir/mpv.pid" ]] && kill -0 "$(cat "$dir/mpv.pid" 2>/dev/null)" 2>/dev/null || continue

        # Resolve the effective active queue, schedule-aware. Armed slots
        # (scheduled fires / /play) override the device's static queue — this is
        # how a public slot (no static queue) gets a queue at all.
        queue=$(selected_queue "$device_json")
        if is_armed_for_play "$slot"; then
            local armed_queue
            armed_queue=$(armed_field "$slot" "queue")
            [[ -n "$armed_queue" ]] && queue=$(armed_queue_url "$slot")
            shuffle=$(effective_shuffle "$slot" "$shuffle")
        fi

        # Skip cleanly when there is no per-device queue (e.g. class=public
        # white speaker, slot 5) — reconcile would no-op but better to skip.
        [[ -z "$queue" ]] && continue

        # A failed rebuild is recoverable: keep the worker alive so the next
        # tick can retry it and still reconcile the remaining live slots.
        # Without this guard, `set -e` terminates membership_loop permanently.
        if ! reconcile_slot_membership "$slot" "$tag" "$queue" "$shuffle"; then
            logev "$tag" reconcile.fail slot="$slot" reason=membership_tick
        fi
    done
    membership_heartbeat
}

membership_heartbeat() { mkdir -p "$BASE_DIR"; date +%s > "$MEMBERSHIP_HEARTBEAT_FILE"; }

membership_health_tick() {
    local now last restart=0
    now=$(date +%s); last=$(cat "$MEMBERSHIP_HEARTBEAT_FILE" 2>/dev/null || echo 0)
    restart=$(cat "$BASE_DIR/.membership-restart" 2>/dev/null || echo 0)
    [[ "$last" =~ ^[0-9]+$ ]] || last=0; [[ "$restart" =~ ^[0-9]+$ ]] || restart=0
    if (( now - last > MEMBERSHIP_STALE_SEC && now - restart >= MEMBERSHIP_RESTART_COOLDOWN )); then
        mkdir -p "$BASE_DIR"
        logev monitor membership_stale age_sec="$((now-last))"
        dispatch_alert critical membership_stale "membership reconcile worker stale for $((now-last))s; restarting hub"
        echo "$now" > "$BASE_DIR/.membership-restart"
        systemctl --user restart playback-hub.service >/dev/null 2>&1 &
    fi
}

membership_health_loop() { while true; do sleep 30; membership_health_tick || true; done; }

# Background loop: membership self-heal every MEMBERSHIP_INTERVAL seconds.
membership_loop() {
    while true; do
        sleep "$MEMBERSHIP_INTERVAL"
        membership_tick
    done
}

# Rolling HTTP HEAD content-change scheduler (Unit F Part 1).
# Each tick HEAD-checks a BOUNDED, round-robin slice of the live cache set so a
# full pass over all live files spans ~HEAD_FULL_PASS seconds rather than
# bursting one HEAD per file at once. With one tick per MEMBERSHIP_INTERVAL (60s)
# and HEAD_FULL_PASS=900, that's ~15 ticks/pass, so batch = ceil(live/15). The
# cursor persists across ticks in $BASE_DIR/.head_cursor and wraps at the end of
# the live list. Batch is hard-clamped (<=12) so a large library can never burst
# 100+ HEADs in a single tick. head_check itself is a cheap no-op unless the
# server's Content-Length actually changed.
HEAD_BATCH_CLAMP=12
head_sweep_tick() {
    local cursor_file="$BASE_DIR/.head_cursor"
    local -a ids=()
    local id
    while IFS= read -r id; do [[ -n "$id" ]] && ids+=("$id"); done < <(cache_live_set)
    local n=${#ids[@]}
    (( n == 0 )) && return 0

    # ticks per full pass (>=1); batch = ceil(n / ticks).
    local ticks=$(( HEAD_FULL_PASS / MEMBERSHIP_INTERVAL ))
    (( ticks < 1 )) && ticks=1
    local batch=$(( (n + ticks - 1) / ticks ))
    (( batch < 1 )) && batch=1
    if (( batch > HEAD_BATCH_CLAMP )); then
        logev sweep cache.head_clamp requested="$batch" clamped="$HEAD_BATCH_CLAMP" live="$n"
        batch=$HEAD_BATCH_CLAMP
    fi

    local cursor; cursor=$(cat "$cursor_file" 2>/dev/null || echo 0)
    [[ "$cursor" =~ ^[0-9]+$ ]] || cursor=0
    (( cursor >= n )) && cursor=0

    local i pos url checked=0
    for (( i=0; i<batch; i++ )); do
        pos=$(( (cursor + i) % n ))
        id="${ids[$pos]}"
        url=$(cache_meta_get "$id" source_url)
        [[ -z "$url" ]] && continue          # no recorded source — can't HEAD
        head_check "$id" "$url" sweep
        checked=$((checked+1))
    done
    # Advance + persist the cursor (wrap). Always advance by batch so we make
    # forward progress even if some ids in this window had no source_url.
    cursor=$(( (cursor + batch) % n ))
    echo "$cursor" > "$cursor_file"
    logev sweep cache.head_pass batch="$batch" checked="$checked" cursor="$cursor" live="$n"
}

# Background loop: rolling HEAD content-change every MEMBERSHIP_INTERVAL seconds.
# Staggered (initial sleep 30) so it does not fire simultaneously with
# membership_loop, which shares the same interval.
head_loop() {
    sleep 30
    while true; do
        sleep "$MEMBERSHIP_INTERVAL"
        head_sweep_tick
    done
}

# Background loop: ref-counted orphan cache sweep every SWEEP_INTERVAL seconds.
# Staggered (initial sleep 45) off the other self-heal loops.
sweep_loop() {
    sleep 45
    while true; do
        sleep "$SWEEP_INTERVAL"
        cache_orphan_sweep
    done
}

# Revalidate-on-stall (Unit F Part 2). Called from the watchdog's ALIVE branch
# on every tick for a live mpv. Samples time-pos + pause and compares to the
# pos this slot reported on the PREVIOUS tick (persisted in $dir/.last_pos). If
# pos_stalled fires across two consecutive ticks (~10s of frozen, unpaused
# playback — the signature of a bad/partial cache file mpv cannot decode), it
# treats the current track as corrupt: drop the cache file, force a
# revalidate/redownload via get_cached_path, then loadlist-replace to reload the
# repaired file in place.
#
# Anti-thrash: it will NOT re-revalidate the SAME plex_id more than once per
# STALL_REVALIDATE_COOLDOWN seconds (state in $dir/.last_revalidate = "id epoch").
# This function NEVER kills mpv or touches mpv.pid/state.json — it only
# revalidates + reloads, so it cannot interfere with the watchdog's respawn,
# position-persist, or fast-kill paths. It is intentionally OFF the disconnect
# path (called only when mpv is alive AND the device is connected).
#   args: slot tag socket
mpv_check_stall() {
    local slot="$1" tag="$2" socket="$3" dir; dir="$(slot_dir "$slot")"
    [[ -S "$socket" ]] || return 0
    local cur paused; cur="$(mpv_get_prop "$socket" time-pos)"; paused="$(mpv_get_prop "$socket" pause)"
    local prev; prev="$(cat "$dir/.last_pos" 2>/dev/null || echo "")"
    # Record current pos for the next tick's comparison (always).
    printf '%s' "$cur" > "$dir/.last_pos"

    local id; id="$(mpv_current_plexid "$socket")"

    # Track-progression timeline (best-effort, cheap): when the current
    # plex_id changes from the last-seen one, emit a track.start. Reuses the
    # already-sampled current id — no extra polling loop. State lives in
    # $dir/.last_track_id alongside the stall machinery.
    if [[ -n "$id" ]]; then
        local last_id; last_id="$(cat "$dir/.last_track_id" 2>/dev/null || echo "")"
        if [[ "$id" != "$last_id" ]]; then
            printf '%s' "$id" > "$dir/.last_track_id"
            # Enrich the timeline with the human-readable track + the ACTUAL
            # output sink. `|| true` on the reads: mpv_track_tags/mpv_output_sink
            # emit no trailing delimiter, so `read` returns non-zero at EOF even
            # though it assigns the vars — guard it so `set -e` can't abort here.
            local _title _artist _album _sink _present
            IFS=$'\t' read -r _title _artist _album < <(mpv_track_tags "$socket") || true
            IFS=$'\t' read -r _sink _present < <(mpv_output_sink "$socket") || true
            logev "$tag" track.start plex_id="$id" idx="$(mpv_get_prop "$socket" playlist-pos)" \
                "title=$_title" "artist=$_artist" "album=$_album" "sink=$_sink" "sink_live=$_present"
            # Audio-routing guard: the configured sink is gone from mpv's live
            # device list, so this slot's audio is being rerouted to whatever
            # sink survives — it can surface on ANOTHER headset (the
            # Baby-Joy-Joy-on-yellow failure). Emit a loud, greppable event so
            # this is detectable instead of silently mis-attributed to this slot.
            [[ "$_present" == "0" ]] && \
                logev "$tag" audio.sink_orphaned plex_id="$id" "sink=$_sink" slot="$slot"
        fi
    fi

    pos_stalled "$prev" "$cur" "$paused" || return 0

    [[ -z "$id" ]] && return 0

    # Cooldown: skip if we already revalidated THIS id within the window.
    local lr lr_id lr_ts now; now=$(date +%s)
    lr="$(cat "$dir/.last_revalidate" 2>/dev/null || echo "")"
    lr_id="${lr%% *}"; lr_ts="${lr##* }"
    if [[ "$lr_id" == "$id" && "$lr_ts" =~ ^[0-9]+$ ]] && (( now - lr_ts < STALL_REVALIDATE_COOLDOWN )); then
        return 0
    fi

    logev "$tag" track.stall plex_id="$id" pos="$cur" slot="$slot"
    local url; url="$(cache_meta_get "$id" source_url)"
    if [[ -z "$url" ]]; then
        logev "$tag" track.stall_skip plex_id="$id" reason=no_source_url
        return 0
    fi
    printf '%s %s' "$id" "$now" > "$dir/.last_revalidate"
    rm -f "$(cache_path "$id")"
    get_cached_path "$id" "$url" "$tag" >/dev/null || true
    loadlist_replace_preserving_pos "$slot" "$tag" || true
    logev "$tag" cache.revalidate plex_id="$id" slot="$slot" reason=playback_stall
    return 0
}

# Audio cross-routing reaper. The watchdog only reaches its ALIVE branch when
# org.bluez Device1.Connected is true — but that is the ACL link, NOT the audio
# path. Audio needs the A2DP bluez_output.<mac> sink, and under BT-adapter
# contention (one adapter can't sustain two A2DP streams) the two diverge: the
# ACL stays up while the sink vanishes. mpv then keeps its --audio-device
# pointed at the gone sink and PipeWire MIGRATES the orphaned stream onto
# whatever sink survives — one slot's audio plays on ANOTHER slot's headset
# (the "Baby-Joy-Joy-on-yellow" bug). The gdbus disconnect handler that runs
# stop_playback fast never fires here (the device never "disconnected").
#
# This poll-based check closes that gap: when mpv's configured sink is absent
# from its own live device list for ORPHAN_SINK_TICKS consecutive watchdog ticks
# (hysteresis rides out a transient A2DP renegotiation), reap mpv with the same
# fast teardown that slams the migration window shut. Respawn is gated by
# resolve_audio_device (it waits for the real sink and refuses otherwise), so
# this cannot thrash into a reap/respawn loop. Tick state lives in
# $dir/.sink_gone_ticks alongside the stall machinery.
#
# Conservative by design: an EMPTY sink string (mpv not reporting a device yet,
# or an IPC hiccup) is treated as healthy — we only reap on a positively-absent
# sink. Returns 0 IF IT REAPED (so the watchdog can `&& continue`), 1 otherwise.
#   args: slot tag socket
mpv_check_orphan_sink() {
    local slot="$1" tag="$2" socket="$3" dir; dir="$(slot_dir "$slot")"
    [[ -S "$socket" ]] || return 1
    local sink present
    IFS=$'\t' read -r sink present < <(mpv_output_sink "$socket") || true
    local f="$dir/.sink_gone_ticks"
    # Healthy (sink present) or indeterminate (empty) -> reset the counter and
    # clear any orphan-reap respawn-suppression stamp (audio is flowing again).
    if [[ "$present" == "1" || -z "$sink" ]]; then
        printf '0' > "$f"
        rm -f "$dir/.last_orphan_reap"
        return 1
    fi
    # Sink positively absent: count consecutive ticks.
    local n; n="$(cat "$f" 2>/dev/null || echo 0)"; [[ "$n" =~ ^[0-9]+$ ]] || n=0
    n=$((n + 1)); printf '%s' "$n" > "$f"
    if (( n >= ORPHAN_SINK_TICKS )); then
        logev "$tag" audio.sink_reap sink="$sink" ticks="$n" slot="$slot"
        stop_playback "$slot" "$tag" fast
        printf '0' > "$f"
        # Stamp the reap so the watchdog can suppress its blocking respawn while
        # the sink is still absent (see ORPHAN_REAP_COOLDOWN).
        printf '%s' "$(date +%s)" > "$dir/.last_orphan_reap"
        return 0
    fi
    return 1
}

# Positive playback-liveness heartbeat. Called from the watchdog's ALIVE branch
# every tick, but self-throttled to one emit per HEARTBEAT_INTERVAL per slot so
# the ledger gets a periodic "audio is (or isn't) flowing" sample without spam.
# This is the ONLY event that captures steady-state playback: track.start fires
# only on a track CHANGE and is suppressed on resume-to-same-track, so without
# this a connected-but-paused / connected-but-silent slot leaves no trace at all
# (the exact gap that made connected-but-paused RED invisible in events.jsonl).
# State: $dir/.last_heartbeat (epoch). Cleared implicitly when mpv dies (the
# next live mpv just re-throttles from its own first tick). Best-effort: any IPC
# miss yields empty fields, never aborts the watchdog (|| true at call site).
#   args: slot tag socket
emit_heartbeat() {
    local slot="$1" tag="$2" socket="$3" dir; dir="$(slot_dir "$slot")"
    [[ -S "$socket" ]] || return 0
    local last now; last="$(cat "$dir/.last_heartbeat" 2>/dev/null || echo 0)"
    [[ "$last" =~ ^[0-9]+$ ]] || last=0
    now=$(date +%s)
    (( now - last < HEARTBEAT_INTERVAL )) && return 0
    printf '%s' "$now" > "$dir/.last_heartbeat"
    local pos paused id sink present
    pos="$(mpv_get_prop "$socket" time-pos)"
    # mpv_get_prop pipes through `jq '.data // empty'`, and jq's // treats the
    # boolean FALSE as empty — so a playing (pause=false) slot would emit an empty
    # paused field. Normalize the empty case to an explicit false so the heartbeat
    # always carries a real true/false.
    paused="$(mpv_get_prop "$socket" pause)"; paused="${paused:-false}"
    id="$(mpv_current_plexid "$socket")"
    IFS=$'\t' read -r sink present < <(mpv_output_sink "$socket") || true
    logev "$tag" playback.heartbeat plex_id="$id" pos="$pos" paused="$paused" sink_live="$present"
}

# Tight liveness watchdog. Every WATCHDOG_INTERVAL seconds, for each
# device that is BT-connected, verify mpv is alive. If mpv died (crash,
# OOM, audio sink error) the gdbus monitor loop won't notice — it only
# acts on BT connect/disconnect events. This loop closes that gap so a
# dead mpv on a connected headset is restarted within seconds, not
# minutes.
# GUARDRAIL — silent-slot detector. A slot that is BT-connected and SHOULD be
# playing (armed, or a private device inside an active schedule window) but has
# no live mpv is a silent failure: start_playback keeps bailing (e.g. no A2DP
# sink), so mpv never comes up and nothing else — not heartbeat (needs a socket),
# not bt.reconnect_fail (BT IS connected) — surfaces it. This is exactly how the
# 2026-07-06 WirePlumber seat-gate outage stayed invisible for 8 days.
#
# note_silent_slot: called from the watchdog whenever a should-play slot is
# connected but mpv is dead. Stamps .silent_since on the first miss; once the
# gap exceeds SILENT_SLOT_ALERT_SEC it dispatches a `slot_silent` alert ONCE per
# streak (.silent_alerted flag). clear_silent_slot: called when mpv is alive,
# resetting both so the next outage re-alerts. Best-effort; never breaks the
# watchdog (set -e safe — no bare failing command as the last statement).
clear_silent_slot() {
    local dir; dir="$(slot_dir "$1")"
    rm -f "$dir/.silent_since" "$dir/.silent_alerted" 2>/dev/null || true
}
note_silent_slot() {
    local slot="$1" tag="$2" dir; dir="$(slot_dir "$slot")"
    local since now age
    since="$(cat "$dir/.silent_since" 2>/dev/null || echo 0)"
    [[ "$since" =~ ^[0-9]+$ ]] || since=0
    now=$(date +%s)
    if (( since == 0 )); then printf '%s' "$now" > "$dir/.silent_since"; return 0; fi
    age=$(( now - since ))
    if (( age >= SILENT_SLOT_ALERT_SEC )) && [[ ! -f "$dir/.silent_alerted" ]]; then
        logev "$tag" playback.silent_slot slot="$slot" silent_sec="$age"
        dispatch_alert warning slot_silent \
            "$tag is BT-connected and scheduled to play but has produced no mpv for ~$((age/60)) min — likely no A2DP sink (WirePlumber bluez monitor down? see README seat-gate)"
        : > "$dir/.silent_alerted"
    fi
    return 0
}

# GUARDRAIL — PipeWire cross-bleed detector (2026-07-17). A ground-truth check on
# the ACTUAL audio graph, independent of any single mpv's self-report: a bluez
# headset sink fed by MORE THAN ONE mpv stream means one slot's audio has migrated
# onto ANOTHER slot's headset (the "2 streams on yellow, none on red" failure).
# This is ALWAYS a bug — a sink has exactly one legitimate owner. Pure
# observability: it logs `audio.cross_bleed` (attributed to the victim slot whose
# headset is doubled) and dispatches a `cross_bleed` alert ONCE per streak. This
# function itself never kills — active remediation is reap_migrated_orphans(),
# which the fast guard loop calls immediately after this reports a doubling
# (backstopped by the watchdog's per-slot orphan reaper, ORPHAN_SINK_TICKS).
# Before this, cross-bleed was inaudible to the daemon — only a human wearing both
# headsets could notice. Called from cross_bleed_guard every CROSS_BLEED_INTERVAL
# (1s), not the 5s watchdog. Requires pw-link + the daemon's
# XDG_RUNTIME_DIR (set by the systemd --user unit); a missing pw-link yields no
# output and never false-alarms. State: $BASE_DIR/.cross_bleed_active (streak flag).
check_cross_bleed() {
    command -v pw-link >/dev/null 2>&1 || return 0
    # For each bluez sink's playback_FL input port, count how many mpv output
    # streams feed it. Emit "<mac_underscore> <count>" for any sink with count>1.
    local doubled
    doubled=$(pw-link -l 2>/dev/null | awk '
        /^bluez_output\..*:playback_FL$/ { cur=$0; next }
        /^[^[:space:]]/ { cur="" }
        cur!="" && /\|<-/ && /mpv/ { n[cur]++ }
        END {
            for (s in n) if (n[s] > 1) {
                mac=s; sub(/\.[0-9]+:playback_FL$/,"",mac); sub(/^bluez_output\./,"",mac)
                print mac, n[s]
            }
        }
    ') || true
    local stamp="$BASE_DIR/.cross_bleed_active"
    if [[ -z "$doubled" ]]; then
        rm -f "$stamp" 2>/dev/null || true
        return 0
    fi
    # Cross-bleed present. Log per victim slot always; alert once per streak.
    local first=0; [[ ! -f "$stamp" ]] && first=1
    local mac_u count mac slot tag summary=""
    while read -r mac_u count; do
        [[ -z "$mac_u" ]] && continue
        mac="${mac_u//_/:}"
        slot=$(jq -r --arg m "$mac" '.devices[] | select((.mac|ascii_upcase)==($m|ascii_upcase)) | .slot' "$CONFIG_FILE" 2>/dev/null | head -1)
        tag="${slot:-cross-bleed}"
        summary+="${mac}(x${count}) "
        (( first == 1 )) && logev "$tag" audio.cross_bleed sink="$mac" mpv_inputs="$count"
    done <<< "$doubled"
    # Mark the streak so we alert once, not every tick; cleared above when the
    # graph goes clean again (so the next episode re-alerts).
    : > "$stamp"
    if (( first == 1 )); then
        dispatch_alert warning cross_bleed \
            "PipeWire cross-bleed: a headset sink is fed by >1 mpv stream [ ${summary}] — one slot's audio migrated onto another headset. Fast-reaping the migrated orphan; if it persists, that headset's A2DP link is flapping."
    fi
    return 0
}

# ACTIVE remediation for a measured cross-bleed. Called from the fast guard loop
# ONLY when detect has confirmed a real doubling. Reaps the migrated orphan(s):
# any slot whose OWN bluez sink is ABSENT from the live graph while its mpv is
# still alive — that mpv is the stream PipeWire has migrated onto a surviving
# headset. SAFE BY CONSTRUCTION: a legitimately-playing slot's own sink IS present
# in the graph, so it is skipped; only a genuinely-orphaned mpv is killed. Uses
# the same fast SIGKILL teardown as the watchdog's orphan reaper and stamps
# .last_orphan_reap so the watchdog suppresses its blocking respawn while the sink
# is still gone (a real reconnect respawns instantly via the gdbus handler).
# Returns 0 always (never breaks the guard loop under set -e).
reap_migrated_orphans() {
    command -v pw-link >/dev/null 2>&1 || return 0
    # Macs (colon form, upper) of bluez sinks CURRENTLY present in the graph.
    local present
    present=$(pw-link -l 2>/dev/null \
        | grep -oE 'bluez_output\.[0-9A-Fa-f_]+' \
        | sed -e 's/^bluez_output\.//' -e 's/_/:/g' \
        | tr '[:lower:]' '[:upper:]' | sort -u) || true
    local count idx
    count=$(jq '.devices | length' "$CONFIG_FILE" 2>/dev/null) || return 0
    for ((idx=0; idx<count; idx++)); do
        local dj slot mac name dir mpid mac_u
        dj=$(jq -c ".devices[$idx]" "$CONFIG_FILE") || continue
        slot=$(jq -r '.slot' <<< "$dj")
        mac=$(jq -r '.mac' <<< "$dj")
        name=$(jq -r '.name // ""' <<< "$dj")
        dir="$(slot_dir "$slot")"
        [[ -f "$dir/mpv.pid" ]] || continue
        mpid="$(cat "$dir/mpv.pid" 2>/dev/null)"
        { [[ -n "$mpid" ]] && kill -0 "$mpid" 2>/dev/null; } || continue
        mac_u="$(echo "$mac" | tr '[:lower:]' '[:upper:]')"
        # Own sink present -> this slot is playing legitimately; never reap.
        grep -qxF "$mac_u" <<< "$present" && continue
        # Own sink absent + mpv alive + a doubling was just measured -> migrated orphan.
        local tag; tag="$(device_tag "$slot" "$mac" "$name")"
        logev "$tag" audio.cross_bleed_reap slot="$slot" mac="$mac"
        stop_playback "$slot" "$tag" fast
        printf '%s' "$(date +%s)" > "$dir/.last_orphan_reap"
    done
    return 0
}

# Fast cross-bleed guard loop. SEPARATE from the 5s mpv_watchdog so a migrated
# stream is detected + reaped within ~CROSS_BLEED_INTERVAL (1s) instead of a full
# watchdog tick. Detection + alerting live in check_cross_bleed (once-per-streak);
# reaping in reap_migrated_orphans, gated on a measured doubling. Unbreakable under
# set -e (every risky call is `|| true`).
cross_bleed_guard() {
    while true; do
        sleep "$CROSS_BLEED_INTERVAL"
        # Detect + alert (manages the .cross_bleed_active streak stamp). Only when
        # the stamp is set (a doubling is present this tick) do we pay for a reap.
        check_cross_bleed || true
        [[ -f "$BASE_DIR/.cross_bleed_active" ]] && { reap_migrated_orphans || true; }
    done
}

mpv_watchdog() {
    while true; do
        sleep "$WATCHDOG_INTERVAL"
        local count idx
        count=$(jq '.devices | length' "$CONFIG_FILE" 2>/dev/null) || continue
        for ((idx=0; idx<count; idx++)); do
            local device_json slot name mac tag queue shuffle resume_queue resume_track dir mpv_pid
            device_json=$(jq -c ".devices[$idx]" "$CONFIG_FILE") || continue
            slot=$(jq -r '.slot' <<< "$device_json")
            name=$(jq -r '.name' <<< "$device_json")
            mac=$(jq -r '.mac' <<< "$device_json")
            tag=$(device_tag "$slot" "$mac" "$name")
            queue=$(selected_queue "$device_json")
            shuffle=$(selected_shuffle "$device_json")
            bumper=$(selected_bumper "$device_json")
            # jq // operator triggers on null OR false — so `.x // true`
            # returns true when .x is the literal value false. Use the
            # explicit has() check so `resume_queue: false` is honored.
            resume_queue=$(jq -r 'if has("resume_queue") then .resume_queue else true end' <<< "$device_json")
            resume_track=$(jq -r 'if has("resume_track") then .resume_track else true end' <<< "$device_json")
            dir=$(slot_dir "$slot")
            if has_profile "$slot"; then
                local profile_state
                profile_state=$(profile_policy "$slot" tick) || continue
                [[ "$(jq -r '.phase // "idle"' <<< "$profile_state")" == ended ]] && continue
            fi

            # Determine effective queue early. Armed slots (scheduled
            # fires, /play calls) override the device's static queue —
            # important for public devices that have no static queue.
            local eff_queue="$queue"
            if is_armed_for_play "$slot"; then
                local armed_queue
                armed_queue=$(armed_field "$slot" "queue")
                # RESOLVE IT. `selected_queue` returns a fully-qualified URL, but an
                # armed slot stores whatever /api/play was given — normally a bare
                # ratingKey like "591918". Overriding with it unresolved handed curl a
                # bare id, so `fetch_and_cache` failed with "No API and no cached
                # playlist" and the slot never played. Config-driven queues were fine,
                # which is why this only ever bit slots armed through the API.
                # resolve_queue_url passes a full http(s) URL through untouched.
                [[ -n "$armed_queue" ]] && eff_queue="$(armed_queue_url "$slot")"
            fi
            [[ -z "$eff_queue" ]] && continue

            # Class gate — watchdog should not auto-respawn mpv for a public
            # device that isn't armed (e.g., if its mpv died, don't bring it
            # back without an explicit trigger).
            local cls
            cls=$(device_class "$device_json")
            if [[ "$cls" == "public" ]] && ! is_armed_for_play "$slot"; then
                continue
            fi

            local device_path conn
            device_path=$(device_path_for_mac "$mac" 2>/dev/null) || continue
            conn=$(busctl --system get-property org.bluez "$device_path" org.bluez.Device1 Connected 2>/dev/null)
            if [[ "$conn" != "b true" ]]; then
                if has_profile "$slot"; then profile_policy "$slot" drop >/dev/null || true; fi
                # Device disconnected. The gdbus monitor normally fast-kills mpv
                # here, but it can DROP disconnect events during BT flapping —
                # leaving an orphaned mpv whose audio PipeWire migrates onto
                # another headset. Poll-based backstop: reap any survivor.
                if [[ -f "$dir/mpv.pid" ]] && kill -0 "$(cat "$dir/mpv.pid" 2>/dev/null)" 2>/dev/null; then
                    log "$tag" "watchdog: device disconnected but mpv alive — reaping (missed gdbus disconnect?)"
                    # Ledger integrity: the gdbus monitor missed the disconnect
                    # edge, so it never logged bt.disconnect — the prior session
                    # would otherwise hang open forever. Emit the close here (the
                    # only place that observed the drop) so sessions stay paired.
                    logev "$tag" bt.disconnect mac="$mac" reason=watchdog_reap
                    stop_playback "$slot" "$tag" fast
                fi
                continue
            fi

            if [[ -f "$dir/mpv.pid" ]]; then
                mpv_pid=$(cat "$dir/mpv.pid" 2>/dev/null)
                if [[ -n "$mpv_pid" ]] && kill -0 "$mpv_pid" 2>/dev/null; then
                    # Audio cross-routing reaper: the ACL link is up but if this
                    # mpv's A2DP sink has vanished (adapter contention), its
                    # stream is leaking onto another headset — reap it before the
                    # stall/save work (no point IPC-saving into a gone sink).
                    # Returns 0 only when it reaped; `&& continue` then skips the
                    # rest of this tick (set -e ignores the non-last && member).
                    mpv_check_orphan_sink "$slot" "$tag" "$dir/mpv-socket" && continue
                    # Persist position every tick (quiet — no log spam) so the
                    # fast-kill disconnect path has a fresh resume point without
                    # needing a live IPC save while the sink is being torn down.
                    save_position "$slot" "$name" quiet
                    # Revalidate-on-stall: ADD-ONLY self-heal for a frozen track
                    # (bad/partial cache file). Never touches mpv.pid/state/respawn;
                    # cooldown-guarded so it can't thrash. `|| true` keeps the
                    # watchdog loop unbreakable even under set -e.
                    mpv_check_stall "$slot" "$tag" "$dir/mpv-socket" || true
                    # Retire a lead-in bumper the moment mpv has moved past it,
                    # so the looping playlist does not replay it every lap. A
                    # no-op for every slot without one. `|| true` for the same
                    # reason as the line above: nothing here may break the loop.
                    drop_bumper_if_passed "$slot" "$tag" || true
                    # Positive liveness sample (self-throttled to HEARTBEAT_INTERVAL).
                    emit_heartbeat "$slot" "$tag" "$dir/mpv-socket" || true
                    # GUARDRAIL: mpv is alive → this slot is healthy, reset the
                    # silent-slot timer/alert so a future outage re-alerts.
                    clear_silent_slot "$slot"
                    continue
                fi
                rm -f "$dir/mpv.pid" "$dir/mpv-socket"
            fi

            # Respawn suppression after an orphan-sink reap: if we just reaped
            # this slot's mpv because its A2DP sink vanished, don't immediately
            # call start_playback — resolve_audio_device would block ~12s waiting
            # for a sink that is still gone, stalling the whole watchdog loop and
            # spamming the log, every tick. Skip respawn for ORPHAN_REAP_COOLDOWN
            # seconds; a real reconnect still respawns instantly via the gdbus
            # monitor's connect handler, independent of this backstop.
            local _reap_ts
            _reap_ts="$(cat "$dir/.last_orphan_reap" 2>/dev/null || echo 0)"
            [[ "$_reap_ts" =~ ^[0-9]+$ ]] || _reap_ts=0
            if (( _reap_ts > 0 && $(date +%s) - _reap_ts < ORPHAN_REAP_COOLDOWN )); then
                continue
            fi

            # Same stability gate as the gdbus connect handler: don't respawn
            # into a link that's still flapping (it would just be torn down
            # again). Costs BT_SETTLE_SEC only on an actual respawn (rare).
            if ! bt_link_stable "$mac"; then
                log "$tag" "watchdog: BT connected but link unstable — deferring respawn"
                continue
            fi
            # GUARDRAIL: connected + should-play + mpv dead. Track how long this
            # slot has been silent; alert if start_playback keeps failing to
            # bring mpv up (the 2026-07-06 no-A2DP-sink failure mode).
            note_silent_slot "$slot" "$tag"
            log "$tag" "watchdog: BT connected but mpv missing/dead — respawning (queue=$eff_queue)"
            local start_rc=0 start_failures=0
            start_playback "$slot" "$tag" "$mac" "$eff_queue" "$shuffle" "$resume_queue" "$resume_track" "$bumper" || start_rc=$?
            if (( start_rc == 0 )) && [[ -f "$dir/mpv.pid" ]] && \
                kill -0 "$(cat "$dir/mpv.pid" 2>/dev/null)" 2>/dev/null; then
                # A healthy launch clears only this slot's audio-recovery
                # streak. The global restart cooldown remains intact.
                clear_audio_start_failures "$slot"
                continue
            fi

            # start_playback already waits for mpv to survive its initial
            # launch window. If it failed and the expected A2DP sink is also
            # absent, this is an audio-stack failure—not a cache/track crash.
            # Count it and escalate only after several consecutive failures.
            if ! audio_sink_available "$mac"; then
                start_failures="$(note_audio_start_failure "$slot")"
                logev "$tag" audio.start_failed reason=missing_sink failures="$start_failures"
                recover_audio_stack "$slot" "$tag" "$mac" "$start_failures" || true
            else
                # A sink exists, so leave recovery to the existing cache/stall
                # safeguards and avoid resetting audio for a media-specific
                # mpv failure.
                clear_audio_start_failures "$slot"
                logev "$tag" audio.start_failed reason=sink_present
            fi
        done
    done
}

monitor() {
    HUB_STARTED_AT=$(date +%s)
    profile_loop &
    PROFILE_PID=$!

    # Start the link keeper FIRST — it must not wait behind the startup
    # resume below (a slow queue API once held that for minutes).
    # The link keeper (slot_link.py keep): pages every slot's bonded
    # speaker on its own adapter while the slot has something to play — every
    # 12 s, backing off to 60 s — with PSCAN heal, bounded adapter resets and
    # one alert per outage. It only ever calls Connect; the gdbus connect
    # handler below resumes the slot's armed/scheduled source. Replaces the
    # bash connectivity_loop (60 s, schedule-window private slots only).
    # A SIGKILLed daemon can leave its keeper behind; never run two.
    pkill -f "slot_link.py --base $BASE_DIR keep" 2>/dev/null || true
    python3 "$_SCRIPT_DIR/slot_link.py" --base "$BASE_DIR" keep &
    CONNECTIVITY_PID=$!
    declare -A dbus_to_slot
    declare -A dbus_to_name
    declare -A dbus_to_device
    declare -A connected_state

    # One-time startup migration: fold any legacy per-slot caches
    # (slots/<N>/cache/<id>.mp3) into the central $CACHE_DIR before the
    # per-slot `mkdir -p .../cache` loop below touches those dirs. Idempotent
    # and runs exactly once at daemon start (NOT in any loop). Config is already
    # materialized by the refresh_config_cache call in the dispatch guard.
    migrate_per_slot_caches || true

    local count idx
    count=$(jq '.devices | length' "$CONFIG_FILE")

    for ((idx=0; idx<count; idx++)); do
        local device_json mac slot name tag dbus_id queue shuffle resume_queue resume_track
        device_json=$(jq -c ".devices[$idx]" "$CONFIG_FILE")
        mac=$(jq -r '.mac' <<< "$device_json")
        slot=$(jq -r '.slot' <<< "$device_json")
        name=$(jq -r '.name' <<< "$device_json")
        tag=$(device_tag "$slot" "$mac" "$name")
        dbus_id=$(mac_to_dbus_path "$mac")
        queue=$(selected_queue "$device_json")
        shuffle=$(selected_shuffle "$device_json")
            bumper=$(selected_bumper "$device_json")
        resume_queue=$(jq -r 'if has("resume_queue") then .resume_queue else true end' <<< "$device_json")
        resume_track=$(jq -r 'if has("resume_track") then .resume_track else true end' <<< "$device_json")

        dbus_to_slot[$dbus_id]="$slot"
        dbus_to_name[$dbus_id]="$tag"
        dbus_to_device[$dbus_id]="$device_json"
        connected_state[$dbus_id]=false

        mkdir -p "$(slot_dir "$slot")/cache"

        local device_path
        if device_path=$(device_path_for_mac "$mac") \
            && [[ "$(busctl --system get-property org.bluez "$device_path" org.bluez.Device1 Connected 2>/dev/null)" == "b true" ]]; then
            connected_state[$dbus_id]=true
            local cls
            cls=$(device_class "$device_json")
            if [[ "$cls" == "public" ]] && ! is_armed_for_play "$slot"; then
                log "$tag" "Already connected, class=public not armed — staying idle (use scheduled or /play)"
            else
                # When armed, .armed.json's queue overrides the device's static queue.
                local eff_queue="$queue"
                if is_armed_for_play "$slot"; then
                    local armed_queue
                    armed_queue=$(armed_field "$slot" "queue")
                    # RESOLVE IT. `selected_queue` returns a fully-qualified URL, but an
                    # armed slot stores whatever /api/play was given — normally a bare
                    # ratingKey like "591918". Overriding with it unresolved handed curl a
                    # bare id, so `fetch_and_cache` failed with "No API and no cached
                    # playlist" and the slot never played. Config-driven queues were fine,
                    # which is why this only ever bit slots armed through the API.
                    # resolve_queue_url passes a full http(s) URL through untouched.
                    [[ -n "$armed_queue" ]] && eff_queue="$(armed_queue_url "$slot")"
                fi
                if [[ -n "$eff_queue" ]]; then
                    log "$tag" "Already connected, starting playback (queue=$eff_queue armed=$(is_armed_for_play "$slot" && echo yes || echo no))"
                    start_playback "$slot" "$tag" "$mac" "$eff_queue" "$shuffle" "$resume_queue" "$resume_track" "$bumper" || true
                else
                    log "$tag" "No queue configured"
                fi
            fi
        fi
    done

    log "monitor" "Watching for ${#dbus_to_slot[@]} device(s)"

    # Start background refresh loop (queue/playlist refresh every REFRESH_INTERVAL)
    refresh_loop &
    REFRESH_PID=$!

    # Start tight mpv watchdog (respawn dead mpv on connected headsets within seconds)
    mpv_watchdog &
    WATCHDOG_PID=$!

    # Start fast cross-bleed guard (1s): detect a migrated stream on the live
    # pw-link graph and reap the orphan within ~1s, well ahead of the 5s watchdog.
    cross_bleed_guard &
    CROSS_BLEED_PID=$!

    # Start membership self-heal loop (reconcile mpv to server-side queue
    # membership/order drift every MEMBERSHIP_INTERVAL)
    membership_loop &
    MEMBERSHIP_PID=$!
    membership_heartbeat
    membership_health_loop &
    MEMBERSHIP_HEALTH_PID=$!

    # Start rolling HEAD content-change loop (Unit F): bounded round-robin HEADs
    # over the live cache set, ~HEAD_FULL_PASS per full pass. Staggered (sleep 30)
    # off membership_loop so the two same-interval loops don't fire together.
    head_loop &
    HEAD_PID=$!

    # Start orphan cache sweep loop (Unit F): ref-counted TTL + size-cap eviction
    # every SWEEP_INTERVAL. Staggered (sleep 45) off the other self-heal loops.
    sweep_loop &
    SWEEP_PID=$!

    # Start scheduled-fire loop (one-shot wake events from devices.yml `scheduled:`)
    scheduled_loop &
    SCHEDULED_PID=$!

    # Start self-check loop (missed fires, override orphans, stuck armed flags)
    selfcheck_loop &
    SELFCHECK_PID=$!

    # Cast reconnect: a ladder / drop hold for any armed public slot with no
    # link (also picks up work a restart cut short), and a speaker left
    # unbonded by an interrupted re-pair gets its alert now.
    cast_unbonded_check || true
    cast_check_loop &
    CAST_CHECK_PID=$!

    # Telemetry: every logev/alert line goes to telemetry/spool.jsonl; this
    # ships it to the log store, and the window loop adds a once-a-minute
    # per-slot summary (playback-hub.window) so a gap is visible.
    telemetry_ship_loop &
    TELEMETRY_SHIP_PID=$!
    telemetry_window_loop &
    TELEMETRY_WINDOW_PID=$!


    while read -r line; do
        for dbus_id in "${!dbus_to_slot[@]}"; do
            if echo "$line" | grep -q "dev_${dbus_id}"; then
                local slot="${dbus_to_slot[$dbus_id]}"
                local name="${dbus_to_name[$dbus_id]}"
                local device_json="${dbus_to_device[$dbus_id]}"
                local queue
                local shuffle
                local resume_queue
                local resume_track
                queue=$(selected_queue "$device_json")
                shuffle=$(selected_shuffle "$device_json")
            bumper=$(selected_bumper "$device_json")
                resume_queue=$(jq -r 'if has("resume_queue") then .resume_queue else true end' <<< "$device_json")
                resume_track=$(jq -r 'if has("resume_track") then .resume_track else true end' <<< "$device_json")

                if echo "$line" | grep -q "'Connected': <true>"; then
                    if [[ "${connected_state[$dbus_id]}" == false ]]; then
                        local _cmac
                        _cmac=$(jq -r '.mac' <<< "$device_json")
                        log "$name" "Connected"
                        logev "$name" bt.connect mac="$_cmac"
                        # The speaker chose the hub again: a hand-back no longer stands.
                        rm -f "$(slot_dir "$slot")/.released"
                        # Tell the wind-down policy about the edge BEFORE the
                        # settle gate. profile_loop disconnects an ended session's
                        # device within ~1s, so waiting out BT_SETTLE_SEC first
                        # meant the enforcer always won and an ended session could
                        # never reopen. A connect after a long gap starts a fresh
                        # session; a quick reconnect stays ended (session_policy.py).
                        if has_profile "$slot"; then profile_policy "$slot" connect >/dev/null || true; fi
                        # Don't commit to playback on the bare Connected edge —
                        # require the link to hold for BT_SETTLE_SEC first. A
                        # flapping link would otherwise spawn+teardown mpv (and a
                        # full prime/download) per blip. If it drops during settle,
                        # leave connected_state false so the next stable connect
                        # re-enters; the watchdog (also gated) is the backstop if
                        # the link settles without another gdbus edge.
                        if ! bt_link_stable "$_cmac"; then
                            log "$name" "link unstable during settle — deferring playback to next stable connect"
                            logev "$name" bt.connect_unstable mac="$_cmac"
                            # Ledger integrity: we logged bt.connect above but the
                            # link did not hold, so connected_state stays false and
                            # a later BlueZ drop emits NO bt.disconnect (guarded on
                            # connected_state==true). Without a closing event a
                            # naive connect→disconnect pairing reads this as a
                            # multi-hour "session" (it fooled the 2026-06-16 log
                            # review). Emit an explicit close so the connect is
                            # self-balancing in events.jsonl.
                            logev "$name" bt.connect_aborted mac="$_cmac"
                            continue
                        fi
                        connected_state[$dbus_id]=true
                        local cls
                        cls=$(device_class "$device_json")
                        if [[ "$cls" == "public" ]] && ! is_armed_for_play "$slot"; then
                            log "$name" "class=public not armed — staying idle (use scheduled or /play)"
                        else
                            local eff_queue="$queue"
                            if is_armed_for_play "$slot"; then
                                local armed_queue
                                armed_queue=$(armed_field "$slot" "queue")
                                # RESOLVE IT. `selected_queue` returns a fully-qualified URL, but an
                                # armed slot stores whatever /api/play was given — normally a bare
                                # ratingKey like "591918". Overriding with it unresolved handed curl a
                                # bare id, so `fetch_and_cache` failed with "No API and no cached
                                # playlist" and the slot never played. Config-driven queues were fine,
                                # which is why this only ever bit slots armed through the API.
                                # resolve_queue_url passes a full http(s) URL through untouched.
                                [[ -n "$armed_queue" ]] && eff_queue="$(armed_queue_url "$slot")"
                            fi
                            if [[ -n "$eff_queue" ]]; then
                                start_playback "$slot" "$name" "$(jq -r '.mac' <<< "$device_json")" "$eff_queue" "$shuffle" "$resume_queue" "$resume_track" "$bumper" || true
                            else
                                log "$name" "No queue configured"
                            fi
                        fi
                    fi
                elif echo "$line" | grep -q "'Connected': <false>"; then
                    if [[ "${connected_state[$dbus_id]}" == true ]]; then
                        # Bleed fix: end_session in FAST mode SIGKILLs this
                        # slot's mpv immediately (before any IPC), so PipeWire
                        # can't migrate the now-sinkless stream onto another
                        # connected headset ("green/blue piling onto yellow").
                        # This replaces the old LANE GUARDRAIL disconnect-time
                        # IPC mute, which raced the new mpv socket on reconnect
                        # and silenced fresh playback. No mute IPC here — just a
                        # hard kill. Resume position comes from state.json, kept
                        # fresh by the watchdog's periodic save.
                        log "$name" "Disconnected"
                        logev "$name" bt.disconnect mac="$(jq -r '.mac' <<< "$device_json")"
                        connected_state[$dbus_id]=false
                        if has_profile "$slot"; then profile_policy "$slot" drop >/dev/null || true; fi
                        # A public cast that has played is held open for its
                        # speaker (mpv still fast-killed); everything else ends.
                        bt_disconnect_session "$slot" "$name" "$device_json"
                        # Fast-path reconnect: a transient RF blip during an active
                        # schedule window shouldn't wait for the link keeper's
                        # next tick. Immediately (best-effort, backgrounded)
                        # page the headset; the gated connect handler resumes once the
                        # link proves stable. Gated to active windows so an off-hours
                        # power-off (user done) isn't chased.
                        if [[ "$(device_class "$device_json")" == "private" ]] \
                            && active_schedule_json "$device_json" >/dev/null 2>&1; then
                            kick_reconnect "$(jq -r '.mac' <<< "$device_json")" "$(slot_dir "$slot")"
                        fi
                    fi
                fi
            fi
        done
    done < <(gdbus monitor --system --dest org.bluez)
}

# =====================================================================
# `cmd` subcommand — invoked by web.py / NFC handlers / scripts.
# Performs remote-controlled play/stop/pause/next/prev/volume actions
# against any target device by color. Shares all state (.armed.json,
# mpv-socket) with the running daemon.
#
# Answers with ONE JSON line on stdout (the last line):
#   {"ok":true,"action":"play","applied":["grey"],
#    "skipped":[{"color":"red","reason":"not_playing","message":"..."}],
#    "applied_count":1,"skipped_count":1}
# and exits 0 whenever it ran: the JSON says what happened. web.py maps it to
# 200 / 404 / 409 (README "Play answers"). Exit 2 only for a usage error.
#
# A play answers at once: it arms the slot and returns. The slow half (the
# light through Home Assistant, the re-fetch + loadlist into a live mpv) runs
# in a detached job per slot (play_job_spawn) whose output goes to the slot's
# cast.log, so the caller's pipe closes when handle_cmd returns.
# =====================================================================

# Expand a target spec into a list of device-json blobs. Supports:
#   - single color: "red"
#   - comma list:   "red,yellow"
#   - groups:       "all", "all-private", "all-public"
expand_targets() {
    local spec="$1"
    case "$spec" in
        all)         jq -c '.devices[]' "$CONFIG_FILE" ;;
        all-private) jq -c '.devices[] | select((.class // "private") == "private")' "$CONFIG_FILE" ;;
        all-public)  jq -c '.devices[] | select(.class == "public")' "$CONFIG_FILE" ;;
        *)
            local c
            for c in ${spec//,/ }; do
                jq -c --arg c "$c" '.devices[] | select(.color == $c)' "$CONFIG_FILE"
            done
            ;;
    esac
}

# The colors in a comma-list target that name no device (groups never do).
unknown_targets() {
    local spec="$1" c
    case "$spec" in all|all-private|all-public) return 0 ;; esac
    for c in ${spec//,/ }; do
        jq -e --arg c "$c" 'any(.devices[]; .color == $c)' "$CONFIG_FILE" >/dev/null 2>&1 || echo "$c"
    done
}

# The name a person knows a speaker by: its label, else its name, else color.
speaker_label() { # device_json
    jq -r '.label // .name // .color // "The speaker"' <<< "$1" 2>/dev/null
}

# The plain sentence for a skip. args: reason label action [target]
skip_message() {
    local reason="$1" label="$2" action="$3"
    case "$reason" in
        unknown_target) echo "No speaker is called $4." ;;
        session_ended)  echo "$label's wind-down session has ended." ;;
        not_allowed)    echo "$label isn't allowed to play right now." ;;
        not_playing)
            case "$action" in
                pause)  echo "$label isn't playing anything to pause." ;;
                next)   echo "$label isn't playing anything to skip." ;;
                prev)   echo "$label isn't playing anything to go back in." ;;
                volume) echo "$label isn't playing anything, so its volume can't be set." ;;
                *)      echo "$label isn't playing anything." ;;
            esac ;;
        bad_request)
            case "$action" in
                play)   echo "A play needs something to play." ;;
                volume) echo "A volume change needs a value." ;;
                *)      echo "The $action command was missing a value." ;;
            esac ;;
        unknown_action) echo "The hub has no command called $action." ;;
        failed)
            case "$action" in
                disconnect) echo "$label didn't let go of its Bluetooth link." ;;
                play)       echo "$label couldn't start playing." ;;
                *)          echo "$label didn't take the $action command." ;;
            esac ;;
        *) echo "$label skipped the $action command." ;;
    esac
}

# One mpv IPC command for a control action: not_playing when there is no
# player, failed when it would not take the command. Prints the reason.
cmd_ipc() { # slot json -> 0 applied, 1 skipped (reason on stdout)
    local sock; sock="$(slot_dir "$1")/mpv-socket"
    [[ -S "$sock" ]] || { echo not_playing; return 1; }
    mpv_ipc "$sock" "$2" >/dev/null 2>&1 || { echo failed; return 1; }
}

# The slow half of a `cmd play`, run detached by cmd_detach (one per slot: a
# newer play kills the older job first). Each step first checks that this cast
# is still the armed one (cast_id): a newer play, a stop or an expiry ends the
# job. The daemon's cast check (cast_check_loop) pages a speaker with no link,
# and its connect/watchdog path starts a cast on a slot that had no mpv at the
# tap; this job never does either.
#   args: slot cast_id device_json mpv_pid_at_tap (empty: no mpv then)
play_job() {
    local slot="$1" cid="$2" device_json="$3" tap_pid="${4:-}"
    local mac name cls ha_entity_id tag dir sock
    mac=$(jq -r '.mac' <<< "$device_json")
    name=$(jq -r '.name // "device"' <<< "$device_json")
    cls=$(jq -r '.class // "private"' <<< "$device_json")
    ha_entity_id=$(jq -r '.ha_entity_id // empty' <<< "$device_json")
    tag=$(device_tag "$slot" "$mac" "$name")
    dir=$(slot_dir "$slot")

    # Public slot: its light powers the speaker (cast_light_claim_first).
    if [[ "$cls" == "public" && -n "$ha_entity_id" ]]; then
        if ! cast_mine "$slot" "$cid"; then
            logev "$tag" cast.play_job result=superseded step=light; return 0
        fi
        local conn_state=false device_path
        if device_path=$(device_path_for_mac "$mac" 2>/dev/null); then
            conn_state=$(busctl --system get-property org.bluez "$device_path" \
                org.bluez.Device1 Connected 2>/dev/null | awk '{print $NF}')
        fi
        [[ "$conn_state" == "true" ]] || conn_state=false
        if ! cast_light_claim_first "$slot" "$ha_entity_id" "$conn_state" "$tag" "$cid"; then
            logev "$tag" cast.play_job result=ended step=light; return 0
        fi
    fi

    # Reload only the player that was live at the tap. No mpv then: the
    # daemon starts this cast itself. A different mpv now (the watchdog started
    # one during a slow light step) already plays the armed queue.
    [[ -n "$tap_pid" ]] || return 0
    sock="$dir/mpv-socket"
    if ! kill -0 "$tap_pid" 2>/dev/null || [[ "$(cat "$dir/mpv.pid" 2>/dev/null)" != "$tap_pid" ]] \
        || [[ ! -S "$sock" ]]; then
        logev "$tag" cast.play_job result=skipped step=reload why=player_changed
        return 0
    fi
    # One writer of playlist.m3u / .bg_remaining at a time; an older job that
    # gets the lock after a newer play finds the cast superseded and stops.
    ( { command -v flock >/dev/null 2>&1 && flock -w 120 5; } || true
      if ! cast_mine "$slot" "$cid"; then
          logev "$tag" cast.play_job result=superseded step=fetch; exit 0
      fi
      local queue_url play_volume
      queue_url=$(armed_queue_url "$slot")
      play_volume=$(armed_field "$slot" volume)
      [[ -n "$queue_url" ]] || exit 0
      log "cmd" "$tag: mpv alive, building override playlist and loadlist'ing"
      fetch_and_cache "$slot" "$tag" "$queue_url" "$(effective_shuffle "$slot" false)" || true
      if ! cast_mine "$slot" "$cid"; then
          logev "$tag" cast.play_job result=superseded step=loadlist; exit 0
      fi
      echo "{\"command\":[\"loadlist\",\"$dir/playlist.m3u\",\"replace\"]}" \
          | socat - "$sock" >/dev/null 2>&1
      if [[ "$play_volume" =~ ^[0-9]+$ ]]; then
          # Inside the slot's bounds, as a play that wakes the speaker is
          # (armed_start_volume). Before 2026-12-04 this path set it unclamped.
          local _vd _vmin _vmax
          read -r _vd _vmin _vmax <<< "$(slot_volume "$slot")"
          _vmax=$(slot_ceiling "$slot" "${_vmax:-100}")
          (( play_volume > _vmax )) && play_volume=$_vmax
          (( play_volume < ${_vmin:-0} )) && play_volume=${_vmin:-0}
          echo "{\"command\":[\"set_property\",\"volume\",$play_volume]}" \
              | socat - "$sock" >/dev/null 2>&1
      fi
      # Stream the remainder in the background, then reconcile the full list
      # into mpv. Both inherit this job's cast.log, never the playlist lock.
      rm -f "$dir/.bg_done"
      spawn_bg_downloader "$slot" "$tag" 5>&-
      ( exec 9>&- 5>&-
        for _ in $(seq 1 120); do [[ -f "$dir/.bg_done" ]] && break; sleep 1; done
        rm -f "$dir/.bg_done"
        loadlist_replace_preserving_pos "$slot" "$tag" ) &
      logev "$tag" cast.play_job result=loaded
    ) 5>"$dir/.play_job.lock"
}

# Close every inherited descriptor above stderr. A detached job must not hold a
# lock fd, nor a pipe bash saved while running a redirected command (`fn >&2`
# keeps the original stdout open on fd 10+ for the duration, and a forked
# subshell inherits it): either would keep web.py's pipe open.
close_inherited_fds() {
    local fd
    for fd in $(seq 3 63); do eval "exec $fd>&-" 2>/dev/null; done
}

# Kill a process and every descendant (children first).
kill_tree() { # pid
    local c
    for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done
    kill "$1" 2>/dev/null || true
}

# Detach a function for a slot: stdin from /dev/null, stdout+stderr to the
# slot's cast.log, every inherited lock fd closed. The caller's pipe (web.py's
# subprocess) never sees it, so the answer is not held open. One job per slot:
# a prior one still running is killed first (its light claim, if any, stands
# and is settled by the newer cast or expires; see light_pending_fresh).
#   args: slot fn [args...]
cmd_detach() {
    local slot="$1"; shift
    local dir old; dir=$(slot_dir "$slot"); mkdir -p "$dir"
    old=$(cat "$dir/.play_job.pid" 2>/dev/null) || old=""
    if [[ "$old" =~ ^[0-9]+$ ]] && kill -0 "$old" 2>/dev/null; then
        kill_tree "$old"
        logev "$slot" cast.play_job result=replaced pid="$old"
    fi
    [[ -f "$dir/cast.log" && $(file_size_bytes "$dir/cast.log") -gt $((1024*1024)) ]] && \
        mv "$dir/cast.log" "$dir/cast.log.1"
    ( close_inherited_fds; set +e
      "$@" ) >> "$dir/cast.log" 2>&1 < /dev/null &
    echo $! > "$dir/.play_job.pid"
}

handle_cmd() {
    local action="$1" target="$2"
    shift 2 || true
    local content_id="" volume="" duration_min="" resume_previous="" shuffle="" start=""
    while (( $# )); do
        case "$1" in
            --volume) volume="$2"; shift 2 ;;
            --duration) duration_min="$2"; shift 2 ;;
            --resume) resume_previous="$2"; shift 2 ;;
            --shuffle)
                case "$2" in yes|true) shuffle=true ;; no|false) shuffle=false ;; *) shuffle="" ;; esac
                shift 2 ;;
            --start) start="$2"; shift 2 ;;
            *)
                # First positional after target = content_id (for play)
                if [[ -z "$content_id" ]]; then
                    content_id="$1"; shift
                else
                    shift
                fi
                ;;
        esac
    done

    if [[ -z "$action" || -z "$target" ]]; then
        echo "usage: $0 cmd <action> <target> [content_id] [--volume N] [--duration N] [--resume yes|no] [--shuffle yes|no] [--start <content id>]" >&2
        return 2
    fi

    # Results: one applied color per line, one skip as a JSON object per line.
    local applied_list="" skipped_list=""
    _cmd_applied() { applied_list+="$1"$'\n'; }
    _cmd_skip() { # color reason label
        local m; m=$(skip_message "$2" "$3" "$action" "$1")
        skipped_list+="$(jq -nc --arg c "$1" --arg r "$2" --arg m "$m" \
            '{color:$c, reason:$r, message:$m}')"$'\n'
    }

    local targets unknown c
    targets=$(expand_targets "$target")
    unknown=$(unknown_targets "$target")
    for c in $unknown; do _cmd_skip "$c" unknown_target "$c"; done
    if [[ -z "$targets" && -z "$unknown" ]]; then
        # A group with no devices in it.
        _cmd_skip "$target" unknown_target "$target"
    fi

    local device_json color slot mac name cls tag label reason
    while IFS= read -r device_json; do
        [[ -z "$device_json" ]] && continue
        color=$(jq -r '.color' <<< "$device_json")
        slot=$(jq -r '.slot' <<< "$device_json")
        mac=$(jq -r '.mac' <<< "$device_json")
        name=$(jq -r '.name // "device"' <<< "$device_json")
        cls=$(jq -r '.class // "private"' <<< "$device_json")
        label=$(speaker_label "$device_json")
        tag=$(device_tag "$slot" "$mac" "$name")

        case "$action" in
            play)
                if has_profile "$slot"; then
                    local ps
                    ps=$(profile_policy "$slot" ensure) || { _cmd_skip "$color" failed "$label"; continue; }
                    if [[ "$(jq -r '.allowed' <<< "$ps")" != true ]]; then
                        if [[ "$(jq -r '.phase // empty' <<< "$ps")" == ended ]]; then
                            _cmd_skip "$color" session_ended "$label"
                        else
                            _cmd_skip "$color" not_allowed "$label"
                        fi
                        continue
                    fi
                    # Start/resume the profile; a remote play does not replace its queues or clock.
                    if [[ -S "$(slot_dir "$slot")/mpv-socket" ]]; then
                        mpv_ipc "$(slot_dir "$slot")/mpv-socket" '{"command":["set_property","pause",false]}' >/dev/null || true
                    else
                        cmd_detach "$slot" start_playback "$slot" "$tag" "$mac" "$(selected_queue "$device_json")" false false false
                    fi
                    _cmd_applied "$color"; continue
                fi
                if [[ -z "$content_id" ]]; then
                    echo "play requires content_id" >&2
                    _cmd_skip "$color" bad_request "$label"; continue
                fi
                # Per-target copies: a multi-target play must not carry one
                # speaker's cast defaults onto the next device.
                local play_volume="$volume" play_duration="$duration_min"
                # Asked for by the caller, not a cast default: explicit intent.
                local volume_explicit=false
                [[ -n "$volume" ]] && volume_explicit=true
                # Public slot: a cast with no --duration ends at the speaker's
                # cast_max_min (else OVERRIDE_TTL_MIN), and one with no --volume
                # starts at its cast_volume (else volume.default). Private slots
                # take neither.
                if [[ "$cls" == "public" ]]; then
                    local cast_max cast_vol
                    if [[ -z "$play_duration" ]]; then
                        cast_max=$(jq -r '.cast_max_min // empty' <<< "$device_json")
                        if [[ "$cast_max" =~ ^[0-9]+$ ]] && (( cast_max > 0 )); then
                            play_duration="$cast_max"
                        fi
                    fi
                    if [[ -z "$play_volume" ]]; then
                        cast_vol=$(jq -r '.cast_volume // empty' <<< "$device_json")
                        [[ "$cast_vol" =~ ^[0-9]+$ ]] && play_volume="$cast_vol"
                    fi
                fi
                log "cmd" "play target=$color slot=$slot queue=$content_id volume=$play_volume duration=$play_duration shuffle=${shuffle:-device} start=$start" >&2
                # Arm only, in one locked write. A claim on the light from a
                # play still armed carries over inside that write (arm_slot);
                # the job below decides about the light for this play.
                arm_slot "$slot" "$content_id" "$play_volume" "$play_duration" "api" false \
                    "" "$shuffle" "$start" "$volume_explicit"
                local cid; cid=$(cast_id_of "$slot")
                logev "$tag" cast.armed cast_id="$cid" queue="$content_id" shuffle="${shuffle:-device}" start="$start"
                # The light decision and a live mpv's reload run detached.
                # The job reloads only the mpv seen here (its pid); with none,
                # the daemon's connect/watchdog path starts this cast. A public
                # speaker with no link gets its reconnect ladder from the
                # daemon's cast check (cast_check_loop), not from here.
                local tap_pid="" _p
                if [[ -S "$(slot_dir "$slot")/mpv-socket" ]]; then
                    _p=$(cat "$(slot_dir "$slot")/mpv.pid" 2>/dev/null) || _p=""
                    [[ "$_p" =~ ^[0-9]+$ ]] && kill -0 "$_p" 2>/dev/null && tap_pid="$_p"
                fi
                if [[ "$cls" == "public" || -n "$tap_pid" ]]; then
                    cmd_detach "$slot" play_job "$slot" "$cid" "$device_json" "$tap_pid"
                fi
                _cmd_applied "$color"
                ;;
            stop)
                if has_profile "$slot"; then profile_policy "$slot" stop >/dev/null || true; fi
                log "cmd" "stop target=$color slot=$slot" >&2
                # The light-off runs detached: the answer does not wait on HA.
                end_session "$slot" "$tag" graceful restore-detached >&2
                _cmd_applied "$color"
                ;;
            disconnect)
                if has_profile "$slot"; then profile_policy "$slot" stop >/dev/null || true; fi
                # Hand the speaker back. `stop` only kills mpv — the daemon has
                # no other Disconnect anywhere, so the A2DP link stays ours and
                # a phone (or any other source) is locked out until the device
                # itself drops. That is right for the single-purpose headbands
                # and wrong for a speaker we share, so releasing is explicit.
                log "cmd" "disconnect target=$color slot=$slot" >&2
                # Keep the light: it powers the speaker the phone is taking back.
                end_session "$slot" "$tag" graceful keep >&2
                # Drop the override too: a released device is not "still owed"
                # an override, and leaving one armed would re-grab the speaker
                # the moment it reconnects.
                disarm_slot "$slot"
                # ...and tell the link keeper to leave it alone until Fix, a
                # play, or the speaker connecting to the hub by itself.
                : > "$(slot_dir "$slot")/.released"
                local device_path
                if device_path=$(device_path_for_mac "$mac" 2>/dev/null); then
                    if timeout 25 busctl --system call org.bluez "$device_path" \
                        org.bluez.Device1 Disconnect >/dev/null 2>&1; then
                        logev "$tag" bt.released mac="$mac"
                        _cmd_applied "$color"
                    else
                        log "cmd" "$color: Disconnect call failed" >&2
                        logev "$tag" bt.release_failed mac="$mac"
                        _cmd_skip "$color" failed "$label"
                    fi
                else
                    # Nothing bonded to release: already handed back.
                    log "cmd" "$color: no BlueZ device object — already released" >&2
                    _cmd_applied "$color"
                fi
                ;;
            pause|next|prev)
                local ipc='{"command":["cycle","pause"]}'
                [[ "$action" == next ]] && ipc='{"command":["playlist-next"]}'
                [[ "$action" == next ]] && has_profile "$slot" && ipc='{"command":["script-message","hub-next"]}'
                [[ "$action" == prev ]] && ipc='{"command":["playlist-prev"]}'
                if reason=$(cmd_ipc "$slot" "$ipc"); then
                    _cmd_applied "$color"
                else
                    _cmd_skip "$color" "$reason" "$label"
                fi
                ;;
            volume)
                local v="${content_id:-${volume:-}}"
                if [[ ! "$v" =~ ^[0-9]+$ ]]; then
                    echo "volume requires a value" >&2
                    _cmd_skip "$color" bad_request "$label"; continue
                fi
                # Clamp to device's max
                local vmax
                vmax=$(jq -r --argjson s "$slot" \
                    '.devices[] | select(.slot == $s) | .volume.max // 100' \
                    "$CONFIG_FILE")
                vmax=$(slot_ceiling "$slot" "$vmax")
                (( v > vmax )) && v=$vmax
                (( v < 0 )) && v=0
                if reason=$(cmd_ipc "$slot" "{\"command\":[\"set_property\",\"volume\",$v]}"); then
                    _cmd_applied "$color"
                else
                    _cmd_skip "$color" "$reason" "$label"
                fi
                ;;
            *)
                echo "unknown action: $action" >&2
                _cmd_skip "$color" unknown_action "$label"
                ;;
        esac
    done <<< "$targets"

    jq -nc --arg a "$action" --arg ap "$applied_list" --arg sk "$skipped_list" '
        ($ap | split("\n") | map(select(length > 0))) as $applied
        | ($sk | split("\n") | map(select(length > 0) | fromjson)) as $skipped
        | {ok: true, action: $a, applied: $applied, skipped: $skipped,
           applied_count: ($applied | length), skipped_count: ($skipped | length)}'
    return 0
}

# Only run the command dispatch (and its config-cache side effects) when this
# script is executed directly. When sourced (e.g. by the bash test harness),
# all functions are defined but nothing auto-launches or exits.
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    # Always materialize the runtime JSON cache from devices.yml before any
    # subcommand runs — jq paths throughout the script depend on it.
    refresh_config_cache || {
        echo "[startup] No usable config (looked for $CONFIG_YML / $CONFIG_JSON_LEGACY)" >&2
        exit 1
    }

    case "${1:-monitor}" in
        monitor)
            # The monitor daemon owns the running mpv/avrcp/dispatcher child
            # processes; on EXIT it should clean them up. One-shot subcommands
            # (cmd, stop) must NOT have this trap — otherwise their EXIT would
            # tear down the daemon's mpv processes.
            trap stop_all EXIT
            monitor
            ;;
        stop)    stop_all ;;
        cmd)     shift; handle_cmd "$@" ;;
        alert)   shift; dispatch_alert "$@" ;;   # used by slot_link.py keep
        profile-fallback) shift; profile_fallback "$@" ;;
        *)       echo "Usage: $0 {monitor|stop|cmd <action> <target> [args]}" ;;
    esac
fi

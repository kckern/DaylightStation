#!/usr/bin/env bash
# private-from-infisical.sh <command> [args...]
#
# Runs one command with the Android build's private inputs taken from Infisical:
#   - DAYLIGHT_ANDROID_PRIVATE  -> a 0600 file in a private temp dir, exported as
#                                  $DAYLIGHT_ANDROID_TOKENS for the command
#   - ANDROID_DEBUG_KEYSTORE_B64 -> ~/.android/debug.keystore, written only when
#                                  that file is missing or differs (the old one is
#                                  backed up to ~/.android/_backups/ first)
# The temp dir is removed when the command ends, however it ends.
#
#   tools/private-from-infisical.sh ./gradlew :shell:assembleShieldDebug
#   tools/private-from-infisical.sh node ../../cli/daylight-device.cli.mjs status shield
#
# Uses the developer's own `infisical login`. Settings (environment variables):
#   INFISICAL_PROJECT_ID         required; the project holding the secrets
#                                (read from the repo-root .env when not set)
#   DAYLIGHT_INFISICAL_ENV       default prod
#   DAYLIGHT_INFISICAL_PATH      default /home/daylight-android
#   DAYLIGHT_INFISICAL_DOMAIN    optional --domain for the CLI (else the login's own)
#   DAYLIGHT_SKIP_KEYSTORE=1     leave ~/.android/debug.keystore alone
#
# Prints only the number of device entries and the keystore's SHA-256
# fingerprints. Never a value.
set -euo pipefail

if [ $# -eq 0 ]; then
  sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
  exit 64
fi

command -v infisical >/dev/null 2>&1 || { echo "private-from-infisical: the infisical CLI is not installed" >&2; exit 69; }

repo_root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "${INFISICAL_PROJECT_ID:-}" ] && [ -n "$repo_root" ] && [ -f "$repo_root/.env" ]; then
  INFISICAL_PROJECT_ID="$(sed -n 's/^INFISICAL_PROJECT_ID=//p' "$repo_root/.env" | tail -1 | tr -d '"'"'"' ')"
fi
[ -n "${INFISICAL_PROJECT_ID:-}" ] || { echo "private-from-infisical: set INFISICAL_PROJECT_ID (or add it to the repo-root .env)" >&2; exit 64; }

inf_env="${DAYLIGHT_INFISICAL_ENV:-prod}"
inf_path="${DAYLIGHT_INFISICAL_PATH:-/home/daylight-android}"
inf_args=(--projectId "$INFISICAL_PROJECT_ID" --env "$inf_env" --path "$inf_path" --plain --silent)
if [ -n "${DAYLIGHT_INFISICAL_DOMAIN:-}" ]; then inf_args+=(--domain "$DAYLIGHT_INFISICAL_DOMAIN"); fi

umask 077
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/daylight-android-private.XXXXXX")"
cleanup() { rm -rf "$tmp_dir"; }
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else sha256sum "$1" | cut -d' ' -f1; fi
}

# ── Private device file ──────────────────────────────────────────────
private_file="$tmp_dir/daylight-android.yml"
if ! infisical secrets get DAYLIGHT_ANDROID_PRIVATE "${inf_args[@]}" > "$private_file" 2>"$tmp_dir/err"; then
  echo "private-from-infisical: could not read DAYLIGHT_ANDROID_PRIVATE ($inf_env $inf_path); is \`infisical login\` current?" >&2
  # The CLI's error text names the failure, not the value.
  sed -n '1,5p' "$tmp_dir/err" >&2
  exit 1
fi
chmod 600 "$private_file"
if [ ! -s "$private_file" ]; then
  echo "private-from-infisical: DAYLIGHT_ANDROID_PRIVATE is empty" >&2
  exit 1
fi
# Top-level keys other than placeholders: are the device entries.
entries="$(grep -E '^[A-Za-z0-9_][A-Za-z0-9_.-]*:' "$private_file" | grep -vc '^placeholders:' || true)"
echo "private-from-infisical: loaded ${entries} device entries from $inf_env $inf_path"

# ── Debug keystore ───────────────────────────────────────────────────
if [ "${DAYLIGHT_SKIP_KEYSTORE:-}" != "1" ]; then
  ks_new="$tmp_dir/debug.keystore"
  if ! infisical secrets get ANDROID_DEBUG_KEYSTORE_B64 "${inf_args[@]}" 2>"$tmp_dir/err" | base64 --decode > "$ks_new" 2>/dev/null || [ ! -s "$ks_new" ]; then
    echo "private-from-infisical: could not read ANDROID_DEBUG_KEYSTORE_B64; ~/.android/debug.keystore left as it is" >&2
    sed -n '1,5p' "$tmp_dir/err" >&2
    exit 1
  fi
  chmod 600 "$ks_new"
  ks_live="$HOME/.android/debug.keystore"
  new_sha="$(sha256_of "$ks_new")"
  # Same-directory temp file, then rename: the live keystore is never half-written.
  install_keystore() {
    local staged
    staged="$(mktemp "$HOME/.android/.debug.keystore.XXXXXX")"
    cp "$ks_new" "$staged" && chmod 600 "$staged" && mv -f "$staged" "$ks_live" || { rm -f "$staged"; return 1; }
  }
  if [ ! -f "$ks_live" ]; then
    mkdir -p "$HOME/.android"
    install_keystore
    echo "private-from-infisical: restored ~/.android/debug.keystore (file sha256 $new_sha)"
  elif [ "$(sha256_of "$ks_live")" != "$new_sha" ]; then
    backup_dir="$HOME/.android/_backups"
    mkdir -p "$backup_dir"
    backup="$backup_dir/debug.keystore.bak-$(date +%Y%m%d-%H%M%S)-replaced-from-infisical"
    cp -p "$ks_live" "$backup"
    install_keystore
    echo "private-from-infisical: ~/.android/debug.keystore differed; old one kept at $backup; replaced (file sha256 $new_sha)"
  else
    echo "private-from-infisical: ~/.android/debug.keystore matches (file sha256 $new_sha)"
  fi
  # The signing certificate's fingerprint is public (adb and Play show it); it is what an
  # installed build must match for an update to install over it.
  if command -v keytool >/dev/null 2>&1; then
    cert_sha="$(keytool -list -v -keystore "$ks_live" -storepass android -alias androiddebugkey 2>/dev/null \
      | sed -n 's/^[[:space:]]*SHA256: //p' | head -1 || true)"
    if [ -n "$cert_sha" ]; then echo "private-from-infisical: signing certificate SHA-256 $cert_sha"; fi
  fi
fi

export DAYLIGHT_ANDROID_TOKENS="$private_file"
# Not exec: the EXIT trap must run after the command to remove the file.
set +e
"$@"
status=$?
set -e
exit "$status"

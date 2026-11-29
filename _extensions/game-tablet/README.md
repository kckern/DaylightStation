# game-tablet

Scripts for the debloated SM-T590 game tablet (RetroArch + the DaylightStation phone app).
The runbook is `__docs/runbooks/android/game-tablet.md`.

- `debloat/sm-t590-remove.txt`: reviewed package remove list, `## batch N` sections.
- `debloat/debloat.sh`: removes or restores one batch for user 0, reversibly
  (`bash debloat/debloat.test.sh` runs it against a fake adb).
- `retroarch/viewport.mjs`: bezel hole (a console manifest's `presentation.screen`) to
  RetroArch custom viewport offsets.
- `retroarch/overrides.mjs`: per-core override + GLSL preset from the Shield's core configs
  and `systems.yml` (`node --test retroarch/*.test.mjs`).
- `retroarch/presets/`: the two shader presets that hold 60 fps on this GPU.

Binaries (ROMs, overlays, shaders, the tablet's final config) are on the media mount at
`media/emulation/_retroarch-android/`, never in git. No addresses or serials here: those
are in `CLAUDE.local.md`.

# Harlequin Game Boy dot-matrix shader

Five-pass RetroArch GLSL shader that draws a Game Boy picture as an LCD: each
dark pixel becomes a dot on a paper background, with a light gap around it, a
soft drop shadow beneath it, and a short response-time trail when it moves.
Blank pixels draw nothing, so empty screen is plain paper.

The arcade runs it *inside* the EmulatorJS core (`presentation.ejs_shader` in a
console manifest), which is the only place a shader can read the game pixels —
see `__docs/reference/gaming/emulator-resilience.md`, "Picture shaders".

## Origin and licence

`gb-pass0.glsl` … `gb-pass4.glsl` (installed to `media/vendor/shaders/gameboy/` by
`npm run install:assets`, fetched at runtime from `/vendor/shaders/gameboy/`; not in
this repo, which also keeps GPL text out of the MIT bundle) and the textures `paper-bg.png` and
`gbp-palette.png` (unmodified, from `resources/sample-bgs/` and
`resources/sample-palettes/`) come from
[libretro/glsl-shaders](https://github.com/libretro/glsl-shaders)
`handheld/shaders/gameboy/` — Harlequin's 2013 "Game Boy" shader, GPL-3.0.

The textures are bitmaps, so they are **not** in this repo. They live on the
media mount at `media/emulation/_engine/shaders/gameboy/`, and each console
manifest names them in `presentation.ejs_shader_textures`. `EmulatorSession`
fetches them at boot.
The files keep their licence headers; the GPL applies to them, not to the rest
of this MIT repository. If they are not installed the arcade shows the picture
unfiltered and logs `emulator.shader.unavailable` once. The Shield TV in this household runs the same shader's
slang v1.1 (Matt Akins, 2025) through RetroArch; this is the web port of its look.

## Local patches (diff against upstream)

- **pass0 — snap near-zero dot opacity to zero.** Gambatte's DMG "white" is
  (255, 251, 255), not pure white, so every blank pixel carried ~0.5% opacity
  and pass4 treated it as a dot: the paper under it was flattened and a grid
  appeared over empty screen. Opacity below 3% is now zero.
- **pass0 + pass4 — `color_toggle` parameter** (from v1.1). At 1 the dot takes
  the game's own colour instead of the palette foreground, and pass4 stops
  tinting it with the palette background. Used by the Game Boy Color preset.
  Its `#pragma parameter` is in pass0 only: declared in both passes, the web
  core's RetroArch honoured the pragma default but dropped the preset's
  override (verified 2026-09-25). Parameters are set on every pass by name,
  so pass4 still receives it through its plain `uniform` declaration.

- **pass4, handheld copy only — the dot grid at screen resolution** (2026-11-29;
  `media/emulation/_handheld/retroarch/presentation/shaders_daylight/gameboy/`). The
  Android tablet runs passes 0-3 at 3x the LCD (its GPU holds 60 fps there, not at 4x or
  5x), and pass4 sampled that texture nearest-neighbour onto a 5x viewport, making dots 1
  and 2 pixels wide by turns (moiré). Pass4 now finds each game pixel's cell at screen
  resolution, makes its first column and row the gap, and reads the colour and alpha from
  the 3x texture at the cell's dot texel (or its gap texel inside the gap, keeping the
  blend between neighbouring dots). Even at any whole multiple; it adds the
  `OrigInputSize` uniform. The web copy here is unchanged.

## Presets

| File | For | Overrides |
|---|---|---|
| `gameboy-harlequin.glslp` | Game Boy (`gb`) | `baseline_alpha 0`, `screen_light 1.15` |
| `gameboy-harlequin-color.glslp` | Game Boy Color (`gbc`) | the above + `color_toggle 1` |

Paths inside the presets are flat: EmulatorJS writes every resource straight
into the core's `/shader/` directory. The PNG textures are written by
`EmulatorEngine.applyShader` as raw bytes, not through EmulatorJS's resource
list — its path UTF-8-encodes the data and corrupts binaries.

## Scaling

This version needs the picture at a whole-number scale (`video_scale_factor =
floor(viewport / framebuffer)` in pass0), so the Game Boys keep
`screen_scaling: integer`. v1.1's fullscreen mode would lift that; it has not
been ported.

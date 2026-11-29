import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildOverride } from './overrides.mjs';

const shield = [
  'video_shader_enable = "true"',
  'video_shader = "/storage/emulated/0/RetroArch/config/Gambatte/Gambatte.slangp"',
  'input_overlay_enable = "true"',
  'input_overlay = "/storage/emulated/0/RetroArch/overlays/borders/gameboy_animated_border/gameboy_animated_border.cfg"',
  'aspect_ratio_index = "23"',
  'custom_viewport_width = "803"',
  'custom_viewport_x = "-3"',
].join('\n');
const rect = { x: 29.04, y: 10.88, width: 41.667, height: 66.667 };

test('keeps shader and overlay, replaces the Shield viewport with the computed one', () => {
  const out = buildOverride(shield, rect, { width: 1920, height: 1200 });
  // The tablet's gl driver runs the GLSL preset beside the override, not the Shield's slang one.
  assert.match(out, /^video_shader = "\/storage\/emulated\/0\/RetroArch\/config\/Gambatte\/Gambatte.glslp"$/m);
  assert.match(out, /^input_overlay = ".*gameboy_animated_border.cfg"$/m);
  assert.match(out, /^custom_viewport_width = "800"$/m);
  assert.match(out, /^custom_viewport_y = "-69"$/m);
  assert.doesNotMatch(out, /"803"|"-3"/);
});

test('always sets custom aspect and overlay auto-scale', () => {
  const out = buildOverride('video_shader_enable = "true"', rect, { width: 1920, height: 1200 });
  assert.match(out, /^aspect_ratio_index = "23"$/m);
  assert.match(out, /^input_overlay_auto_scale = "true"$/m);
});

test('each key appears once', () => {
  const out = buildOverride(shield, rect, { width: 1920, height: 1200 });
  const keys = out.trim().split('\n').map((l) => l.split(' = ')[0]);
  assert.equal(new Set(keys).size, keys.length);
});

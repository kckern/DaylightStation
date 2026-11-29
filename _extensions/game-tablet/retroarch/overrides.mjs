// Per-core RetroArch overrides for the game tablet, built from the Shield's proven core
// configs (shader + overlay lines) and the bezel holes in our console manifests.
//   node overrides.mjs <stagingDir> <outDir> <screenW> <screenH>
// stagingDir holds config/<Core>/<Core>.cfg as pulled from the Shield; the manifests are
// read from $DAYLIGHT_BASE_PATH/media/emulation.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { viewport } from './viewport.mjs';

const VIEWPORT_KEYS = ['custom_viewport_x', 'custom_viewport_y', 'custom_viewport_width', 'custom_viewport_height'];

// The tablet runs RetroArch's gl driver, so each core's shader is a GLSL preset beside its
// override (<Core>.glslp, copied from ./presets), not the Shield's slang one.
export function buildOverride(shieldCfg, rect, screen) {
  const kept = new Map();
  for (const line of shieldCfg.split('\n')) {
    const m = line.match(/^\s*([a-z0-9_]+)\s*=\s*(.*)$/);
    if (m && !VIEWPORT_KEYS.includes(m[1])) kept.set(m[1], m[2]);
  }
  if (kept.has('video_shader')) kept.set('video_shader', kept.get('video_shader').replace(/\.slangp"$/, '.glslp"'));
  kept.set('aspect_ratio_index', '"23"');
  kept.set('input_overlay_auto_scale', '"true"');
  for (const [k, v] of Object.entries(viewport(rect, screen.width, screen.height))) kept.set(k, `"${v}"`);
  return [...kept].map(([k, v]) => `${k} = ${v}`).join('\n') + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [stagingDir, outDir, w, h] = process.argv.slice(2);
  if (!stagingDir || !outDir || !w || !h) {
    console.error('usage: overrides.mjs <stagingDir> <outDir> <screenW> <screenH>');
    process.exit(2);
  }
  const base = process.env.DAYLIGHT_BASE_PATH;
  if (!base) { console.error('DAYLIGHT_BASE_PATH is not set'); process.exit(2); }
  const systems = parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'systems.yml'), 'utf8'));
  const here = dirname(fileURLToPath(import.meta.url));
  for (const [core, { manifest, preset }] of Object.entries(systems)) {
    const rect = parse(readFileSync(join(base, 'media/emulation', manifest), 'utf8'))?.presentation?.screen;
    if (!rect) throw new Error(`${core}: ${manifest} has no presentation.screen`);
    const shield = readFileSync(join(stagingDir, 'config', core, `${core}.cfg`), 'utf8');
    mkdirSync(join(outDir, core), { recursive: true });
    writeFileSync(join(outDir, core, `${core}.cfg`), buildOverride(shield, rect, { width: Number(w), height: Number(h) }));
    writeFileSync(join(outDir, core, `${core}.glslp`), readFileSync(join(here, 'presets', `${preset}.glslp`), 'utf8'));
    console.log(`${core}: ${JSON.stringify(viewport(rect, Number(w), Number(h)))}`);
  }
}

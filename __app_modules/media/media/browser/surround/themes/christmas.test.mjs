// __app_modules/media/media/browser/surround/themes/christmas.test.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import * as sass from 'sass-embedded';
import { CHRISTMAS_SURROUND_THEME, CHRISTMAS_STILL_SURROUND_THEME } from '../../surround-christmas.mjs';
import { videoClear } from '../../../../../../__capabilities/playback/browser/surround/videoPath.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const css = sass.compile(path.join(__dirname, 'christmas.scss')).css;

describe('christmas theme', () => {
  it('names both looks', () => {
    expect(CHRISTMAS_SURROUND_THEME).toBe('christmas');
    expect(CHRISTMAS_STILL_SURROUND_THEME).toBe('christmas-still');
  });
  // THE SHIELD BUDGET, the picture's half (2026-12-02): anything of the frame's
  // drawn over the video takes every frame through GPU compositing on the
  // living-room Shield. TO GO RED: drop the registration in surround-christmas.mjs.
  it('keeps the picture clear on both looks', () => {
    expect(videoClear({}, CHRISTMAS_SURROUND_THEME)).toBe(true);
    expect(videoClear({}, CHRISTMAS_STILL_SURROUND_THEME)).toBe(true);
  });
  it('sets every custom property the reused modules read, on both looks', () => {
    for (const prop of ['--ink', '--ink-soft', '--brass', '--brass-lit', '--bond-ground',
      '--programme', '--programme-edge', '--surround-display', '--surround-body', '--surround-annotation']) {
      expect(css).toContain(`${prop}:`);
    }
    expect(css).toContain('.surround-frame--theme-christmas-still');
  });
  it('snows only on the snowing look, and never for reduced motion', () => {
    const snowRules = css.split('}').filter((r) => r.includes('christmas-snow'));
    expect(snowRules.length).toBeGreaterThan(0);
    expect(snowRules.join('}')).not.toContain('christmas-still');
    expect(snowRules.join('}')).not.toContain('__stage');
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*animation:\s*none/);
  });

  // THE SHIELD BUDGET (2026-12-02): snow behind the picture and the band cost
  // about three screens of translucent layer per frame and halved the TV's
  // render rate. TO GO RED: put a sheet back on the column, animate anything
  // but transform, use alpha ink or a filter in a flake, or drop the steps.
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}');
  const sheetRules = rules.filter((r) => /::(before|after)/.test(r) && r.includes('region--right') && /animation:|background-image:/.test(r));

  it('draws the snow in the side rail only, never on the column behind the picture', () => {
    expect(sheetRules.length).toBeGreaterThan(0);
    const snowSelectors = rules.filter((r) => r.includes('christmas-snow') || r.includes('will-change'));
    for (const r of snowSelectors) {
      if (r.includes('@keyframes')) continue;
      expect(r).not.toContain('surround-frame__main');
      expect(r).not.toContain('__footer');
    }
  });

  it('moves the sheets by transform alone, in steps, with solid flakes and no filter', () => {
    const keyframes = css.match(/@keyframes christmas-snow-[\s\S]*?\}\s*\}/g) || [];
    expect(keyframes.length).toBe(2);
    for (const k of keyframes) {
      const props = [...k.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      expect(new Set(props)).toEqual(new Set(['transform']));
    }
    for (const r of sheetRules.filter((x) => x.includes('animation:') && !x.includes('animation: none'))) {
      expect(r).toMatch(/steps\(\d+\)/);
      expect(r).not.toMatch(/filter|opacity/);
      expect(r).not.toMatch(/rgba\(|hsla\(/);
    }
  });

  it('snows light by default, a second sheet only at full, and none at off', () => {
    const before = rules.find((r) => r.includes('region--right::before') && r.includes('animation:'));
    const after = rules.find((r) => r.includes('region--right::after') && r.includes('animation:'));
    expect(before).toContain(':not(.surround-frame--snow-off)');
    expect(after).toContain('.surround-frame--snow-full');
  });
});

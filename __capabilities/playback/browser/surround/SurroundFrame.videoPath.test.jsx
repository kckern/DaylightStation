// THE VIDEO'S PATH, in the frame and its sheets.
//
// On the living-room Shield a full-screen video plays at ~51 fps and the same
// video inside the surround at 23-42. Anything drawn OVER the picture, clipping
// it, filtering it or putting it on a fractional pixel takes the decoded frame
// off the cheap path and through GPU compositing every frame. These specs pin
// the frame's side of that: whole device pixels and no clip or filter always,
// and for a theme that opts in (christmas), nothing over the picture at rest.
// TO GO RED: hang the plate or the band back over an opted-in picture, let the
// band lose the strip it gave up, clip or filter the media box, leave the
// parted curtain visible, or let the media box size from a fraction.
// See __docs/reference/player/surround/design.md, "Performance on the Shield".
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import * as sass from 'sass-embedded';
import SurroundFrame from './SurroundFrame.jsx';
import { registerSurroundModule, resetSurroundRegistry } from './registry.js';
import { registerSurroundThemeVideoPath, resetSurroundThemeVideoPaths } from './videoPath.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const THEMES = path.join(__dirname, '../../../../__app_modules/media/media/browser/surround/themes');
const flat = (file) => sass.compile(file).css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
const FRAME_CSS = flat(path.join(__dirname, 'SurroundFrame.scss'));
const CLASSICAL_CSS = flat(path.join(THEMES, 'classical.scss'));
const CHRISTMAS_CSS = flat(path.join(THEMES, 'christmas.scss'));

/** Every rule (selector + body) whose selector matches `test`. */
const rulesFor = (css, test) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sel]) => test(sel.trim()))
  .map(([, sel, body]) => ({ sel: sel.trim(), body }));

let observers = [];
class FakeResizeObserver {
  constructor(callback) { this.callback = callback; this.targets = []; observers.push(this); }
  observe(el) { this.targets.push(el); }
  unobserve(el) { this.targets = this.targets.filter((t) => t !== el); }
  disconnect() { this.targets = []; }
}
const resize = (target, rect) => act(() => {
  observers.forEach((o) => { if (o.targets.includes(target)) o.callback([{ target, contentRect: rect }], o); });
});

const DEFINITION = {
  id: 'christmas-hall',
  theme: 'christmas-still',
  regions: {
    top: { module: 'plate' },
    right: { width: '20%', module: 'card' },
    bottom: [{ module: 'band', height: 60 }],
  },
  collapse: { footerFloor: 90 },
};
const DATA = { id: 'christmas-hall', definition: DEFINITION, piece: { title: 'Carols' } };

const renderFrame = (data = DATA) => render(
  <SurroundFrame data={data} contentId="plex:671918" position={0} duration={100} playing seeking={false}
    logger={{ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }}>
    <video data-testid="the-player" />
  </SurroundFrame>,
);

describe('SurroundFrame: a clear picture', () => {
  let dpr;
  beforeEach(() => {
    observers = [];
    globalThis.ResizeObserver = FakeResizeObserver;
    resetSurroundRegistry();
    registerSurroundModule('plate', () => <div>plate</div>);
    registerSurroundModule('card', () => <div>card</div>);
    registerSurroundModule('band', () => <div>band</div>);
    registerSurroundThemeVideoPath('christmas-still', { clear: true });
    dpr = window.devicePixelRatio;
  });
  afterEach(() => {
    resetSurroundRegistry();
    resetSurroundThemeVideoPaths();
    observers = [];
    Object.defineProperty(window, 'devicePixelRatio', { value: dpr, configurable: true });
    vi.restoreAllMocks();
  });

  it('hangs the plate wholly above the picture for a theme that keeps it clear', () => {
    const { getByTestId } = renderFrame();
    const root = getByTestId('surround-frame');
    expect(root.className).toContain('surround-frame--video-clear');
    // Inline on the root, so the theme's own straddle (christmas: the whole
    // plate less 6px) cannot put the plate back over the picture.
    expect(root.style.getPropertyValue('--placard-straddle')).toBe('-100%');
  });

  it('leaves a theme that has not opted in exactly as it was', () => {
    const { getByTestId } = renderFrame({ ...DATA, definition: { ...DEFINITION, theme: 'classical' } });
    const root = getByTestId('surround-frame');
    expect(root.className).not.toContain('surround-frame--video-clear');
    expect(root.style.getPropertyValue('--placard-straddle')).toBe('');
  });

  it('lets a definition opt back into the overlap with videoOverlap: true', () => {
    const { getByTestId } = renderFrame({ ...DATA, definition: { ...DEFINITION, videoOverlap: true } });
    const root = getByTestId('surround-frame');
    expect(root.className).not.toContain('surround-frame--video-clear');
    expect(root.style.getPropertyValue('--placard-straddle')).toBe('');
  });

  const shield = (bandOverlap) => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, ...rest) => {
      if (el?.classList?.contains('surround-frame__stage')) return { paddingTop: '67px' };
      if (el?.classList?.contains('surround-frame')) return { getPropertyValue: (n) => (n === '--band-overlap' ? bandOverlap : '') };
      return real(el, ...rest);
    });
  };

  it('sizes the media box by layout on whole device pixels once the column is measured', () => {
    shield('10px');
    const { container, getByTestId } = renderFrame({ ...DATA, definition: { ...DEFINITION, theme: 'classical' } });
    const media = getByTestId('surround-media');
    expect(media.style.width).toBe('');
    // The living-room Shield: a 960x540 root at 2x, the 20% rail leaves 768.
    // 540 - 67 inset - 90 reserve = 383px of picture at most.
    resize(container.querySelector('.surround-frame__main'), { width: 768, height: 540 });
    expect(media.style.width).toBe('680px');
    expect(media.style.height).toBe('382.5px');
    // Never a transform: the box is laid out at its size.
    expect(media.style.transform).toBe('');
    expect(media.style.aspectRatio).toBe('16 / 9');
  });

  it('takes the strip the band used to borrow off a clear picture, so the band keeps its height', () => {
    shield('10px');
    const { container, getByTestId } = renderFrame();
    resize(container.querySelector('.surround-frame__main'), { width: 768, height: 540 });
    // 540 - 67 - 90 - 10 = 373px at most: 1312x738 device pixels.
    expect(getByTestId('surround-media').style.width).toBe('656px');
    expect(getByTestId('surround-media').style.height).toBe('369px');
  });

  it('leaves a set alone: its screen rect sizes the picture', () => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    const set = { backdrop: 'b.jpg', screen: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } };
    const { container, getByTestId } = renderFrame({ ...DATA, definition: { ...DEFINITION, set } });
    resize(container.querySelector('.surround-frame__main'), { width: 768, height: 540 });
    expect(getByTestId('surround-media').style.width).toBe('');
  });
});

describe('the sheets: nothing on the picture at rest', () => {
  it('neither clips, rounds, filters, fades nor promotes the media box', () => {
    const media = rulesFor(FRAME_CSS, (s) => /\.surround-frame__media(\s|,|$)/.test(s) && !s.includes('--entering'));
    expect(media.length).toBeGreaterThan(0);
    for (const { body } of media) {
      expect(body).not.toMatch(/overflow|border-radius|filter|opacity|will-change|mix-blend|clip-path|mask/);
    }
  });

  it('puts the inset on a whole pixel where the browser can round', () => {
    expect(FRAME_CSS).toMatch(/@supports \(width: round\(1\.5px, 1px\)\) \{ \.surround-frame \{ --placard-inset: round\(4\.2rem, 1px\); \} \}/);
  });

  it('clips the plate (and its shadow) at the picture\'s top edge in clear mode', () => {
    const [header] = rulesFor(FRAME_CSS, (s) => s === '.surround-frame--video-clear .surround-frame__header');
    expect(header?.body).toMatch(/clip-path: inset\(-\d+vmax -\d+vmax 0 -\d+vmax\)/);
  });

  it('starts the band at the picture\'s bottom edge in clear mode, and keeps the token the component reads back', () => {
    const [footer] = rulesFor(FRAME_CSS, (s) => s === '.surround-frame--video-clear .surround-frame__footer');
    expect(footer?.body).toMatch(/margin-top: 0/);
    expect(FRAME_CSS).toMatch(/--band-overlap: 10px/);
  });

  it('hides the parted curtain once it has finished parting, and shows it the moment it closes', () => {
    const [open] = rulesFor(FRAME_CSS, (s) => s === '.surround-frame__curtain--open');
    expect(open?.body).toMatch(/visibility: hidden/);
    expect(open?.body).toMatch(/transition: visibility 0s linear 900ms/);
    const [closed] = rulesFor(FRAME_CSS, (s) => s === '.surround-frame__curtain--closed');
    expect(closed?.body).toMatch(/visibility: visible/);
  });

  it('drops the classical veil and the band\'s fade, which are drawn on the picture, in clear mode', () => {
    const killed = rulesFor(CLASSICAL_CSS, (s) => s.includes('.surround-frame--video-clear'));
    const sel = killed.map((r) => r.sel).join(',');
    expect(sel).toContain('.surround-frame__stage::after');
    expect(sel).toContain('.surround-frame__footer::before');
    for (const { body } of killed) expect(body).toMatch(/content: none/);
  });

  it('draws nothing from the christmas theme on the media box, and moves its gilt rule to the band\'s own top edge', () => {
    expect(rulesFor(CHRISTMAS_CSS, (s) => s.includes('surround-frame__media'))).toEqual([]);
    const [rule] = rulesFor(CHRISTMAS_CSS, (s) => s.includes('.surround-frame--video-clear .surround-frame__footer'));
    expect(rule?.body).toMatch(/background-position: 0 0, center bottom -4px/);
  });
});

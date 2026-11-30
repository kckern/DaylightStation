// @vitest-environment daylight-dom
import { fileURLToPath } from 'node:url';
import * as sass from 'sass';
import { describe, it, expect } from 'vitest';
import { DS_TOKENS, dsCssVars, dsRootCss } from './tokens.mjs';
import { installRootTokens } from './installRootTokens.js';
import { ADMIN_PACK } from '../../modules/Admin/adminTheme.js';
import { PACKS } from './packs.mjs';
import { createAppTheme } from './createAppTheme.js';

describe('DS token contract', () => {
  it('defines the seven semantic color roles', () => {
    for (const role of ['background','surface','surfaceAlt','border','textHigh','textMid','textLow']) {
      expect(DS_TOKENS.colors[role], role).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('defines reserved status colors and motion tokens', () => {
    for (const s of ['success','warning','danger','info','live']) {
      expect(DS_TOKENS.status[s], s).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(DS_TOKENS.motion.fast).toBe('120ms');
    expect(DS_TOKENS.motion.base).toBe('200ms');
    expect(DS_TOKENS.motion.reveal).toBe('300ms');
  });

  it('emits every token as a --ds-* CSS var', () => {
    const vars = dsCssVars();
    for (const [name, value] of Object.entries(DS_TOKENS.spacing)) expect(vars[`--ds-space-${name}`]).toBe(value);
    for (const [name, value] of Object.entries(DS_TOKENS.type)) expect(vars[`--ds-type-${name}`]).toBe(value);
    expect(vars['--ds-surface']).toBe(DS_TOKENS.colors.surface);
    expect(vars['--ds-danger']).toBe(DS_TOKENS.status.danger);
    expect(vars['--ds-motion-base']).toBe('200ms');
  });

  it('emits the boot surface background and spinner period', () => {
    const vars = dsCssVars();
    expect(vars['--ds-screen-background']).toBe('#000');
    expect(vars['--ds-motion-spin']).toBe('1100ms');
  });

  it('emits the skeleton colour roles and sweep duration', () => {
    expect(dsCssVars()).toMatchObject({
      '--ds-skeleton-base': 'rgb(255 255 255 / 6%)',
      '--ds-skeleton-sheen': 'rgb(255 255 255 / 13%)',
      '--ds-motion-sweep': '1600ms',
    });
    expect(dsCssVars(PACKS.admin)['--ds-skeleton-base']).toBe(DS_TOKENS.skeleton.base);
  });

  it('emits --ds-font-mono, letting a pack override it', () => {
    expect(dsCssVars()['--ds-font-mono']).toBe(DS_TOKENS.fontMono);
    expect(dsCssVars(PACKS.admin)['--ds-font-mono']).toBe(PACKS.admin.fontFamilyMonospace);
  });

  it('shares compact control geometry across theme packs', () => {
    for (const pack of [PACKS.health, PACKS.home]) {
      expect(dsCssVars(pack)).toMatchObject({
        '--ds-control-compact-height': '36px',
        '--ds-control-touch-target': '44px',
        '--ds-control-compact-radius': '9px',
        '--ds-focus-width': '3px',
      });
    }
  });

  it('a surface with no pack still gets the base accent', () => {
    expect(dsCssVars()['--ds-accent']).toBe(DS_TOKENS.accent);
  });

  it('dsRootCss states the whole base contract on :root', () => {
    const css = dsRootCss();
    expect(css.startsWith(':root{')).toBe(true);
    for (const [name, value] of Object.entries(dsCssVars())) expect(css).toContain(`${name}:${value};`);
  });

  it('installRootTokens puts the contract FIRST in head, once, so app sheets can still override it', () => {
    const later = document.createElement('style');
    document.head.appendChild(later);
    installRootTokens();
    installRootTokens();
    const installed = document.querySelectorAll('#ds-root-tokens');
    expect(installed).toHaveLength(1);
    expect(document.head.firstChild).toBe(installed[0]);
    expect(installed[0].textContent).toBe(dsRootCss());
    expect(document.documentElement.getAttribute('style')).toBeNull();
    installed[0].remove(); later.remove();
  });

  it('pack color overrides flow into the CSS vars', () => {
    const vars = dsCssVars(PACKS.health);
    expect(vars['--ds-accent']).toBe(PACKS.health.accent);
  });

  it('keeps app typography in the shared theme pack and emits its CSS token', () => {
    expect(dsCssVars(PACKS.auto)['--ds-font-family']).toBe(PACKS.auto.fontFamily);
    expect(createAppTheme(PACKS.auto).fontFamily).toBe(PACKS.auto.fontFamily);
    expect(createAppTheme(PACKS.home).fontFamily).toBe(PACKS.home.fontFamily);
    expect(createAppTheme(PACKS.admin).fontFamily).toBe(PACKS.admin.fontFamily);
    expect(createAppTheme(PACKS.admin).fontFamilyMonospace).toBe(PACKS.admin.fontFamilyMonospace);
    expect(createAppTheme(PACKS.admin).headings).toMatchObject(PACKS.admin.headings);
    expect(dsCssVars(PACKS.health)['--ds-font-family']).toBeUndefined();
    expect(dsCssVars(PACKS.admin)['--ds-font-family-monospace']).toBe(PACKS.admin.fontFamilyMonospace);
  });

  it('every pack has name, character, primaryColor, accent', () => {
    for (const [key, pack] of Object.entries(PACKS)) {
      expect(pack.name, key).toBeTruthy();
      expect(pack.character.length, key).toBeGreaterThan(20);
      expect(pack.primaryColor, key).toBeTruthy();
      expect(pack.accent, key).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('createAppTheme builds a Mantine theme with semantic ramps', () => {
    const theme = createAppTheme(PACKS.health);
    expect(theme.primaryColor).toBe('blue');
    expect(theme.colors.surface).toHaveLength(10);
    expect(theme.other.success).toBe(DS_TOKENS.status.success);
  });
});

it('supplies the Admin palette to CSS and keeps both semantic and branded Mantine ramps', () => {
  const theme = createAppTheme(ADMIN_PACK);
  expect(dsCssVars(PACKS.admin)['--ds-border']).toBe('#2A2E3D');
  expect(theme.colors.border[0]).toBe('#2A2E3D');
  expect(theme.colors['ds-blue'][4]).toBe('#4A7BF7');
  expect(theme.components.Portal.defaultProps.target).toBe('#admin-portals');
});

it('exposes the Feed reading chrome colors through the shared semantic roles', () => {
  expect(dsCssVars(PACKS.feed)).toMatchObject({
    '--ds-background': '#0f1113', '--ds-surface': '#17191c', '--ds-text-high': '#f1f3f5',
  });
});

it('finance pack: light panels, charcoal header, spent/gained/over status hues', () => {
  expect(PACKS.finance.defaultColorScheme).toBe('light');
  expect(dsCssVars(PACKS.finance)).toMatchObject({
    '--ds-surface': '#eeeeee', '--ds-background': '#444444', '--ds-text-high': '#000000',
    '--ds-info': '#0077b6', '--ds-success': '#759c82', '--ds-danger': '#cc0000',
    '--ds-font-family': '"Roboto Condensed", sans-serif',
  });
  const theme = createAppTheme(PACKS.finance);
  expect(theme.primaryColor).toBe('blue');
  expect(theme.components.Button).toBeUndefined();
});

it('compiles the shared Sass mixins at the JavaScript breakpoint boundaries', () => {
  const { md, lg } = DS_TOKENS.breakpoints;
  const { css } = sass.compileString(`
    @use 'breakpoints' as bp;
    @include bp.mobile-only { .mobile { display: block } }
    @include bp.tablet-up { .tablet { display: block } }
    @include bp.desktop-up { .desktop { display: block } }
    @include bp.tablet-only { .middle { display: block } }
  `, { loadPaths: [fileURLToPath(new URL('../../styles/', import.meta.url))] });
  expect(css).toContain(`(max-width: ${md - 1}px)`);
  expect(css).toContain(`(min-width: ${md}px)`);
  expect(css).toContain(`(min-width: ${lg}px)`);
  expect(css).toContain(`(min-width: ${md}px) and (max-width: ${lg - 1}px)`);
});

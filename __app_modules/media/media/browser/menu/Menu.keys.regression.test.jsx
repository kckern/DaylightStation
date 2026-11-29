import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// Menu's window keydown handler moved from a raw listener to useHotkey(ANY_WINDOW_KEY).
// It must keep reacting the way the raw listener did: inside aria-modal dialogs, from typing
// targets, on events another handler already handled, during composition and with modifiers.
// The 300ms select cooldown now lives in a ref, so it no longer resets when the handler's
// dependencies change (a selection re-renders the menu): that is the one intended difference.
vi.mock('../../../../../frontend/src/lib/fkb.js', () => ({
  isFKBAvailable: () => false, launchApp: () => true, launchAndroidTarget: () => true,
  onResume: () => {}, launchIntent: () => false, scheduleDismissAfterLaunch: () => {},
}));
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(async () => ({ ok: true })), DaylightMediaPath: p => p, ContentDisplayUrl: p => p,
}));

import { TVMenu } from './Menu.jsx';
import {
  acquirePlayerKeyboard, __resetPlayerKeyboardOwnership,
} from '../../../../../__capabilities/playback/browser/player-support/playerKeyboardOwnership.js';

const items = [
  { label: 'One', play: { contentId: 'plex:1' } },
  { label: 'Two', play: { contentId: 'plex:2' } },
  { label: 'Three', disabled: true, play: { contentId: 'plex:3' } },
];

function Harness({ onSelect, onEscape }) {
  const [state, setState] = React.useState({ index: 0, key: null });
  return (
    <TVMenu
      list={{ title: 'T', items }}
      selectedIndex={state.index}
      selectedKey={state.key}
      onSelectedIndexChange={(index, key) => setState({ index, key })}
      onSelect={onSelect}
      onEscape={onEscape}
    />
  );
}

async function mount(props = {}) {
  const onSelect = vi.fn();
  const onEscape = vi.fn();
  render(<Harness onSelect={onSelect} onEscape={onEscape} {...props} />);
  await act(async () => {});
  return { onSelect, onEscape };
}

// Dispatch from `target` (bubbles to window); returns the event so callers can inspect it.
async function press(key, init = {}, target = document.body) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(e); });
  return e;
}

function inDialog() {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = '<button>ok</button>';
  document.body.appendChild(dialog);
  const button = dialog.querySelector('button');
  button.focus();
  return { dialog, button };
}

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.animate = vi.fn(() => ({ cancel() {}, onfinish: null }));
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => null })));
});
afterEach(() => {
  cleanup();
  __resetPlayerKeyboardOwnership();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Menu window keys', () => {
  it('moves with the arrows (and prevents the default), then selects with Enter', async () => {
    const { onSelect } = await mount();
    const e = await press('ArrowRight');
    expect(e.defaultPrevented).toBe(true);
    await press('Enter');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ label: 'Two' }));
  });

  it.each([
    ['Space', ' '], ['GamepadA', 'GamepadA'], ['GamepadB', 'GamepadB'],
    ['GamepadStart', 'GamepadStart'], ['MediaPlayPause', 'MediaPlayPause'],
  ])('selects on %s', async (_n, key) => {
    const { onSelect } = await mount();
    await press(key);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ label: 'One' }));
  });

  it.each([
    ['Escape', {}], ['GoBack', {}], ['BrowserBack', {}], ['GamepadSelect', {}],
    ['Unidentified', { keyCode: 4 }],
  ])('closes on %s and prevents the default', async (key, init) => {
    const { onEscape, onSelect } = await mount();
    const e = await press(key, init);
    expect(e.defaultPrevented).toBe(true);
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('wraps ArrowLeft from the first item to the last, and never selects a disabled item', async () => {
    const { onSelect } = await mount();
    await press('ArrowLeft');
    await press('Enter');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores modifier keys and Tab', async () => {
    const { onSelect, onEscape } = await mount();
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'Tab']) {
      const e = await press(key);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(onEscape).not.toHaveBeenCalled();
  });

  it('ignores auto-repeated Enter', async () => {
    const { onSelect } = await mount();
    await press('Enter', { repeat: true });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('keeps the 300ms Enter cooldown, including across the re-render a selection causes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { onSelect } = await mount();
    await press('Enter');
    expect(onSelect).toHaveBeenCalledTimes(1);
    // The selection re-rendered the menu (and its handler); the cooldown still holds.
    await press('Enter');
    expect(onSelect).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(299); });
    await press('Enter');
    expect(onSelect).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    await press('Enter');
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('reacts inside an aria-modal dialog, from a typing target, during composition and with ctrl held', async () => {
    const { onSelect, onEscape } = await mount();
    const { button } = inDialog();
    await press('ArrowRight', { isComposing: true }, button);
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    await press('Enter', { ctrlKey: true }, input);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ label: 'Two' }));
    await press('Escape', {}, button);
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('still reacts to an event another handler already marked handled', async () => {
    const { onEscape } = await mount();
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    e.preventDefault();
    await act(async () => { document.body.dispatchEvent(e); });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('stands down while a fullscreen player owns the keyboard', async () => {
    const { onSelect, onEscape } = await mount();
    const release = acquirePlayerKeyboard();
    const e = await press('Enter');
    await press('Escape');
    expect(e.defaultPrevented).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onEscape).not.toHaveBeenCalled();
    release();
  });
});

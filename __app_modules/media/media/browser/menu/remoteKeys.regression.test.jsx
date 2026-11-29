import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// Window-level TV-remote and gamepad handlers (SeasonView, ShowView, LaunchCard,
// AndroidLaunchCard) must keep firing the way a bare window keydown listener does:
// inside an aria-modal dialog, during IME composition, on auto-repeat, with modifiers.
const content = vi.hoisted(() => ({ data: null }));
vi.mock('./hooks/useFetchContentData.js', () => ({
  useFetchContentData: () => ({ data: content.data, loading: false, error: null }),
  formatDuration: () => '',
  formatProgress: () => '',
}));
vi.mock('../../../../../frontend/src/lib/fkb.js', () => ({
  isFKBAvailable: () => false, launchApp: () => true, launchAndroidTarget: () => true,
  onResume: () => {}, launchIntent: () => false, scheduleDismissAfterLaunch: () => {},
}));
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(async () => ({ ok: true })), DaylightMediaPath: p => p, ContentDisplayUrl: p => p,
}));

import { SeasonView } from './SeasonView.jsx';
import { ShowView } from './ShowView.jsx';
import LaunchCard from './LaunchCard.jsx';
import AndroidLaunchCard from './AndroidLaunchCard.jsx';

// Fire a keydown from a control inside an aria-modal dialog; it bubbles to window.
function keyInDialog(key, init = {}) {
  let dialog = document.querySelector('[data-testid="regression-dialog"]');
  if (!dialog) {
    dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('data-testid', 'regression-dialog');
    dialog.innerHTML = '<button>ok</button>';
    document.body.appendChild(dialog);
  }
  const button = dialog.querySelector('button');
  button.focus();
  act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.animate = vi.fn(() => ({ cancel() {}, onfinish: null }));
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => null })));
});
afterEach(() => {
  cleanup();
  document.querySelector('[data-testid="regression-dialog"]')?.remove();
  vi.unstubAllGlobals();
});

describe('SeasonView window keys', () => {
  const episodes = [{ key: 'e1', label: 'One' }, { key: 'e2', label: 'Two' }, { key: 'e3', label: 'Three' }];
  beforeEach(() => { content.data = { items: episodes, info: {}, title: 'S1' }; });

  it('selects on Enter inside an aria-modal dialog, during composition, with ctrl held', () => {
    const onSelect = vi.fn();
    render(<SeasonView parentId="1" depth={0} onSelect={onSelect} />);
    keyInDialog('ArrowRight', { isComposing: true });
    keyInDialog('Enter', { ctrlKey: true, repeat: true });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ label: 'Two' }));
  });

  it('closes on Escape from inside a dialog', () => {
    const onEscape = vi.fn();
    render(<SeasonView parentId="1" depth={0} onSelect={() => {}} onEscape={onEscape} />);
    keyInDialog('Escape');
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});

describe('ShowView window keys', () => {
  const seasons = [{ key: 's1', label: 'Season 1' }, { key: 's2', label: 'Season 2' }];
  beforeEach(() => { content.data = { items: seasons, info: {}, title: 'Show' }; });

  it('selects on Enter inside an aria-modal dialog, during composition, with ctrl held', () => {
    const onSelect = vi.fn();
    render(<ShowView grandparentId="1" depth={0} onSelect={onSelect} />);
    keyInDialog('ArrowRight', { isComposing: true });
    keyInDialog('Enter', { ctrlKey: true, repeat: true });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ label: 'Season 2' }));
  });

  it('closes on Escape from inside a dialog', () => {
    const onEscape = vi.fn();
    render(<ShowView grandparentId="1" depth={0} onSelect={() => {}} onEscape={onEscape} />);
    keyInDialog('Escape');
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});

describe('LaunchCard window keys', () => {
  it('closes on Escape inside a dialog, composing, repeating, with a modifier', () => {
    const onClose = vi.fn();
    render(<LaunchCard launch={{ contentId: 'retroarch:x' }} title="Game" onClose={onClose} />);
    keyInDialog('Escape');
    keyInDialog('GamepadSelect', { isComposing: true });
    keyInDialog('Escape', { repeat: true, altKey: true });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('ignores Enter while loading', () => {
    const onClose = vi.fn();
    render(<LaunchCard launch={{ contentId: 'retroarch:x' }} title="Game" onClose={onClose} />);
    keyInDialog('Enter');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('AndroidLaunchCard window keys', () => {
  it('closes on Escape inside a dialog, composing, repeating, with a modifier', async () => {
    const onClose = vi.fn();
    await act(async () => { render(<AndroidLaunchCard android={{ package: 'a.b', activity: '' }} title="App" onClose={onClose} />); });
    keyInDialog('Escape');
    keyInDialog('GamepadSelect', { isComposing: true });
    keyInDialog('Escape', { repeat: true, ctrlKey: true });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { EffectMenu, effectOptions } from './EffectMenu.jsx';
import { PartMenu } from './PartMenu.jsx';

// The menus bind their letters on the document, as a bare listener did: modifiers skip, auto-repeat
// and handled events still count, the event is stopped so the station's keys do not also act.
const row = { id: 'cue:a', kind: 'words', label: 'damn', effect: 'mute', in: 10, out: 10.5, verdict: null, reviewed: null };
const key = (k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e;
};

describe('EffectMenu keys', () => {
  const mount = (props = {}) => {
    const onPick = vi.fn(); const onChange = vi.fn();
    render(<MantineProvider><EffectMenu row={row} target={<button>fx</button>} onPick={onPick} onChange={onChange} opened {...props} /></MantineProvider>);
    return { onPick, onChange };
  };
  const [letter] = effectOptions(row)[0];

  it('a letter picks that effect, closes the menu, and is stopped', () => {
    const { onPick, onChange } = mount();
    const later = vi.fn();
    window.addEventListener('keydown', later);
    const e = key(letter.toLowerCase());
    window.removeEventListener('keydown', later);
    expect(onPick).toHaveBeenCalledWith(letter.toLowerCase());
    expect(onChange).toHaveBeenCalledWith(false);
    expect(e.defaultPrevented).toBe(true);
    expect(later).not.toHaveBeenCalled();
  });

  it('F picks nothing and the off item shows no key; M still picks', () => {
    const { onPick } = mount();
    key('f');
    expect(onPick).not.toHaveBeenCalled();
    const off = [...document.querySelectorAll('[role="menuitem"]')].find((n) => /Let it play \(off\)/.test(n.textContent));
    expect(off).toBeTruthy();
    expect(off.querySelector('kbd')).toBeNull();
    key('m');
    expect(onPick).toHaveBeenCalledWith('m');
  });

  it('repeat counts; ctrl, alt and unknown keys do not; a closed menu does nothing', () => {
    const { onPick } = mount();
    key(letter, { repeat: true });
    expect(onPick).toHaveBeenCalledTimes(1);
    key(letter, { ctrlKey: true }); key(letter, { altKey: true }); key('9'); key('ArrowDown');
    expect(onPick).toHaveBeenCalledTimes(1);
    const closed = mount({ opened: false });
    key(letter);
    expect(closed.onPick).not.toHaveBeenCalled();
  });
});

describe('PartMenu keys', () => {
  const mount = () => {
    const onAction = vi.fn(); const onClose = vi.fn();
    render(<MantineProvider><PartMenu row={row} at={{ x: 5, y: 5 }} onAction={onAction} onClose={onClose} /></MantineProvider>);
    return { onAction, onClose };
  };

  it('Enter plays the part, W plays it unfiltered, and both are stopped', () => {
    const { onAction, onClose } = mount();
    const e = key('Enter');
    expect(onAction).toHaveBeenCalledWith('play', undefined);
    expect(onClose).toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
    key('w');
    expect(onAction).toHaveBeenCalledWith('unfiltered', undefined);
  });

  it('leaves Enter alone when a menu item has focus, and ignores modified or unknown keys', () => {
    const { onAction } = mount();
    const item = document.createElement('div');
    item.setAttribute('role', 'menuitem'); item.tabIndex = 0;
    document.body.appendChild(item); item.focus();
    const e = key('Enter');
    item.remove();
    expect(onAction).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    key('w', { ctrlKey: true }); key('q');
    expect(onAction).not.toHaveBeenCalled();
  });
});

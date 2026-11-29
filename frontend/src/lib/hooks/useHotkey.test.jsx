import { describe, it, expect, vi } from 'vitest';
import { render, renderHook } from '@testing-library/react';
import { useHotkey } from './useHotkey.js';

const press = (key, opts = {}) =>
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));

describe('useHotkey', () => {
  it('fires on mod+k with metaKey or ctrlKey', () => {
    const fn = vi.fn();
    renderHook(() => useHotkey('mod+k', fn));
    press('k', { metaKey: true });
    press('k', { ctrlKey: true });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not fire without the modifier', () => {
    const fn = vi.fn();
    renderHook(() => useHotkey('mod+k', fn));
    press('k');
    expect(fn).not.toHaveBeenCalled();
  });

  it('matches an opted-in physical key across layouts and keeps the default logical', () => {
    const logical = vi.fn();
    const physical = vi.fn();
    renderHook(() => {
      useHotkey('mod+s', logical);
      useHotkey('mod+s', physical, { code: 'KeyS' });
    });
    press('ы', { code: 'KeyD', ctrlKey: true });
    expect(physical).not.toHaveBeenCalled();
    press('ы', { code: 'KeyS', ctrlKey: true });
    expect(physical).toHaveBeenCalledTimes(1);
    expect(logical).not.toHaveBeenCalled();
  });

  it('suppresses plain-key hotkeys while typing in an input', () => {
    const fn = vi.fn();
    renderHook(() => useHotkey('/', fn));
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    expect(fn).not.toHaveBeenCalled();
    input.remove();
  });

  it('escape fires even inside an input', () => {
    const fn = vi.fn();
    renderHook(() => useHotkey('escape', fn));
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(fn).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it('leaves handled, composing, and repeating keydowns to their current owner', () => {
    const fn = vi.fn();
    renderHook(() => useHotkey('/', fn));
    const handled = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.dispatchEvent(handled);
    expect(press('/', { altKey: true })).toBe(true);
    expect(press('/', { isComposing: true })).toBe(true);
    expect(press('/', { repeat: true })).toBe(true);
    expect(fn).not.toHaveBeenCalled();
  });

  it('does not take a launch shortcut from the focused modal', () => {
    const launch = vi.fn();
    const dismiss = vi.fn();
    renderHook(() => {
      useHotkey('/', launch);
      useHotkey('escape', dismiss);
    });
    const { getByRole } = render(<div role="dialog" aria-modal="true"><button>Cancel</button></div>);
    const button = getByRole('button', { name: 'Cancel' });
    button.focus();
    expect(button.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))).toBe(true);
    expect(launch).not.toHaveBeenCalled();
    press('Escape');
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('cancels the default action only when the shortcut can handle it', () => {
    const action = vi.fn(() => false);
    renderHook(() => useHotkey('/', action));
    expect(press('/')).toBe(true);
    action.mockImplementation(() => undefined);
    expect(press('/')).toBe(false);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('removes the listener on unmount', () => {
    const fn = vi.fn();
    const { unmount } = renderHook(() => useHotkey('mod+k', fn));
    unmount();
    press('k', { metaKey: true });
    expect(fn).not.toHaveBeenCalled();
  });

  describe('options', () => {
    const type = (el, key, opts = {}) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));

    it('capture runs before a bubble-phase document handler that stops propagation', () => {
      const fn = vi.fn();
      const stop = e => e.stopPropagation();
      const child = document.createElement('div');
      document.body.appendChild(child);
      child.addEventListener('keydown', stop);
      renderHook(() => useHotkey('x', fn, { capture: true }));
      type(child, 'x');
      expect(fn).toHaveBeenCalledTimes(1);
      child.remove();
    });

    it('target window sees events dispatched on window only when asked', () => {
      const onDoc = vi.fn();
      const onWin = vi.fn();
      renderHook(() => { useHotkey('x', onDoc); useHotkey('x', onWin, { target: 'window' }); });
      type(window, 'x');
      expect(onDoc).not.toHaveBeenCalled();
      expect(onWin).toHaveBeenCalledTimes(1);
    });

    it('allowRepeat is off by default', () => {
      const a = vi.fn(); const b = vi.fn();
      renderHook(() => { useHotkey('j', a); useHotkey('j', b, { allowRepeat: true }); });
      press('j', { repeat: true });
      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledTimes(1);
    });

    it('allowModifiers lets a plain key fire with ctrl or alt held', () => {
      const plain = vi.fn(); const any = vi.fn();
      renderHook(() => { useHotkey('k', plain); useHotkey('k', any, { allowModifiers: true }); });
      press('k', { ctrlKey: true });
      press('k', { altKey: true });
      expect(plain).not.toHaveBeenCalled();
      expect(any).toHaveBeenCalledTimes(2);
    });

    it('preventDefault: false leaves the event unprevented; default prevents', () => {
      renderHook(() => { useHotkey('p', () => {}, { preventDefault: false }); });
      const e = new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
      renderHook(() => useHotkey('q', () => {}));
      const e2 = new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true });
      document.dispatchEvent(e2);
      expect(e2.defaultPrevented).toBe(true);
    });

    it('stopPropagation stops later listeners', () => {
      const later = vi.fn();
      window.addEventListener('keydown', later);
      renderHook(() => useHotkey('s', () => {}, { stopPropagation: true }));
      press('s');
      expect(later).not.toHaveBeenCalled();
      window.removeEventListener('keydown', later);
    });

    it('ignoreTypingTargets: false fires from an input; default does not', () => {
      const def = vi.fn(); const open = vi.fn();
      const input = document.createElement('input');
      document.body.appendChild(input);
      renderHook(() => { useHotkey('t', def); useHotkey('t', open, { ignoreTypingTargets: false }); });
      input.focus();
      type(input, 't');
      expect(def).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(1);
      input.remove();
    });

    it('ignoreDefaultPrevented: false handles an event another listener claimed', () => {
      const def = vi.fn(); const claimed = vi.fn();
      const claim = e => e.preventDefault();
      document.addEventListener('keydown', claim);
      renderHook(() => { useHotkey('d', def); useHotkey('d', claimed, { ignoreDefaultPrevented: false }); });
      press('d');
      document.removeEventListener('keydown', claim);
      expect(def).not.toHaveBeenCalled();
      expect(claimed).toHaveBeenCalledTimes(1);
    });

    it('key function matches a dynamic set, as option or as the combo', () => {
      const letters = vi.fn(); const asCombo = vi.fn();
      renderHook(() => {
        useHotkey(null, letters, { key: e => 'abc'.includes(e.key) });
        useHotkey(e => e.key === 'z', asCombo);
      });
      press('b'); press('q'); press('z');
      expect(letters).toHaveBeenCalledTimes(1);
      expect(asCombo).toHaveBeenCalledTimes(1);
    });

    it('ignoreModal: false fires inside an aria-modal dialog; default does not', () => {
      const def = vi.fn(); const open = vi.fn();
      renderHook(() => {
        useHotkey(null, def, { key: () => true });
        useHotkey(null, open, { key: () => true, ignoreModal: false });
      });
      const { getByRole } = render(<div role="dialog" aria-modal="true"><button>OK</button></div>);
      const button = getByRole('button', { name: 'OK' });
      button.focus();
      type(button, 'x');
      expect(def).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('ignoreComposing: false fires during IME composition; default does not', () => {
      const def = vi.fn(); const open = vi.fn();
      renderHook(() => {
        useHotkey('m', def);
        useHotkey('m', open, { ignoreComposing: false });
      });
      press('m', { isComposing: true });
      expect(def).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('calls the latest handler, so a closure over changing state sees the new state', () => {
      const seen = [];
      const { rerender } = renderHook(({ n }) => useHotkey('n', () => { seen.push(n); }), { initialProps: { n: 1 } });
      press('n');
      rerender({ n: 2 });
      press('n');
      rerender({ n: 3 });
      press('n');
      expect(seen).toEqual([1, 2, 3]);
    });

    it('registers once across rerenders with a new handler', () => {
      const add = vi.spyOn(document, 'addEventListener');
      const { rerender } = renderHook(({ n }) => useHotkey('n', () => n), { initialProps: { n: 1 } });
      rerender({ n: 2 });
      rerender({ n: 3 });
      expect(add.mock.calls.filter(c => c[0] === 'keydown')).toHaveLength(1);
      add.mockRestore();
    });
  });
});

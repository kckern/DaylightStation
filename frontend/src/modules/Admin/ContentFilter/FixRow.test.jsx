import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { FixRow } from './FixRow.jsx';
import { effectOptions } from './EffectMenu.jsx';

afterEach(cleanup);
const word = { id: 'cue:w1', kind: 'words', modality: 'said', in: 70.2, out: 70.6, effect: 'mute' };
const effects = effectOptions(word).filter(([, , v]) => v !== 'off');
const show = (props = {}) => {
  const p = { open: true, row: word, span: [70.2, 70.6], activeEdge: 0, onActiveEdge: vi.fn(), onNudge: vi.fn(), effects, onEffect: vi.fn(), onUndoTiming: vi.fn(), onReset: vi.fn(), ...props };
  render(<MantineProvider><FixRow {...p} /></MantineProvider>);
  return p;
};

describe('FixRow', () => {
  it('closed shows the hint and no button', () => {
    show({ open: false });
    expect(document.querySelector('.cf-fix').getAttribute('data-open')).toBe('false');
    expect(screen.getByText(/fix timing or effect/)).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
  it('open shows In and Out with their times; In 50 ms later nudges edge 0 by 0.05', () => {
    const p = show();
    expect(screen.getByRole('button', { name: /^In \d+:/ }).textContent).toContain('1:10.20');
    expect(screen.getByRole('button', { name: /^Out \d+:/ }).textContent).toContain('1:10.60');
    fireEvent.click(screen.getByRole('button', { name: 'In 50 ms later' }));
    expect(p.onNudge).toHaveBeenCalledWith(0, 0.05);
    fireEvent.click(screen.getByRole('button', { name: 'Out 50 ms earlier' }));
    expect(p.onNudge).toHaveBeenCalledWith(1, -0.05);
  });
  it('the active edge chip is pressed', () => {
    show({ activeEdge: 1 });
    expect(screen.getByRole('button', { name: /^Out \d+:/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^In \d+:/ }).getAttribute('aria-pressed')).toBe('false');
  });
  it('a word row offers Mute M and Bleep P, and no off; the current effect is pressed', () => {
    const p = show();
    const mute = screen.getByRole('button', { name: /^Mute/ });
    expect(mute.textContent).toContain('M');
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Bleep/ }).textContent).toContain('P');
    expect(screen.queryByRole('button', { name: /off|play/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Bleep/ }));
    expect(p.onEffect).toHaveBeenCalledWith('p');
  });
  it('Undo timing change and Back to measured timing are words, shown only when their flags are true', () => {
    const p = show();
    expect(screen.queryByRole('button', { name: /Undo timing change/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Back to measured timing/ })).toBeNull();
    cleanup();
    const q = show({ canUndoTiming: true, canReset: true });
    fireEvent.click(screen.getByRole('button', { name: /Undo timing change/ }));
    fireEvent.click(screen.getByRole('button', { name: /Back to measured timing/ }));
    expect(q.onUndoTiming).toHaveBeenCalled(); expect(q.onReset).toHaveBeenCalled();
    expect(p).toBeTruthy();
  });
  it('disabled disables every button', () => {
    show({ disabled: true, canUndoTiming: true, canReset: true });
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(6);
    for (const b of buttons) if (b.className.includes('cf-fix__chip')) continue; else expect(b.disabled, b.textContent).toBe(true);
  });
});

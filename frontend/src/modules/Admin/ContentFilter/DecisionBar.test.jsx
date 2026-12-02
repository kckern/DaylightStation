import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { DecisionBar } from './DecisionBar.jsx';

let h;
const click = (el) => fireEvent.click(el);
const show = (props = {}) => {
  h = { verdict: vi.fn(), fix: vi.fn(), redo: vi.fn(), refine: vi.fn(), undo: vi.fn(), prev: vi.fn(), next: vi.fn() };
  return render(<MantineProvider><DecisionBar row={{ id: 'cue:a' }} stage="review" verdict={null} locked={false} busy={false} canUndo={false}
    position={null} refine={null} handlers={h} {...props} /></MantineProvider>);
};
const btn = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
beforeEach(() => { cleanup(); });

describe('DecisionBar', () => {
  it('three verbs with their keys; only Keep it filtered is primary', () => {
    show({ verdict: null });
    expect(btn('Keep it filtered')).toHaveClass('is-primary');
    expect(btn('Let it play')).not.toHaveClass('is-primary');
    expect(btn('Fix it')).not.toHaveClass('is-primary');
    expect(within(btn('Keep it filtered')).getByText('F')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Redo/ })).toBeNull();
  });
  it('with a verdict nothing is primary and no verb is marked chosen', () => {
    show({ verdict: 'approve' });
    expect(document.querySelector('.cf-decide .is-primary')).toBeNull();
    expect(document.querySelector('.cf-decide [aria-pressed="true"]')).toBeNull();
  });
  it('verbs call their handlers; Fix it reports whether its panel is open', () => {
    show();
    click(btn('Keep it filtered')); click(btn('Let it play')); click(btn('Fix it'));
    expect(h.verdict.mock.calls.map((c) => c[0])).toEqual(['approve', 'remove']);
    expect(h.fix).toHaveBeenCalled();
  });
  it('Fix it is pressed while its panel is open', () => {
    show({ fixOpen: true });
    expect(btn('Fix it')).toHaveAttribute('aria-pressed', 'true');
  });
  it('Redo and Refine again live in More and call their handlers', async () => {
    show({ refine: { show: true, primary: false, label: 'Refine again' } });
    click(btn('More'));
    click(await screen.findByRole('menuitem', { name: /Redo/ })); expect(h.redo).toHaveBeenCalled();
    cleanup(); show({ refine: { show: true, primary: false, label: 'Refine again' } });
    click(btn('More'));
    click(await screen.findByRole('menuitem', { name: /Refine again/ })); expect(h.refine).toHaveBeenCalled();
  });
  it('Undo is a labelled tool, only when there is something to undo', () => {
    show({ canUndo: false });
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
    cleanup();
    show({ canUndo: true });
    click(btn('Undo')); expect(h.undo).toHaveBeenCalled();
  });
  it('navigation sits in the bar with the position in words', () => {
    show({ position: { index: 16, total: 22 } });
    expect(screen.getByLabelText('Part 17 of 22')).toHaveTextContent('17 of 22');
    expect(btn('Previous')).toBeEnabled(); expect(btn('Next')).toBeEnabled();
    click(btn('Next')); click(btn('Previous'));
    expect(h.next).toHaveBeenCalled(); expect(h.prev).toHaveBeenCalled();
  });
  it('the Refine tab shows no verbs and, when refining helps, one Refine button', () => {
    show({ stage: 'refine', refine: { show: true, primary: true, label: 'Refine' } });
    expect(screen.queryByRole('button', { name: /Keep it filtered/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
    expect(btn('Refine')).toHaveClass('is-primary');
    click(btn('Refine')); expect(h.refine).toHaveBeenCalled();
  });
  it('a part that plays has no verbs and no More', () => {
    show({ row: { id: 'cue:a', acts: false } });
    expect(screen.queryByRole('button', { name: /Keep it filtered/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
  });
});

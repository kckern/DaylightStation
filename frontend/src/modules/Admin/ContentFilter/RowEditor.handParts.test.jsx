import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useRef } from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

// A part added by hand, in its card (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
const calls = [];
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); return {}; } }));
const { RowEditor } = await import('./RowEditor.jsx');
const { partMenuItems } = await import('./PartMenu.jsx');

const hand = { id: 'cue:hand-a', peekId: 'hand-a', members: ['hand-a'], hand: true, handFixed: true, kind: 'words', group: 'profanity', category: 'language/profanity',
  label: 'damn', modality: 'said', in: 70.2, out: 70.8, core: [70.2, 70.8], effect: 'mute', acts: true, timing: 'refined', card: null, unsure: [], reviewed: null };
let portsOut;
function Host({ row, handlers }) {
  const ports = useRef({});
  portsOut = ports;
  return <MantineProvider><RowEditor ratingKey="77" row={row} handlers={handlers} ports={ports} /></MantineProvider>;
}

describe('RowEditor: a hand-added part', () => {
  beforeEach(() => { cleanup(); calls.length = 0; });

  it('has no Refine and no "back to the measured timing"', () => {
    render(<Host row={hand} handlers={{}} />);
    expect(screen.queryByRole('button', { name: /^Refine/ })).toBeNull();
    expect(screen.queryByLabelText('Drop the hand fix')).toBeNull();
  });

  it('Details edits what it is, its category and label', async () => {
    render(<Host row={hand} handlers={{}} />);
    act(() => { portsOut.current.openDetails(); });
    const label = await screen.findByLabelText('Label');
    fireEvent.change(label, { target: { value: 'darn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ path: 'api/v1/content-filter/77/parts/hand-a', method: 'PUT', body: { kind: 'speech', category: 'language/profanity', label: 'darn' } });
  });

  it('Remove part deletes it and tells the page', async () => {
    const partRemoved = vi.fn();
    render(<Host row={hand} handlers={{ partRemoved }} />);
    await act(async () => { await portsOut.current.removePart(); });
    expect(calls).toEqual([{ path: 'api/v1/content-filter/77/parts/hand-a', method: 'DELETE', body: {} }]);
    expect(partRemoved).toHaveBeenCalledWith(hand);
  });

  it('the part menu offers Details and Remove part, and no Refine', () => {
    const items = partMenuItems(hand);
    // "Use household settings" would do nothing: a hand part's handling is its own.
    expect(items.effectExtras.map((i) => i[2])).not.toContain('settings');
    expect(items.judge.map((i) => i[2])).not.toContain('refine');
    expect(items.hand.map((i) => i[2])).toEqual(['details', 'remove-part']);
    expect(partMenuItems({ ...hand, hand: false }).hand).toEqual([]);
  });
});

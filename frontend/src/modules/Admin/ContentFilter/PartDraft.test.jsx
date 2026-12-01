import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

const calls = [];
let reply = null;
vi.mock('../../../lib/api.mjs', () => ({
  DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); if (reply instanceof Error) throw reply; return reply; },
}));
const { PartDraft } = await import('./PartDraft.jsx');
const { draftAt } = await import('./handPart.js');

function Host({ start, onSaved, onCancel, portsOut, neighbours = [] }) {
  const [draft, setDraft] = useState(start);
  const ports = useRef({});
  portsOut.current = ports;
  return <MantineProvider><PartDraft ratingKey="77" draft={draft} onChange={setDraft} onSaved={onSaved} onCancel={onCancel} ports={ports} by="parent" neighbours={neighbours} /></MantineProvider>;
}
const show = (start = draftAt(100, 'word'), neighbours = []) => {
  const onSaved = vi.fn(); const onCancel = vi.fn(); const portsOut = { current: null };
  render(<Host start={start} onSaved={onSaved} onCancel={onCancel} portsOut={portsOut} neighbours={neighbours} />);
  return { onSaved, onCancel, ports: () => portsOut.current.current };
};

describe('PartDraft (a part added by hand)', () => {
  beforeEach(() => { cleanup(); calls.length = 0; reply = null; previewStore.reset(); });

  it('previews the draft as it will play once saved', () => {
    show();
    expect(previewStore.getSnapshot().drafts.$add[0]).toMatchObject({ id: 'hand-draft', source: 'household', in: 99.9, out: 100.5, effect: 'mute' });
  });

  it('S (the save port) with no label refuses in words and sends nothing', async () => {
    const { ports } = show({ ...draftAt(100, 'word'), category: 'language/profanity' });
    await act(async () => { await ports().save(); });
    expect(screen.getByText('Say what this part is (a word or a few words).')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('Save posts the part and hands back the row', async () => {
    reply = { part: { id: 'hand-a', source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, precision: 'ms', effect: 'mute' } };
    const { onSaved } = show({ ...draftAt(100, 'word'), category: 'language/profanity' });
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'damn' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onSaved.mock.calls[0][0]).toMatchObject({ id: 'cue:hand-a', hand: true, in: 99.9, out: 100.5 });
    expect(onSaved.mock.calls[0][1]).toMatchObject({ id: 'hand-a' });
    expect(calls[0]).toEqual({ path: 'api/v1/content-filter/77/parts', method: 'POST',
      body: { kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, effect: 'mute', by: 'parent' } });
  });

  it('a refused save shows the server\'s sentence and keeps the draft', async () => {
    reply = Object.assign(new Error('HTTP 400'), { body: { error: 'That time is outside this copy of the film.' } });
    const { onSaved } = show({ ...draftAt(100, 'word'), category: 'language/profanity', label: 'damn' });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    expect(await screen.findByText('That time is outside this copy of the film.')).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('What is it resets the length and handling; I / O set the edges at the playhead', () => {
    const { ports } = show();
    fireEvent.click(screen.getByText('Whole scene'));
    expect(previewStore.getSnapshot().drafts.$add[0]).toMatchObject({ in: 100, out: 110, effect: 'skip' });
    previewStore.bind({ position: () => 104 });
    act(() => { ports().markOut(); });
    expect(previewStore.getSnapshot().drafts.$add[0]).toMatchObject({ in: 100, out: 104 });
    previewStore.bind({ position: () => 102 });
    act(() => { ports().markIn(); });
    expect(previewStore.getSnapshot().drafts.$add[0]).toMatchObject({ in: 102, out: 104 });
  });

  it('E (the handling port) puts focus on Handling, so the keyboard can choose', () => {
    const { ports } = show();
    act(() => { ports().openEffect(); });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /Handling/ }));
  });

  it('Enter in the Label field saves (S is a letter there)', async () => {
    reply = { part: { id: 'hand-a', source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, precision: 'ms', effect: 'mute' } };
    const { onSaved } = show({ ...draftAt(100, 'word'), category: 'language/profanity', label: 'damn' });
    fireEvent.keyDown(screen.getByLabelText('Label'), { key: 'Enter' });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('Cancel drops the draft; the preview forgets it', () => {
    const { onCancel } = show();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }));
    expect(onCancel).toHaveBeenCalled();
    cleanup();
    expect(previewStore.getSnapshot().drafts).toBeNull();
  });

  it('says which saved part it overlaps, the first by name and the rest counted', () => {
    const near = (id, label, a, b) => ({ id, label, in: a, out: b, effect: 'mute', modality: 'said', acts: true });
    show({ ...draftAt(100, 'word'), span: [100, 103], touched: true },
      [near('cue:a', 'alpha', 99, 100.5), near('cue:b', 'bravo', 101, 102), near('cue:c', 'charlie', 102.5, 104), near('cue:d', 'delta', 103, 104)]);
    expect(screen.getByText('Overlaps "alpha" + 2 more')).toBeTruthy();
    expect(document.querySelector('.cf-strip__band:not(.is-neighbour)').classList.contains('is-overlap')).toBe(true);
  });

  it('a part on another channel is not an overlap: a word inside a blur is normal', () => {
    show({ ...draftAt(100, 'word'), span: [100, 103], touched: true },
      [{ id: 'subject:p', label: 'poster', in: 99, out: 110, effect: 'blur', modality: 'shown', acts: true }]);
    expect(screen.queryByText(/^Overlaps/)).toBeNull();
    expect(document.querySelector('.cf-strip__band:not(.is-neighbour)').classList.contains('is-overlap')).toBe(false);
  });

  it('says nothing about overlaps when it crosses no part', () => {
    show(draftAt(100, 'word'), [{ id: 'cue:a', label: 'alpha', in: 50, out: 51, effect: 'mute', modality: 'said', acts: true }]);
    expect(screen.queryByText(/^Overlaps/)).toBeNull();
  });

  it('its strip caption says I / O set this part\'s edges', () => {
    show();
    expect(document.querySelector('.cf-markmode').textContent).toBe('I/O → this part\'s edges');
  });
});

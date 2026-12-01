import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const calls = [];
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); return {}; } }));
const { RunLock } = await import('./RunLock.jsx');
const { elapsedText } = await import('./runProgress.js');
const { RowEditor } = await import('./RowEditor.jsx');
const { RUN_BUSY_TEXT } = await import('./useReviewStation.js');

// Owner, 2026-11-30: "we need very clear ux indicators showing that some background process is
// underway instead of making it seem like the ux is broken".
const started = new Date(Date.now() - 42 * 60000).toISOString();
const job = { id: 'r1', kind: 'make', status: 'running', steps: [{ name: 'export', status: 'skipped' }, { name: 'preflight', status: 'done', startedAt: started }, { name: 'refine', status: 'running', startedAt: started }] };
const word = { id: 'cue:w1', peekId: 'w1', members: ['w1'], kind: 'words', group: 'profanity', label: 'damn', modality: 'said', in: 70.2, out: 70.6, effect: 'mute', card: null, handFixed: false, unsure: [], reviewed: null };
const wrap = (ui) => render(<MantineProvider>{ui}</MantineProvider>);
beforeEach(() => { calls.length = 0; });

describe('RunLock', () => {
  it('says what runs, the phase in words, how long it has run, and what is locked', () => {
    wrap(<RunLock ratingKey="77" job={job} />);
    expect(screen.getByRole('status').textContent).toMatch(/Making this film’s filter/);
    expect(screen.getByText(/running 42 min/)).toBeTruthy();
    expect(screen.getByText(/Syncing the film's clock…/)).toBeTruthy();
    expect(screen.getByText(/Effects, timing and the card are locked until it finishes/)).toBeTruthy();
  });
  it('names a subtitles run', () => {
    const sub = { id: 'r2', kind: 'subtitles', status: 'running', step: 'subtitles', steps: [{ name: 'subtitles', status: 'running', startedAt: started, progress: { phase: 'read', done: 4, total: 12 } }, { name: 'audit', status: 'queued' }] };
    wrap(<RunLock ratingKey="77" job={sub} />);
    expect(screen.getByRole('status').textContent).toMatch(/Reading this film’s subtitles/);
    expect(screen.getByText(/Reading the subtitles — 4 of 12/)).toBeTruthy();
    // No card or strip exists yet: the lock says when the parts come, not what is locked.
    expect(screen.getByText(/Its parts appear here when the read finishes/)).toBeTruthy();
    expect(screen.queryByText(/Effects, timing and the card are locked/)).toBeNull();
  });
  it('a subtitles run past its read (checking the result) says what is locked, as any run does', () => {
    const audit = { id: 'r3', kind: 'subtitles', status: 'running', step: 'audit', steps: [{ name: 'subtitles', status: 'done', startedAt: started }, { name: 'audit', status: 'running' }] };
    wrap(<RunLock ratingKey="77" job={audit} />);
    expect(screen.getByText(/Effects, timing and the card are locked until it finishes/)).toBeTruthy();
    expect(screen.queryByText(/Its parts appear here/)).toBeNull();
  });
  it('Stop asks first, then cancels the run', async () => {
    const onChanged = vi.fn();
    wrap(<RunLock ratingKey="77" job={job} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run…' }));
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    await waitFor(() => expect(calls).toEqual([{ path: 'api/v1/content-filter/77/jobs/r1/cancel', body: {}, method: 'POST' }]));
    expect(onChanged).toHaveBeenCalled();
  });
  it('elapsed reads in minutes, then hours', () => {
    const now = Date.parse('2026-11-30T20:00:00Z');
    expect(elapsedText('2026-11-30T19:48:00Z', now)).toBe('12 min');
    expect(elapsedText('2026-11-30T18:55:00Z', now)).toBe('1 h 5 min');
    expect(elapsedText(null, now)).toBeNull();
  });
});

describe('the part card while a run works on the film', () => {
  it('leads with the run notice, and the strip says it is locked', () => {
    wrap(<RowEditor ratingKey="77" row={word} busyText={RUN_BUSY_TEXT} run={job} />);
    const card = screen.getByLabelText('Part under review');
    // The notice leads the head panel beside the picture (2026-12-01 layout).
    expect(card.firstElementChild.className).toContain('cf-card-part__head');
    expect(card.firstElementChild.firstElementChild.className).toContain('cf-runlock');
    expect(screen.getByLabelText('Timing').className).toContain('is-run-locked');
    expect(screen.getByRole('note').textContent).toBe('Locked while the run works');
  });
});
